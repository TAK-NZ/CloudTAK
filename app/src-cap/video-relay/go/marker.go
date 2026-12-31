package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

const (
	markerInterval = time.Second
	markerTimeout  = 5 * time.Second
	// telemetry older than this is not sent again, so that the marker goes stale
	telemetryMaxAge = 3 * time.Second
)

// State of the drone marker.
const (
	markerOff     = "off"     // not asked for
	markerWaiting = "waiting" // no position in the telemetry (yet)
	markerSending = "sending"
	markerFailed  = "failed"
)

// SetToken replaces the token the drone marker is posted with, after the app renewed its session.
func SetToken(token string) {
	mu.Lock()
	r := current
	mu.Unlock()

	if r != nil {
		r.mu.Lock()
		r.token = token
		r.mu.Unlock()
	}
}

// markLoop posts where the drone is to CloudTAK, which draws the marker. It runs here rather than
// in the web app, which the phone suspends with the screen off.
func (r *relay) markLoop(ctx context.Context, url string) {
	defer r.wg.Done()

	client := &http.Client{Timeout: markerTimeout}
	tick := time.NewTicker(markerInterval)
	defer tick.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}

		r.mu.Lock()
		if r.yielded {
			// whoever took the lease over says where its drone is
			r.status.Marker, r.status.MarkerError = markerOff, ""
			r.mu.Unlock()
			return
		}
		drone, at, token := r.scanner.drone, r.scanner.droneAt, r.token
		if drone == nil || time.Since(at) > telemetryMaxAge {
			r.status.Marker, r.status.MarkerError = markerWaiting, ""
			drone = nil
		}
		r.mu.Unlock()
		if drone == nil {
			continue
		}

		err := post(ctx, client, url, token, drone)
		if ctx.Err() != nil {
			return
		}
		r.update(func(s *status) {
			if err != nil {
				s.Marker, s.MarkerError = markerFailed, err.Error()
			} else {
				s.Marker, s.MarkerError = markerSending, ""
			}
		})
	}
}

func post(ctx context.Context, client *http.Client, url, token string, drone *Drone) error {
	body, err := json.Marshal(drone)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)

	res, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("no connection to CloudTAK")
	}
	defer res.Body.Close()
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		return nil
	}

	var reply struct {
		Message string `json:"message"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&reply) == nil && reply.Message != "" {
		return fmt.Errorf("%s", reply.Message)
	}
	return fmt.Errorf("CloudTAK answered %d", res.StatusCode)
}
