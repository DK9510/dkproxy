package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// R79 P12 — the Intruder results table columns Burp shows: Time of day, Response received,
// Response completed, Error, Timeout, Length, Comment.
//
// A slow origin writes the status line + headers immediately and sleeps before the body, so
// "Response received" (send → headers) and "Response completed" (send → whole body) are measurably
// different numbers instead of the same total duration.

func slowOrigin(t *testing.T, bodyDelay time.Duration) (*httptest.Server, int) {
	t.Helper()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Set("Content-Length", "11")
		w.WriteHeader(200)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		time.Sleep(bodyDelay)
		fmt.Fprint(w, "slow-origin")
	}))
	t.Cleanup(origin.Close)
	return origin, originPort(origin.URL)
}

func TestIntruderResultTimingsSplitReceivedAndCompleted(t *testing.T) {
	_, port := slowOrigin(t, 250*time.Millisecond)
	eng, _, _ := testEngine(t, defaultSettings())
	before := time.Now().UnixMilli()
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", Path: "/t/~p~"},
		Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"1"}}}, Concurrency: 1, MaxRequests: 5},
	})
	if resp.Error != "" || len(resp.Results) != 2 { // R79 P49: baseline + 1 payload
		t.Fatalf("attack failed: %+v", resp)
	}
	r := payloadResults(resp)[0]
	if r.Status != 200 || r.BodyLen != 11 {
		t.Fatalf("result row wrong: %+v", r)
	}
	if r.StartedAt < before-1000 || r.StartedAt > time.Now().UnixMilli()+1000 {
		t.Fatalf("Time of day (startedAt) is not the wall-clock start: %d (now %d)", r.StartedAt, time.Now().UnixMilli())
	}
	// The headers are flushed before the sleep, so "Response received" lands far below the 250 ms
	// body delay while "Response completed" carries it. A loopback header read can be 0 ms.
	if r.ResponseReceivedMs > 200 {
		t.Fatalf("Response received should not include the delayed body: %d ms (completed %d ms)", r.ResponseReceivedMs, r.ResponseCompletedMs)
	}
	if r.ResponseCompletedMs < 250 {
		t.Fatalf("Response completed should include the delayed body (>=250 ms), got %d (received %d)", r.ResponseCompletedMs, r.ResponseReceivedMs)
	}
	if r.ResponseCompletedMs <= r.ResponseReceivedMs {
		t.Fatalf("Response completed (%d) must be later than Response received (%d) for a slow body", r.ResponseCompletedMs, r.ResponseReceivedMs)
	}
	if r.TimedOut {
		t.Fatalf("a successful request must not be flagged as a timeout: %+v", r)
	}
	if r.Comment != "" {
		t.Fatalf("new results carry no comment: %+v", r)
	}
}

// TestIntruderResultTimingsFastOrigin — a fast origin reports both timings small and ordered.
func TestIntruderResultTimingsFastOrigin(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "ok") }))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/fast?p=~x~"},
		Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a", "b"}}}, Concurrency: 1, MaxRequests: 5},
	})
	if resp.Error != "" || len(resp.Results) != 3 { // R79 P49: baseline + 2 payloads
		t.Fatalf("attack failed: %+v", resp)
	}
	for _, r := range resp.Results {
		// A loopback send can complete inside the same millisecond, so 0 ms is a valid reading — what
		// must hold is that both are non-negative and Completed never comes in before Received.
		if r.ResponseReceivedMs < 0 || r.ResponseCompletedMs < r.ResponseReceivedMs {
			t.Fatalf("timings out of order: %+v", r)
		}
		if r.ResponseCompletedMs > 5000 {
			t.Fatalf("fast origin should not take %d ms", r.ResponseCompletedMs)
		}
		if r.TimedOut || r.Error != "" {
			t.Fatalf("fast origin row should be clean: %+v", r)
		}
	}
}

// TestIsTimeoutError — Burp's Timeout column is derived from the upstream error, so every shape of
// timeout error must be recognised and ordinary failures must not be.
func TestIsTimeoutError(t *testing.T) {
	timeouts := []error{
		errors.New("Get \"http://x/\": context deadline exceeded (Client.Timeout exceeded while awaiting headers)"),
		errors.New("i/o timeout"),
		fmt.Errorf("wrap: %w", tlsHandshakeTimeoutForTest()),
		errors.New("dial tcp 10.0.0.1:443: connect: operation timed out"),
	}
	for _, err := range timeouts {
		if !isTimeoutError(err) {
			t.Fatalf("should be a timeout: %v", err)
		}
	}
	notTimeouts := []error{
		nil,
		errors.New("connection refused"),
		errors.New("dial tcp: lookup nope.invalid: no such host"),
		errors.New("EOF"),
	}
	for _, err := range notTimeouts {
		if isTimeoutError(err) {
			t.Fatalf("should not be a timeout: %v", err)
		}
	}
}

// TestIntruderResultCommentPersists — Burp's Comment column is per result row and saved with the
// run, so it survives reopening the results.
func TestIntruderResultCommentPersists(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	run := IntruderRun{AttackType: "sniper", Target: "GET example.test/~a~", Status: "finished", TotalRequests: 2, Completed: 2,
		Results: []IntruderResult{{Index: 0, Payloads: []string{"one"}, Status: 200}, {Index: 1, Payloads: []string{"two"}, Status: 302}}}
	if err := store.SaveIntruderRun(&run); err != nil {
		t.Fatal(err)
	}
	if run.ID == 0 {
		t.Fatal("run id not assigned")
	}
	if err := store.SetIntruderResultComment(run.ID, 1, "  interesting — 302 to /admin  "); err != nil {
		t.Fatalf("set comment: %v", err)
	}
	got, err := store.GetIntruderRun(run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Results[1].Comment != "interesting — 302 to /admin" {
		t.Fatalf("comment not stored (trimmed): %q", got.Results[1].Comment)
	}
	if got.Results[0].Comment != "" {
		t.Fatalf("other row should stay untouched: %q", got.Results[0].Comment)
	}
	if got.Results[1].Payloads[0] != "two" || got.Results[1].Status != 302 {
		t.Fatalf("results were damaged by the comment write: %+v", got.Results[1])
	}
	// clearing works and a missing row is an error rather than a silent no-op
	if err := store.SetIntruderResultComment(run.ID, 1, ""); err != nil || strings.TrimSpace(mustRun(t, store, run.ID).Results[1].Comment) != "" {
		t.Fatalf("clearing the comment failed: %v", err)
	}
	if err := store.SetIntruderResultComment(run.ID, 99, "nope"); err == nil {
		t.Fatal("an unknown row index should error")
	}
	if err := store.SetIntruderResultComment(99999, 0, "nope"); err == nil {
		t.Fatal("an unknown run id should error")
	}
}

func mustRun(t *testing.T, store *Store, id int64) IntruderRun {
	t.Helper()
	r, err := store.GetIntruderRun(id)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// tlsHandshakeTimeoutForTest is a net.Error whose Timeout() is true — the shape Go's transport
// returns for a handshake that ran out of time.
func tlsHandshakeTimeoutForTest() error { return timeoutErr{} }

type timeoutErr struct{}

func (timeoutErr) Error() string   { return "net/http: TLS handshake timeout" }
func (timeoutErr) Timeout() bool   { return true }
func (timeoutErr) Temporary() bool { return true }
