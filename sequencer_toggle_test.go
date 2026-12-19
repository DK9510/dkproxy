package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// TestSequencerEnabledTests covers R64: per-test toggles via SequencerOptions.EnabledTests —
// only the listed test keys run and the verdict counts only those; the "bits" info row travels
// with "entropy"; empty/nil runs the full battery; TestsRun/TestsTotal are reported.
func TestSequencerEnabledTests(t *testing.T) {
	tokens := make([]string, 80)
	for i := range tokens {
		tokens[i] = fmt.Sprintf("%016x", uint64(i)*7919+0x9e3779b97f4a7c15)
	}

	full := analyzeSequencer(SequencerRequest{Tokens: tokens, Options: SequencerOptions{}})
	if full.Error != "" {
		t.Fatalf("full analysis error: %s", full.Error)
	}
	if len(full.Tests) < 10 {
		t.Fatalf("full battery should run >=10 tests, got %d", len(full.Tests))
	}
	if full.TestsRun != len(full.Tests) || full.TestsTotal != len(full.Tests) {
		t.Fatalf("full run TestsRun/TestsTotal wrong: run=%d total=%d len=%d", full.TestsRun, full.TestsTotal, len(full.Tests))
	}

	// Only monobit + poker: exactly those two tests, counts reflect only them.
	only := analyzeSequencer(SequencerRequest{Tokens: tokens, Options: SequencerOptions{EnabledTests: []string{"monobit", "poker"}}})
	if only.Error != "" {
		t.Fatalf("filtered analysis error: %s", only.Error)
	}
	if len(only.Tests) != 2 {
		t.Fatalf("expected exactly 2 tests (monobit, poker), got %d: %+v", len(only.Tests), only.Tests)
	}
	keys := []string{}
	for _, tc := range only.Tests {
		keys = append(keys, tc.Key)
	}
	sort.Strings(keys)
	if strings.Join(keys, ",") != "monobit,poker" {
		t.Fatalf("filtered keys wrong: %v", keys)
	}
	if only.TestsRun != 2 || only.TestsTotal != len(full.Tests) {
		t.Fatalf("filtered TestsRun/TestsTotal wrong: run=%d total=%d", only.TestsRun, only.TestsTotal)
	}
	if only.Passed+only.Failed+only.Weak+only.Info != 2 {
		t.Fatalf("verdict counts should only include the 2 enabled tests: pass=%d fail=%d weak=%d info=%d", only.Passed, only.Failed, only.Weak, only.Info)
	}

	// "entropy" selection runs only the entropy test (the "bits" info row, if present, travels
	// with it — it is only emitted when the sample has no usable bits).
	ent := analyzeSequencer(SequencerRequest{Tokens: tokens, Options: SequencerOptions{EnabledTests: []string{"entropy"}}})
	if ent.TestsRun != len(ent.Tests) || len(ent.Tests) < 1 || len(ent.Tests) > 2 {
		t.Fatalf("entropy selection should run entropy (+optional bits), got %d tests: %+v", len(ent.Tests), ent.Tests)
	}
	hasEntropy := false
	for _, tc := range ent.Tests {
		if tc.Key == "entropy" {
			hasEntropy = true
		}
		if tc.Key != "entropy" && tc.Key != "bits" {
			t.Fatalf("unexpected test %q in entropy selection", tc.Key)
		}
	}
	if !hasEntropy {
		t.Fatalf("entropy selection should include the entropy row: %+v", ent.Tests)
	}
}

// TestSequencerCaptureThreads covers R64: live capture Threads (parallel workers, tokens stay in
// request order) and ThrottleMs (extra per-request pause).
func TestSequencerCaptureThreads(t *testing.T) {
	var n atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		v := n.Add(1)
		time.Sleep(20 * time.Millisecond)
		fmt.Fprintf(w, `{"token":"tok-%d"}`, v)
	}))
	defer srv.Close()

	// Threads: 4 workers, 8 requests, no throttle → all 8 tokens in index order, fast.
	start := time.Now()
	res := captureSequencerTokens(SequencerCaptureRequest{URL: srv.URL + "/token", Method: "GET", TokenRegex: `"token":"([^"]+)"`, Count: 8, Threads: 4})
	elapsed := time.Since(start)
	if res.Error != "" {
		t.Fatalf("threaded capture error: %s", res.Error)
	}
	if len(res.Tokens) != 8 || res.Requests != 8 || res.Failures != 0 {
		t.Fatalf("threaded capture counts wrong: tokens=%d requests=%d failures=%d", len(res.Tokens), res.Requests, res.Failures)
	}
	seen := map[string]bool{}
	for _, tk := range res.Tokens {
		if !strings.HasPrefix(tk, "tok-") {
			t.Fatalf("unexpected token %q", tk)
		}
		seen[tk] = true
	}
	if len(seen) != 8 {
		t.Fatalf("expected 8 distinct tokens, got %d: %v", len(seen), res.Tokens)
	}
	if elapsed > 500*time.Millisecond {
		t.Fatalf("4 threads × 8 requests with 20 ms handler took %v (expected parallel, much faster than sequential)", elapsed)
	}

	// Throttle: sequential 3 requests with 40 ms throttle → at least 2 pauses (80 ms).
	start = time.Now()
	res2 := captureSequencerTokens(SequencerCaptureRequest{URL: srv.URL + "/token", Method: "GET", TokenRegex: `"token":"([^"]+)"`, Count: 3, Threads: 1, ThrottleMs: 40})
	elapsed2 := time.Since(start)
	if res2.Error != "" || len(res2.Tokens) != 3 {
		t.Fatalf("throttled capture failed: err=%q tokens=%d", res2.Error, len(res2.Tokens))
	}
	if elapsed2 < 75*time.Millisecond {
		t.Fatalf("ThrottleMs not applied: 3 sequential requests with 40 ms throttle took only %v", elapsed2)
	}
	if res2.Requests != 3 || res2.Failures != 0 {
		t.Fatalf("throttled capture counts wrong: requests=%d failures=%d", res2.Requests, res2.Failures)
	}
}
