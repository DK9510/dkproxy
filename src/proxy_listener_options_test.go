package main

// R79 P44 — Burp's "Edit proxy listener → Request handling" options: Redirect to host, Redirect to
// port, Force use of TLS and Support invisible proxying.

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"crypto/tls"
)

// proxyPlainGet sends one plain-HTTP proxy request to the listener and returns status + body.
func proxyPlainGet(t *testing.T, proxyAddr, rawURL, hostHeader string) (int, string) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", proxyAddr, 5*time.Second)
	if err != nil {
		t.Fatalf("dial proxy %s: %v", proxyAddr, err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	if _, err := fmt.Fprintf(conn, "GET %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", rawURL, hostHeader); err != nil {
		t.Fatalf("write request: %v", err)
	}
	resp, err := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: "GET"})
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

type seenReq struct {
	Host string
	Path string
}

// echoOrigin returns an origin that records Host/Path and replies 200 with a fixed body.
func echoOrigin(t *testing.T) (*httptest.Server, func() []seenReq) {
	t.Helper()
	var mu sync.Mutex
	seen := []seenReq{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, seenReq{Host: r.Host, Path: r.URL.Path})
		mu.Unlock()
		fmt.Fprint(w, "origin:"+r.URL.Path)
	}))
	t.Cleanup(srv.Close)
	return srv, func() []seenReq {
		mu.Lock()
		defer mu.Unlock()
		return append([]seenReq{}, seen...)
	}
}

// TestListenerRedirectToHostAndPort: a request for a name that does not resolve still leaves the box
// because "Redirect to host/port" sends it to the origin, and the Host header follows the target.
func TestListenerRedirectToHostAndPort(t *testing.T) {
	origin, seen := echoOrigin(t)
	ta := origin.Listener.Addr().(*net.TCPAddr)

	eng, _, _ := testEngine(t, defaultSettings())
	s := eng.Settings()
	s.ProxyRedirectHost = "127.0.0.1"
	s.ProxyRedirectPort = ta.Port
	eng.UpdateSettings(s)

	st, body := proxyPlainGet(t, eng.Addr(), "http://unroutable.invalid/redirected", "unroutable.invalid")
	if st != 200 || body != "origin:/redirected" {
		t.Fatalf("redirected request failed: %d %q", st, body)
	}
	got := seen()
	if len(got) != 1 {
		t.Fatalf("origin should see exactly 1 request, saw %d", len(got))
	}
	wantHost := fmt.Sprintf("127.0.0.1:%d", ta.Port)
	if got[0].Host != wantHost {
		t.Fatalf("Host header should follow the redirect target %q, got %q", wantHost, got[0].Host)
	}
	if got[0].Path != "/redirected" {
		t.Fatalf("path should be preserved, got %q", got[0].Path)
	}
}

// TestListenerRedirectHostOnly keeps the original port: the redirect host alone moves the connection
// to another name on the same port and rewrites Host to it.
func TestListenerRedirectHostOnly(t *testing.T) {
	origin, seen := echoOrigin(t)
	ta := origin.Listener.Addr().(*net.TCPAddr)

	eng, _, _ := testEngine(t, defaultSettings())
	s := eng.Settings()
	s.ProxyRedirectHost = "localhost"
	eng.UpdateSettings(s)

	st, body := proxyPlainGet(t, eng.Addr(), fmt.Sprintf("http://127.0.0.1:%d/hostonly", ta.Port), fmt.Sprintf("127.0.0.1:%d", ta.Port))
	if st != 200 || body != "origin:/hostonly" {
		t.Fatalf("host-only redirect failed: %d %q", st, body)
	}
	got := seen()
	if len(got) != 1 || !strings.HasPrefix(got[0].Host, "localhost") {
		t.Fatalf("Host header should be rewritten to the redirect host, got %+v", got)
	}
}

// TestListenerForceUseOfTLS: a plain-HTTP request is upgraded to TLS upstream, so a plain request to
// a TLS-only port works while "Force use of TLS" is on.
func TestListenerForceUseOfTLS(t *testing.T) {
	var mu sync.Mutex
	var gotHost, gotPath string
	tlsOrigin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotHost, gotPath = r.Host, r.URL.Path
		mu.Unlock()
		fmt.Fprint(w, "tls-origin:"+r.URL.Path)
	}))
	defer tlsOrigin.Close()
	ta := tlsOrigin.Listener.Addr().(*net.TCPAddr)

	eng, store, _ := testEngine(t, defaultSettings())
	// Without the option the same plain request cannot reach a TLS-only origin.
	if st, body := proxyPlainGet(t, eng.Addr(), fmt.Sprintf("http://127.0.0.1:%d/forced", ta.Port), fmt.Sprintf("127.0.0.1:%d", ta.Port)); st == 200 || strings.Contains(body, "tls-origin") {
		t.Fatalf("without Force use of TLS a plain request must not reach the TLS origin: %d %q", st, body)
	}
	s := eng.Settings()
	s.ProxyForceTLS = true
	eng.UpdateSettings(s)
	st, body := proxyPlainGet(t, eng.Addr(), fmt.Sprintf("http://127.0.0.1:%d/forced", ta.Port), fmt.Sprintf("127.0.0.1:%d", ta.Port))
	if st != 200 || body != "tls-origin:/forced" {
		t.Fatalf("Force use of TLS should upgrade the upstream connection: %d %q", st, body)
	}
	mu.Lock()
	host, path := gotHost, gotPath
	mu.Unlock()
	if path != "/forced" || host != fmt.Sprintf("127.0.0.1:%d", ta.Port) {
		t.Fatalf("origin saw host=%q path=%q", host, path)
	}
	flows, _, err := store.ListFlows(20, 0, "")
	if err != nil {
		t.Fatalf("ListFlows: %v", err)
	}
	found := false
	for _, f := range flows {
		if strings.HasSuffix(f.Path, "/forced") && f.Scheme == "https" {
			found = true
		}
	}
	if !found {
		t.Fatalf("the upgraded request should be stored as an https flow: %+v", flows)
	}
}

// TestListenerRedirectForceTLSCombined: the device-testing setup — plain HTTP in, TLS + redirect out.
func TestListenerRedirectForceTLSCombined(t *testing.T) {
	var mu sync.Mutex
	var gotHost string
	tlsOrigin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotHost = r.Host
		mu.Unlock()
		fmt.Fprint(w, "combined:"+r.URL.Path)
	}))
	defer tlsOrigin.Close()
	ta := tlsOrigin.Listener.Addr().(*net.TCPAddr)

	eng, _, _ := testEngine(t, defaultSettings())
	s := eng.Settings()
	s.ProxyRedirectHost = "127.0.0.1"
	s.ProxyRedirectPort = ta.Port
	s.ProxyForceTLS = true
	eng.UpdateSettings(s)

	// a plain request to port 80 of an unresolvable host
	st, body := proxyPlainGet(t, eng.Addr(), "http://device-target.invalid/combined", "device-target.invalid")
	if st != 200 || body != "combined:/combined" {
		t.Fatalf("redirect+forceTLS failed: %d %q", st, body)
	}
	mu.Lock()
	host := gotHost
	mu.Unlock()
	if want := fmt.Sprintf("127.0.0.1:%d", ta.Port); host != want {
		t.Fatalf("Host header should be the redirect target %q, got %q", want, host)
	}
}

// TestInvisibleProxyingRelativeRequest: a client that talks to the listener as if it were the server
// (relative URI + Host header, no proxy request line) is still captured and forwarded.
func TestInvisibleProxyingRelativeRequest(t *testing.T) {
	origin, seen := echoOrigin(t)
	ta := origin.Listener.Addr().(*net.TCPAddr)

	eng, store, _ := testEngine(t, defaultSettings())
	s := eng.Settings()
	s.ProxyInvisible = true
	eng.UpdateSettings(s)

	st, body := proxyPlainGet(t, eng.Addr(), "/relative?x=1", fmt.Sprintf("127.0.0.1:%d", ta.Port))
	if st != 200 || body != "origin:/relative" {
		t.Fatalf("invisible relative request failed: %d %q", st, body)
	}
	got := seen()
	if len(got) != 1 || got[0].Path != "/relative" {
		t.Fatalf("origin should see the relative request, saw %+v", got)
	}
	if _, total, _ := store.ListFlows(20, 0, ""); total < 1 {
		t.Fatalf("the invisible request should be stored like any other flow")
	}
}

// TestInvisibleProxyingTLSDirect: TLS opened straight on the listener port (no CONNECT) is routed by
// SNI when "Support invisible proxying" is on, and refused when it is off.
func TestInvisibleProxyingTLSDirect(t *testing.T) {
	var mu sync.Mutex
	var gotHost, gotPath string
	tlsOrigin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotHost, gotPath = r.Host, r.URL.Path
		mu.Unlock()
		fmt.Fprint(w, "invisible:"+r.URL.Path)
	}))
	defer tlsOrigin.Close()
	ta := tlsOrigin.Listener.Addr().(*net.TCPAddr)

	eng, _, _ := testEngine(t, defaultSettings())
	dialDirectTLS := func() (*tls.Conn, error) {
		conn, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
		if err != nil {
			return nil, err
		}
		_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
		c := tls.Client(conn, &tls.Config{ServerName: "invisible.test", InsecureSkipVerify: true})
		if err := c.Handshake(); err != nil {
			conn.Close()
			return nil, err
		}
		return c, nil
	}

	// off: a TLS client that skipped CONNECT gets no forged certificate
	if c, err := dialDirectTLS(); err == nil {
		c.Close()
		t.Fatalf("without invisible proxying a TLS connection straight to the listener should fail")
	}

	s := eng.Settings()
	s.ProxyInvisible = true
	s.ProxyRedirectHost = "127.0.0.1"
	s.ProxyRedirectPort = ta.Port
	eng.UpdateSettings(s)

	c, err := dialDirectTLS()
	if err != nil {
		t.Fatalf("invisible TLS handshake failed: %v", err)
	}
	defer c.Close()
	peer := c.ConnectionState().PeerCertificates
	if len(peer) == 0 || !strings.Contains(peer[0].Subject.CommonName, "invisible.test") {
		t.Fatalf("the forged certificate should be issued for the SNI host, got %+v", peer)
	}
	_ = c.SetDeadline(time.Now().Add(8 * time.Second))
	if _, err := fmt.Fprintf(c, "GET /invisible HTTP/1.1\r\nHost: invisible.test\r\nConnection: close\r\n\r\n"); err != nil {
		t.Fatalf("write inner request: %v", err)
	}
	resp, err := http.ReadResponse(bufio.NewReader(c), &http.Request{Method: "GET"})
	if err != nil {
		t.Fatalf("read inner response: %v", err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(b) != "invisible:/invisible" {
		t.Fatalf("invisible TLS request failed: %d %q", resp.StatusCode, string(b))
	}
	mu.Lock()
	host, path := gotHost, gotPath
	mu.Unlock()
	if path != "/invisible" {
		t.Fatalf("origin path = %q", path)
	}
	if want := fmt.Sprintf("127.0.0.1:%d", ta.Port); host != want {
		t.Fatalf("origin Host = %q, want the redirect target %q", host, want)
	}
}

// TestInvisibleProxyingNonTLSTunnel: CONNECT followed by something that is not TLS is relayed raw
// when invisible proxying is on (Burp: clients that do not speak HTTP through the tunnel).
func TestInvisibleProxyingNonTLSTunnel(t *testing.T) {
	echo, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("echo listen: %v", err)
	}
	defer echo.Close()
	go func() {
		for {
			c, err := echo.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.Copy(c, c)
			}(c)
		}
	}()
	echoAddr := echo.Addr().(*net.TCPAddr)

	eng, _, _ := testEngine(t, defaultSettings())

	tunnel := func() (string, error) {
		conn, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
		if err != nil {
			return "", err
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(6 * time.Second))
		if _, err := fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", echoAddr.String(), echoAddr.String()); err != nil {
			return "", err
		}
		br := bufio.NewReader(conn)
		resp, err := http.ReadResponse(br, &http.Request{Method: "CONNECT"})
		if err != nil {
			return "", err
		}
		if resp.StatusCode != 200 {
			return "", fmt.Errorf("CONNECT status %d", resp.StatusCode)
		}
		if _, err := conn.Write([]byte("PING-raw-not-tls")); err != nil {
			return "", err
		}
		buf := make([]byte, 16)
		n, err := br.Read(buf)
		if err != nil {
			return "", err
		}
		return string(buf[:n]), nil
	}

	// off: the tunnel is treated as TLS, the handshake dies and nothing comes back
	if _, err := tunnel(); err == nil {
		t.Fatalf("a non-TLS CONNECT payload should not be relayed while invisible proxying is off")
	}
	s := eng.Settings()
	s.ProxyInvisible = true
	eng.UpdateSettings(s)
	got, err := tunnel()
	if err != nil {
		t.Fatalf("invisible raw tunnel failed: %v", err)
	}
	if got != "PING-raw-not-tls" {
		t.Fatalf("raw tunnel echoed %q", got)
	}
}

// TestListenerRedirectSettingsNormalize covers the redirect host cleaning and the pure-function
// behaviour of listenerRedirect().
func TestListenerRedirectSettingsNormalize(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"  Example.COM  ", "example.com"},
		{"example.com/", "example.com"},
		{"example.com:8443", "example.com"},
		{"example.com/path", "example.com"},
		{":", ""},
	}
	for _, c := range cases {
		s := normalizeSettings(Settings{ProxyRedirectHost: c.in})
		if s.ProxyRedirectHost != c.want {
			t.Fatalf("normalizeSettings(%q).ProxyRedirectHost = %q, want %q", c.in, s.ProxyRedirectHost, c.want)
		}
	}
	if s := normalizeSettings(Settings{ProxyRedirectPort: 70000}); s.ProxyRedirectPort != 0 {
		t.Fatalf("out-of-range redirect port should reset to 0, got %d", s.ProxyRedirectPort)
	}
	if s := normalizeSettings(Settings{ProxyRedirectPort: -3}); s.ProxyRedirectPort != 0 {
		t.Fatalf("negative redirect port should reset to 0, got %d", s.ProxyRedirectPort)
	}
	if s := normalizeSettings(Settings{ProxyRedirectPort: 8443}); s.ProxyRedirectPort != 8443 {
		t.Fatalf("valid redirect port must be kept, got %d", s.ProxyRedirectPort)
	}

	type tc struct {
		s           Settings
		scheme      string
		host        string
		port        int
		wScheme     string
		wHost       string
		wPort       int
		wChanged    bool
		description string
	}
	rows := []tc{
		{Settings{}, "http", "a.test", 80, "http", "a.test", 80, false, "no options -> unchanged"},
		{Settings{ProxyRedirectHost: "b.test"}, "http", "a.test", 80, "http", "b.test", 80, true, "host redirect keeps the port"},
		{Settings{ProxyRedirectPort: 8443}, "http", "a.test", 80, "http", "a.test", 8443, true, "port redirect keeps the host"},
		{Settings{ProxyForceTLS: true}, "http", "a.test", 80, "https", "a.test", 443, true, "force TLS on port 80 -> 443"},
		{Settings{ProxyForceTLS: true}, "http", "a.test", 8081, "https", "a.test", 8081, true, "force TLS keeps an explicit port"},
		{Settings{ProxyForceTLS: true, ProxyRedirectPort: 8443}, "http", "a.test", 80, "https", "a.test", 8443, true, "force TLS + redirect port"},
		{Settings{ProxyRedirectHost: "a.test"}, "http", "a.test", 80, "http", "a.test", 80, false, "redirect to the same target is not a change"},
		{Settings{ProxyRedirectHost: "b.test"}, "https", "a.test", 443, "https", "b.test", 443, true, "CONNECT path is redirected too"},
	}
	for _, r := range rows {
		scheme, host, port, changed := listenerRedirect(r.s, r.scheme, r.host, r.port)
		if scheme != r.wScheme || host != r.wHost || port != r.wPort || changed != r.wChanged {
			t.Fatalf("%s: got (%s,%s,%d,%v) want (%s,%s,%d,%v)", r.description, scheme, host, port, changed, r.wScheme, r.wHost, r.wPort, r.wChanged)
		}
	}
}
