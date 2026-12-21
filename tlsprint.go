package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	utls "github.com/refraction-networking/utls"
)

// R79 P27 — TLS fingerprint. A WAF that fingerprints the ClientHello (JA3/JA4, or simply
// "TLS 1.3, 10 extensions, Go cipher order") recognises Go's crypto/tls before a single HTTP byte
// is read. Settings → Network → TLS fingerprint selects a uTLS ClientHello preset (Chrome,
// Firefox, Safari, Edge, iOS, Android, randomised) that every upstream handshake in the proxy
// engine then uses: the proxy transports (Proxy history / Intruder / Scanner / extension
// traffic), the raw Repeater sends, the WebSocket dials and Param Miner's raw probes.
// "Default (Go)" keeps the native crypto/tls handshake untouched.
//
// The fingerprint is a property of the *connection*, not of a request, so it is applied where
// dkproxy opens upstream TLS connections rather than in the HTTP layer.

// tlsDefaultProfile is the id that means "no spoofing": the native crypto/tls ClientHello.
const tlsDefaultProfile = "default"

// TLSFingerprintProfile is one selectable ClientHello preset. Hello is the uTLS preset it maps
// to (nil for the default) and is not serialised.
type TLSFingerprintProfile struct {
	ID     string              `json:"id"`
	Label  string              `json:"label"`
	Detail string              `json:"detail"`
	Hello  *utls.ClientHelloID `json:"-"`
}

// tlsFingerprintProfiles lists every profile the Settings select offers, in display order. The
// labels name the browser build the preset copies (uTLS's Hello*_Auto picks its newest shipped
// version).
var tlsFingerprintProfiles = []TLSFingerprintProfile{
	{ID: tlsDefaultProfile, Label: "Default (Go)", Detail: "Go's own crypto/tls ClientHello — no spoofing"},
	{ID: "chrome", Label: "Chrome 133", Detail: "Chrome 133 ClientHello: GREASE, X25519MLKEM768 key share, ALPN h2", Hello: helloPtr(utls.HelloChrome_Auto)},
	{ID: "firefox", Label: "Firefox 120", Detail: "Firefox 120 ClientHello: GREASE, fixed extension order, ALPN h2", Hello: helloPtr(utls.HelloFirefox_Auto)},
	{ID: "safari", Label: "Safari 16", Detail: "Safari 16.0 ClientHello: Apple cipher set, ALPN h2", Hello: helloPtr(utls.HelloSafari_Auto)},
	{ID: "edge", Label: "Edge 85", Detail: "Edge 85 ClientHello: Chromium-style extensions, ALPN h2", Hello: helloPtr(utls.HelloEdge_Auto)},
	{ID: "ios", Label: "iOS 14", Detail: "iOS 14 ClientHello: Apple cipher order, ALPN h2", Hello: helloPtr(utls.HelloIOS_Auto)},
	{ID: "android", Label: "Android 11 (OkHttp)", Detail: "Android 11 OkHttp ClientHello: narrow cipher set, ALPN http/1.1", Hello: helloPtr(utls.HelloAndroid_11_OkHttp)},
}

// utls.HelloRandomizedALPN is deliberately NOT offered: it draws curves from the whole uTLS table,
// including ones real servers reject ("CurvePreferences includes unsupported curve"), so a
// randomised profile fails handshakes at random.

func helloPtr(h utls.ClientHelloID) *utls.ClientHelloID { return &h }

// normalizeTLSFingerprint maps a stored/typed value onto a known profile id. Anything unknown
// (including "") means the default, so a stale settings row can never break the uplink.
func normalizeTLSFingerprint(v string) string {
	id := strings.ToLower(strings.TrimSpace(v))
	for _, pr := range tlsFingerprintProfiles {
		if pr.ID == id {
			return id
		}
	}
	return tlsDefaultProfile
}

// TLSFingerprints returns the profiles for the Settings select (bound to the frontend so the
// option list cannot drift from the Go table).
func (a *App) TLSFingerprints() []TLSFingerprintProfile {
	return tlsFingerprintProfiles
}

// tlsFingerprintHello returns the uTLS preset for a profile id, or nil for the default.
func tlsFingerprintHello(id string) *utls.ClientHelloID {
	id = normalizeTLSFingerprint(id)
	for _, pr := range tlsFingerprintProfiles {
		if pr.ID == id {
			return pr.Hello
		}
	}
	return nil
}

// fingerprintHello is the engine's current preset (nil when the default is selected).
func (p *ProxyEngine) fingerprintHello() *utls.ClientHelloID {
	if p == nil {
		return nil
	}
	return tlsFingerprintHello(p.Settings().TLSFingerprint)
}

// attachFingerprintDialer installs the uTLS dialer on tr when a profile is selected and removes it
// for the default, where the native path (including Go's own CONNECT handling for upstream proxy
// rules) stays exactly as it was. The closure reads tr.TLSClientConfig at dial time so a transport
// clone that carries an mTLS client certificate (clientCertTransport) is honoured.
func (p *ProxyEngine) attachFingerprintDialer(tr *http.Transport) {
	if tr == nil {
		return
	}
	if p.fingerprintHello() == nil {
		tr.DialTLSContext = nil
		return
	}
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		return p.utlsDialContext(ctx, addr, tr.TLSClientConfig)
	}
}

// utlsConfigFrom translates dkproxy's crypto/tls client config into the uTLS one. Only the fields
// dkproxy sets are carried over; a client certificate (mTLS rules) is converted field by field.
func utlsConfigFrom(cfg *tls.Config, host string) *utls.Config {
	ucfg := &utls.Config{
		InsecureSkipVerify: true,
		ServerName:         host,
		MinVersion:         tls.VersionTLS12,
	}
	if cfg == nil {
		return ucfg
	}
	ucfg.InsecureSkipVerify = cfg.InsecureSkipVerify
	ucfg.MinVersion = cfg.MinVersion
	ucfg.RootCAs = cfg.RootCAs
	if cfg.ServerName != "" {
		ucfg.ServerName = cfg.ServerName
	}
	for _, c := range cfg.Certificates {
		ucfg.Certificates = append(ucfg.Certificates, utls.Certificate{
			Certificate:                  c.Certificate,
			PrivateKey:                   c.PrivateKey,
			SupportedSignatureAlgorithms: convertSignatureSchemes(c.SupportedSignatureAlgorithms),
			OCSPStaple:                   c.OCSPStaple,
			SignedCertificateTimestamps:  c.SignedCertificateTimestamps,
			Leaf:                         c.Leaf,
		})
	}
	return ucfg
}

func convertSignatureSchemes(in []tls.SignatureScheme) []utls.SignatureScheme {
	if len(in) == 0 {
		return nil
	}
	out := make([]utls.SignatureScheme, len(in))
	for i, s := range in {
		out[i] = utls.SignatureScheme(s)
	}
	return out
}

// helloSpecFor builds the ClientHello spec for a preset and pins its ALPN list to the transport's
// protocols (cfg.NextProtos). A preset's own ALPN (h2 + http/1.1) would otherwise negotiate h2 on
// a transport that was told to speak HTTP/1.1 only.
func helloSpecFor(hello utls.ClientHelloID, protos []string) (*utls.ClientHelloSpec, error) {
	spec, err := utls.UTLSIdToSpec(hello)
	if err != nil {
		return nil, err
	}
	if len(protos) == 0 {
		protos = []string{"http/1.1"}
	}
	for i, ext := range spec.Extensions {
		if alpn, ok := ext.(*utls.ALPNExtension); ok {
			alpn.AlpnProtocols = append([]string(nil), protos...)
			spec.Extensions[i] = alpn
			return &spec, nil
		}
	}
	spec.Extensions = append(spec.Extensions, &utls.ALPNExtension{AlpnProtocols: append([]string(nil), protos...)})
	return &spec, nil
}

// utlsDialContext opens the upstream TLS connection itself (dial, optional upstream-proxy tunnel)
// and performs a uTLS handshake with the selected preset.
func (p *ProxyEngine) utlsDialContext(ctx context.Context, addr string, cfg *tls.Config) (net.Conn, error) {
	hello := p.fingerprintHello()
	if hello == nil {
		return nil, errors.New("no TLS fingerprint profile is selected")
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	raw, err := p.dialTLSUnderlay(ctx, addr, host)
	if err != nil {
		return nil, err
	}
	var protos []string
	if cfg != nil {
		protos = cfg.NextProtos
	}
	spec, err := helloSpecFor(*hello, protos)
	if err != nil {
		raw.Close()
		return nil, fmt.Errorf("tls fingerprint %s: %w", hello.Client, err)
	}
	uconn := utls.UClient(raw, utlsConfigFrom(cfg, host), utls.HelloCustom)
	if err := uconn.ApplyPreset(spec); err != nil {
		raw.Close()
		return nil, fmt.Errorf("tls fingerprint %s: %w", hello.Client, err)
	}
	hctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := uconn.HandshakeContext(hctx); err != nil {
		raw.Close()
		return nil, err
	}
	return &utlsClientConn{c: uconn}, nil
}

// utlsClientConn is what net/http is handed: it reports the negotiated TLS state through
// crypto/tls.ConnectionState (utls.ConnectionState is a different type, so *utls.UConn does NOT
// satisfy net/http's `ConnectionState() tls.ConnectionState` interface — without this adapter the
// transport thinks it got an unencrypted conn and speaks HTTP/1.1 while the origin negotiated
// h2). HandshakeContext is deliberately not exposed: net/http would call it a second time.
type utlsClientConn struct{ c *utls.UConn }

func (w *utlsClientConn) Read(b []byte) (int, error)  { return w.c.Read(b) }
func (w *utlsClientConn) Write(b []byte) (int, error) { return w.c.Write(b) }
func (w *utlsClientConn) Close() error                { return w.c.Close() }
func (w *utlsClientConn) LocalAddr() net.Addr         { return w.c.LocalAddr() }
func (w *utlsClientConn) RemoteAddr() net.Addr        { return w.c.RemoteAddr() }
func (w *utlsClientConn) SetDeadline(t time.Time) error {
	return w.c.SetDeadline(t)
}
func (w *utlsClientConn) SetReadDeadline(t time.Time) error  { return w.c.SetReadDeadline(t) }
func (w *utlsClientConn) SetWriteDeadline(t time.Time) error { return w.c.SetWriteDeadline(t) }

// ConnectionState reports what the uTLS handshake negotiated in the shape net/http understands.
func (w *utlsClientConn) ConnectionState() tls.ConnectionState {
	return tlsStateFromUTLS(w.c.ConnectionState())
}

func tlsStateFromUTLS(cs utls.ConnectionState) tls.ConnectionState {
	return tls.ConnectionState{
		Version:                     cs.Version,
		HandshakeComplete:           cs.HandshakeComplete,
		DidResume:                   cs.DidResume,
		CipherSuite:                 cs.CipherSuite,
		NegotiatedProtocol:          cs.NegotiatedProtocol,
		NegotiatedProtocolIsMutual:  cs.NegotiatedProtocolIsMutual,
		ServerName:                  cs.ServerName,
		PeerCertificates:            cs.PeerCertificates,
		VerifiedChains:              cs.VerifiedChains,
		SignedCertificateTimestamps: cs.SignedCertificateTimestamps,
		OCSPResponse:                cs.OCSPResponse,
	}
}

// dialTLSUnderlay dials the TCP path to addr, building an upstream-proxy tunnel when a rule
// matches: a custom TLS dialer replaces Go's own proxy handling for HTTPS targets, so the tunnel
// is made here or a fingerprint profile would silently bypass the proxy rule.
func (p *ProxyEngine) dialTLSUnderlay(ctx context.Context, addr, host string) (net.Conn, error) {
	rule, ok := matchUpstreamRule(p.Settings().UpstreamProxyRules, host)
	if !ok {
		return p.dialContext(ctx, "tcp", addr)
	}
	targetHost, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, _ := strconv.Atoi(portStr)
	if isSOCKS5Protocol(rule.Protocol) {
		return socks5Connect(ctx, rule, targetHost, port, 30*time.Second)
	}
	proxyAddr := net.JoinHostPort(strings.TrimSpace(rule.ProxyHost), strconv.Itoa(rule.ProxyPort))
	conn, err := p.dialerFor(30*time.Second, 30*time.Second).DialContext(ctx, "tcp", proxyAddr)
	if err != nil {
		return nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	req := &http.Request{Method: "CONNECT", URL: &url.URL{Opaque: addr}, Host: addr, Header: make(http.Header)}
	req.Close = false
	if rule.Username != "" {
		req.Header.Set("Proxy-Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(rule.Username+":"+rule.Password)))
	}
	if err := req.Write(conn); err != nil {
		conn.Close()
		return nil, err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("upstream proxy CONNECT %s: %w", addr, err)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		conn.Close()
		return nil, fmt.Errorf("upstream proxy CONNECT %s: %s", addr, resp.Status)
	}
	_ = conn.SetDeadline(time.Time{})
	if br.Buffered() > 0 {
		return &bufferedConn{Conn: conn, r: br}, nil
	}
	return conn, nil
}

// tlsClientConnUpstream wraps an already dialled TCP conn in an upstream TLS client handshake: the
// uTLS preset when a fingerprint profile is selected, crypto/tls otherwise. Raw senders (Repeater
// verbatim, WebSocket dials, Param Miner probes) go through this so they look like the same client
// as the proxy transports.
func (p *ProxyEngine) tlsClientConnUpstream(conn net.Conn, host string, cfg *tls.Config) (net.Conn, error) {
	if cfg == nil {
		cfg = &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS12}
	}
	if cfg.ServerName == "" {
		cfg.ServerName = host
	}
	hello := p.fingerprintHello()
	if hello == nil {
		tc := tls.Client(conn, cfg)
		if err := tc.Handshake(); err != nil {
			return nil, err
		}
		return tc, nil
	}
	spec, err := helloSpecFor(*hello, cfg.NextProtos)
	if err != nil {
		return nil, err
	}
	uconn := utls.UClient(conn, utlsConfigFrom(cfg, host), utls.HelloCustom)
	if err := uconn.ApplyPreset(spec); err != nil {
		return nil, err
	}
	if err := uconn.Handshake(); err != nil {
		return nil, err
	}
	return &utlsClientConn{c: uconn}, nil
}
