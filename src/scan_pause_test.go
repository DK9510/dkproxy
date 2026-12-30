package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// TestScanPauseResumeBasic proves the pause gate holds probes: a paused active scan sends nothing
// while it is paused and finishes normally after resume.
func TestScanPauseResumeBasic(t *testing.T) {
	var hits int32
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		time.Sleep(20 * time.Millisecond) // slow origin: the scan runs long enough to be paused mid-flight
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, "<html><body>ok</body></html>")
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	target := ActiveTarget{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/search?q=test", Headers: []Header{{Name: "X-Test", Value: "scanner"}}}
	const runKey = "pause-run-1"
	gate := eng.registerScanGate(runKey)
	defer eng.unregisterScanGate(runKey)

	type res struct {
		issues []Issue
		sent   int
		err    error
	}
	done := make(chan res, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		is, sent, err := eng.activeChecksGate(ctx, gate, target, nil, 60)
		done <- res{is, sent, err}
	}()

	// let it send a few probes, then pause
	deadline := time.Now().Add(5 * time.Second)
	for atomic.LoadInt32(&hits) < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if atomic.LoadInt32(&hits) < 3 {
		t.Fatalf("scan never sent a probe (hits=%d)", atomic.LoadInt32(&hits))
	}
	if !eng.ScanPause(runKey) {
		t.Fatalf("ScanPause returned false")
	}
	if !eng.ScanPaused(runKey) {
		t.Fatalf("ScanPaused should be true after pause")
	}
	if eng.ScanPause(runKey) {
		t.Fatalf("a second ScanPause should report false (already paused)")
	}
	// give an in-flight probe time to land, then snapshot: the count must not move while paused
	time.Sleep(120 * time.Millisecond)
	frozen := atomic.LoadInt32(&hits)
	time.Sleep(400 * time.Millisecond)
	if now := atomic.LoadInt32(&hits); now != frozen {
		t.Fatalf("paused scan kept sending probes: %d -> %d", frozen, now)
	}
	select {
	case r := <-done:
		t.Fatalf("scan returned while paused (sent=%d err=%v)", r.sent, r.err)
	default:
	}
	if !eng.ScanResume(runKey) {
		t.Fatalf("ScanResume returned false")
	}
	if eng.ScanResume(runKey) {
		t.Fatalf("a second ScanResume should report false")
	}
	select {
	case r := <-done:
		if r.err != nil {
			t.Fatalf("scan error: %v", r.err)
		}
		if r.sent <= int(frozen) {
			t.Fatalf("scan did not send more probes after resume (sent=%d, at pause=%d)", r.sent, frozen)
		}
	case <-time.After(20 * time.Second):
		t.Fatalf("scan did not finish after resume")
	}
	if atomic.LoadInt32(&hits) <= frozen {
		t.Fatalf("origin saw no requests after resume")
	}
}

// TestScanPauseStillCancelable proves a paused run still honors cancellation promptly: the gate
// wait is ctx-aware, so Cancel does not have to wait for a resume.
func TestScanPauseStillCancelable(t *testing.T) {
	var hits int32
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, "<html><body>ok</body></html>")
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	target := ActiveTarget{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/search?q=test"}
	const runKey = "pause-run-2"
	gate := eng.registerScanGate(runKey)
	defer eng.unregisterScanGate(runKey)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, _, err := eng.activeChecksGate(ctx, gate, target, nil, 60)
		done <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for atomic.LoadInt32(&hits) < 2 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if !eng.ScanPause(runKey) {
		t.Fatalf("ScanPause returned false")
	}
	time.Sleep(120 * time.Millisecond)
	start := time.Now()
	cancel()
	select {
	case <-done:
		if d := time.Since(start); d > 2*time.Second {
			t.Fatalf("cancel while paused took %v", d)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("a paused scan did not return after cancel")
	}
}

// TestScanPauseUnknownRun keeps the bindings honest: an unknown runKey reports false, not a lie.
func TestScanPauseUnknownRun(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	if eng.ScanPause("nope") {
		t.Errorf("ScanPause on an unknown run should be false")
	}
	if eng.ScanResume("nope") {
		t.Errorf("ScanResume on an unknown run should be false")
	}
	if eng.ScanPaused("nope") {
		t.Errorf("ScanPaused on an unknown run should be false")
	}
	if eng.ScanPause("") {
		t.Errorf("ScanPause with an empty runKey should be false")
	}
}
