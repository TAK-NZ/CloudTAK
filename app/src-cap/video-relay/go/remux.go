package relay

import (
	"bytes"
	"sync"
	"time"

	"github.com/bluenviron/mediacommon/v2/pkg/codecs/h264"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts"
	"github.com/bluenviron/mediacommon/v2/pkg/formats/mpegts/codecs"
)

// remux makes the transport stream for a source which does not send one, such as a DJI controller:
// H.264 as a track of its own, and possibly KLV as another. The video is not encoded again.
type remux struct {
	mu     sync.Mutex
	buf    bytes.Buffer
	writer mpegts.Writer
	video  *mpegts.Track
	klv    *mpegts.Track // nil when the source has no KLV track
	// the parameter sets, from the stream's description or from the stream itself
	sps, pps []byte
	dts      *h264.DTSExtractor // nil until a picture which can be decoded on its own has arrived
	offset   int64              // added to the source's timestamps
	started  time.Time          // of the relay, so that timestamps go on rising after a reconnect
	placed   bool               // offset is set
	emit     func([]byte)
}

// The transport stream's clock, which is also the clock of H.264 and KLV over RTP.
const tsClock = 90000

func newRemux(sps, pps []byte, withKLV bool, started time.Time, emit func([]byte)) (*remux, error) {
	m := &remux{
		video:   &mpegts.Track{Codec: &codecs.H264{}},
		sps:     bytes.Clone(sps),
		pps:     bytes.Clone(pps),
		started: started,
		emit:    emit,
	}
	tracks := []*mpegts.Track{m.video}
	if withKLV {
		m.klv = &mpegts.Track{Codec: &codecs.KLV{}}
		tracks = append(tracks, m.klv)
	}
	m.writer = mpegts.Writer{W: &m.buf, Tracks: tracks}
	if err := m.writer.Initialize(); err != nil {
		return nil, err
	}
	return m, nil
}

// picture writes one access unit. Nothing is written before the first one a decoder can start at.
func (m *remux) picture(au [][]byte, pts int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	units := make([][]byte, 0, len(au)+2)
	for _, nalu := range au {
		switch h264.NALUType(nalu[0] & 0x1f) {
		case h264.NALUTypeSPS:
			m.sps = bytes.Clone(nalu)
		case h264.NALUTypePPS:
			m.pps = bytes.Clone(nalu)
		case h264.NALUTypeAccessUnitDelimiter: // the writer adds its own
		default:
			units = append(units, nalu)
		}
	}
	if len(units) == 0 {
		return nil
	}

	// whoever starts watching needs the parameter sets with every such picture
	entry := h264.IsRandomAccess(units)
	if entry {
		if m.sps == nil || m.pps == nil {
			return nil
		}
		units = append([][]byte{m.sps, m.pps}, units...)
	}

	if m.dts == nil {
		if !entry {
			return nil
		}
		m.dts = &h264.DTSExtractor{}
		m.dts.Initialize()
	}
	dts, err := m.dts.Extract(units, pts)
	if err != nil {
		m.dts = nil // start again at the next picture which can be decoded on its own
		return err
	}

	if !m.placed {
		// a second is left in front, for the clock reference and for pictures shown out of order
		m.offset = tsClock + int64(time.Since(m.started).Seconds()*tsClock) - pts
		m.placed = true
	}
	if err := m.writer.WriteH264(m.video, pts+m.offset, dts+m.offset, units); err != nil {
		return err
	}
	m.flush()
	return nil
}

// telemetry writes one KLV unit, without a timestamp (asynchronous KLV). Units which arrive before
// the video has started are dropped, as the video carries the stream's clock.
func (m *remux) telemetry(unit []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.klv == nil || !m.placed {
		return nil
	}
	if err := m.writer.WriteKLV(m.klv, 0, unit); err != nil {
		return err
	}
	m.flush()
	return nil
}

func (m *remux) flush() {
	if m.buf.Len() > 0 {
		m.emit(m.buf.Bytes())
		m.buf.Reset()
	}
}
