package main

// R78 B1 (P1-10) tests: streaming / SSE responses.

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestIsEventStream(t *testing.T) {
	cases := map[string]bool{
		"text/event-stream":                true,
		"text/event-stream; charset=utf-8": true,
		"TEXT/EVENT-STREAM":                true,
		" text/event-stream ":              true,
		"text/plain":                       false,
		"application/json":                 false,
		"":                                 false,
		"text/event-streaming":             false,
	}
	for ct, want := range cases {
		if got := isEventStream(ct); got != want {
			t.Errorf("isEventStream(%q) = %v, want %v", ct, got, want)
		}
	}
}

func TestShouldStreamDecision(t *testing.T) {
	base := defaultSettings()
	if !shouldStream(base, "example.com", "/events", "text/event-stream") {
		t.Error("default: text/event-stream must stream")
	}
	if shouldStream(base, "example.com", "/api", "application/json") {
		t.Error("default: application/json must not stream")
	}

	// A deny rule wins over the content type.
	deny := base
	deny.StreamingRules = []StreamingRule{{Enabled: true, HostPattern: "example.com", Mode: streamModeDeny}}
	if shouldStream(deny, "example.com", "/events", "text/event-stream") {
		t.Error("deny rule must suppress streaming")
	}
	if !shouldStream(deny, "other.com", "/events", "text/event-stream") {
		t.Error("deny rule must not affect another host")
	}

	// A force rule streams a body that is not SSE.
	force := base
	force.StreamingRules = []StreamingRule{{Enabled: true, HostPattern: "api.*", PathPattern: "/stream/*", Mode: streamModeForce}}
	if !shouldStream(force, "api.internal", "/stream/feed", "text/plain") {
		t.Error("force rule must stream a non-SSE response")
	}
	if shouldStream(force, "api.internal", "/other", "text/plain") {
		t.Error("force rule must not apply to a non-matching path")
	}

	// An enabled rule with an empty mode falls back to the content type.
	auto := base
	auto.StreamingRules = []StreamingRule{{Enabled: true, HostPattern: "example.com", Mode: ""}}
	if !shouldStream(auto, "example.com", "/events", "text/event-stream") {
		t.Error("auto rule must still stream an SSE response")
	}
	if shouldStream(auto, "example.com", "/api", "application/json") {
		t.Error("auto rule must not stream a JSON response")
	}

	// A disabled rule is ignored entirely.
	off := base
	off.StreamingRules = []StreamingRule{{Enabled: false, HostPattern: "example.com", Mode: streamModeDeny}}
	if !shouldStream(off, "example.com", "/events", "text/event-stream") {
		t.Error("disabled rule must be ignored")
	}
}

func TestStreamingTimeoutDefault(t *testing.T) {
	s := normalizeSettings(Settings{})
	if s.StreamingTimeoutMs != defaultStreamingTimeoutMs {
		t.Fatalf("normalizeSettings must default StreamingTimeoutMs to %d, got %d", defaultStreamingTimeoutMs, s.StreamingTimeoutMs)
	}
	s2 := normalizeSettings(Settings{StreamingTimeoutMs: 5000})
	if s2.StreamingTimeoutMs != 5000 {
		t.Fatalf("explicit StreamingTimeoutMs must be kept, got %d", s2.StreamingTimeoutMs)
	}
}

// sseServer serves n events, sleeping between them, so a buffered client would see nothing until
// the end and a streaming client sees events as they are written.
func sseServer(t *testing.T, n int, gap time.Duration) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		fl, _ := w.(http.Flusher)
		for i := 1; i <= n; i++ {
			fmt.Fprintf(w, "data: event-%d\n\n", i)
			if fl != nil {
				fl.Flush()
			}
			if i < n {
				time.Sleep(gap)
			}
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestSSEResponseIsRelayedIncrementally(t *testing.T) {
	srv := sseServer(t, 3, 200*time.Millisecond)
	eng, store, _ := testEngine(t, normalizeSettings(defaultSettings()))
	c := proxyClient(t, eng.Addr(), nil)

	req, _ := http.NewRequest("GET", srv.URL+"/events", nil)
	start := time.Now()
	resp, err := c.Do(req)
	if err != nil {
		t.Fatalf("proxy request failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/event-stream") {
		t.Fatalf("Content-Type = %q, want text/event-stream", ct)
	}

	// First read must return while the server is still writing the later events.
	buf := make([]byte, 512)
	n, rerr := resp.Body.Read(buf)
	firstAt := time.Since(start)
	if n == 0 {
		t.Fatalf("first read returned no data (err=%v)", rerr)
	}
	first := string(buf[:n])
	rest, _ := io.ReadAll(resp.Body)
	total := time.Since(start)
	body := first + string(rest)

	if !strings.Contains(body, "event-1") || !strings.Contains(body, "event-3") {
		t.Fatalf("stream body incomplete: %q", body)
	}
	// With ~400 ms of server-side gaps, a buffered proxy returns everything at the end. Require
	// the first bytes to arrive with a clear margin before completion.
	if total-firstAt < 120*time.Millisecond {
		t.Errorf("first chunk arrived at %v of %v — the response looks buffered, not streamed", firstAt, total)
	}

	// The live registry recorded the stream and marked it done.
	streams := eng.ListStreams()
	if len(streams) != 1 {
		t.Fatalf("ListStreams() = %d entries, want 1", len(streams))
	}
	st := streams[0]
	if !st.Done || st.Err != "" {
		t.Errorf("stream state after completion: done=%v err=%q", st.Done, st.Err)
	}
	if st.Bytes == 0 || len(st.Chunks) == 0 {
		t.Errorf("stream state recorded no chunks: %d chunks, %d bytes", len(st.Chunks), st.Bytes)
	}

	// Chunk paging: fromSeq returns only newer chunks.
	got, err := eng.GetStream(st.ID, 1)
	if err != nil {
		t.Fatalf("GetStream: %v", err)
	}
	for _, ch := range got.Chunks {
		if ch.Seq <= 1 {
			t.Errorf("GetStream(fromSeq=1) returned chunk seq %d", ch.Seq)
		}
	}

	// The completed flow is stored with the FULL body, so history is not empty.
	flows, totalFlows, _ := store.ListFlows(10, 0, "")
	if totalFlows < 1 {
		t.Fatal("no flow persisted for the streamed response")
	}
	f := flows[0]
	if !f.Streaming || f.StreamID == 0 {
		t.Errorf("flow not marked streaming: streaming=%v streamId=%d", f.Streaming, f.StreamID)
	}
	if !f.HasResponse || f.Status != 200 {
		t.Errorf("flow response missing: hasResponse=%v status=%d", f.HasResponse, f.Status)
	}
	if b := string(f.Response.Bytes()); !strings.Contains(b, "event-1") || !strings.Contains(b, "event-3") {
		t.Errorf("stored flow body is incomplete: %q", b)
	}
}

func TestNonSSEResponseStillBuffers(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer srv.Close()
	eng, store, _ := testEngine(t, normalizeSettings(defaultSettings()))
	c := proxyClient(t, eng.Addr(), nil)

	resp, err := c.Do(mustReq(t, srv.URL+"/json"))
	if err != nil {
		t.Fatalf("proxy request failed: %v", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if string(b) != `{"ok":true}` {
		t.Fatalf("body = %q", b)
	}
	if n := len(eng.ListStreams()); n != 0 {
		t.Errorf("a JSON response must not create a stream, got %d", n)
	}
	flows, _, _ := store.ListFlows(10, 0, "")
	if len(flows) == 0 || flows[0].Streaming {
		t.Errorf("JSON flow must not be marked streaming: %+v", flows[0].Streaming)
	}
}

func TestForceRuleStreamsNonSSE(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		fl, _ := w.(http.Flusher)
		fmt.Fprint(w, "part-one ")
		if fl != nil {
			fl.Flush()
		}
		time.Sleep(200 * time.Millisecond)
		fmt.Fprint(w, "part-two")
	}))
	defer srv.Close()

	s := normalizeSettings(defaultSettings())
	s.StreamingRules = []StreamingRule{{Enabled: true, HostPattern: "127.0.0.1", PathPattern: "/forced", Mode: streamModeForce}}
	eng, store, _ := testEngine(t, s)
	c := proxyClient(t, eng.Addr(), nil)

	start := time.Now()
	resp, err := c.Do(mustReq(t, srv.URL+"/forced"))
	if err != nil {
		t.Fatalf("proxy request failed: %v", err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 64)
	n, _ := resp.Body.Read(buf)
	firstAt := time.Since(start)
	rest, _ := io.ReadAll(resp.Body)
	if n == 0 {
		t.Fatal("forced stream returned no first chunk")
	}
	body := string(buf[:n]) + string(rest)
	if !strings.Contains(body, "part-one") || !strings.Contains(body, "part-two") {
		t.Fatalf("forced stream body incomplete: %q", body)
	}
	if time.Since(start)-firstAt < 100*time.Millisecond {
		t.Errorf("forced stream appears buffered (first=%v total=%v)", firstAt, time.Since(start))
	}
	if len(eng.ListStreams()) != 1 {
		t.Errorf("force rule did not create a stream")
	}
	flows, _, _ := store.ListFlows(10, 0, "")
	if len(flows) == 0 || !flows[0].Streaming {
		t.Errorf("forced flow not marked streaming")
	}
}

func TestDenyRuleKeepsBuffering(t *testing.T) {
	srv := sseServer(t, 2, 100*time.Millisecond)
	s := normalizeSettings(defaultSettings())
	s.StreamingRules = []StreamingRule{{Enabled: true, HostPattern: "127.0.0.1", Mode: streamModeDeny}}
	eng, store, _ := testEngine(t, s)
	c := proxyClient(t, eng.Addr(), nil)

	resp, err := c.Do(mustReq(t, srv.URL+"/events"))
	if err != nil {
		t.Fatalf("proxy request failed: %v", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if !strings.Contains(string(b), "event-1") {
		t.Fatalf("body incomplete: %q", b)
	}
	if n := len(eng.ListStreams()); n != 0 {
		t.Errorf("deny rule must not create a stream, got %d", n)
	}
	flows, _, _ := store.ListFlows(10, 0, "")
	if len(flows) == 0 || flows[0].Streaming {
		t.Errorf("denied flow must not be marked streaming")
	}
}

func mustReq(t *testing.T, url string) *http.Request {
	t.Helper()
	r, err := http.NewRequest("GET", url, nil)
	if err != nil {
		t.Fatal(err)
	}
	return r
}
