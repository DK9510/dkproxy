package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// R79 P13 — the resource pool is editable while an attack runs, and payload encoding is Burp's
// "URL-encode these characters" applied to the final payload.

// TestIntruderLivePoolRaisesConcurrencyMidRun starts an 8-request attack at concurrency 1 against a
// 130 ms origin, then raises the pool to 6 while it is in flight. It must finish faster than the
// serial 8 * 130 ms and the origin must see more than one request in flight — proof the new
// concurrency reached the running workers.
func TestIntruderLivePoolRaisesConcurrencyMidRun(t *testing.T) {
	var inflight, peak atomic.Int64
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := inflight.Add(1)
		for {
			old := peak.Load()
			if n <= old || peak.CompareAndSwap(old, n) {
				break
			}
		}
		time.Sleep(130 * time.Millisecond)
		inflight.Add(-1)
		fmt.Fprint(w, "ok")
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	runKey := "live-conc"
	start := time.Now()
	go func() {
		time.Sleep(200 * time.Millisecond) // let the first requests start at concurrency 1
		if !eng.AdjustIntruderPool(runKey, IntruderLivePool{Concurrency: 6, DelayMs: 0, RandomDelayMs: 0, DelayIncrementMs: 0, ThrottleCodes: ""}) {
			t.Errorf("AdjustIntruderPool said no attack is running under %q", runKey)
		}
	}()
	resp := eng.RunIntruderWithKey(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/live/~p~"},
		Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"1", "2", "3", "4", "5", "6", "7", "8"}}}, Concurrency: 1, MaxRequests: 20},
	}, runKey)
	elapsed := time.Since(start)
	if resp.Error != "" || len(resp.Results) != 9 { // R79 P49: baseline + 8 payloads
		t.Fatalf("attack failed: %+v", resp)
	}
	serial := 8 * 130 * time.Millisecond
	if elapsed >= serial-150*time.Millisecond {
		t.Fatalf("raising the pool to 6 mid-run did not speed the attack up: %v (serial would be %v, peak in-flight %d)", elapsed, serial, peak.Load())
	}
	if peak.Load() < 2 {
		t.Fatalf("the origin never saw concurrent requests after the raise: peak in-flight %d", peak.Load())
	}
	// The live entry must be gone once the run is over.
	if eng.AdjustIntruderPool(runKey, IntruderLivePool{Concurrency: 2}) {
		t.Fatal("AdjustIntruderPool still matched a finished run")
	}
}

// TestIntruderLivePoolDelayAppliesLate — a delay that is switched on mid-run slows the requests that
// are still to come (the run reads the delay on every request, not once at the start).
func TestIntruderLivePoolDelayAppliesLate(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(90 * time.Millisecond) // keeps the run alive long enough for the edit to land mid-flight
		fmt.Fprint(w, "ok")
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	runKey := "live-delay"
	var applied atomic.Bool
	start := time.Now()
	go func() {
		time.Sleep(150 * time.Millisecond)
		applied.Store(eng.AdjustIntruderPool(runKey, IntruderLivePool{Concurrency: 1, DelayMs: 120}))
	}()
	resp := eng.RunIntruderWithKey(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/d/~p~"},
		Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"1", "2", "3", "4", "5", "6"}}}, Concurrency: 1, MaxRequests: 20},
	}, runKey)
	elapsed := time.Since(start)
	if resp.Error != "" || len(resp.Results) != 7 { // R79 P49: baseline + 6 payloads
		t.Fatalf("attack failed: %+v", resp)
	}
	if !applied.Load() {
		t.Fatal("the live delay edit was not applied")
	}
	// 6 requests at 90 ms each = ~540 ms with no added delay; the 120 ms live delay must push it past
	// the serial baseline by roughly the remaining requests' worth.
	if elapsed < 700*time.Millisecond {
		t.Fatalf("the mid-run delay of 120 ms per request had no effect: %v (origin alone would be ~540 ms)", elapsed)
	}
}

// TestIntruderLivePoolDefaultsAndThrottle covers the live pool state: defaults applied at seed time
// (increment 1000 ms when unset, concurrency clamped 1..64) and the throttle list matching codes.
func TestIntruderLivePoolDefaultsAndThrottle(t *testing.T) {
	l := newIntruderLivePool(0, -5, 20, 0, "429, 503")
	if got := l.conc.Load(); got != 8 {
		t.Fatalf("default concurrency should be 8, got %d", got)
	}
	if got := l.delayMs.Load(); got != 0 {
		t.Fatalf("negative delay clamps to 0, got %d", got)
	}
	if got := l.incrementMs.Load(); got != 1000 {
		t.Fatalf("default back-off increment should be 1000 ms, got %d", got)
	}
	if !l.throttled(429) || !l.throttled(503) || l.throttled(500) {
		t.Fatalf("throttle list wrong: 429=%v 503=%v 500=%v", l.throttled(429), l.throttled(503), l.throttled(500))
	}
	l.apply(IntruderLivePool{Concurrency: 999, DelayMs: 40, RandomDelayMs: 10, DelayIncrementMs: 250, ThrottleCodes: "504"})
	if l.conc.Load() != 64 || l.delayMs.Load() != 40 || l.randomMs.Load() != 10 || l.incrementMs.Load() != 250 {
		t.Fatalf("apply did not copy the live values: conc=%d delay=%d random=%d incr=%d", l.conc.Load(), l.delayMs.Load(), l.randomMs.Load(), l.incrementMs.Load())
	}
	if l.throttled(429) || !l.throttled(504) {
		t.Fatal("apply did not replace the throttle list")
	}
	// The UI sends the whole pool each time; a field left at 0 means "no delay / no random", while a
	// zero increment keeps the current step and a zero concurrency leaves the worker count alone.
	l.apply(IntruderLivePool{Concurrency: 3, DelayMs: 0, RandomDelayMs: 0, DelayIncrementMs: 0, ThrottleCodes: ""})
	if l.conc.Load() != 3 || l.delayMs.Load() != 0 || l.randomMs.Load() != 0 || l.incrementMs.Load() != 250 {
		t.Fatalf("apply should reset delays and keep the increment: conc=%d delay=%d random=%d incr=%d", l.conc.Load(), l.delayMs.Load(), l.randomMs.Load(), l.incrementMs.Load())
	}
	if l.throttled(504) {
		t.Fatal("an empty throttle list should clear the codes")
	}
}

// TestUrlEncodeCharsUnit — only the listed characters are percent-encoded; everything else, including
// the payload's own structure, is left exactly as written.
func TestUrlEncodeCharsUnit(t *testing.T) {
	cases := []struct{ in, chars, want string }{
		{"a/b c", "/ ", "a%2Fb%20c"},
		{"no-specials", "/", "no-specials"},
		{"x?y&z=1", "?&=", "x%3Fy%26z%3D1"},
		{"", "/", ""},
		{"abc", "", "abc"},
		{"uni/é", "/é", "uni%2F%C3%A9"},
	}
	for _, c := range cases {
		if got := urlEncodeChars(c.in, c.chars); got != c.want {
			t.Fatalf("urlEncodeChars(%q, %q) = %q, want %q", c.in, c.chars, got, c.want)
		}
	}
}

// TestIntruderUrlEncodeOption — the option reaches the plan: a "/" payload becomes %2F in the
// replacement, after the processing rules (prefix is applied first, so the prefix's own "/" is
// encoded too — same order Burp uses).
func TestIntruderUrlEncodeOption(t *testing.T) {
	req := IntruderRequest{Scheme: "http", Host: "example.test", Port: 80, Method: "GET", Path: "/api/~p~"}
	opts := IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a/b", "plain"}}}, MaxRequests: 10, UrlEncode: true, UrlEncodeChars: "/"}
	planned, err := planIntruder(req, opts)
	if err != nil {
		t.Fatal(err)
	}
	// R79 P49: items[0] is the baseline (no replacements), the payloads follow.
	if len(planned.items) != 3 || !planned.items[0].Baseline {
		t.Fatalf("plan items: %d", len(planned.items))
	}
	if got := *planned.items[1].Replacements[0]; got != "a%2Fb" {
		t.Fatalf("first payload should be URL-encoded to a%%2Fb, got %q", got)
	}
	if got := *planned.items[2].Replacements[0]; got != "plain" {
		t.Fatalf("second payload should be untouched, got %q", got)
	}
	// With UrlEncode off nothing changes (regression guard).
	opts.UrlEncode = false
	planned2, err := planIntruder(req, opts)
	if err != nil {
		t.Fatal(err)
	}
	if got := *planned2.items[1].Replacements[0]; got != "a/b" { // items[0] is the baseline
		t.Fatalf("with URL-encoding off the payload must be sent as written, got %q", got)
	}
}
