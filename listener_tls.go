package main

// R79 P45 — Burp's "Edit proxy listener" dialog tabs that shape the TLS the listener speaks to
// clients: Certificate (which server certificate is presented), TLS protocols (which versions are
// offered) and HTTP (whether clients may use HTTP/2). The Binding and Request handling tabs live in
// proxy.go (proxyHost/proxyPort and listenerRedirect).

import (
	"crypto/tls"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

// Certificate modes offered on the Certificate tab (Burp's four radio options).
const (
	proxyListenerCertPerHost   = "per-host"
	proxyListenerCertSelfSign  = "self-signed"
	proxyListenerCertFixed     = "fixed"
	proxyListenerCertCustom    = "custom"
	proxyListenerCertModeCount = 4
)

// listenerProtocolChoices are the versions the TLS protocols tab can tick (Burp: TLSv1, TLSv1.1,
// TLSv1.2, TLSv1.3).
var listenerProtocolChoices = []string{"1.0", "1.1", "1.2", "1.3"}

// normalizeProxyListenerCertMode maps whatever was saved to one of the four modes.
func normalizeProxyListenerCertMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case proxyListenerCertSelfSign, "selfsigned", "self":
		return proxyListenerCertSelfSign
	case proxyListenerCertFixed, "hostname", "fixed-hostname":
		return proxyListenerCertFixed
	case proxyListenerCertCustom, "custom-certificate":
		return proxyListenerCertCustom
	}
	return proxyListenerCertPerHost
}

// normalizeProxyListenerProtocols keeps only the known versions, deduplicated and sorted low to high.
func normalizeProxyListenerProtocols(in []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, p := range in {
		p = strings.TrimSpace(strings.TrimPrefix(strings.ToLower(p), "tls"))
		if p == "tlsv1" || p == "1" || p == "1.0" || p == "tls1" {
			p = "1.0"
		}
		if p == "tlsv1.1" || p == "1.1" {
			p = "1.1"
		}
		if p == "tlsv1.2" || p == "1.2" {
			p = "1.2"
		}
		if p == "tlsv1.3" || p == "1.3" {
			p = "1.3"
		}
		valid := false
		for _, c := range listenerProtocolChoices {
			if c == p {
				valid = true
			}
		}
		if valid && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && out[j-1] > out[j]; j-- {
			out[j-1], out[j] = out[j], out[j-1]
		}
	}
	return out
}

func tlsVersionOf(label string) uint16 {
	switch label {
	case "1.0":
		return tls.VersionTLS10
	case "1.1":
		return tls.VersionTLS11
	case "1.2":
		return tls.VersionTLS12
	case "1.3":
		return tls.VersionTLS13
	}
	return 0
}

func tlsVersionLabel(v uint16) string {
	switch v {
	case tls.VersionTLS10:
		return "1.0"
	case tls.VersionTLS11:
		return "1.1"
	case tls.VersionTLS12:
		return "1.2"
	case tls.VersionTLS13:
		return "1.3"
	}
	return ""
}

// listenerProtocolRange returns the MinVersion/MaxVersion the listener should offer. Go takes a
// range, not an arbitrary set, so a custom set is honoured as "lowest enabled .. highest enabled"
// (tk: {1.0, 1.3} offers 1.0 through 1.3). "Use the default protocols" is TLS 1.2–1.3, which is what
// dkproxy has always offered to intercepted clients.
func listenerProtocolRange(s Settings) (uint16, uint16) {
	if !s.ProxyListenerTLSCustom {
		return tls.VersionTLS12, tls.VersionTLS13
	}
	protos := normalizeProxyListenerProtocols(s.ProxyListenerProtocols)
	if len(protos) == 0 {
		return tls.VersionTLS12, tls.VersionTLS13
	}
	lo, hi := tlsVersionOf(protos[0]), tlsVersionOf(protos[len(protos)-1])
	if lo == 0 || hi == 0 || lo > hi {
		return tls.VersionTLS12, tls.VersionTLS13
	}
	return lo, hi
}

// DescribeListenerTLS is the one-line summary of the Certificate / TLS protocols / HTTP tabs used in
// the listener table on the settings page and asserted by the Go tests.
func DescribeListenerTLS(s Settings) string {
	cert := "CA-signed per-host certificates"
	switch normalizeProxyListenerCertMode(s.ProxyListenerCertMode) {
	case proxyListenerCertSelfSign:
		cert = "self-signed certificate"
	case proxyListenerCertFixed:
		cert = "CA-signed certificate for " + strings.TrimSpace(s.ProxyListenerCertHostname)
		if strings.TrimSpace(s.ProxyListenerCertHostname) == "" {
			cert = "CA-signed certificate for (no hostname set)"
		}
	case proxyListenerCertCustom:
		cert = "custom certificate"
	}
	lo, hi := listenerProtocolRange(s)
	protos := "TLS " + tlsVersionLabel(lo)
	if hi != lo {
		protos += "–" + tlsVersionLabel(hi)
	}
	http2 := "HTTP/1.1 only"
	if s.ProxyListenerAllowsHTTP2() {
		http2 = "HTTP/2 allowed"
	}
	return cert + " · " + protos + " · " + http2
}

// customListenerCertCache caches the certificate loaded from the custom-certificate files, keyed by
// the pair of paths plus their modification times so editing the files on disk takes effect.
type customCertCacheEntry struct {
	cert       *tls.Certificate
	certMtime  time.Time
	keyMtime   time.Time
	loadedAt   time.Time
	errMessage string
}

var (
	customCertMu    sync.Mutex
	customCertCache = map[string]customCertCacheEntry{}
)

// loadCustomListenerCert reads the PEM certificate and private key configured on the Certificate
// tab ("Use a custom certificate"). Burp loads a PKCS#12 .p12; dkproxy reads a PEM certificate and
// private key file so no extra dependency is needed.
func loadCustomListenerCert(certFile, keyFile string) (*tls.Certificate, error) {
	certFile, keyFile = strings.TrimSpace(certFile), strings.TrimSpace(keyFile)
	if certFile == "" || keyFile == "" {
		return nil, fmt.Errorf("custom certificate: a certificate file and a private key file are both required")
	}
	ci, err := os.Stat(certFile)
	if err != nil {
		return nil, fmt.Errorf("custom certificate: %w", err)
	}
	ki, err := os.Stat(keyFile)
	if err != nil {
		return nil, fmt.Errorf("custom certificate: %w", err)
	}
	key := certFile + "\x00" + keyFile
	customCertMu.Lock()
	if e, ok := customCertCache[key]; ok && e.certMtime.Equal(ci.ModTime()) && e.keyMtime.Equal(ki.ModTime()) && e.cert != nil {
		c := e.cert
		customCertMu.Unlock()
		return c, nil
	}
	customCertMu.Unlock()
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, fmt.Errorf("custom certificate: %w", err)
	}
	customCertMu.Lock()
	customCertCache[key] = customCertCacheEntry{cert: &cert, certMtime: ci.ModTime(), keyMtime: ki.ModTime(), loadedAt: time.Now()}
	customCertMu.Unlock()
	return &cert, nil
}

// resetCustomListenerCertCache drops the cached custom certificate (tests only).
func resetCustomListenerCertCache() {
	customCertMu.Lock()
	customCertCache = map[string]customCertCacheEntry{}
	customCertMu.Unlock()
}

// listenerTLSConfig builds the *tls.Config the listener uses to terminate a client TLS connection
// for certHost (the CONNECT host or the SNI), honouring the dialog tabs: Certificate, TLS protocols
// and HTTP.
func (p *ProxyEngine) listenerTLSConfig(certHost string, s Settings) (*tls.Config, error) {
	var cert *tls.Certificate
	var err error
	switch normalizeProxyListenerCertMode(s.ProxyListenerCertMode) {
	case proxyListenerCertSelfSign:
		cert, err = p.ca.SelfSignedLeaf(certHost)
	case proxyListenerCertFixed:
		host := strings.TrimSpace(s.ProxyListenerCertHostname)
		if host == "" {
			return nil, fmt.Errorf("certificate tab: \"Generate a CA-signed certificate with a specific hostname\" needs a hostname")
		}
		cert, err = p.ca.LeafTLS(host)
	case proxyListenerCertCustom:
		cert, err = loadCustomListenerCert(s.ProxyListenerCertFile, s.ProxyListenerKeyFile)
	default:
		cert, err = p.ca.LeafTLS(certHost)
	}
	if err != nil {
		return nil, err
	}
	lo, hi := listenerProtocolRange(s)
	cfg := &tls.Config{
		Certificates: []tls.Certificate{*cert},
		MinVersion:   lo,
		MaxVersion:   hi,
		NextProtos:   []string{"http/1.1"},
	}
	if s.ProxyListenerAllowsHTTP2() {
		// Burp's HTTP tab: "Allow clients to use HTTP/2" (enabled by default there). Advertising h2
		// lets a browser speak HTTP/2 to the listener; handleConnect then serves it with net/http.
		cfg.NextProtos = []string{"h2", "http/1.1"}
	}
	if lo <= tls.VersionTLS11 {
		// TLS 1.0/1.1 only work with the classic CBC suites, which Go dropped from its defaults.
		cfg.CipherSuites = append([]uint16{}, legacyListenerCipherSuites...)
	}
	return cfg, nil
}

// legacyListenerCipherSuites are the TLS 1.0/1.1-capable suites Go still implements.
var legacyListenerCipherSuites = []uint16{
	tls.TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA,
	tls.TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA,
	tls.TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA,
	tls.TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA,
	tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
	tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
	tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305,
	tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305,
}
