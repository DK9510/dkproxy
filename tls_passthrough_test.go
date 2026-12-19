package main

import (
	"bufio"
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// TestTLSPassThroughRules covers R67 rule matching/normalisation in isolation.
func TestTLSPassThroughRules(t *testing.T) {
	s := Settings{TlsPassThroughRules: []TlsPassThroughRule{
		{Enabled: true, HostPattern: `\.bank\.example$`, Port: 443},
		{Enabled: true, HostPattern: `^10\.\d+\.\d+\.\d+$`},
		{Enabled: false, HostPattern: `disabled\.test`, Port: 0},
	}}
	if !tlsPassThroughMatches(s, "secure.bank.example", "", 443) {
		t.Fatalf("host regex + port 443 should match")
	}
	if tlsPassThroughMatches(s, "secure.bank.example", "", 8443) {
		t.Fatalf("port mismatch should not match")
	}
	if !tlsPassThroughMatches(s, "10.1.2.3", "", 443) {
		t.Fatalf("regex IP match with port 0 should match any port")
	}
	if tlsPassThroughMatches(s, "disabled.test", "", 443) {
		t.Fatalf("disabled rule should not match")
	}
	if !tlsPassThroughMatches(s, "203.0.113.9", "secure.bank.example", 443) {
		t.Fatalf("SNI host should be matched when CONNECT host is an IP")
	}
	if tlsPassThroughMatches(s, "example.com", "", 443) {
		t.Fatalf("unrelated host should not match")
	}
	s2 := Settings{TlsPassThroughRules: []TlsPassThroughRule{{Enabled: true, HostPattern: "intranet[bad", Port: 0}}}
	if !tlsPassThroughMatches(s2, "my-intranet[bad-host.test", "", 1) {
		t.Fatalf("invalid regex should fall back to literal substring matching")
	}
	n := normalizeTlsPassThroughRules([]TlsPassThroughRule{
		{Enabled: true, HostPattern: "  example\\.com  ", Port: 443},
		{Enabled: true, HostPattern: "   ", Port: 443},
		{Enabled: true, HostPattern: "x.test", Port: -5},
		{Enabled: true, HostPattern: "y.test", Port: 70000},
	})
	if len(n) != 3 {
		t.Fatalf("normalize should drop empty host pattern, got %d: %+v", len(n), n)
	}
	if n[0].HostPattern != `example\.com` || n[1].Port != 0 || n[2].Port != 0 {
		t.Fatalf("normalize wrong: %+v", n)
	}
}

func proxyConnectTLS(t *testing.T, proxyAddr, hostPort string, cfg *tls.Config) (*tls.Conn, error) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", proxyAddr, 5*time.Second)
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
	_ = conn.SetReadDeadline(time.Time{})
	if resp.StatusCode != 200 {
		conn.Close()
		t.Fatalf("CONNECT status = %d", resp.StatusCode)
	}
	c := tls.Client(&bufferedConn{Conn: conn, r: br}, cfg)
	err = c.Handshake()
	return c, err
}

func tlsGetOver(t *testing.T, c *tls.Conn, hostPort, path string) (int, string) {
	t.Helper()
	_ = c.SetDeadline(time.Now().Add(8 * time.Second))
	if _, err := fmt.Fprintf(c, "GET %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", path, hostPort); err != nil {
		t.Fatalf("write GET: %v", err)
	}
	resp, err := http.ReadResponse(bufio.NewReader(c), &http.Request{Method: "GET"})
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// TestTLSPassThroughThroughProxy covers R67 end-to-end against a real local TLS origin.
func TestTLSPassThroughThroughProxy(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "tls-origin:"+r.URL.Path)
	}))
	defer origin.Close()
	ta := origin.Listener.Addr().(*net.TCPAddr)
	hostPort := ta.String()
	origCert := origin.Certificate()

	eng, store, _ := testEngine(t, defaultSettings())

	// 1. default: MITM
	c, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatalf("MITM handshake failed: %v", err)
	}
	pc := c.ConnectionState().PeerCertificates
	if len(pc) == 0 || bytes.Equal(pc[0].Raw, origCert.Raw) {
		t.Fatalf("default (no rule) should MITM with a forged cert, not the origin cert")
	}
	st, body := tlsGetOver(t, c, hostPort, "/mitm")
	c.Close()
	if st != 200 || body != "tls-origin:/mitm" {
		t.Fatalf("MITM GET failed: %d %q", st, body)
	}
	if flows, _, _ := store.ListFlowsBySource("proxy", 20, 0, "/mitm"); len(flows) != 1 {
		t.Fatalf("MITM traffic should be recorded in history, got %d flows", len(flows))
	}

	// 2. rule match: raw pass-through, client sees the origin certificate itself
	s := eng.Settings()
	s.TlsPassThroughRules = []TlsPassThroughRule{{Enabled: true, HostPattern: `127\.0\.0\.1`, Port: ta.Port}}
	eng.UpdateSettings(s)
	c2, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatalf("pass-through handshake failed: %v", err)
	}
	pc2 := c2.ConnectionState().PeerCertificates
	if len(pc2) == 0 || !bytes.Equal(pc2[0].Raw, origCert.Raw) {
		t.Fatalf("pass-through client should see the origin's own certificate")
	}
	st, body = tlsGetOver(t, c2, hostPort, "/pt")
	c2.Close()
	if st != 200 || body != "tls-origin:/pt" {
		t.Fatalf("pass-through GET failed: %d %q", st, body)
	}
	time.Sleep(100 * time.Millisecond)
	if flows, _, _ := store.ListFlowsBySource("proxy", 20, 0, "/pt"); len(flows) != 0 {
		t.Fatalf("pass-through traffic should not be recorded in history, got %d flows", len(flows))
	}
	s = eng.Settings()
	s.TlsPassThroughRules = []TlsPassThroughRule{{Enabled: true, HostPattern: `127\.0\.0\.1`, Port: 9999}}
	eng.UpdateSettings(s)
	c3, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatalf("handshake for rule-port-mismatch check failed: %v", err)
	}
	if bytes.Equal(c3.ConnectionState().PeerCertificates[0].Raw, origCert.Raw) {
		t.Fatalf("port mismatch should MITM rather than pass through")
	}
	c3.Close()

	// 3. auto-on-fail: client rejects forged cert -> host:port auto-added -> retry passes through
	s = eng.Settings()
	s.TlsPassThroughRules = nil
	s.TlsPassThroughAutoOnFail = true
	eng.UpdateSettings(s)
	rejectOnce := &tls.Config{
		InsecureSkipVerify: true,
		VerifyPeerCertificate: func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
			return errors.New("client does not trust dkproxy CA")
		},
	}
	if c4, err := proxyConnectTLS(t, eng.Addr(), hostPort, rejectOnce); err == nil {
		c4.Close()
		t.Fatalf("first attempt with rejecting client should fail the handshake")
	}
	deadline := time.Now().Add(3 * time.Second)
	var added []TlsPassThroughRule
	for time.Now().Before(deadline) {
		added = eng.Settings().TlsPassThroughRules
		if len(added) > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if len(added) != 1 || !added[0].Enabled || added[0].Port != ta.Port || !strings.Contains(added[0].HostPattern, "127") {
		t.Fatalf("auto-on-fail should add a host:port pass-through rule, got %+v", added)
	}
	c5, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatalf("retry after auto-add failed: %v", err)
	}
	if !bytes.Equal(c5.ConnectionState().PeerCertificates[0].Raw, origCert.Raw) {
		t.Fatalf("retry after auto-add should pass through (origin cert expected)")
	}
	st, body = tlsGetOver(t, c5, hostPort, "/retry")
	c5.Close()
	if st != 200 || body != "tls-origin:/retry" {
		t.Fatalf("retry GET failed: %d %q", st, body)
	}

	// 4. auto-on-fail disabled: rejection does not add a rule
	s = eng.Settings()
	s.TlsPassThroughRules = nil
	s.TlsPassThroughAutoOnFail = false
	eng.UpdateSettings(s)
	if c6, err := proxyConnectTLS(t, eng.Addr(), hostPort, rejectOnce); err == nil {
		c6.Close()
		t.Fatalf("handshake with rejecting client should fail when auto-add is off")
	}
	time.Sleep(250 * time.Millisecond)
	if got := eng.Settings().TlsPassThroughRules; len(got) != 0 {
		t.Fatalf("auto-add disabled should not add rules, got %+v", got)
	}
}
