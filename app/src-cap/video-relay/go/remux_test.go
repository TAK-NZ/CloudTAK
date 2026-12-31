package relay

import (
	"bytes"
	"errors"
	"io"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/bluenviron/gortsplib/v5"
	"github.com/bluenviron/gortsplib/v5/pkg/description"
	"github.com/bluenviron/gortsplib/v5/pkg/format"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts/codecs"
)

// parameter sets of a 1920x1080 baseline stream
var (
	testSPS = []byte{
		0x67, 0x42, 0xc0, 0x28, 0xd9, 0x00, 0x78, 0x02, 0x27, 0xe5, 0x84, 0x00, 0x00, 0x03, 0x00, 0x04,
		0x00, 0x00, 0x03, 0x00, 0xf0, 0x3c, 0x60, 0xc9, 0x20,
	}
	testPPS = []byte{0x68, 0xee, 0x3c, 0x80}
)

// keyPicture is larger than an RTP packet, so it arrives in fragments.
var keyPicture = append([]byte{0x65, 0x88, 0x84, 0x00}, bytes.Repeat([]byte{0x5a}, 4000)...)

var otherPicture = []byte{0x41, 0x9a, 0x21, 0x6c, 0x42, 0xbf}

// serveTracks sends H.264 and, with klv, telemetry as tracks of their own, until the test ends.
// The parameter sets are only in the description, as an encoder may leave them.
func serveTracks(t *testing.T, klv []byte) string {
	t.Helper()
	address := freeAddress(t, "tcp")
	h := &source{}
	server := &gortsplib.Server{Handler: h, RTSPAddress: address}
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}

	avc := &format.H264{PayloadTyp: 96, PacketizationMode: 1, SPS: testSPS, PPS: testPPS}
	video := &description.Media{Type: description.MediaTypeVideo, Formats: []format.Format{avc}}
	medias := []*description.Media{video}
	meta := &format.KLV{PayloadTyp: 97}
	data := &description.Media{Type: description.MediaTypeApplication, Formats: []format.Format{meta}}
	if klv != nil {
		medias = append(medias, data)
	}
	h.stream = &gortsplib.ServerStream{Server: server, Desc: &description.Session{Medias: medias}}
	if err := h.stream.Initialize(); err != nil {
		t.Fatal(err)
	}

	pictures, err := avc.CreateEncoder()
	if err != nil {
		t.Fatal(err)
	}
	units, err := meta.CreateEncoder()
	if err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-done:
				return
			case <-time.After(5 * time.Millisecond):
			}
			picture := otherPicture
			if i%10 == 0 {
				picture = keyPicture
			}
			packets, err := pictures.Encode([][]byte{picture})
			if err != nil {
				t.Error(err)
				return
			}
			for _, pkt := range packets {
				pkt.Timestamp = uint32(i) * 3000
				_ = h.stream.WritePacketRTP(video, pkt)
			}
			if klv == nil {
				continue
			}
			packets, err = units.Encode(klv)
			if err != nil {
				t.Error(err)
				return
			}
			for _, pkt := range packets {
				pkt.Timestamp = uint32(i) * 3000
				_ = h.stream.WritePacketRTP(data, pkt)
			}
		}
	}()
	t.Cleanup(func() {
		close(done)
		wg.Wait()
		h.stream.Close()
		server.Close()
	})
	return "rtsp://" + address + "/streaming/live/1"
}

type picture struct {
	pts, dts int64
	au       [][]byte
}

// demux reads back a transport stream the relay made.
func demux(t *testing.T, data []byte) (tracks []*mpegts.Track, pictures []picture, units [][]byte) {
	t.Helper()
	r := &mpegts.Reader{R: bytes.NewReader(data)}
	if err := r.Initialize(); err != nil {
		t.Fatal(err)
	}
	for _, track := range r.Tracks() {
		switch track.Codec.(type) {
		case *codecs.H264:
			r.OnDataH264(track, func(pts, dts int64, au [][]byte) error {
				pictures = append(pictures, picture{pts, dts, au})
				return nil
			})
		case *codecs.KLV:
			r.OnDataKLV(track, func(_ int64, unit []byte) error {
				units = append(units, unit)
				return nil
			})
		}
	}
	r.OnDecodeError(func(err error) { t.Error("damaged transport stream:", err) })
	for {
		if err := r.Read(); err != nil {
			if !errors.Is(err, io.EOF) {
				t.Fatal(err)
			}
			return r.Tracks(), pictures, units
		}
	}
}

func checkPictures(t *testing.T, pictures []picture) {
	t.Helper()
	if len(pictures) < 20 {
		t.Fatalf("only %d pictures", len(pictures))
	}
	keys := 0
	for i, p := range pictures {
		au := p.au // the reader leaves out the access unit delimiter
		switch {
		case len(au) == 3 && bytes.Equal(au[2], keyPicture):
			keys++
			if !bytes.Equal(au[0], testSPS) || !bytes.Equal(au[1], testPPS) {
				t.Error("a key picture without its parameter sets")
			}
		case len(au) == 1 && bytes.Equal(au[0], otherPicture):
			if i == 0 {
				t.Error("the stream does not start at a key picture")
			}
		default:
			t.Fatalf("picture %d was changed: %d units", i, len(au))
		}
		if i > 0 && p.dts <= pictures[i-1].dts {
			t.Fatalf("picture %d: time %d after %d", i, p.dts, pictures[i-1].dts)
		}
	}
	if keys == 0 {
		t.Error("no key picture")
	}
}

func TestMakesATransportStreamFromH264(t *testing.T) {
	to, got := receive(t)
	start(t, serveTracks(t, nil), to)

	s := waitFor(t, "data", func(s status) bool {
		return s.Server == stateConnected && s.BitsPerSecond > 0 && len(got()) > 60000
	})
	if s.Source != stateConnected || s.Telemetry != "none" || s.SourceError != "" {
		t.Errorf("unexpected status %+v", s)
	}
	received := got()
	Stop()

	tracks, pictures, _ := demux(t, received)
	if len(tracks) != 1 {
		t.Errorf("%d tracks", len(tracks))
	}
	checkPictures(t, pictures)
}

func TestPutsASeparateTelemetryTrackIntoTheTransportStream(t *testing.T) {
	to, got := receive(t)
	start(t, serveTracks(t, wellington()), to)

	s := waitFor(t, "data and telemetry", func(s status) bool {
		return s.Server == stateConnected && s.TelemetryPerSecond > 0 && len(got()) > 60000
	})
	if s.Telemetry != "klv" {
		t.Errorf("unexpected status %+v", s)
	}
	received := got()
	Stop()

	tracks, pictures, units := demux(t, received)
	if len(tracks) != 2 {
		t.Fatalf("%d tracks", len(tracks))
	}
	if klv, ok := tracks[1].Codec.(*codecs.KLV); !ok || klv.Synchronous {
		t.Error("the telemetry track is not asynchronous KLV")
	}
	checkPictures(t, pictures)
	if len(units) < 20 || slices.ContainsFunc(units, func(u []byte) bool { return !bytes.Equal(u, wellington()) }) {
		t.Errorf("%d telemetry units, or some were changed", len(units))
	}
	// what the drone marker is read from
	var scan scanner
	scan.scan(received)
	if scan.drone == nil {
		t.Error("no drone in the telemetry")
	}
}

func TestTimestampsKeepRisingAfterTheSourceReconnects(t *testing.T) {
	var out bytes.Buffer
	started := time.Now()
	for range 2 {
		mux, err := newRemux(testSPS, testPPS, false, started, func(data []byte) { out.Write(data) })
		if err != nil {
			t.Fatal(err)
		}
		// each connection to the source counts from zero
		for i := range 3 {
			au := otherPicture
			if i == 0 {
				au = keyPicture
			}
			if err := mux.picture([][]byte{au}, int64(i)*3000); err != nil {
				t.Fatal(err)
			}
		}
		time.Sleep(200 * time.Millisecond)
	}

	_, pictures, _ := demux(t, out.Bytes())
	if len(pictures) < 5 {
		t.Fatalf("only %d pictures", len(pictures))
	}
	for i := 1; i < len(pictures); i++ {
		if pictures[i].dts <= pictures[i-1].dts {
			t.Fatalf("picture %d: time %d after %d", i, pictures[i].dts, pictures[i-1].dts)
		}
	}
}
