package main

// R79 P45 — Burp's "Edit proxy listener" dialog tabs that shape the TLS the listener speaks:
// Certificate (four modes), TLS protocols (default or custom set) and HTTP (allow HTTP/2).

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// mitmLeaf hands back the leaf certificate the listener presents for a CONNECT to hostPort with the
// given SNI, over a real TLS handshake.
func mitmLeaf(t *testing.T, proxyAddr, hostPort, sni string) *x509.Certificate {
	t.Helper()
	c, err := proxyConnectTLS(t, proxyAddr, hostPort, &tls.Config{ServerName: sni, InsecureSkipVerify: true})
	if err != nil {
		t.Fatalf("MITM handshake for %s: %v", sni, err)
	}
	defer c.Close()
	st := c.ConnectionState()
	if len(st.PeerCertificates) == 0 {
		t.Fatalf("no peer certificate presented")
	}
	return st.PeerCertificates[0]
}

func TestListenerCertificateModes(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "cert-mode:"+r.URL.Path)
	}))
	defer origin.Close()
	hostPort := origin.Listener.Addr().(*net.TCPAddr).String()

	eng, _, ca := testEngine(t, defaultSettings())
	caCert, err := x509.ParseCertificate(ca.CertDER())
	if err != nil {
		t.Fatalf("parse CA: %v", err)
	}

	// 1. default: Generate CA-signed per-host certificates
	leaf := mitmLeaf(t, eng.Addr(), hostPort, "perhost.example")
	if leaf.Issuer.CommonName != caCert.Subject.CommonName {
		t.Fatalf("default mode: leaf issuer %q is not the dkproxy CA %q", leaf.Issuer.CommonName, caCert.Subject.CommonName)
	}
	if leaf.Subject.CommonName != "perhost.example" {
		t.Fatalf("default mode: leaf CN = %q, want the SNI host", leaf.Subject.CommonName)
	}
	c, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{ServerName: "perhost.example", InsecureSkipVerify: true})
	if err != nil {
		t.Fatalf("default mode handshake: %v", err)
	}
	if st, body := tlsGetOver(t, c, hostPort, "/perhost"); st != 200 || body != "cert-mode:/perhost" {
		t.Fatalf("default mode request failed: %d %q", st, body)
	}
	c.Close()

	// 2. Use a self-signed certificate
	s := eng.Settings()
	s.ProxyListenerCertMode = proxyListenerCertSelfSign
	eng.UpdateSettings(s)
	selfLeaf := mitmLeaf(t, eng.Addr(), hostPort, "selfsigned.example")
	if selfLeaf.Issuer.CommonName != selfLeaf.Subject.CommonName || selfLeaf.Subject.CommonName != "selfsigned.example" {
		t.Fatalf("self-signed mode: certificate is not self-signed for the host: issuer=%q subject=%q", selfLeaf.Issuer.CommonName, selfLeaf.Subject.CommonName)
	}
	// it must NOT be signed by the dkproxy CA — that is the difference from the default
	if bytes.Equal(selfLeaf.RawIssuer, caCert.RawSubject) {
		t.Fatalf("self-signed mode: leaf issuer equals the CA subject")
	}

	// 3. Generate a CA-signed certificate with a specific hostname
	s = eng.Settings()
	s.ProxyListenerCertMode = proxyListenerCertFixed
	s.ProxyListenerCertHostname = "fixed.example"
	eng.UpdateSettings(s)
	fixedLeaf := mitmLeaf(t, eng.Addr(), hostPort, "anything.test")
	if fixedLeaf.Subject.CommonName != "fixed.example" {
		t.Fatalf("fixed-hostname mode: CN = %q, want fixed.example for any SNI", fixedLeaf.Subject.CommonName)
	}
	if fixedLeaf.Issuer.CommonName != caCert.Subject.CommonName {
		t.Fatalf("fixed-hostname mode: leaf should still be CA-signed, issuer = %q", fixedLeaf.Issuer.CommonName)
	}

	// 4. Use a custom certificate (PEM certificate + private key)
	dir := t.TempDir()
	certPath, keyPath, customDER := writeTestLeafCert(t, dir, "custom.example")
	resetCustomListenerCertCache()
	s = eng.Settings()
	s.ProxyListenerCertMode = proxyListenerCertCustom
	s.ProxyListenerCertFile = certPath
	s.ProxyListenerKeyFile = keyPath
	eng.UpdateSettings(s)
	customLeaf := mitmLeaf(t, eng.Addr(), hostPort, "whatever.test")
	if customLeaf.Subject.CommonName != "custom.example" || !bytes.Equal(customLeaf.Raw, customDER) {
		t.Fatalf("custom mode: presented certificate is not the configured one (CN=%q)", customLeaf.Subject.CommonName)
	}
	// and a request still flows through the custom-cert tunnel
	cc, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{ServerName: "whatever.test", InsecureSkipVerify: true})
	if err != nil {
		t.Fatalf("custom mode handshake: %v", err)
	}
	if st, body := tlsGetOver(t, cc, hostPort, "/custom"); st != 200 || body != "cert-mode:/custom" {
		t.Fatalf("custom mode request failed: %d %q", st, body)
	}
	cc.Close()

	// 5. a broken custom configuration must fail loudly (event log), not silently fall back
	s.ProxyListenerCertFile = filepath.Join(dir, "missing.pem")
	eng.UpdateSettings(s)
	resetCustomListenerCertCache()
	if _, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{ServerName: "whatever.test", InsecureSkipVerify: true}); err == nil {
		t.Fatalf("a missing custom certificate must fail the handshake")
	}
	logs := strings.Join(eng.Logs(), "\n")
	if !strings.Contains(logs, "listener TLS config error") {
		t.Fatalf("missing custom certificate should be logged: %s", logs)
	}
}

// writeTestLeafCert creates a self-signed ECDSA certificate + key as PEM files and returns the paths
// and the DER bytes.
func writeTestLeafCert(t *testing.T, dir, cn string) (string, string, []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(4242),
		Subject:      pkix.Name{CommonName: cn, Organization: []string{"dkproxy test"}},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{cn},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	certPath := filepath.Join(dir, "listener-cert.pem")
	keyPath := filepath.Join(dir, "listener-key.pem")
	if err := os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		t.Fatalf("write cert: %v", err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatalf("write key: %v", err)
	}
	return certPath, keyPath, der
}

func TestListenerTLSProtocols(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "proto-ok")
	}))
	defer origin.Close()
	hostPort := origin.Listener.Addr().(*net.TCPAddr).String()

	// the pure range helper
	if lo, hi := listenerProtocolRange(Settings{}); lo != tls.VersionTLS12 || hi != tls.VersionTLS13 {
		t.Fatalf("default range should be TLS 1.2-1.3, got %s-%s", tlsVersionLabel(lo), tlsVersionLabel(hi))
	}
	s := Settings{ProxyListenerTLSCustom: true, ProxyListenerProtocols: []string{"1.3", "1.1"}}
	if lo, hi := listenerProtocolRange(s); lo != tls.VersionTLS11 || hi != tls.VersionTLS13 {
		t.Fatalf("custom {1.1,1.3} range = %s-%s", tlsVersionLabel(lo), tlsVersionLabel(hi))
	}
	s = Settings{ProxyListenerTLSCustom: true, ProxyListenerProtocols: []string{"tlsv1.1", " 1.1 ", "bogus"}}
	if lo, hi := listenerProtocolRange(s); lo != tls.VersionTLS11 || hi != tls.VersionTLS11 {
		t.Fatalf("custom {1.1} range = %s-%s", tlsVersionLabel(lo), tlsVersionLabel(hi))
	}
	if lo, hi := listenerProtocolRange(Settings{ProxyListenerTLSCustom: true}); lo != tls.VersionTLS12 || hi != tls.VersionTLS13 {
		t.Fatalf("custom with nothing ticked should fall back to the default range")
	}
	if got := normalizeProxyListenerProtocols([]string{"TLSv1", "1.0", "1.3", "1.1", "1.2", "x"}); strings.Join(got, ",") != "1.0,1.1,1.2,1.3" {
		t.Fatalf("normalize protocols = %v", got)
	}

	eng, _, _ := testEngine(t, defaultSettings())
	s = eng.Settings()
	s.ProxyListenerTLSCustom = false
	eng.UpdateSettings(s)
	// default (TLS 1.2-1.3): a TLS 1.1-only client is refused
	if c, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{ServerName: "proto.test", InsecureSkipVerify: true, MaxVersion: tls.VersionTLS11, CipherSuites: legacyListenerCipherSuites}); err == nil {
		c.Close()
		t.Fatalf("default protocols must refuse a TLS 1.1 client")
	}
	// a TLS 1.3 client works
	c13, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{ServerName: "proto.test", InsecureSkipVerify: true, MinVersion: tls.VersionTLS13, MaxVersion: tls.VersionTLS13})
	if err != nil {
		t.Fatalf("TLS 1.3 client should work with the default range: %v", err)
	}
	if st, body := tlsGetOver(t, c13, hostPort, "/tls13"); st != 200 || body != "proto-ok" {
		t.Fatalf("TLS 1.3 request failed: %d %q", st, body)
	}
	c13.Close()

	// custom {1.1,1.2}: TLS 1.1 is now accepted (ECDHE_ECDSA CBC suite, our leaf key is ECDSA) and
	// TLS 1.3 is refused
	s.ProxyListenerTLSCustom = true
	s.ProxyListenerProtocols = []string{"1.1", "1.2"}
	eng.UpdateSettings(s)
	c11, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{
		ServerName:         "proto.test",
		InsecureSkipVerify: true,
		MinVersion:         tls.VersionTLS11,
		MaxVersion:         tls.VersionTLS11,
		CipherSuites:       []uint16{tls.TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA, tls.TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA},
	})
	if err != nil {
		t.Fatalf("custom protocols {1.1,1.2} should accept a TLS 1.1 client: %v", err)
	}
	if v := c11.ConnectionState().Version; v != tls.VersionTLS11 {
		t.Fatalf("negotiated version = %s, want TLS 1.1", tlsVersionLabel(v))
	}
	if st, body := tlsGetOver(t, c11, hostPort, "/tls11"); st != 200 || body != "proto-ok" {
		t.Fatalf("TLS 1.1 request failed: %d %q", st, body)
	}
	c11.Close()
	if c, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{ServerName: "proto.test", InsecureSkipVerify: true, MinVersion: tls.VersionTLS13, MaxVersion: tls.VersionTLS13}); err == nil {
		c.Close()
		t.Fatalf("custom protocols {1.1,1.2} must refuse a TLS 1.3 client")
	}
}

func TestListenerHTTP2Option(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "h2-origin:%s:%s", r.Proto, r.URL.Path)
	}))
	defer origin.Close()
	hostPort := origin.Listener.Addr().(*net.TCPAddr).String()

	eng, store, _ := testEngine(t, defaultSettings())
	s := eng.Settings()
	if !s.ProxyListenerAllowsHTTP2() {
		t.Fatalf("Allow clients to use HTTP/2 must default to on (Burp's default)")
	}

	// 1. an h2-capable client gets h2 on the intercepted connection and its request is forwarded
	tr := &http.Transport{
		ForceAttemptHTTP2: true,
		DialTLSContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			c, err := proxyConnectTLS(t, eng.Addr(), hostPort, &tls.Config{ServerName: "h2.test", InsecureSkipVerify: true, NextProtos: []string{"h2", "http/1.1"}})
			if err != nil {
				return nil, err
			}
			return c, nil
		},
		TLSClientConfig: &tls.Config{ServerName: "h2.test", InsecureSkipVerify: true, NextProtos: []string{"h2", "http/1.1"}},
	}
	req, _ := http.NewRequest("GET", "https://h2.test/over-h2", nil)
	resp, err := tr.RoundTrip(req)
	if err != nil {
		t.Fatalf("h2 request through the listener failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.ProtoMajor != 2 {
		t.Fatalf("client should have spoken HTTP/2 to the listener, got %s", resp.Proto)
	}
	if resp.StatusCode != 200 || string(body) != "h2-origin:HTTP/1.1:/over-h2" {
		t.Fatalf("h2 request body wrong: %d %q", resp.StatusCode, string(body))
	}
	tr.CloseIdleConnections()
	flows, _, err := store.ListFlows(20, 0, "")
	if err != nil {
		t.Fatalf("ListFlows: %v", err)
	}
	found := false
	for _, f := range flows {
		if f.Path == "/over-h2" && f.Scheme == "https" {
			found = true
		}
	}
	if !found {
		t.Fatalf("the HTTP/2 request should be stored like any other flow: %+v", flows)
	}

	// 2. with HTTP/2 switched off the listener only offers http/1.1
	s = eng.Settings()
	off := false
	s.ProxyListenerHTTP2 = &off
	eng.UpdateSettings(s)
	conn, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
	if err != nil {
		t.Fatalf("dial proxy: %v", err)
	}
	if _, err := fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", hostPort, hostPort); err != nil {
		t.Fatalf("CONNECT: %v", err)
	}
	br := bufio.NewReader(conn)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := http.ReadResponse(br, &http.Request{Method: "CONNECT"}); err != nil {
		t.Fatalf("CONNECT response: %v", err)
	}
	c := tls.Client(&bufferedConn{Conn: conn, r: br}, &tls.Config{ServerName: "h2.test", InsecureSkipVerify: true, NextProtos: []string{"h2", "http/1.1"}})
	if err := c.Handshake(); err != nil {
		t.Fatalf("handshake with HTTP/2 off: %v", err)
	}
	defer c.Close()
	if p := c.ConnectionState().NegotiatedProtocol; p != "http/1.1" {
		t.Fatalf("with Allow clients to use HTTP/2 off the listener must negotiate http/1.1, got %q", p)
	}
}

func TestListenerDialogSettingsNormalize(t *testing.T) {
	cases := map[string]string{
		"":                   proxyListenerCertPerHost,
		"garbage":            proxyListenerCertPerHost,
		"Self-Signed":        proxyListenerCertSelfSign,
		"selfsigned":         proxyListenerCertSelfSign,
		"fixed":              proxyListenerCertFixed,
		"hostname":           proxyListenerCertFixed,
		"custom":             proxyListenerCertCustom,
		"custom-certificate": proxyListenerCertCustom,
	}
	for in, want := range cases {
		if got := normalizeProxyListenerCertMode(in); got != want {
			t.Fatalf("normalizeProxyListenerCertMode(%q) = %q, want %q", in, got, want)
		}
	}
	s := normalizeSettings(Settings{ProxyListenerCertHostname: "  Fixed.Example  ", ProxyListenerCertFile: " /tmp/c.pem ", ProxyListenerKeyFile: " /tmp/k.pem "})
	if s.ProxyListenerCertHostname != "Fixed.Example" || s.ProxyListenerCertFile != "/tmp/c.pem" || s.ProxyListenerKeyFile != "/tmp/k.pem" {
		t.Fatalf("normalizeSettings trimmed fields wrong: %+v", s)
	}
	if s := normalizeSettings(Settings{}); strings.Join(s.ProxyListenerProtocols, ",") != "1.2,1.3" || s.ProxyListenerCertMode != proxyListenerCertPerHost || !s.ProxyListenerAllowsHTTP2() {
		t.Fatalf("normalizeSettings defaults wrong: mode=%q protos=%v http2=%v", s.ProxyListenerCertMode, s.ProxyListenerProtocols, s.ProxyListenerHTTP2)
	}
	if s := normalizeSettings(Settings{ProxyListenerTLSCustom: true}); strings.Join(s.ProxyListenerProtocols, ",") != "1.2,1.3" {
		t.Fatalf("custom TLS with an empty list should normalise to the default pair, got %v", s.ProxyListenerProtocols)
	}
	line := DescribeListenerTLS(Settings{ProxyListenerCertMode: proxyListenerCertFixed, ProxyListenerCertHostname: "fixed.example", ProxyListenerHTTP2: boolPtr(true)})
	if !strings.Contains(line, "fixed.example") || !strings.Contains(line, "TLS 1.2–1.3") || !strings.Contains(line, "HTTP/2 allowed") {
		t.Fatalf("DescribeListenerTLS = %q", line)
	}
	if line := DescribeListenerTLS(Settings{ProxyListenerCertMode: proxyListenerCertSelfSign, ProxyListenerHTTP2: boolPtr(false)}); !strings.Contains(line, "self-signed") || !strings.Contains(line, "HTTP/1.1 only") {
		t.Fatalf("DescribeListenerTLS (self-signed, h1) = %q", line)
	}
}
