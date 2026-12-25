package main

// R79 P48 — Burp's Intruder target options: "Update Host header to match target" and "Set the SNI for
// the TLS handshake to the same value as the Host header".

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// tlsOrigin starts a TLS HTTP origin that records the SNI of every ClientHello and the Host header it
// received. Its certificate is self-signed for *.example so the proxy's InsecureSkipVerify path can
// complete the handshake whatever SNI is offered.
func tlsOrigin(t *testing.T, label string) (host string, port int, sni func() []string, hosts func() []string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(9001),
		Subject:      pkix.Name{CommonName: "vhost.example"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"vhost.example", "other.example", "localhost"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	cert := tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}

	var mu sync.Mutex
	var snis, gotHosts []string
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{
		GetCertificate: func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
			mu.Lock()
			snis = append(snis, hello.ServerName)
			mu.Unlock()
			return &cert, nil
		},
	})
	if err != nil {
		t.Fatalf("tls listen: %v", err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotHosts = append(gotHosts, r.Host)
		mu.Unlock()
		fmt.Fprintf(w, "%s:%s:%s", label, r.Host, r.URL.RequestURI())
	})}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	addr := ln.Addr().(*net.TCPAddr)
	return addr.IP.String(), addr.Port, func() []string {
			mu.Lock()
			defer mu.Unlock()
			return append([]string{}, snis...)
		}, func() []string {
			mu.Lock()
			defer mu.Unlock()
			return append([]string{}, gotHosts...)
		}
}

// TestIntruderUpdateHostHeaderToMatchTarget: with the option on, every attack request's Host header
// becomes the target authority (host:port for a non-default port) whatever the template said; with
// it off the template's own Host header is sent unchanged.
func TestIntruderUpdateHostHeaderToMatchTarget(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := newHostOptOrigin(t, "plain")
	host, port := hostOptOriginPort(t, origin)
	authority := fmt.Sprintf("%s:%d", host, port)

	run := func(opts IntruderOptions) IntruderResponse {
		opts.AttackType = "sniper"
		opts.Concurrency = 1
		opts.MaxRequests = 10
		opts.PayloadSets = []PayloadSet{{Type: "list", Values: []string{"a", "b"}}}
		return eng.RunIntruder(IntruderAttack{
			Request: IntruderRequest{
				Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/host-opt/~p~",
				Headers: []Header{{Name: "Host", Value: "wrong.example"}},
			},
			Options: opts,
		})
	}

	// option off (default): the template's Host header is sent as written
	// R79 P49: every attack starts with the baseline request, so each run adds one row.
	resp := run(IntruderOptions{})
	if resp.Error != "" || len(resp.Results) != 3 {
		t.Fatalf("attack (off) failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	if got := hostOptOriginHosts(origin); len(got) != 3 || got[0] != "wrong.example" || got[1] != "wrong.example" || got[2] != "wrong.example" {
		t.Fatalf("option off should keep the template Host header, origin saw %v", got)
	}

	// option on: the Host header is rewritten to host:port for every request
	resp = run(IntruderOptions{UpdateHostHeader: true})
	if resp.Error != "" || len(resp.Results) != 3 {
		t.Fatalf("attack (on) failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	for i, r := range resp.Results {
		if r.Error != "" || r.Status != 200 {
			t.Fatalf("result %d failed: %+v", i, r)
		}
	}
	got := hostOptOriginHosts(origin)
	if len(got) != 6 || got[3] != authority || got[4] != authority || got[5] != authority {
		t.Fatalf("option on should send Host %q, origin saw %v", authority, got)
	}
}

// TestIntruderUpdateHostHeaderAddsMissingHeader: a template with no Host header at all gets one.
func TestIntruderUpdateHostHeaderAddsMissingHeader(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := newHostOptOrigin(t, "nohost")
	host, port := hostOptOriginPort(t, origin)
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: "/add/~p~"},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, UpdateHostHeader: true,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"only"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 2 || payloadResults(resp)[0].Status != 200 {
		t.Fatalf("attack failed: err=%q results=%+v", resp.Error, resp.Results)
	}
	want := fmt.Sprintf("%s:%d", host, port)
	if got := hostOptOriginHosts(origin); len(got) != 2 || got[0] != want || got[1] != want {
		t.Fatalf("a missing Host header should be added as %q, origin saw %v", want, got)
	}
}

// TestIntruderSNIFromHostHeader: with "Set the SNI ... to the same value as the Host header" the
// upstream TLS handshake carries the request's Host header as SNI (port stripped), while the dial
// target and the Host header itself stay as the template wrote them.
func TestIntruderSNIFromHostHeader(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	host, port, snis, hosts := tlsOrigin(t, "sni")

	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/sni",
			Headers: []Header{{Name: "Host", Value: "~p~.vhost.example"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, SNIHostHeader: true,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"one", "two"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 3 { // R79 P49: baseline + 2 payloads
		t.Fatalf("attack failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	for i, r := range resp.Results {
		if r.Error != "" || r.Status != 200 {
			t.Fatalf("result %d failed: %+v", i, r)
		}
	}
	gotS := snis()
	// the baseline handshake uses the template's Host header verbatim (marker included)
	if len(gotS) < 3 || gotS[0] != "~p~.vhost.example" || gotS[1] != "one.vhost.example" || gotS[2] != "two.vhost.example" {
		t.Fatalf("SNI should follow the Host header, saw %v", gotS)
	}
	gotH := hosts()
	if len(gotH) < 3 || gotH[0] != "~p~.vhost.example" || gotH[1] != "one.vhost.example" || gotH[2] != "two.vhost.example" {
		t.Fatalf("Host header should be unchanged, origin saw %v", gotH)
	}

	// default (option off): the SNI is the dial target host, not the Host header
	mark := len(snis())
	resp = eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/sni-off/~p~",
			Headers: []Header{{Name: "Host", Value: "off.vhost.example"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"x"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 2 || payloadResults(resp)[0].Error != "" {
		t.Fatalf("attack (off) failed: err=%q results=%+v", resp.Error, resp.Results)
	}
	// A TLS handshake only happens on a new connection (the baseline and the payload share one
	// transport when they use the same SNI), so look at the handshakes this attack added.
	added := snis()[mark:]
	if len(added) < 1 {
		t.Fatalf("expected at least one handshake for the option-off attack, saw %v", snis())
	}
	// 127.0.0.1 is an IP literal: Go sends no SNI extension at all for an IP host name
	for _, s := range added {
		if s != "" {
			t.Fatalf("with the option off the SNI should be the dial target (an IP literal sends no SNI), got %v", added)
		}
	}

	// a Host header carrying a port loses it for the SNI
	mark = len(snis())
	resp = eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/sni-port/~p~",
			Headers: []Header{{Name: "Host", Value: "withport.vhost.example:8443"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, SNIHostHeader: true,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"y"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 2 || payloadResults(resp)[0].Error != "" {
		t.Fatalf("attack (host:port) failed: err=%q results=%+v", resp.Error, resp.Results)
	}
	added = snis()[mark:]
	if len(added) < 1 || added[0] != "withport.vhost.example" {
		t.Fatalf("SNI from a Host header with a port should drop the port, got %v", added)
	}
}

// TestIntruderHostOptionsTogether: both options on → the Host header is the target authority and the
// SNI follows it (an IP literal target therefore sends no SNI), and the dial target never changes.
func TestIntruderHostOptionsTogether(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	host, port, snis, hosts := tlsOrigin(t, "both")
	resp := eng.RunIntruder(IntruderAttack{
		Request: IntruderRequest{Scheme: "https", Host: host, Port: port, Method: "GET", Path: "/both/~p~",
			Headers: []Header{{Name: "Host", Value: "ignored.example"}}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10,
			UpdateHostHeader: true, SNIHostHeader: true,
			PayloadSets: []PayloadSet{{Type: "list", Values: []string{"z"}}}},
	})
	if resp.Error != "" || len(resp.Results) != 2 || payloadResults(resp)[0].Error != "" || payloadResults(resp)[0].Status != 200 {
		t.Fatalf("attack failed: err=%q results=%+v", resp.Error, resp.Results)
	}
	want := fmt.Sprintf("%s:%d", host, port)
	if got := hosts(); len(got) != 2 || got[0] != want || got[1] != want {
		t.Fatalf("Host header should be the target authority %q, origin saw %v", want, got)
	}
	gotS := snis()
	if len(gotS) < 1 {
		t.Fatalf("expected at least one handshake, saw %v", gotS)
	}
	for _, s := range gotS {
		if s != "" {
			t.Fatalf("SNI follows the Host header, which is the IP literal %q → no SNI extension, saw %v", host, gotS)
		}
	}
}

func TestIntruderHostAuthorityAndSNIHelpers(t *testing.T) {
	cases := []struct {
		scheme, host string
		port         int
		want         string
	}{
		{"http", "example.com", 80, "example.com"},
		{"http", "example.com", 8080, "example.com:8080"},
		{"https", "example.com", 443, "example.com"},
		{"https", "example.com", 8443, "example.com:8443"},
		{"http", "example.com", 0, "example.com"},
		{"https", "example.com", 0, "example.com"},
		{"https", "::1", 8443, "[::1]:8443"},
	}
	for _, c := range cases {
		if got := intruderHostAuthority(c.scheme, c.host, c.port); got != c.want {
			t.Fatalf("intruderHostAuthority(%q, %q, %d) = %q, want %q", c.scheme, c.host, c.port, got, c.want)
		}
	}
	sniCases := map[string]string{
		"":                              "",
		"   ":                           "",
		"vhost.example":                 "vhost.example",
		"VHost.Example":                 "VHost.Example",
		"vhost.example:8443":            "vhost.example",
		"[2001:db8::1]":                 "2001:db8::1",
		"[2001:db8::1]:8443":            "2001:db8::1",
		"bad/header":                    "",
		"host with space":               "",
		"evil.example\r\nX-Injected: 1": "",
	}
	for in, want := range sniCases {
		if got := intruderSNIHostValue(in); got != want {
			t.Fatalf("intruderSNIHostValue(%q) = %q, want %q", in, got, want)
		}
	}
	// applyIntruderHostOptions rewrites an existing Host header and adds a missing one
	req := &IntruderRequest{Scheme: "https", Host: "target.example", Port: 8443, Headers: []Header{{Name: "host", Value: "old.example"}}}
	if sni := applyIntruderHostOptions(req, IntruderOptions{UpdateHostHeader: true, SNIHostHeader: true}); sni != "target.example" || req.Headers[0].Value != "target.example:8443" {
		t.Fatalf("apply wrong: sni=%q headers=%v", sni, req.Headers)
	}
	req2 := &IntruderRequest{Scheme: "http", Host: "target.example", Port: 80, Headers: []Header{{Name: "X-A", Value: "1"}}}
	if sni := applyIntruderHostOptions(req2, IntruderOptions{UpdateHostHeader: true}); sni != "" || len(req2.Headers) != 2 || req2.Headers[0].Name != "Host" || req2.Headers[0].Value != "target.example" {
		t.Fatalf("apply (added Host) wrong: sni=%q headers=%v", sni, req2.Headers)
	}
	// neither option → nothing changes
	req3 := &IntruderRequest{Scheme: "https", Host: "target.example", Port: 8443, Headers: []Header{{Name: "Host", Value: "keep.example"}}}
	if sni := applyIntruderHostOptions(req3, IntruderOptions{}); sni != "" || req3.Headers[0].Value != "keep.example" {
		t.Fatalf("no options should be a no-op: sni=%q headers=%v", sni, req3.Headers)
	}
	// a Host header payload with an unicode space is rejected rather than sent as an invalid SNI
	req4 := &IntruderRequest{Scheme: "https", Host: "target.example", Port: 443, Headers: []Header{{Name: "Host", Value: "ok.example"}}}
	req4.Headers[0].Value = "not a host"
	if sni := applyIntruderHostOptions(req4, IntruderOptions{SNIHostHeader: true}); sni != "" {
		t.Fatalf("a malformed Host header must not become an SNI override, got %q", sni)
	}
}

// --- tiny HTTP origin helpers local to this file ---------------------------------------------

type hostOptOrigin struct {
	host  string
	port  int
	mu    sync.Mutex
	hosts []string
	paths []string
	srv   *http.Server
}

func newHostOptOrigin(t *testing.T, label string) *hostOptOrigin {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	info := &hostOptOrigin{}
	info.srv = &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		info.mu.Lock()
		info.hosts = append(info.hosts, r.Host)
		info.paths = append(info.paths, r.URL.RequestURI())
		info.mu.Unlock()
		fmt.Fprintf(w, "%s:%s:%s", label, r.Host, r.URL.RequestURI())
	})}
	go func() { _ = info.srv.Serve(ln) }()
	t.Cleanup(func() { _ = info.srv.Close() })
	addr := ln.Addr().(*net.TCPAddr)
	info.host = addr.IP.String()
	info.port = addr.Port
	return info
}

func hostOptOriginHosts(o *hostOptOrigin) []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string{}, o.hosts...)
}

func hostOptOriginPort(t *testing.T, o *hostOptOrigin) (string, int) {
	t.Helper()
	if strings.TrimSpace(o.host) == "" || o.port == 0 {
		t.Fatalf("origin not started")
	}
	return o.host, o.port
}
