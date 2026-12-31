package relay

import (
	"bytes"
	"encoding/json"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bluenviron/gortsplib/v5"
	"github.com/bluenviron/gortsplib/v5/pkg/base"
	"github.com/bluenviron/gortsplib/v5/pkg/description"
	"github.com/bluenviron/gortsplib/v5/pkg/format"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts/codecs"
	srt "github.com/datarhei/gosrt"
	"github.com/pion/rtp"
)

const passphrase = "a-test-passphrase"

type source struct {
	stream *gortsplib.ServerStream
}

func (s *source) OnDescribe(*gortsplib.ServerHandlerOnDescribeCtx) (*base.Response, *gortsplib.ServerStream, error) {
	return &base.Response{StatusCode: base.StatusOK}, s.stream, nil
}

func (s *source) OnSetup(*gortsplib.ServerHandlerOnSetupCtx) (*base.Response, *gortsplib.ServerStream, error) {
	return &base.Response{StatusCode: base.StatusOK}, s.stream, nil
}

func (s *source) OnPlay(*gortsplib.ServerHandlerOnPlayCtx) (*base.Response, error) {
	return &base.Response{StatusCode: base.StatusOK}, nil
}

// freeAddress returns a loopback address nothing listens on.
func freeAddress(t *testing.T, network string) string {
	t.Helper()
	if network == "udp" {
		c, err := net.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		return c.LocalAddr().String()
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

// transportStream is a stream with video and, unless klv is false, a KLV track.
func transportStream(t *testing.T, klv bool, synchronous bool) []byte {
	t.Helper()
	var buf bytes.Buffer
	video := &mpegts.Track{Codec: &codecs.H264{}}
	tracks := []*mpegts.Track{video}
	meta := &mpegts.Track{Codec: &codecs.KLV{Synchronous: synchronous}}
	if klv {
		tracks = append(tracks, meta)
	}
	w := &mpegts.Writer{W: &buf, Tracks: tracks}
	if err := w.Initialize(); err != nil {
		t.Fatal(err)
	}
	for i := range 30 {
		pts := int64(i) * 3000
		if err := w.WriteH264(video, pts, pts, [][]byte{{0x65, byte(i), 1, 2, 3}}); err != nil {
			t.Fatal(err)
		}
		if klv {
			if err := w.WriteKLV(meta, pts, []byte{0x06, 0x0e, 0x2b, 0x34, byte(i)}); err != nil {
				t.Fatal(err)
			}
		}
	}
	return buf.Bytes()
}

// serve sends data as MPEG-TS over RTSP, again and again, until the test ends.
func serve(t *testing.T, data []byte, media format.Format) string {
	t.Helper()
	address := freeAddress(t, "tcp")
	h := &source{}
	server := &gortsplib.Server{Handler: h, RTSPAddress: address}
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	m := &description.Media{Type: description.MediaTypeVideo, Formats: []format.Format{media}}
	h.stream = &gortsplib.ServerStream{Server: server, Desc: &description.Session{Medias: []*description.Media{m}}}
	if err := h.stream.Initialize(); err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		seq := uint16(0)
		for offset := 0; ; offset = (offset + srtPayload) % len(data) {
			select {
			case <-done:
				return
			case <-time.After(5 * time.Millisecond):
			}
			end := min(offset+srtPayload, len(data))
			_ = h.stream.WritePacketRTP(m, &rtp.Packet{
				Header:  rtp.Header{Version: 2, PayloadType: media.PayloadType(), SequenceNumber: seq, SSRC: 1},
				Payload: data[offset:end],
			})
			seq++
		}
	}()
	t.Cleanup(func() {
		close(done)
		wg.Wait()
		h.stream.Close()
		server.Close()
	})
	return "rtsp://" + address + "/drone"
}

// receive accepts one SRT publisher and collects what it sends.
func receive(t *testing.T) (string, func() []byte) {
	t.Helper()
	address := freeAddress(t, "udp")
	config := srt.DefaultConfig()
	listener, err := srt.Listen("srt", address, config)
	if err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var got bytes.Buffer
	go func() {
		for {
			request, err := listener.Accept2()
			if err != nil {
				return
			}
			if request.SetPassphrase(passphrase) != nil {
				request.Reject(srt.REJ_BADSECRET)
				continue
			}
			conn, err := request.Accept()
			if err != nil {
				continue
			}
			go func() {
				b := make([]byte, 2048)
				for {
					n, err := conn.Read(b)
					if err != nil {
						return
					}
					mu.Lock()
					got.Write(b[:n])
					mu.Unlock()
				}
			}()
		}
	}()
	t.Cleanup(listener.Close)

	return "srt://" + address + "?streamid=publish:test&passphrase=" + passphrase, func() []byte {
		mu.Lock()
		defer mu.Unlock()
		return bytes.Clone(got.Bytes())
	}
}

func waitFor(t *testing.T, what string, ok func(status) bool) status {
	t.Helper()
	var s status
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if err := json.Unmarshal([]byte(Status()), &s); err != nil {
			t.Fatal(err)
		}
		if ok(s) {
			return s
		}
	}
	t.Fatalf("timed out waiting for %s, last status %+v", what, s)
	return s
}

func start(t *testing.T, from, to string) {
	t.Helper()
	if err := Start(from, to, "", ""); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(Stop)
}

func TestRelaysTheTransportStreamUnchanged(t *testing.T) {
	data := transportStream(t, true, false)
	to, got := receive(t)
	start(t, serve(t, data, &format.MPEGTS{}), to)

	s := waitFor(t, "data and rates", func(s status) bool {
		return s.Server == stateConnected && s.TelemetryPerSecond > 0 && len(got()) > len(data)
	})

	if s.Source != stateConnected || s.Telemetry != "klv" || s.BitsPerSecond == 0 || s.BytesSent == 0 {
		t.Errorf("unexpected status %+v", s)
	}
	// where the relay joined the loop is not fixed, so look for the whole stream within two copies
	if received := got()[:len(data)]; !bytes.Contains(append(bytes.Clone(data), data...), received) {
		t.Error("the received bytes differ from the source")
	}
}

func TestReportsTheKindOfTelemetry(t *testing.T) {
	for name, c := range map[string]struct {
		klv, synchronous bool
		want             string
	}{
		"none":        {false, false, "none"},
		"synchronous": {true, true, "klv-sync"},
	} {
		t.Run(name, func(t *testing.T) {
			var s scanner
			s.scan(transportStream(t, c.klv, c.synchronous))
			if got := s.telemetry(); got != c.want {
				t.Errorf("got %q, want %q", got, c.want)
			}
		})
	}
}

func TestScannerIgnoresDamagedInput(t *testing.T) {
	data := transportStream(t, true, false)
	for i := range data {
		var s scanner
		damaged := bytes.Clone(data[:min(len(data), 940)])
		if i < len(damaged) {
			damaged[i] ^= 0xff
		}
		s.scan(damaged) // must not panic
	}
}

func TestUnreachableSourceLeavesTheServerAlone(t *testing.T) {
	to, got := receive(t)
	start(t, "rtsp://"+freeAddress(t, "tcp")+"/drone", to)

	s := waitFor(t, "the source error", func(s status) bool { return s.SourceError != "" })

	if s.SourceError != errUnreachable || s.Server != stateWaiting || len(got()) != 0 {
		t.Errorf("unexpected status %+v", s)
	}
}

func TestSourceWithoutTransportStream(t *testing.T) {
	to, _ := receive(t)
	start(t, serve(t, make([]byte, 4000), &format.H264{PayloadTyp: 96, PacketizationMode: 1}), to)

	waitFor(t, "the format error", func(s status) bool { return s.SourceError == errFormat })
}

func TestServerThatRefusesThePassphrase(t *testing.T) {
	to, got := receive(t)
	start(t, serve(t, transportStream(t, true, false), &format.MPEGTS{}),
		strings.Replace(to, passphrase, "another-passphrase", 1))

	s := waitFor(t, "the server error", func(s status) bool { return s.ServerError != "" })

	if s.ServerError != errRefused || len(got()) != 0 {
		t.Errorf("unexpected status %+v", s)
	}
}

func TestStartRefusesBadAddressesAndASecondRelay(t *testing.T) {
	if Start("http://example.com/stream", "srt://127.0.0.1:1", "", "") == nil {
		t.Error("accepted a source that is not RTSP")
	}
	if Start("rtsp://127.0.0.1:1/x", "rtmp://127.0.0.1/x", "", "") == nil {
		t.Error("accepted a destination that is not SRT")
	}
	start(t, "rtsp://127.0.0.1:1/x", "srt://127.0.0.1:1")
	if Start("rtsp://127.0.0.1:1/x", "srt://127.0.0.1:1", "", "") == nil {
		t.Error("started twice")
	}
	Stop()
	if !strings.Contains(Status(), `"running":false`) {
		t.Error("still running after Stop: " + Status())
	}
}
