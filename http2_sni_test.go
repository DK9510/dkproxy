package main

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// capture records what an origin server observed for each request.
type originCapture struct {
	mu    sync.Mutex
	seen  []capturedRequest
	label string
}

type capturedRequest struct {
	Proto  string
	Host   string
	SNI    string
	Path   string
	Header http.Header
	Body   string
}

func (c *originCapture) handler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sni := ""
		if r.TLS != nil {
			sni = r.TLS.ServerName
		}
		c.mu.Lock()
		c.seen = append(c.seen, capturedRequest{Proto: r.Proto, Host: r.Host, SNI: sni, Path: r.URL.RequestURI(), Header: r.Header.Clone(), Body: string(body)})
		c.mu.Unlock()
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprintf(w, "%s proto=%s host=%s sni=%s path=%s", c.label, r.Proto, r.Host, sni, r.URL.RequestURI())
	}
}

func (c *originCapture) take() []capturedRequest {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.seen
	c.seen = nil
	return out
}

func (c *originCapture) last(t *testing.T) capturedRequest {
	t.Helper()
	seen := c.take()
	if len(seen) == 0 {
		t.Fatalf("origin %q received no request", c.label)
	}
	return seen[len(seen)-1]
}

// h2TLSOrigin serves HTTP/2 (and optionally HTTP/1.1) over TLS with the httptest self-signed cert.
func h2TLSOrigin(t *testing.T, cap *originCapture, allowHTTP1 bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewUnstartedServer(cap.handler())
	srv.EnableHTTP2 = true
	srv.StartTLS()
	if allowHTTP1 {
		srv.TLS.NextProtos = []string{"h2", "http/1.1"}
	}
	t.Cleanup(srv.Close)
	return srv
}

func h1TLSOrigin(t *testing.T, cap *originCapture) *httptest.Server {
	t.Helper()
	srv := httptest.NewUnstartedServer(cap.handler())
	srv.TLS = &tls.Config{NextProtos: []string{"http/1.1"}}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return srv
}

// h2cOrigin serves cleartext HTTP/2 (prior knowledge only) on a loopback port.
func h2cOrigin(t *testing.T, cap *originCapture) (string, int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen h2c: %v", err)
	}
	var protos http.Protocols
	protos.SetUnencryptedHTTP2(true)
	srv := &http.Server{Handler: cap.handler(), Protocols: &protos}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port := 0
	fmt.Sscanf(portStr, "%d", &port)
	return host, port
}

func splitAddr(t *testing.T, addr string) (string, int) {
	t.Helper()
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatalf("bad addr %q: %v", addr, err)
	}
	port := 0
	fmt.Sscanf(portStr, "%d", &port)
	return host, port
}

func TestNormalizeHTTPProtocolAndSNI(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"", "auto"}, {"auto", "auto"}, {"AUTO", "auto"}, {"negotiate", "auto"},
		{"http1.1", "http1.1"}, {"HTTP/1.1", "http1.1"}, {"h1", "http1.1"},
		{"http2", "http2"}, {"HTTP/2", "http2"}, {"HTTP/2.0", "http2"}, {"h2", "http2"}, {"h2c", "http2"},
	} {
		got, err := normalizeHTTPProtocol(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("normalizeHTTPProtocol(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
	}
	for _, bad := range []string{"http3", "quic", "spdy", "1.0"} {
		if _, err := normalizeHTTPProtocol(bad); err == nil || !strings.Contains(err.Error(), "unsupported HTTP protocol") {
			t.Fatalf("normalizeHTTPProtocol(%q) should fail, got %v", bad, err)
		}
	}
	if got, err := normalizeSNIOverride("  virtual.example.com  "); err != nil || got != "virtual.example.com" {
		t.Fatalf("SNI trim failed: %q %v", got, err)
	}
	if got, err := normalizeSNIOverride(""); err != nil || got != "" {
		t.Fatalf("empty SNI failed: %q %v", got, err)
	}
	for _, bad := range []string{"https://virtual.test", "virtual.test/path", "bad host", "virtual.test:443"} {
		if _, err := normalizeSNIOverride(bad); err == nil {
			t.Fatalf("SNI %q should be rejected", bad)
		}
	}
	if normalizeResponseVersion("HTTP/2.0") != "HTTP/2" || normalizeResponseVersion("HTTP/1.1") != "HTTP/1.1" || normalizeResponseVersion("") != "HTTP/1.1" {
		t.Fatalf("normalizeResponseVersion mismatch")
	}
}

// TestRepeaterHTTP2TLSProtocolsAndSNI exercises forced HTTP/2 (ALPN h2), forced HTTP/1.1,
// auto negotiation, SNI override, Host header override and the forced-h2 failure on an
// HTTP/1.1-only server.
func TestRepeaterHTTP2TLSProtocolsAndSNI(t *testing.T) {
	eng, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })

	h2cap := &originCapture{label: "h2multi"}
	h2multi := h2TLSOrigin(t, h2cap, true)
	_, h2Port := splitAddr(t, h2multi.Listener.Addr().String())

	h1cap := &originCapture{label: "h1only"}
	h1only := h1TLSOrigin(t, h1cap)
	_, h1Port := splitAddr(t, h1only.Listener.Addr().String())

	// 1) forced HTTP/2 over TLS + SNI override + raw Host header override (virtual host test).
	flow, err := eng.SendRepeater(RepeaterRequest{
		Scheme: "https", Host: "127.0.0.1", Port: h2Port, Method: "GET", Path: "/h2?x=1",
		Headers:  []Header{{Name: "Host", Value: "override.example:8443"}, {Name: "X-Test", Value: "map-1"}},
		Protocol: "http2", SNI: "virtual.test",
	})
	if err != nil {
		t.Fatalf("SendRepeater h2 failed: %v", err)
	}
	if flow.Error != "" || flow.Status != 200 || flow.HTTPVersion != "HTTP/2" {
		t.Fatalf("forced h2 flow wrong: err=%q status=%d version=%q", flow.Error, flow.Status, flow.HTTPVersion)
	}
	got := h2cap.last(t)
	if got.Proto != "HTTP/2.0" || got.SNI != "virtual.test" || got.Host != "override.example:8443" || got.Path != "/h2?x=1" || got.Header.Get("X-Test") != "map-1" {
		t.Fatalf("origin did not observe h2+SNI+Host: %+v", got)
	}
	if !strings.Contains(string(flow.Response.Bytes()), "proto=HTTP/2.0") || !strings.Contains(string(flow.Response.Bytes()), "sni=virtual.test") {
		t.Fatalf("response body missing h2/SNI marker: %q", string(flow.Response.Bytes()))
	}

	// 2) auto over TLS: ALPN negotiates h2 with the server; no SNI override -> Go omits SNI for an IP target.
	flow, err = eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "127.0.0.1", Port: h2Port, Method: "GET", Path: "/auto", Protocol: "auto"})
	if err != nil || flow.Error != "" || flow.Status != 200 {
		t.Fatalf("auto h2 send failed: %v err=%q status=%d", err, flow.Error, flow.Status)
	}
	if flow.HTTPVersion != "HTTP/2" {
		t.Fatalf("auto should negotiate HTTP/2 with h2-capable TLS server, got %q", flow.HTTPVersion)
	}
	got = h2cap.last(t)
	if got.Proto != "HTTP/2.0" || got.SNI != "" || got.Host != fmt.Sprintf("127.0.0.1:%d", h2Port) {
		t.Fatalf("auto h2 origin observation wrong: %+v", got)
	}

	// 3) forced HTTP/1.1 against the h2+h1 ALPN server: must be HTTP/1.1, SNI override still applied.
	flow, err = eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "127.0.0.1", Port: h2Port, Method: "GET", Path: "/h1", Headers: []Header{{Name: "X-Test", Value: "h1"}}, Protocol: "http1.1", SNI: "h1.virtual.test"})
	if err != nil || flow.Error != "" || flow.Status != 200 {
		t.Fatalf("forced h1 send failed: %v err=%q status=%d", err, flow.Error, flow.Status)
	}
	if flow.HTTPVersion != "HTTP/1.1" {
		t.Fatalf("forced HTTP/1.1 returned version %q", flow.HTTPVersion)
	}
	got = h2cap.last(t)
	if got.Proto != "HTTP/1.1" || got.SNI != "h1.virtual.test" || got.Path != "/h1" || got.Header.Get("X-Test") != "h1" {
		t.Fatalf("forced h1 origin observation wrong: %+v", got)
	}

	// 4) auto over TLS with SNI override on an HTTP/1.1-only TLS server: ALPN falls back to HTTP/1.1 and SNI is overridden.
	flow, err = eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "127.0.0.1", Port: h1Port, Method: "GET", Path: "/fallback", Protocol: "auto", SNI: "sni.fallback.test"})
	if err != nil || flow.Error != "" || flow.Status != 200 {
		t.Fatalf("auto h1 fallback failed: %v err=%q status=%d", err, flow.Error, flow.Status)
	}
	if flow.HTTPVersion != "HTTP/1.1" {
		t.Fatalf("auto fallback version = %q, want HTTP/1.1", flow.HTTPVersion)
	}
	got = h1cap.last(t)
	if got.Proto != "HTTP/1.1" || got.SNI != "sni.fallback.test" || got.Path != "/fallback" {
		t.Fatalf("h1 fallback origin observation wrong: %+v", got)
	}

	// 5) forced HTTP/2 against an HTTP/1.1-only TLS server: clear error, no response.
	flow, err = eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "127.0.0.1", Port: h1Port, Method: "GET", Path: "/fail", Protocol: "http2"})
	if err != nil {
		t.Fatalf("forced h2 to h1-only should return a flow with Error, got err %v", err)
	}
	if flow.Error == "" || !flow.HasResponse || flow.Status != 502 || !strings.Contains(flow.Error, "HTTP/2") || !strings.Contains(flow.Error, "ALPN") {
		t.Fatalf("forced h2 to h1-only flow wrong: err=%q status=%d hasResp=%v", flow.Error, flow.Status, flow.HasResponse)
	}

	// 6) invalid protocol / SNI are rejected by the SendRepeater API.
	if _, err := eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "127.0.0.1", Port: h2Port, Protocol: "quic"}); err == nil || !strings.Contains(err.Error(), "unsupported HTTP protocol") {
		t.Fatalf("invalid protocol should be rejected, got %v", err)
	}
	if _, err := eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "127.0.0.1", Port: h2Port, Protocol: "http2", SNI: "https://bad.test"}); err == nil || !strings.Contains(err.Error(), "invalid SNI override") {
		t.Fatalf("invalid SNI should be rejected, got %v", err)
	}
}

// TestRepeaterH2CPriorKnowledge sends forced HTTP/2 to a cleartext h2c origin (prior knowledge).
func TestRepeaterH2CPriorKnowledge(t *testing.T) {
	eng, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })
	cap := &originCapture{label: "h2c"}
	host, port := h2cOrigin(t, cap)

	flow, err := eng.SendRepeaterCancelable(RepeaterRequest{
		Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/h2c?q=1",
		Headers: []Header{{Name: "X-Test", Value: "cleartext"}}, Protocol: "http2",
	}, "h2c-key")
	if err != nil {
		t.Fatalf("h2c send failed: %v", err)
	}
	if flow.Error != "" || flow.Status != 200 || flow.HTTPVersion != "HTTP/2" {
		t.Fatalf("h2c flow wrong: err=%q status=%d version=%q", flow.Error, flow.Status, flow.HTTPVersion)
	}
	got := cap.last(t)
	if got.Proto != "HTTP/2.0" || got.Path != "/h2c?q=1" || got.Host != fmt.Sprintf("%s:%d", host, port) || got.Header.Get("X-Test") != "cleartext" {
		t.Fatalf("h2c origin observation wrong: %+v", got)
	}
	if !strings.Contains(string(flow.Response.Bytes()), "proto=HTTP/2.0") {
		t.Fatalf("h2c response body missing proto marker: %q", string(flow.Response.Bytes()))
	}

	// clear error wording when the forced-h2 flow has an invalid protocol (flow-level path used by Intruder/groups)
	bad := eng.sendRepeaterFlow(RepeaterRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/x", Protocol: "spdy"}, "repeater", false)
	if bad.Error == "" || !strings.Contains(bad.Error, "unsupported HTTP protocol") {
		t.Fatalf("flow-level invalid protocol error wrong: %q", bad.Error)
	}
}

// TestIntruderHTTP2AndHostPayload drives the shared Intruder engine with forced HTTP/2 over h2c:
// payload positions in the path and in the Host header, verifying protocol, :authority override
// (dial target stays req.Host) and results.
func TestIntruderHTTP2AndHostPayload(t *testing.T) {
	eng, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })
	cap := &originCapture{label: "h2c-it"}
	host, port := h2cOrigin(t, cap)

	attack := IntruderAttack{
		Request: IntruderRequest{
			Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/it/~p~",
			Headers:  []Header{{Name: "Host", Value: "~p~.vhost.test"}, {Name: "X-Test", Value: "~p~"}},
			Protocol: "http2",
		},
		Options: IntruderOptions{
			AttackType: "battering_ram", Concurrency: 1, MaxRequests: 10, RecordFlows: false,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"one", "two"}}},
		},
	}
	resp := eng.RunIntruder(attack)
	if resp.Error != "" {
		t.Fatalf("intruder h2 run error: %s", resp.Error)
	}
	// R79 P49: the attack starts with the baseline request (the template, markers verbatim).
	if len(resp.Results) != 3 || !resp.Results[0].Baseline {
		t.Fatalf("expected 3 results (baseline + 2), got %d", len(resp.Results))
	}
	for i, r := range resp.Results {
		if r.Error != "" || r.Status != 200 {
			t.Fatalf("result %d failed: %+v", i, r)
		}
	}
	seen := cap.take()
	if len(seen) != 3 {
		t.Fatalf("origin saw %d requests, want 3 (baseline + 2)", len(seen))
	}
	if b := seen[0]; b.Proto != "HTTP/2.0" || b.Host != "~p~.vhost.test" {
		t.Fatalf("the baseline request should carry the template verbatim, got %+v", b)
	}
	for i, want := range []string{"one", "two"} {
		got := seen[i+1]
		if got.Proto != "HTTP/2.0" || got.Path != "/it/"+want || got.Host != want+".vhost.test" || got.Header.Get("X-Test") != want {
			t.Fatalf("intruder h2 request %d wrong: %+v", i, got)
		}
	}

	// invalid protocol is rejected before planning any request
	bad := eng.RunIntruder(IntruderAttack{Request: IntruderRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/x", Protocol: "spdy"}, Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a"}}}}})
	if bad.Error == "" || !strings.Contains(bad.Error, "unsupported HTTP protocol") || len(bad.Results) != 0 {
		t.Fatalf("invalid intruder protocol should error with no results: err=%q results=%d", bad.Error, len(bad.Results))
	}
}

// TestRepeaterSNITabAndAttackProtocolPersistence checks the new fields round-trip through the
// project store (Repeater tabs JSON) and saved Intruder attack import/export validation.
func TestRepeaterSNITabAndAttackProtocolPersistence(t *testing.T) {
	_, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })
	saved := &RepeaterTab{
		Title: "h2 sni tab",
		Request: RepeaterRequest{
			Scheme: "https", Host: "127.0.0.1", Port: 8443, Method: "GET", Path: "/x",
			Headers: []Header{{Name: "X-A", Value: "1"}}, Protocol: "http2", SNI: "virtual.example.test",
		},
	}
	if err := store.SaveRepeaterTab(saved); err != nil {
		t.Fatalf("save repeater tab: %v", err)
	}
	list, err := store.ListRepeaterTabs()
	if err != nil || len(list) != 1 {
		t.Fatalf("list repeater tabs: %v len=%d", err, len(list))
	}
	if list[0].ID != saved.ID || list[0].Request.Protocol != "http2" || list[0].Request.SNI != "virtual.example.test" || list[0].Request.Host != "127.0.0.1" {
		t.Fatalf("repeater protocol/SNI did not round-trip: %+v", list[0].Request)
	}

	// saved Intruder attack: protocol normalised on import; invalid protocol rejected
	base := IntruderAttackConfig{
		Name: "h2 attack", Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: 8080, Method: "GET", Path: "/~x~", Protocol: "HTTP/2"},
		Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a"}}}, Concurrency: 1, MaxRequests: 5},
	}
	raw, err := json.Marshal(map[string]any{"request": base.Request, "options": base.Options})
	if err != nil {
		t.Fatalf("marshal attack: %v", err)
	}
	got, err := parseSavedAttackImport(raw)
	if err != nil || got.Request.Protocol != "http2" {
		t.Fatalf("import protocol normalisation failed: %q err=%v", got.Request.Protocol, err)
	}
	badRaw, _ := json.Marshal(map[string]any{"request": IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: 8080, Method: "GET", Path: "/~x~", Protocol: "spdy"}, "options": base.Options})
	if _, err := parseSavedAttackImport(badRaw); err == nil || !strings.Contains(err.Error(), "unsupported HTTP protocol") {
		t.Fatalf("import should reject unsupported protocol, got %v", err)
	}
}

var _ = time.Second
