// Package relay pulls MPEG-TS over RTSP and sends the transport stream on over SRT without
// demultiplexing it, so that KLV telemetry arrives as the source wrote it.
//
// The exported functions only use types that gomobile can bind.
package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/bluenviron/gortsplib/v5"
	"github.com/bluenviron/gortsplib/v5/pkg/base"
	"github.com/bluenviron/gortsplib/v5/pkg/format"
	srt "github.com/datarhei/gosrt"
	"github.com/pion/rtp"
)

const (
	srtPayload = 1316 // seven TS packets
	srtLatency = time.Second
	queueLen   = 4096 // about 5 MB, 25 s at 1.5 Mbit/s
	retryDelay = time.Second
)

// State of one side of the relay.
const (
	stateWaiting      = "waiting"
	stateConnecting   = "connecting"
	stateConnected    = "connected"
	stateReconnecting = "reconnecting"
)

// Why a side is not connected. The app turns these into advice.
const (
	errUnreachable = "unreachable" // nothing answers at the address
	errRefused     = "refused"     // it answered and turned the relay away
	errFormat      = "format"      // the source does not send MPEG-TS over RTSP
	errLost        = "lost"        // the connection worked and then ended
	errReplaced    = "replaced"    // somebody else is publishing to the lease
)

// A media server gives a path to whoever published last. Two publishers which both reconnect would
// take it from each other for ever, so the one which was there first gives way: it has been sending
// for longer than youngFor, and is closed again within quickClose of connecting, twice.
var (
	youngFor   = 30 * time.Second
	quickClose = 10 * time.Second
	closeSpan  = 30 * time.Second // closes further apart than this are unrelated
)

// yielding tells whether the server's closing of connections means somebody else has the lease.
type yielding struct {
	first time.Time // when the relay first reached the server
	last  time.Time // when the server last closed a connection
	quick int
}

func (y *yielding) connected(now time.Time) {
	if y.first.IsZero() {
		y.first = now
	}
}

func (y *yielding) closed(now time.Time, held time.Duration) bool {
	if now.Sub(y.last) > closeSpan {
		y.quick = 0
	}
	y.last = now
	if held < quickClose {
		y.quick++
	}
	return y.quick >= 2 && now.Sub(y.first) > youngFor
}

var errNotMPEGTS = errors.New("the source does not send MPEG-TS over RTSP")

type status struct {
	Running     bool   `json:"running"`
	Source      string `json:"source"`
	SourceError string `json:"sourceError"`
	Server      string `json:"server"`
	ServerError string `json:"serverError"`
	// Detail is the last error as the library worded it, for logs and support
	Detail string `json:"detail"`
	// BitsPerSecond received from the source over the last full second
	BitsPerSecond int64 `json:"bitsPerSecond"`
	BytesSent     int64 `json:"bytesSent"`
	// Telemetry is "unknown" until the stream tables have arrived, then "none", "klv" or "klv-sync"
	Telemetry          string `json:"telemetry"`
	TelemetryPerSecond int    `json:"telemetryPerSecond"`
	// Marker is "off", "waiting" for a position, "sending" or "failed"
	Marker      string `json:"marker"`
	MarkerError string `json:"markerError"`
}

type relay struct {
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu      sync.Mutex
	status  status
	scanner scanner
	bytesIn int64
	lastIn  int64
	lastKLV int
	token   string // for the drone marker
	yielded bool   // the lease is somebody else's now, nothing more is sent
}

var (
	mu      sync.Mutex
	current *relay
)

// Start relays rtspURL to srtURL until Stop is called. Both sides reconnect by themselves.
//
// With a markerURL the drone's position, read from the telemetry, is posted there with the token,
// about once a second. Empty for no drone marker.
func Start(rtspURL string, srtURL string, markerURL string, token string) error {
	u, err := base.ParseURL(rtspURL)
	if err != nil {
		return errors.New("the source is not an RTSP address")
	}
	if u.Scheme != "rtsp" && u.Scheme != "rtsps" {
		return errors.New("the source is not an RTSP address")
	}

	config := srt.DefaultConfig()
	address, err := config.UnmarshalURL(srtURL)
	if err != nil {
		return errors.New("the destination is not an SRT address")
	}
	config.Latency = srtLatency
	config.PeerLatency = srtLatency
	config.ReceiverLatency = srtLatency
	if err := config.Validate(); err != nil {
		return err
	}

	mu.Lock()
	defer mu.Unlock()
	if current != nil {
		return errors.New("the relay is already running")
	}

	ctx, cancel := context.WithCancel(context.Background())
	r := &relay{
		cancel: cancel,
		status: status{Running: true, Source: stateConnecting, Server: stateWaiting, Telemetry: "unknown", Marker: markerOff},
		token:  token,
	}
	current = r

	queue := make(chan []byte, queueLen)
	r.wg.Add(3)
	go r.readLoop(ctx, u, queue)
	go r.sendLoop(ctx, address, config, queue)
	go r.measure(ctx)
	if markerURL != "" {
		r.status.Marker = markerWaiting
		r.wg.Add(1)
		go r.markLoop(ctx, markerURL)
	}

	return nil
}

// Stop ends the relay and waits for both connections to close.
func Stop() {
	mu.Lock()
	defer mu.Unlock()

	if current == nil {
		return
	}
	current.cancel()
	current.wg.Wait()
	current = nil
}

// Status returns the current state and counters as JSON.
func Status() string {
	mu.Lock()
	r := current
	mu.Unlock()

	s := status{Source: stateWaiting, Server: stateWaiting, Telemetry: "unknown", Marker: markerOff}
	if r != nil {
		r.mu.Lock()
		s = r.status
		r.mu.Unlock()
	}

	b, err := json.Marshal(s)
	if err != nil {
		return "{}"
	}
	return string(b)
}

func (r *relay) update(f func(*status)) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f(&r.status)
}

// measure turns the counters into rates, once a second.
func (r *relay) measure(ctx context.Context) {
	defer r.wg.Done()

	tick := time.NewTicker(time.Second)
	defer tick.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			r.mu.Lock()
			r.status.BitsPerSecond = (r.bytesIn - r.lastIn) * 8
			r.status.TelemetryPerSecond = r.scanner.units - r.lastKLV
			r.lastIn, r.lastKLV = r.bytesIn, r.scanner.units
			r.mu.Unlock()
		}
	}
}

func pause(ctx context.Context) {
	select {
	case <-ctx.Done():
	case <-time.After(retryDelay):
	}
}

// classify names the cause of a connection error.
func classify(err error, wasConnected bool) string {
	if errors.Is(err, errNotMPEGTS) {
		return errFormat
	}
	if wasConnected {
		return errLost
	}
	var netErr net.Error
	var opErr *net.OpError
	text := err.Error()
	switch {
	case strings.Contains(text, "rejected") || strings.Contains(text, "REJ_") ||
		strings.Contains(text, "bad status code") || strings.Contains(text, "authentication"):
		return errRefused
	case errors.As(err, &opErr), errors.As(err, &netErr), errors.Is(err, context.DeadlineExceeded),
		strings.Contains(text, "timeout"), strings.Contains(text, "timed out"):
		return errUnreachable
	default:
		return errRefused
	}
}

func (r *relay) readLoop(ctx context.Context, u *base.URL, queue chan<- []byte) {
	defer r.wg.Done()

	// stays on the last outcome while trying again, so that the advice does not flicker away
	for ctx.Err() == nil {
		connected, err := r.read(ctx, u, queue)
		if ctx.Err() != nil {
			return
		}
		r.update(func(s *status) {
			s.Source = stateReconnecting
			s.SourceError = classify(err, connected)
			s.Detail = "source: " + err.Error()
		})
		pause(ctx)
	}
}

func (r *relay) read(ctx context.Context, u *base.URL, queue chan<- []byte) (bool, error) {
	protocol := gortsplib.ProtocolTCP
	client := &gortsplib.Client{Scheme: u.Scheme, Host: u.Host, Protocol: &protocol}
	if err := client.Start(); err != nil {
		return false, err
	}

	stop := context.AfterFunc(ctx, client.Close)
	defer func() {
		if stop() {
			client.Close()
		}
	}()

	desc, _, err := client.Describe(u)
	if err != nil {
		return false, err
	}

	var forma *format.MPEGTS
	media := desc.FindFormat(&forma)
	if media == nil {
		return false, errNotMPEGTS
	}
	if _, err := client.Setup(desc.BaseURL, media, 0, 0); err != nil {
		return false, err
	}

	client.OnPacketRTP(media, forma, func(pkt *rtp.Packet) {
		data := pkt.Payload

		r.mu.Lock()
		r.bytesIn += int64(len(data))
		r.scanner.scan(data)
		r.status.Telemetry = r.scanner.telemetry()
		r.status.Source = stateConnected
		r.status.SourceError = ""
		r.mu.Unlock()

		for len(data) > 0 {
			n := min(len(data), srtPayload)
			chunk := append([]byte(nil), data[:n]...)
			data = data[n:]
			select {
			case queue <- chunk:
			default: // the server side cannot keep up, the newest data is dropped
			}
		}
	})

	if _, err := client.Play(nil); err != nil {
		return false, err
	}

	return true, client.Wait()
}

// sendLoop connects to the server once there is something to send, so that a source which cannot
// be reached leaves the server alone.
func (r *relay) sendLoop(ctx context.Context, address string, config srt.Config, queue <-chan []byte) {
	defer r.wg.Done()

	var pending []byte
	var y yielding
	for ctx.Err() == nil {
		if pending == nil {
			select {
			case <-ctx.Done():
				return
			case pending = <-queue:
			}
		}

		r.update(func(s *status) {
			if s.Server == stateWaiting {
				s.Server = stateConnecting
			}
		})

		conn, err := srt.DialWithContext(ctx, "srt", address, config)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			r.update(func(s *status) {
				s.Server, s.ServerError = stateReconnecting, classify(err, false)
				s.Detail = "server: " + err.Error()
			})
			pause(ctx)
			drain(queue) // what queued up while there was no server is stale video
			pending = nil
			continue
		}
		r.update(func(s *status) { s.Server, s.ServerError = stateConnected, "" })
		connectedAt := time.Now()
		y.connected(connectedAt)

		err = r.send(ctx, conn, pending, queue)
		pending = nil
		_ = conn.Close()
		if ctx.Err() != nil {
			return
		}
		// EOF is the server closing the connection, a lost network times out instead
		if strings.Contains(err.Error(), "EOF") && y.closed(time.Now(), time.Since(connectedAt)) {
			r.mu.Lock()
			r.yielded = true
			r.status.Server, r.status.ServerError = stateWaiting, errReplaced
			r.status.Detail = "server: the lease was taken over"
			r.mu.Unlock()
			return
		}
		r.update(func(s *status) {
			s.Server, s.ServerError = stateReconnecting, errLost
			s.Detail = "server: " + err.Error()
		})
		pause(ctx)
		drain(queue)
	}
}

func drain(queue <-chan []byte) {
	for {
		select {
		case <-queue:
		default:
			return
		}
	}
}

func (r *relay) send(ctx context.Context, conn srt.Conn, first []byte, queue <-chan []byte) error {
	chunk := first
	for {
		if _, err := conn.Write(chunk); err != nil {
			return err
		}
		r.update(func(s *status) { s.BytesSent += int64(len(chunk)) })

		select {
		case <-ctx.Done():
			return ctx.Err()
		case chunk = <-queue:
		}
	}
}
