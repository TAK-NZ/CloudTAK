package relay

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/bluenviron/gortsplib/v5/pkg/format"
	srt "github.com/datarhei/gosrt"
)

// takeover is an SRT server which, as MediaMTX does, gives its one path to whoever connected last.
func takeover(t *testing.T) (string, func()) {
	t.Helper()
	address := freeAddress(t, "udp")
	listener, err := srt.Listen("srt", address, srt.DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var current srt.Conn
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
			mu.Lock()
			if current != nil {
				_ = current.Close()
			}
			current = conn
			mu.Unlock()
			go func() {
				b := make([]byte, 2048)
				for {
					if _, err := conn.Read(b); err != nil {
						return
					}
				}
			}()
		}
	}()
	t.Cleanup(listener.Close)

	closeCurrent := func() {
		mu.Lock()
		defer mu.Unlock()
		if current != nil {
			_ = current.Close()
			current = nil
		}
	}
	return "srt://" + address + "?streamid=publish:test&passphrase=" + passphrase, closeCurrent
}

// compete publishes to the same path, again and again, as a second relay would.
func compete(t *testing.T, url string) {
	t.Helper()
	config := srt.DefaultConfig()
	address, err := config.UnmarshalURL(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		for ctx.Err() == nil {
			conn, err := srt.DialWithContext(ctx, "srt", address, config)
			if err != nil {
				time.Sleep(100 * time.Millisecond)
				continue
			}
			for ctx.Err() == nil {
				if _, err := conn.Write(make([]byte, 188)); err != nil {
					break
				}
				time.Sleep(20 * time.Millisecond)
			}
			_ = conn.Close()
			time.Sleep(300 * time.Millisecond)
		}
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
}

func shortThresholds(t *testing.T) {
	t.Helper()
	young, quick := youngFor, quickClose
	youngFor, quickClose = 2*time.Second, 2*time.Second
	// registered before the relay starts, so that they are restored after it has stopped
	t.Cleanup(func() { youngFor, quickClose = young, quick })
}

func TestGivesWayToAnotherPublisher(t *testing.T) {
	shortThresholds(t)
	to, _ := takeover(t)
	start(t, serve(t, transportStream(t, true, false), &format.MPEGTS{}), to)

	waitFor(t, "the first connection", func(s status) bool { return s.Server == stateConnected })
	time.Sleep(3 * time.Second) // no longer young
	compete(t, to)

	waitFor(t, "giving way", func(s status) bool { return s.ServerError == errReplaced })
	time.Sleep(3 * time.Second)

	s := waitFor(t, "a report", func(status) bool { return true })
	if s.ServerError != errReplaced || !s.Running || s.Source != stateConnected {
		t.Errorf("did not stay out of the way: %+v", s)
	}
}

func TestReconnectsAfterTheServerClosesOnce(t *testing.T) {
	shortThresholds(t)
	to, closeCurrent := takeover(t)
	start(t, serve(t, transportStream(t, true, false), &format.MPEGTS{}), to)

	for range 2 { // two restarts of the server, each followed by a connection which holds
		waitFor(t, "a connection", func(s status) bool { return s.Server == stateConnected })
		time.Sleep(3 * time.Second)
		closeCurrent()
		waitFor(t, "the close", func(s status) bool { return s.Server != stateConnected })
	}
	s := waitFor(t, "a new connection", func(s status) bool { return s.Server == stateConnected })
	if s.ServerError != "" {
		t.Errorf("unexpected status %+v", s)
	}
}

func TestYieldingNeedsTwoQuickClosesFromAnOlderRelay(t *testing.T) {
	now := time.Now()
	young, old := yielding{first: now}, yielding{first: now.Add(-time.Hour)}

	if old.closed(now, time.Hour) || old.closed(now.Add(time.Second), time.Second) {
		t.Error("gave way at the first quick close")
	}
	if !old.closed(now.Add(2*time.Second), time.Second) {
		t.Error("did not give way at the second quick close")
	}
	young.closed(now, time.Second)
	if young.closed(now.Add(time.Second), time.Second) {
		t.Error("a relay which just started gave way")
	}
	apart := yielding{first: now.Add(-time.Hour)}
	apart.closed(now, time.Second)
	if apart.closed(now.Add(time.Minute), time.Second) {
		t.Error("closes a minute apart were taken as one fight")
	}
}
