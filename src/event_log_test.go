package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// R79 P50 — the Event log is dkproxy's lifecycle log, not a traffic log.
//
// It carries: listener start (which port, HTTP + HTTPS CONNECT), the upstream proxy / SOCKS5
// configuration in force, TLS negotiation failures, extension load / unload / failure, backup,
// project and save errors. Per-request lines ("GET /x -> 200", BLOCK, STREAM, intercept held,
// websocket frames, Repeater sends) are removed: they pushed every real event out of the 500-line
// ring within seconds, which is exactly what the user saw (357 events, all requests).

func eventLogText(eng *ProxyEngine) string { return strings.Join(eng.Logs(), "\n") }

// waitEventLog polls the Event log until substr appears (or the deadline passes).
func waitEventLog(t *testing.T, eng *ProxyEngine, substr string) string {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		logs := eventLogText(eng)
		if strings.Contains(logs, substr) {
			return logs
		}
		if time.Now().After(deadline) {
			return logs
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestEventLogLogsListenerStartWithPort(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	logs := eventLogText(eng)
	if !strings.Contains(logs, "proxy listening on http://"+eng.Addr()+" (HTTP proxy + HTTPS CONNECT)") {
		t.Fatalf("listener start line missing the bound port: %s", logs)
	}
	if !strings.Contains(logs, "upstream proxy: none") {
		t.Fatalf("expected the upstream-proxy state at start: %s", logs)
	}
}

func TestEventLogHasNoPerRequestTraffic(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("event-log-probe-ok"))
	}))
	defer origin.Close()

	client := proxyClient(t, eng.Addr(), nil)
	for i := 0; i < 3; i++ {
		resp, err := client.Get(origin.URL + "/event-log-probe")
		if err != nil {
			t.Fatalf("proxied GET %d: %v", i, err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
	}
	// a Repeater send rides the same shared sender and used to log "%s %s -> %d"
	if f, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/event-log-probe-rep"}); err != nil || f.Status != 200 {
		t.Fatalf("repeater send: status=%d err=%v", f.Status, err)
	}

	logs := eventLogText(eng)
	for _, bad := range []string{" -> 200", "GET /event-log-probe", "STREAM ", "BLOCK ", "request handling:", "intercept ", "repeater(single)"} {
		if strings.Contains(logs, bad) {
			t.Fatalf("per-request traffic leaked into the Event log (%q): %s", bad, logs)
		}
	}
	// the lifecycle lines must still be there — the traffic did not push them out
	if !strings.Contains(logs, "proxy listening on http://"+eng.Addr()) {
		t.Fatalf("listener line lost after traffic: %s", logs)
	}
}

func TestEventLogRecordsUpstreamSocksProxy(t *testing.T) {
	s := defaultSettings()
	s.UpstreamProxyRules = []UpstreamProxyRule{
		{ID: 1, Enabled: true, Protocol: "socks5", DestinationHost: "*", ProxyHost: "10.10.1.22", ProxyPort: 1080, Username: "u", Password: "secret-pass"},
		{ID: 2, Enabled: true, Protocol: "", DestinationHost: "*.example.test", ProxyHost: "127.0.0.1", ProxyPort: 3128},
		{ID: 3, Enabled: false, Protocol: "socks5", DestinationHost: "*", ProxyHost: "10.0.0.9", ProxyPort: 1080},
	}
	eng, _, _ := testEngine(t, s)
	logs := eventLogText(eng)
	if !strings.Contains(logs, "upstream SOCKS5 proxy 10.10.1.22:1080 for all hosts, auth configured") {
		t.Fatalf("SOCKS5 upstream rule not logged at start: %s", logs)
	}
	if !strings.Contains(logs, "upstream HTTP proxy 127.0.0.1:3128 for *.example.test") {
		t.Fatalf("HTTP upstream rule not logged at start: %s", logs)
	}
	if strings.Contains(logs, "10.0.0.9") {
		t.Fatalf("a disabled rule must not be logged as in force: %s", logs)
	}
	if strings.Contains(logs, "secret-pass") {
		t.Fatalf("the SOCKS5 password must never reach the Event log: %s", logs)
	}

	// changing the egress (SOCKS5 → none) is a lifecycle event of its own
	off := s
	off.UpstreamProxyRules = nil
	eng.UpdateSettings(off)
	logs = eventLogText(eng)
	if !strings.Contains(logs, "upstream proxy: none") {
		t.Fatalf("turning the upstream proxy off was not logged: %s", logs)
	}
	// an unchanged rule set must not log again
	before := strings.Count(eventLogText(eng), "upstream proxy: none")
	eng.UpdateSettings(off)
	if got := strings.Count(eventLogText(eng), "upstream proxy: none"); got != before {
		t.Fatalf("unchanged settings logged the upstream state again (%d → %d)", before, got)
	}
}

func TestEventLogRecordsTLSHandshakeFailure(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer tlsSrv.Close()
	hostPort := strings.TrimPrefix(tlsSrv.URL, "https://")

	conn, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
	if err != nil {
		t.Fatalf("dial proxy: %v", err)
	}
	if _, err := fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", hostPort, hostPort); err != nil {
		conn.Close()
		t.Fatalf("write CONNECT: %v", err)
	}
	br := bufio.NewReader(conn)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	resp, err := http.ReadResponse(br, &http.Request{Method: "CONNECT"})
	if err != nil {
		conn.Close()
		t.Fatalf("read CONNECT response: %v", err)
	}
	if resp.StatusCode != 200 {
		conn.Close()
		t.Fatalf("CONNECT status = %d", resp.StatusCode)
	}
	// the client now has to speak TLS to dkproxy's MITM listener — send plain junk instead
	_, _ = conn.Write([]byte("this is not a TLS ClientHello\r\n"))
	conn.Close()

	logs := waitEventLog(t, eng, "TLS MITM handshake failed for "+hostPort)
	if !strings.Contains(logs, "TLS MITM handshake failed for "+hostPort) {
		t.Fatalf("TLS negotiation failure not logged for %s: %s", hostPort, logs)
	}
	if strings.Contains(logs, " -> 200") {
		t.Fatalf("per-request traffic leaked into the Event log: %s", logs)
	}
}

// newEventLogTestApp wires an App with a store-backed extension runtime on a live engine, the same
// shape OpenProject builds, so the App-level extension bindings can be driven directly.
func newEventLogTestApp(t *testing.T) (*App, *ProxyEngine, *Store) {
	t.Helper()
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}
	app.ext = NewExtRuntime(store)
	eng.SetExtensions(app.ext)
	t.Cleanup(func() { eng.SetExtensions(nil) })
	return app, eng, store
}

func TestEventLogExtensionLoadUnload(t *testing.T) {
	app, eng, store := newEventLogTestApp(t)

	app.SaveExtension(ExtensionItem{Name: "evt-ext", Kind: "script", Language: "javascript", Enabled: true,
		Body: "api.onRequest(function (request) { return request; });"})
	logs := eventLogText(eng)
	if !strings.Contains(logs, "extension created: evt-ext (script, javascript)") {
		t.Fatalf("extension create not logged: %s", logs)
	}
	if !strings.Contains(logs, "extension loaded: evt-ext (hooks: onRequest)") {
		t.Fatalf("extension load not logged: %s", logs)
	}

	items, err := store.ListExtensions()
	if err != nil || len(items) != 1 {
		t.Fatalf("ListExtensions: %v (%d)", err, len(items))
	}
	id := items[0].ID

	app.SetExtensionEnabled(id, false)
	if logs := eventLogText(eng); !strings.Contains(logs, "extension unloaded: evt-ext") {
		t.Fatalf("extension unload not logged: %s", logs)
	}
	app.SetExtensionEnabled(id, true)
	if logs := eventLogText(eng); strings.Count(logs, "extension loaded: evt-ext") != 2 {
		t.Fatalf("re-enable should log the load again: %s", logs)
	}
	app.ReloadExtensions()
	if logs := eventLogText(eng); !strings.Contains(logs, "extensions reloaded: 1 loaded") {
		t.Fatalf("manual reload not logged: %s", logs)
	}

	// a script that compiles but throws at initialize → a failure line, once
	app.SaveExtension(ExtensionItem{Name: "evt-broken", Kind: "script", Language: "javascript", Enabled: true,
		Body: "throw new Error('boom');"})
	logs = eventLogText(eng)
	if !strings.Contains(logs, "extension failed to load: evt-broken") || !strings.Contains(logs, "boom") {
		t.Fatalf("extension load failure not logged: %s", logs)
	}
	app.ReloadExtensions()
	if n := strings.Count(eventLogText(eng), "extension failed to load: evt-broken"); n != 1 {
		t.Fatalf("an unchanged load error should be logged once, got %d: %s", n, eventLogText(eng))
	}

	app.DeleteExtension(id)
	if logs := eventLogText(eng); !strings.Contains(logs, "extension deleted: evt-ext (script)") {
		t.Fatalf("extension delete not logged: %s", logs)
	}
	app.InstallExtensionTemplate("template-auth-check-plan")
	if logs := eventLogText(eng); !strings.Contains(logs, "extension installed: Auth testing checklist template (template, text)") {
		t.Fatalf("template install not logged: %s", logs)
	}

	// and nothing traffic-shaped came from any of it
	if logs := eventLogText(eng); strings.Contains(logs, " -> 200") {
		t.Fatalf("per-request traffic leaked into the Event log: %s", logs)
	}
}

func TestLogExtensionLifecycleDiff(t *testing.T) {
	var lines []string
	logf := func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	before := []ExtensionLoaded{
		{ID: 1, Name: "alpha", Hooks: []string{"onRequest"}},
		{ID: 2, Name: "beta", Hooks: []string{"onResponse"}},
		{ID: 3, Name: "broken", LoadError: "syntax: bad"},
	}
	after := []ExtensionLoaded{
		{ID: 1, Name: "alpha", Hooks: []string{"onRequest", "scanCheck"}}, // hooks changed → reloaded
		{ID: 3, Name: "broken", LoadError: "syntax: bad"},                 // unchanged → silent
		{ID: 4, Name: "gamma", Hooks: []string{"uiTab"}},                  // new → loaded
		{ID: 5, Name: "delta", LoadError: "Error: boom"},                  // new failure → failed
	}
	logExtensionLifecycle(logf, before, after)
	got := strings.Join(lines, "\n")
	for _, want := range []string{
		"extension reloaded: alpha (hooks: onRequest, scanCheck)",
		"extension loaded: gamma (hooks: uiTab)",
		"extension failed to load: delta — Error: boom",
		"extension unloaded: beta",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "broken") {
		t.Fatalf("an unchanged load error must stay silent:\n%s", got)
	}
	if n := len(lines); n != 4 {
		t.Fatalf("expected 4 lifecycle lines, got %d:\n%s", n, got)
	}
}
