package relay

import (
	"bytes"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/bluenviron/gortsplib/v5/pkg/format"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts/codecs"
)

// klvPacket builds a MISB 0601 local set from tag, value pairs, with its checksum.
func klvPacket(values ...[]byte) []byte {
	var body []byte
	for _, v := range values {
		body = append(body, v[0], byte(len(v)-1))
		body = append(body, v[1:]...)
	}
	body = append(body, 1, 2)
	packet := append(bytes.Clone(misbKey), byte(len(body)+2))
	packet = append(packet, body...)
	var sum uint16
	for i, b := range packet {
		sum += uint16(b) << (8 * ((i + 1) % 2))
	}
	return append(packet, byte(sum>>8), byte(sum))
}

func unsignedItem(tag byte, v, low, high float64, size int) []byte {
	n := uint64(math.Round((v - low) / (high - low) * float64(uint64(1)<<(8*size)-1)))
	out := []byte{tag}
	for i := size - 1; i >= 0; i-- {
		out = append(out, byte(n>>(8*i)))
	}
	return out
}

func signedItem(tag byte, v, limit float64, size int) []byte {
	n := int64(math.Round(v / limit * float64(int64(1)<<(8*size-1)-1)))
	out := []byte{tag}
	for i := size - 1; i >= 0; i-- {
		out = append(out, byte(n>>(8*i)))
	}
	return out
}

// a drone over Wellington, 300 m up, looking north east and down at the ground 100 m above sea level
func wellington() []byte {
	return klvPacket(
		unsignedItem(5, 90, 0, 360, 2),
		signedItem(13, -41.29, 90, 4),
		signedItem(14, 174.78, 180, 4),
		unsignedItem(15, 300, -900, 19000, 2),
		unsignedItem(16, 60, 0, 180, 2),
		unsignedItem(17, 35, 0, 180, 2),
		signedItem(23, -41.29+200.0/110950, 90, 4),
		signedItem(24, 174.78+200.0/(111320*math.Cos(-41.29*math.Pi/180)), 180, 4),
		unsignedItem(25, 100, -900, 19000, 2),
	)
}

func close_(t *testing.T, name string, got *float64, want, within float64) {
	t.Helper()
	if got == nil || math.Abs(*got-want) > within {
		t.Errorf("%s: got %v, want %v", name, value(got), want)
	}
}

func value(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

func TestReadsTheDroneFromATelemetryPacket(t *testing.T) {
	d := parseDrone(wellington())
	if d == nil {
		t.Fatal("no drone")
	}
	close_(t, "latitude", &d.Latitude, -41.29, 1e-5)
	close_(t, "longitude", &d.Longitude, 174.78, 1e-5)
	close_(t, "altitude above sea level", d.AltitudeMSL, 300, 1)
	close_(t, "azimuth to the frame centre", d.Azimuth, 45, 0.5)
	close_(t, "range over the ground", d.Range, 282.8, 2)
	close_(t, "elevation", d.Elevation, -35.3, 0.5)
	close_(t, "fov", d.FOV, 60, 0.1)
	close_(t, "vfov", d.VFOV, 35, 0.1)
	if d.AltitudeHAE != nil {
		t.Error("made up an ellipsoid height")
	}
}

func TestAimsByHeadingAndGimbalWithoutAFrameCentre(t *testing.T) {
	d := parseDrone(klvPacket(
		unsignedItem(5, 350, 0, 360, 2),
		signedItem(13, -41.29, 90, 4),
		signedItem(14, 174.78, 180, 4),
		unsignedItem(18, 30, 0, 360, 4),
		unsignedItem(21, 50000, 0, 5000000, 4),
		unsignedItem(75, 321, -900, 19000, 2),
	))
	if d == nil {
		t.Fatal("no drone")
	}
	close_(t, "azimuth", d.Azimuth, 20, 0.1)
	close_(t, "range, capped", d.Range, 10000, 1)
	close_(t, "ellipsoid height", d.AltitudeHAE, 321, 1)
}

func TestNoDroneWithoutAUsablePosition(t *testing.T) {
	damaged := wellington()
	damaged[30] ^= 1 // the checksum no longer matches
	for name, packet := range map[string][]byte{
		"damaged":     damaged,
		"no position": klvPacket(unsignedItem(5, 90, 0, 360, 2)),
		"zero point":  klvPacket(signedItem(13, 0, 90, 4), signedItem(14, 0, 180, 4)),
		"truncated":   wellington()[:40],
		"not KLV":     []byte("hello"),
	} {
		if parseDrone(packet) != nil {
			t.Errorf("%s: read a drone", name)
		}
	}
}

func TestPostsTheDroneAndReportsFailures(t *testing.T) {
	var mu sync.Mutex
	var got []Drone
	var tokens []string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		tokens = append(tokens, req.Header.Get("Authorization"))
		if req.Header.Get("Authorization") != "Bearer renewed" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"message":"Authentication Required"}`))
			return
		}
		var d Drone
		if json.NewDecoder(req.Body).Decode(&d) == nil {
			got = append(got, d)
		}
	}))
	defer api.Close()

	var data bytes.Buffer
	video := &mpegts.Track{Codec: &codecs.H264{}}
	meta := &mpegts.Track{Codec: &codecs.KLV{}}
	w := &mpegts.Writer{W: &data, Tracks: []*mpegts.Track{video, meta}}
	if err := w.Initialize(); err != nil {
		t.Fatal(err)
	}
	for i := range 30 {
		pts := int64(i) * 3000
		if err := w.WriteH264(video, pts, pts, [][]byte{{0x65, 1, 2, 3}}); err != nil {
			t.Fatal(err)
		}
		if err := w.WriteKLV(meta, pts, wellington()); err != nil {
			t.Fatal(err)
		}
	}

	to, _ := receive(t)
	if err := Start(serve(t, data.Bytes(), &format.MPEGTS{}), to, api.URL, "expired"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(Stop)

	s := waitFor(t, "a refused post", func(s status) bool { return s.Marker == markerFailed })
	if s.MarkerError != "Authentication Required" {
		t.Errorf("unexpected error %q", s.MarkerError)
	}

	SetToken("renewed")
	waitFor(t, "an accepted post", func(s status) bool { return s.Marker == markerSending })

	mu.Lock()
	defer mu.Unlock()
	if len(got) == 0 || math.Abs(got[0].Latitude+41.29) > 1e-4 || got[0].Azimuth == nil {
		t.Errorf("unexpected posts %+v, tokens %v", got, tokens)
	}
}
