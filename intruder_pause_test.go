package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func intruderPauseServer(t *testing.T) (*httptest.Server, func() []string) {
	t.Helper()
	var mu sync.Mutex
	reqs := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		x := r.URL.Query().Get("x")
		mu.Lock()
		reqs = append(reqs, x)
		mu.Unlock()
		if strings.HasPrefix(x, "slow") {
			time.Sleep(180 * time.Millisecond)
		}
		if strings.HasPrefix(x, "err") {
			w.WriteHeader(500)
			fmt.Fprint(w, "server error")
			return
		}
		if x == "hit" {
			fmt.Fprint(w, "prefix PAUSE_HERE suffix")
			return
		}
		fmt.Fprint(w, "ok "+x)
	}))
	return srv, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string{}, reqs...)
	}
}

// pausePayloadRequests drops the baseline request's log entry (its payload position is still the
// template's "~x~") so a test can assert on the payload requests alone — R79 P49.
func pausePayloadRequests(all []string) []string {
	if len(all) > 0 && all[0] == "~x~" {
		return all[1:]
	}
	return all
}

func pauseAttack(srvURL string, vals []string, opts IntruderOptions) IntruderAttack {
	u, _ := url.Parse(srvURL)
	opts.AttackType = "sniper"
	opts.PayloadSets = []PayloadSet{{Type: "list", Values: vals}}
	return IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: u.Hostname(), Port: originPort(srvURL), Method: "GET", Path: "/search?x=~x~"},
		Options: opts,
	}
}

func waitIntruderStatus(t *testing.T, eng *ProxyEngine, key string, pred func(IntruderRunStatus) bool, timeout time.Duration) IntruderRunStatus {
	t.Helper()
	deadline := time.Now().Add(timeout)
	var last IntruderRunStatus
	for time.Now().Before(deadline) {
		last = eng.IntruderRunStatus(key)
		if pred(last) {
			return last
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for Intruder status on %s; last=%+v", key, last)
	return last
}

func TestIntruderAutoPauseOnMatchResume(t *testing.T) {
	srv, requests := intruderPauseServer(t)
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	attack := pauseAttack(srv.URL, []string{"a", "hit", "b", "c", "d"}, IntruderOptions{Concurrency: 1, GrepMatch: []string{"PAUSE_HERE"}, AutoPauseOnMatch: true, MaxRequests: 100})
	done := make(chan IntruderResponse, 1)
	go func() { done <- eng.RunIntruderWithKey(attack, "run-match") }()
	st := waitIntruderStatus(t, eng, "run-match", func(s IntruderRunStatus) bool { return s.Paused }, 4*time.Second)
	if !st.Running || !st.Paused || !st.AutoPaused || st.PausedIndex != 2 || len(st.PausedPayloads) != 1 || st.PausedPayloads[0] != "hit" { // R79 P49: index 0 is the baseline
		t.Fatalf("paused status wrong: %+v", st)
	}
	if !strings.Contains(st.Reason, "grep match") || !strings.Contains(st.Reason, "PAUSE_HERE") {
		t.Fatalf("pause reason = %q", st.Reason)
	}
	// The trigger request (#2) must have been recorded; no new requests may start while paused.
	deadline := time.Now().Add(2 * time.Second)
	for len(requests()) < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(250 * time.Millisecond)
	if got := pausePayloadRequests(requests()); len(got) != 2 || got[0] != "a" || got[1] != "hit" {
		t.Fatalf("requests while paused wrong: %v", got)
	}
	if !eng.ResumeIntruder("run-match") {
		t.Fatal("ResumeIntruder returned false")
	}
	var resp IntruderResponse
	select {
	case resp = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("attack did not finish after resume")
	}
	if resp.Error != "" || resp.Stopped || !resp.Paused || resp.Completed != 6 || len(resp.Results) != 6 || resp.TotalRequests != 6 {
		t.Fatalf("resumed response wrong: %+v (results=%d)", resp, len(resp.Results))
	}
	got := pausePayloadRequests(requests())
	if len(got) != 5 {
		t.Fatalf("expected all 5 payload requests after resume, got %v", got)
	}
	matched := false
	for _, r := range resp.Results {
		if r.Index == 2 && len(r.GrepMatch) == 1 && r.GrepMatch[0] == "PAUSE_HERE" {
			matched = true
		}
	}
	if !matched {
		t.Fatalf("trigger result missing grep match: %+v", resp.Results)
	}
	if st := eng.IntruderRunStatus("run-match"); st.Running || st.Paused {
		t.Fatalf("finished run should not be in registry: %+v", st)
	}
}

func TestIntruderAutoPauseOnErrorStop(t *testing.T) {
	srv, requests := intruderPauseServer(t)
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	attack := pauseAttack(srv.URL, []string{"ok1", "err1", "ok2", "ok3", "ok4"}, IntruderOptions{Concurrency: 1, AutoPauseOnError: true, MaxRequests: 100})
	done := make(chan IntruderResponse, 1)
	go func() { done <- eng.RunIntruderWithKey(attack, "run-err") }()
	st := waitIntruderStatus(t, eng, "run-err", func(s IntruderRunStatus) bool { return s.Paused }, 4*time.Second)
	if !st.AutoPaused || st.PausedIndex != 2 || !strings.Contains(st.Reason, "HTTP 500") { // R79 P49: index 0 is the baseline
		t.Fatalf("auto-pause on error status wrong: %+v", st)
	}
	time.Sleep(150 * time.Millisecond)
	if got := pausePayloadRequests(requests()); len(got) != 2 {
		t.Fatalf("expected 2 payload requests before pause, got %v", got)
	}
	if !eng.StopIntruder("run-err") {
		t.Fatal("StopIntruder returned false")
	}
	var resp IntruderResponse
	select {
	case resp = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("stopped attack did not finish")
	}
	if !resp.Stopped || !resp.Paused || resp.Completed != 3 || len(resp.Results) != 3 || resp.TotalRequests != 6 {
		t.Fatalf("stopped response wrong: %+v results=%d", resp, len(resp.Results))
	}
	if resp.Results[0].Index != 0 || !resp.Results[0].Baseline || resp.Results[1].Status != 200 || resp.Results[2].Status != 500 {
		t.Fatalf("completed results wrong: %+v", resp.Results)
	}
	for _, r := range resp.Results {
		if r.Stopped {
			t.Fatalf("stopped placeholder leaked into Results: %+v", r)
		}
	}
	time.Sleep(200 * time.Millisecond)
	if got := pausePayloadRequests(requests()); len(got) != 2 {
		t.Fatalf("stopped run should not send further requests: %v", got)
	}
	if eng.StopIntruder("run-err") || eng.ResumeIntruder("run-err") || eng.PauseIntruder("run-err") {
		t.Fatal("operations on a finished run key should return false")
	}
}

func TestIntruderManualPauseResume(t *testing.T) {
	srv, requests := intruderPauseServer(t)
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	attack := pauseAttack(srv.URL, []string{"slow1", "slow2", "slow3", "slow4"}, IntruderOptions{Concurrency: 1, MaxRequests: 100})
	done := make(chan IntruderResponse, 1)
	go func() { done <- eng.RunIntruderWithKey(attack, "run-manual") }()
	deadline := time.Now().Add(2 * time.Second)
	for len(requests()) < 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !eng.PauseIntruder("run-manual") {
		t.Fatal("PauseIntruder returned false")
	}
	st := waitIntruderStatus(t, eng, "run-manual", func(s IntruderRunStatus) bool { return s.Paused }, 3*time.Second)
	if st.AutoPaused || st.Reason != "Paused by user" {
		t.Fatalf("manual pause status wrong: %+v", st)
	}
	time.Sleep(350 * time.Millisecond)
	pausedCount := len(requests())
	if pausedCount < 1 || pausedCount > 2 {
		t.Fatalf("manual pause request count unexpected: %d (%v)", pausedCount, requests())
	}
	time.Sleep(250 * time.Millisecond)
	if after := len(requests()); after != pausedCount {
		t.Fatalf("new requests started while manually paused: %d -> %d", pausedCount, after)
	}
	if !eng.ResumeIntruder("run-manual") {
		t.Fatal("ResumeIntruder returned false")
	}
	var resp IntruderResponse
	select {
	case resp = <-done:
	case <-time.After(6 * time.Second):
		t.Fatal("manually paused attack did not finish after resume")
	}
	if resp.Stopped || !resp.Paused || resp.Completed != 5 || len(resp.Results) != 5 {
		t.Fatalf("manual pause/resume response wrong: %+v", resp)
	}
	if got := pausePayloadRequests(requests()); len(got) != 4 {
		t.Fatalf("expected 4 payload requests total, got %v", got)
	}
}

func TestIntruderAutoPauseDisabledDoesNotPause(t *testing.T) {
	srv, _ := intruderPauseServer(t)
	defer srv.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	attack := pauseAttack(srv.URL, []string{"hit", "b"}, IntruderOptions{Concurrency: 1, GrepMatch: []string{"PAUSE_HERE"}, MaxRequests: 100})
	resp := eng.RunIntruderWithKey(attack, "run-off")
	if resp.Error != "" || resp.Stopped || resp.Paused || resp.Completed != 3 || len(resp.Results) != 3 {
		t.Fatalf("auto-pause off should finish without pausing: %+v", resp)
	}
	if len(payloadResults(resp)[0].GrepMatch) != 1 {
		t.Fatalf("grep match should still be recorded: %+v", payloadResults(resp)[0])
	}
}
