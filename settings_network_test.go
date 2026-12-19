package main

import (
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestNormalizeNetworkSettings(t *testing.T) {
	def := defaultSettings()
	if def.ConnectTimeoutSec != 120 || def.ResponseTimeoutSec != 120 || def.TLSMinVersion != "1.2" || def.HTTPDefaultProtocol != "auto" || def.IntruderConcurrency != 8 {
		t.Fatalf("network defaults wrong: %+v", def)
	}
	got := normalizeSettings(Settings{
		UpstreamProxyRules: []UpstreamProxyRule{
			{Enabled: true, DestinationHost: "  ", ProxyHost: " 127.0.0.1 ", ProxyPort: 8080, Username: " u ", Description: " d "},
			{Enabled: true, DestinationHost: "*.example.test", ProxyHost: "proxy.test", ProxyPort: 3128},
			{Enabled: true, DestinationHost: "bad.test", ProxyHost: "  ", ProxyPort: 3128},       // dropped: no proxy host
			{Enabled: true, DestinationHost: "bad2.test", ProxyHost: "proxy.test", ProxyPort: 0}, // dropped: bad port
		},
		DNSOverrides: []DNSOverride{
			{Hostname: "  pinned.test ", IP: " 127.0.0.1 "},
			{Hostname: "wild.test", IP: "*.example.test"},
			{Hostname: "bad.test", IP: "not-an-ip"},
			{Hostname: "  ", IP: "127.0.0.1"},
		},
		TLSMinVersion:           "TLSv1.3",
		HTTPDefaultProtocol:     "HTTP/2",
		IntruderConcurrency:     999,
		ConnectTimeoutSec:       0,
		ResponseTimeoutSec:      0,
		RepeaterFollowRedirects: true,
	})
	if len(got.UpstreamProxyRules) != 2 {
		t.Fatalf("proxy rules cleaned wrong: %+v", got.UpstreamProxyRules)
	}
	r0 := got.UpstreamProxyRules[0]
	if r0.DestinationHost != "*" || r0.ProxyHost != "127.0.0.1" || r0.ProxyPort != 8080 || r0.ID == 0 || r0.Username != "u" || r0.Description != "d" {
		t.Fatalf("proxy rule 0 normalized wrong: %+v", r0)
	}
	if len(got.DNSOverrides) != 1 || got.DNSOverrides[0].Hostname != "pinned.test" || got.DNSOverrides[0].IP != "127.0.0.1" {
		t.Fatalf("dns overrides cleaned wrong: %+v", got.DNSOverrides)
	}
	if got.TLSMinVersion != "1.3" || got.HTTPDefaultProtocol != "http2" {
		t.Fatalf("tls/http protocol normalization wrong: %q %q", got.TLSMinVersion, got.HTTPDefaultProtocol)
	}
	if got.ConnectTimeoutSec != 120 || got.ResponseTimeoutSec != 120 {
		t.Fatalf("timeouts should default to 120: %d %d", got.ConnectTimeoutSec, got.ResponseTimeoutSec)
	}
	if got.IntruderConcurrency != 64 {
		t.Fatalf("intruder concurrency should clamp to 64, got %d", got.IntruderConcurrency)
	}
	if !got.RepeaterFollowRedirects {
		t.Fatalf("repeater follow-redirects default not preserved")
	}
	// unknown values fall back safely
	bad := normalizeSettings(Settings{TLSMinVersion: "1.0", HTTPDefaultProtocol: "quic", IntruderConcurrency: -3})
	if bad.TLSMinVersion != "1.2" || bad.HTTPDefaultProtocol != "auto" || bad.IntruderConcurrency != 8 {
		t.Fatalf("bad values fallback wrong: %+v", bad)
	}
}

// TestUpstreamProxyRulesRouting verifies Settings → Network → Connections upstream HTTP proxy
// rules: first enabled matching destination host wins; "*"/empty matches everything; non-matching
// rules leave the request direct; Basic credentials become Proxy-Authorization.
func TestUpstreamProxyRulesRouting(t *testing.T) {
	eng, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })

	var mu sync.Mutex
	var proxyHits []map[string]string
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		proxyHits = append(proxyHits, map[string]string{"method": r.Method, "url": r.URL.String(), "host": r.Host, "auth": r.Header.Get("Proxy-Authorization")})
		mu.Unlock()
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "via-proxy %s %s", r.Method, r.URL.String())
	}))
	defer proxySrv.Close()
	pu, _ := url.Parse(proxySrv.URL)
	proxyHost, proxyPortStr, _ := net.SplitHostPort(pu.Host)
	proxyPort := 0
	fmt.Sscanf(proxyPortStr, "%d", &proxyPort)

	originHits := 0
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		originHits++
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "origin-direct %s", r.URL.RequestURI())
	}))
	defer origin.Close()
	ou, _ := url.Parse(origin.URL)
	originHost, originPortStr, _ := net.SplitHostPort(ou.Host)
	originPort := 0
	fmt.Sscanf(originPortStr, "%d", &originPort)

	send := func() Flow {
		f, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: originHost, Port: originPort, Method: "GET", Path: "/net-proxy?x=1"})
		if err != nil {
			t.Fatalf("SendRepeater failed: %v", err)
		}
		return f
	}

	// 1) no rules → direct origin, proxy untouched
	if f := send(); f.Error != "" || !strings.Contains(string(f.Response.Bytes()), "origin-direct /net-proxy?x=1") {
		t.Fatalf("direct send wrong: err=%q body=%q", f.Error, string(f.Response.Bytes()))
	}
	if originHits != 1 || len(proxyHits) != 0 {
		t.Fatalf("direct send hit counts wrong: origin=%d proxy=%d", originHits, len(proxyHits))
	}

	// 2) rule for another destination → still direct
	s := eng.Settings()
	s.UpstreamProxyRules = []UpstreamProxyRule{{Enabled: true, DestinationHost: "other.example.test", ProxyHost: proxyHost, ProxyPort: proxyPort}}
	eng.UpdateSettings(s)
	if f := send(); f.Error != "" || !strings.Contains(string(f.Response.Bytes()), "origin-direct") {
		t.Fatalf("non-matching rule should stay direct: err=%q body=%q", f.Error, string(f.Response.Bytes()))
	}
	if originHits != 2 || len(proxyHits) != 0 {
		t.Fatalf("non-matching rule hit counts wrong: origin=%d proxy=%d", originHits, len(proxyHits))
	}

	// 3) disabled rule "*" → still direct
	s.UpstreamProxyRules = []UpstreamProxyRule{{Enabled: false, DestinationHost: "*", ProxyHost: proxyHost, ProxyPort: proxyPort}}
	eng.UpdateSettings(s)
	if f := send(); f.Error != "" || !strings.Contains(string(f.Response.Bytes()), "origin-direct") {
		t.Fatalf("disabled rule should stay direct: err=%q", f.Error)
	}

	// 4) enabled "*" with Basic credentials → absolute-URI request reaches the proxy, origin untouched
	s.UpstreamProxyRules = []UpstreamProxyRule{{Enabled: true, DestinationHost: "*", ProxyHost: proxyHost, ProxyPort: proxyPort, Username: "proxyuser", Password: "proxypass"}}
	eng.UpdateSettings(s)
	f := send()
	if f.Error != "" || f.Status != 200 || !strings.Contains(string(f.Response.Bytes()), "via-proxy GET http://"+net.JoinHostPort(originHost, originPortStr)+"/net-proxy?x=1") {
		t.Fatalf("upstream proxy send wrong: err=%q status=%d body=%q", f.Error, f.Status, string(f.Response.Bytes()))
	}
	if originHits != 3 {
		t.Fatalf("origin should not be contacted when proxied, hits=%d", originHits)
	}
	mu.Lock()
	if len(proxyHits) != 1 {
		mu.Unlock()
		t.Fatalf("proxy hits = %d, want 1", len(proxyHits))
	}
	hit := proxyHits[0]
	mu.Unlock()
	if hit["method"] != "GET" || !strings.HasPrefix(hit["url"], "http://"+net.JoinHostPort(originHost, originPortStr)+"/net-proxy?x=1") {
		t.Fatalf("proxy saw wrong request: %+v", hit)
	}
	wantAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("proxyuser:proxypass"))
	if hit["auth"] != wantAuth {
		t.Fatalf("Proxy-Authorization = %q, want %q", hit["auth"], wantAuth)
	}
}

// TestDNSOverridesRouting verifies Settings → Network → DNS hostname overrides reach the mapped IP
// while Host headers / URLs keep the original hostname (exact and wildcard matches).
func TestDNSOverridesRouting(t *testing.T) {
	eng, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })

	var mu sync.Mutex
	var hosts []string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hosts = append(hosts, r.Host)
		mu.Unlock()
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "dns-origin %s %s", r.Host, r.URL.RequestURI())
	}))
	defer origin.Close()
	ou, _ := url.Parse(origin.URL)
	_, portStr, _ := net.SplitHostPort(ou.Host)
	port := 0
	fmt.Sscanf(portStr, "%d", &port)

	s := eng.Settings()
	s.DNSOverrides = []DNSOverride{{Hostname: "pinned.invalid", IP: "127.0.0.1"}, {Hostname: "*.wild.invalid", IP: "127.0.0.1"}}
	eng.UpdateSettings(s)

	f, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "pinned.invalid", Port: port, Method: "GET", Path: "/dns-pin"})
	if err != nil {
		t.Fatalf("dns pinned send failed: %v", err)
	}
	if f.Error != "" || f.Status != 200 || !strings.Contains(string(f.Response.Bytes()), "dns-origin pinned.invalid:"+portStr+" /dns-pin") {
		t.Fatalf("dns pinned flow wrong: err=%q status=%d body=%q", f.Error, f.Status, string(f.Response.Bytes()))
	}
	if f.Host != "pinned.invalid" || !strings.HasPrefix(f.URL, "http://pinned.invalid:") {
		t.Fatalf("flow host/url should keep original hostname: %q %q", f.Host, f.URL)
	}

	f2, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "api.wild.invalid", Port: port, Method: "GET", Path: "/dns-wild"})
	if err != nil || f2.Error != "" || f2.Status != 200 || !strings.Contains(string(f2.Response.Bytes()), "dns-origin api.wild.invalid:"+portStr+" /dns-wild") {
		t.Fatalf("dns wildcard flow wrong: err=%v flowErr=%q status=%d body=%q", err, f2.Error, f2.Status, string(f2.Response.Bytes()))
	}
	mu.Lock()
	if len(hosts) != 2 || hosts[0] != "pinned.invalid:"+portStr || hosts[1] != "api.wild.invalid:"+portStr {
		mu.Unlock()
		t.Fatalf("origin Host headers wrong: %+v", hosts)
	}
	mu.Unlock()
}

// TestTLSMinVersionSetting verifies Settings → Network → TLS minimum TLS version is enforced on
// upstream HTTPS sends (TLS 1.3-only client vs a TLS 1.2-max server fails; 1.2 succeeds).
func TestTLSMinVersionSetting(t *testing.T) {
	eng, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })

	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		io.WriteString(w, "tls-ok")
	}))
	srv.TLS = &tls.Config{MaxVersion: tls.VersionTLS12}
	srv.StartTLS()
	defer srv.Close()
	ou, _ := url.Parse(srv.URL)
	host, portStr, _ := net.SplitHostPort(ou.Host)
	port := 0
	fmt.Sscanf(portStr, "%d", &port)

	s := eng.Settings()
	s.TLSMinVersion = "1.3"
	s.VerifyUpstream = false
	eng.UpdateSettings(s)
	f, err := eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/tls-min"})
	if err != nil {
		t.Fatalf("SendRepeater failed: %v", err)
	}
	if f.Error == "" || f.Status != 502 || (!strings.Contains(strings.ToLower(f.Error), "protocol version") && !strings.Contains(strings.ToLower(f.Error), "tls")) {
		t.Fatalf("TLS 1.3 minimum should reject a TLS 1.2-only server, got err=%q status=%d", f.Error, f.Status)
	}

	s.TLSMinVersion = "1.2"
	eng.UpdateSettings(s)
	f2, err := eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/tls-min"})
	if err != nil || f2.Error != "" || f2.Status != 200 || string(f2.Response.Bytes()) != "tls-ok" {
		t.Fatalf("TLS 1.2 minimum should succeed: err=%v flowErr=%q status=%d body=%q", err, f2.Error, f2.Status, string(f2.Response.Bytes()))
	}
}

// TestConnectTimeoutSetting checks the connect timeout setting is applied by the dialer (1s timeout
// against TEST-NET-3 style unroutable address fails quickly with a timeout-style error or ctx deadline).
func TestTimeoutDurations(t *testing.T) {
	eng, store, _ := newTestEngine(t, t.TempDir())
	t.Cleanup(func() { _ = store.Close() })
	c, r := eng.timeoutDurations()
	if c != 120*time.Second || r != 120*time.Second {
		t.Fatalf("default timeouts = %v / %v", c, r)
	}
	s := eng.Settings()
	s.ConnectTimeoutSec = 7
	s.ResponseTimeoutSec = 9
	eng.UpdateSettings(s)
	c, r = eng.timeoutDurations()
	if c != 7*time.Second || r != 9*time.Second {
		t.Fatalf("configured timeouts = %v / %v", c, r)
	}
}

// TestGenerateCsrfPocFromRequest verifies the Repeater/global context-menu CSRF PoC generator builds
// the HTML from a raw request without requiring a stored flow.
func TestGenerateCsrfPocFromRequest(t *testing.T) {
	a := &App{}
	res := a.GenerateCsrfPocFromRequest(RepeaterRequest{
		Scheme: "http", Host: "example.test", Port: 80, Method: "POST", Path: "/transfer",
		Headers:  []Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}},
		BodyText: "to=bob&amount=10",
	}, true)
	if res.Error != "" {
		t.Fatalf("csrf poc from request errored: %s", res.Error)
	}
	for _, want := range []string{`action="http://example.test/transfer"`, `name="to"`, `value="bob"`, `name="amount"`, `value="10"`, `method="POST"`} {
		if !strings.Contains(res.HTML, want) {
			t.Fatalf("csrf poc HTML missing %q:\n%s", want, res.HTML)
		}
	}
	// GET request with query params → form action without query + hidden inputs
	res2 := a.GenerateCsrfPocFromRequest(RepeaterRequest{Scheme: "http", Host: "example.test", Port: 80, Method: "GET", Path: "/search?q=hello%20world&page=2"}, true)
	if res2.Error != "" || !strings.Contains(res2.HTML, `action="http://example.test/search"`) || !strings.Contains(res2.HTML, `name="q"`) || !strings.Contains(res2.HTML, `value="hello world"`) {
		t.Fatalf("csrf poc GET request wrong: err=%q html=%s", res2.Error, res2.HTML)
	}
	if res3 := a.GenerateCsrfPocFromRequest(RepeaterRequest{Scheme: "http", Method: "GET", Path: "/"}, true); res3.Error == "" || !strings.Contains(res3.Error, "host is required") {
		t.Fatalf("missing host should error: %+v", res3)
	}
}
