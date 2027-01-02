package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeConnectProxy is a minimal HTTP upstream proxy for tests: it answers CONNECT with 200 and
// relays bytes, recording every target it was asked to tunnel.
type fakeConnectProxy struct {
	ln       net.Listener
	mu       sync.Mutex
	targets  []string
	authSeen []string
	wantAuth string
}

func startFakeConnectProxy(t *testing.T, wantAuth string) *fakeConnectProxy {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeConnectProxy{ln: ln, wantAuth: wantAuth}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(c)
		}
	}()
	t.Cleanup(func() { ln.Close() })
	return f
}

func (f *fakeConnectProxy) port() int { return f.ln.Addr().(*net.TCPAddr).Port }

func (f *fakeConnectProxy) seen() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.targets...)
}

func (f *fakeConnectProxy) authHeaders() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.authSeen...)
}

func (f *fakeConnectProxy) serve(c net.Conn) {
	defer c.Close()
	br := bufio.NewReader(c)
	req, err := http.ReadRequest(br)
	if err != nil {
		return
	}
	if req.Method != http.MethodConnect {
		c.Write([]byte("HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n"))
		return
	}
	auth := req.Header.Get("Proxy-Authorization")
	f.mu.Lock()
	f.targets = append(f.targets, req.Host)
	f.authSeen = append(f.authSeen, auth)
	f.mu.Unlock()
	if f.wantAuth != "" && auth != f.wantAuth {
		c.Write([]byte("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n"))
		return
	}
	up, derr := net.DialTimeout("tcp", req.Host, 5*time.Second)
	if derr != nil {
		c.Write([]byte("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"))
		return
	}
	defer up.Close()
	if _, err := c.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() { io.Copy(up, br); done <- struct{}{} }()
	go func() { io.Copy(c, up); done <- struct{}{} }()
	<-done
}

// R79 P76: an HTTP upstream proxy rule must carry the raw dial paths too. Before this only SOCKS5
// rules were honoured by dialOrigin; Repeater verbatim sends, group sends, WebSocket dials, TLS
// pass-through and Param Miner raw probes all went direct while the rule was enabled.
func TestHTTPUpstreamRuleCarriesRawDial(t *testing.T) {
	origin, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer origin.Close()
	go func() {
		for {
			c, err := origin.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				buf := make([]byte, 32)
				n, _ := c.Read(buf)
				_, _ = c.Write(buf[:n])
			}(c)
		}
	}()
	_, portStr, _ := net.SplitHostPort(origin.Addr().String())
	proxy := startFakeConnectProxy(t, "")
	wantAuth := basicAuthValue("u", "p")

	s := defaultSettings()
	s.UpstreamProxyRules = []UpstreamProxyRule{{Enabled: true, DestinationHost: "*", Protocol: "http", ProxyHost: "127.0.0.1", ProxyPort: proxy.port(), Username: "u", Password: "p"}}
	eng, store, _ := testEngine(t, s)
	defer store.Close()

	port := atoiTest(t, portStr)
	conn, err := eng.dialOrigin(context.Background(), "127.0.0.1", port, 5*time.Second, 0)
	if err != nil {
		t.Fatalf("dialOrigin through the HTTP upstream rule failed: %v", err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("ping\n")); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	buf := make([]byte, 5)
	if _, err := io.ReadFull(conn, buf); err != nil || string(buf) != "ping\n" {
		t.Fatalf("tunnel did not carry data: %q err=%v", string(buf), err)
	}
	seen := proxy.seen()
	if len(seen) != 1 || seen[0] != "127.0.0.1:"+portStr {
		t.Fatalf("upstream proxy did not see the CONNECT: %v", seen)
	}
	if got := proxy.authHeaders(); len(got) != 1 || got[0] != wantAuth {
		t.Fatalf("Proxy-Authorization not sent on the CONNECT: %v", got)
	}
}

// R79 P76: the uTLS dialer took its own path (dialTLSUnderlay) and consulted UpstreamProxyRules
// only, so with Settings → Network → Connections → SOCKS proxy switched on, every HTTPS request
// under a fingerprint profile went out on a direct connection instead of through the SOCKS proxy.
func TestSocksSectionCarriesFingerprintDial(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "fingerprint over socks ok")
	}))
	defer origin.Close()
	_, portStr, _ := net.SplitHostPort(strings.TrimPrefix(origin.URL, "https://"))
	socks := startFakeSocks(t, false, "", "", map[string]string{"origin.test": "127.0.0.1:" + portStr})

	s := defaultSettings()
	s.TLSFingerprint = "chrome"
	s.SocksProxyEnabled = true
	s.SocksProxyHost = "127.0.0.1"
	s.SocksProxyPort = socks.port()
	eng, store, _ := testEngine(t, s)
	defer store.Close()

	f, err := eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "origin.test", Port: atoiTest(t, portStr), Method: "GET", Path: "/fp"})
	if err != nil {
		t.Fatalf("SendRepeater: %v", err)
	}
	if f.Error != "" || f.Status != 200 {
		t.Fatalf("fingerprinted HTTPS through the SOCKS section: err=%q status=%d", f.Error, f.Status)
	}
	if !strings.Contains(string(f.Response.Bytes()), "fingerprint over socks ok") {
		t.Fatalf("body = %q", string(f.Response.Bytes()))
	}
	seen := socks.seen()
	if len(seen) == 0 || seen[0] != "origin.test:"+portStr {
		t.Fatalf("SOCKS proxy did not see the CONNECT: %v", seen)
	}
}

// R79 P76: also with a SOCKS5 *rule* (not the section) the fingerprint dialer must stay inside the
// tunnel — and a destination the rule does not match still goes direct.
func TestFingerprintDialSocksRuleOnly(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "rule ok")
	}))
	defer origin.Close()
	_, portStr, _ := net.SplitHostPort(strings.TrimPrefix(origin.URL, "https://"))
	socks := startFakeSocks(t, false, "", "", map[string]string{"rule.test": "127.0.0.1:" + portStr})

	s := defaultSettings()
	s.TLSFingerprint = "chrome"
	s.UpstreamProxyRules = []UpstreamProxyRule{{Enabled: true, DestinationHost: "rule.test", Protocol: "socks5", ProxyHost: "127.0.0.1", ProxyPort: socks.port()}}
	eng, store, _ := testEngine(t, s)
	defer store.Close()

	f, err := eng.SendRepeater(RepeaterRequest{Scheme: "https", Host: "rule.test", Port: atoiTest(t, portStr), Method: "GET", Path: "/"})
	if err != nil {
		t.Fatalf("SendRepeater: %v", err)
	}
	if f.Error != "" || f.Status != 200 {
		t.Fatalf("err=%q status=%d", f.Error, f.Status)
	}
	if seen := socks.seen(); len(seen) == 0 || seen[0] != "rule.test:"+portStr {
		t.Fatalf("SOCKS5 rule did not carry the fingerprinted dial: %v", seen)
	}
}

// R79 P76: "Open browser" passed the listener address straight to Chromium, so a project bound to
// 0.0.0.0 handed --proxy-server=http://0.0.0.0:8080 to the browser and every page failed with
// ERR_PROXY_CONNECTION_FAILED. The browser gets loopback instead.
func TestBrowserProxyAddrWildcard(t *testing.T) {
	cases := map[string]string{
		"0.0.0.0:8080":   "127.0.0.1:8080",
		"[::]:8080":      "127.0.0.1:8080",
		"127.0.0.1:8080": "127.0.0.1:8080",
		"10.10.1.5:8081": "10.10.1.5:8081",
		"":               "",
		"not-an-addr":    "not-an-addr",
	}
	for in, want := range cases {
		if got := browserProxyAddr(in); got != want {
			t.Fatalf("browserProxyAddr(%q) = %q, want %q", in, got, want)
		}
	}
	args := strings.Join(proxyBrowserArgs("0.0.0.0:8080", "", "", ""), " ")
	if !strings.Contains(args, "--proxy-server=http://127.0.0.1:8080") {
		t.Fatalf("--proxy-server for a wildcard listener is not loopback: %s", args)
	}
}

// basicAuthValue is the value of a Basic Authorization header for user:pass.
func basicAuthValue(user, pass string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass))
}

func atoiTest(t *testing.T, s string) int {
	t.Helper()
	n, err := strconv.Atoi(s)
	if err != nil {
		t.Fatalf("not a port: %q: %v", s, err)
	}
	return n
}
