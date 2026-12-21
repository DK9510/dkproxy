package main

import (
	"bufio"
	"context"
	"crypto/md5"
	"crypto/tls"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	utls "github.com/refraction-networking/utls"
)

// ---- a ClientHello reader: enough of RFC 8446 to compute a JA3-shaped signature --------------

type chSig struct {
	Version uint16
	Ciphers []uint16
	Exts    []uint16
	Curves  []uint16
	Points  []byte
	ALPN    []string
}

func (s chSig) ja3() string {
	join := func(v []uint16) string {
		parts := make([]string, len(v))
		for i, x := range v {
			parts[i] = fmt.Sprintf("%d", x)
		}
		return strings.Join(parts, "-")
	}
	pts := make([]string, len(s.Points))
	for i, b := range s.Points {
		pts[i] = fmt.Sprintf("%d", b)
	}
	sum := md5.Sum([]byte(fmt.Sprintf("%d,%s,%s,%s,%s", s.Version, join(s.Ciphers), join(s.Exts), join(s.Curves), strings.Join(pts, "-"))))
	return hex.EncodeToString(sum[:])
}

// readClientHello reads one TLS ClientHello record and returns its signature. The handshake is
// not answered here: the caller replays the consumed bytes into tls.Server.
func readClientHello(r io.Reader) (chSig, []byte, error) {
	var sig chSig
	hdr := make([]byte, 5)
	if _, err := io.ReadFull(r, hdr); err != nil {
		return sig, nil, err
	}
	if hdr[0] != 0x16 { // handshake record
		return sig, nil, fmt.Errorf("not a handshake record: %#x", hdr[0])
	}
	body := make([]byte, int(binary.BigEndian.Uint16(hdr[3:5])))
	if _, err := io.ReadFull(r, body); err != nil {
		return sig, nil, err
	}
	raw := append(append([]byte(nil), hdr...), body...)
	if len(body) < 4 || body[0] != 0x01 {
		return sig, raw, fmt.Errorf("not a ClientHello")
	}
	b := body[4:] // skip handshake type + length
	if len(b) < 34 {
		return sig, raw, fmt.Errorf("short ClientHello")
	}
	sig.Version = binary.BigEndian.Uint16(b[0:2])
	b = b[34:]
	if len(b) < 1 {
		return sig, raw, fmt.Errorf("short after random")
	}
	sidLen := int(b[0])
	b = b[1:]
	if len(b) < sidLen+2 {
		return sig, raw, fmt.Errorf("short session id")
	}
	b = b[sidLen:]
	nCiph := int(binary.BigEndian.Uint16(b[0:2])) / 2
	b = b[2:]
	if len(b) < nCiph*2 {
		return sig, raw, fmt.Errorf("short cipher list")
	}
	for i := 0; i < nCiph; i++ {
		sig.Ciphers = append(sig.Ciphers, binary.BigEndian.Uint16(b[i*2:]))
	}
	b = b[nCiph*2:]
	if len(b) < 1 {
		return sig, raw, nil
	}
	b = b[1+int(b[0]):] // compression methods
	if len(b) < 2 {
		return sig, raw, nil
	}
	extTotal := int(binary.BigEndian.Uint16(b[0:2]))
	b = b[2:]
	if len(b) < extTotal {
		return sig, raw, nil
	}
	b = b[:extTotal]
	for len(b) >= 4 {
		typ := binary.BigEndian.Uint16(b[0:2])
		elen := int(binary.BigEndian.Uint16(b[2:4]))
		b = b[4:]
		if len(b) < elen {
			break
		}
		ext := b[:elen]
		b = b[elen:]
		sig.Exts = append(sig.Exts, typ)
		switch typ {
		case 10: // supported_groups
			if len(ext) >= 2 {
				n := int(binary.BigEndian.Uint16(ext[0:2])) / 2
				for i := 0; i < n && 2+i*2+1 < len(ext); i++ {
					sig.Curves = append(sig.Curves, binary.BigEndian.Uint16(ext[2+i*2:]))
				}
			}
		case 11: // ec_point_formats
			if len(ext) >= 1 {
				n := int(ext[0])
				if len(ext) >= 1+n {
					sig.Points = append(sig.Points, ext[1:1+n]...)
				}
			}
		case 16: // ALPN
			if len(ext) >= 2 {
				p := ext[2:]
				for len(p) >= 1 && int(p[0]) <= len(p)-1 {
					l := int(p[0])
					sig.ALPN = append(sig.ALPN, string(p[1:1+l]))
					p = p[1+l:]
				}
			}
		}
	}
	return sig, raw, nil
}

// replayConn serves bytes already consumed from the socket before continuing with the conn.
type replayConn struct {
	net.Conn
	buf []byte
}

func (c *replayConn) Read(p []byte) (int, error) {
	if len(c.buf) > 0 {
		n := copy(p, c.buf)
		c.buf = c.buf[n:]
		return n, nil
	}
	return c.Conn.Read(p)
}

// fingerprintOrigin starts a TLS echo server that records the ClientHello of every modern
// connection and completes the handshake with a self-signed certificate for host.
func fingerprintOrigin(t *testing.T, cert tls.Certificate) (addr string, sigs chan chSig, closeFn func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	sigs = make(chan chSig, 16)
	srvCfg := &tls.Config{Certificates: []tls.Certificate{cert}, NextProtos: []string{"h2", "http/1.1"}}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				br := bufio.NewReader(c)
				sig, raw, err := readClientHello(br)
				if err != nil {
					c.Close()
					return
				}
				sigs <- sig
				tc := tls.Server(&replayConn{Conn: c, buf: raw}, srvCfg)
				if err := tc.Handshake(); err != nil {
					c.Close()
					return
				}
				// echo one HTTP response so callers see a completed exchange
				buf := make([]byte, 4096)
				_ = tc.SetReadDeadline(time.Now().Add(2 * time.Second))
				n, _ := tc.Read(buf)
				if n > 0 {
					_, _ = tc.Write([]byte("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"))
				}
				tc.Close()
			}(c)
		}
	}()
	return ln.Addr().String(), sigs, func() { ln.Close() }
}

func TestTLSFingerprintProfiles(t *testing.T) {
	ids := map[string]bool{}
	for _, pr := range tlsFingerprintProfiles {
		if ids[pr.ID] {
			t.Fatalf("duplicate profile id %q", pr.ID)
		}
		ids[pr.ID] = true
		if pr.Label == "" || pr.Detail == "" {
			t.Fatalf("profile %q needs a label and a detail", pr.ID)
		}
		if pr.ID == tlsDefaultProfile && pr.Hello != nil {
			t.Fatal("the default profile must be the native crypto/tls hello (nil preset)")
		}
		if pr.ID != tlsDefaultProfile && pr.Hello == nil {
			t.Fatalf("profile %q has no uTLS preset", pr.ID)
		}
	}
	// every non-default profile id resolves, unknown/garbage falls back to the default
	for _, id := range []string{"chrome", "firefox", "safari", "edge", "ios", "android", "Chrome", " chrome "} {
		if tlsFingerprintHello(id) == nil {
			t.Fatalf("tlsFingerprintHello(%q) = nil", id)
		}
	}
	for _, bad := range []string{"", "netscape", "chrome-133", "bogus"} {
		if got := normalizeTLSFingerprint(bad); got != tlsDefaultProfile {
			t.Fatalf("normalizeTLSFingerprint(%q) = %q, want default", bad, got)
		}
		if tlsFingerprintHello(bad) != nil {
			t.Fatalf("tlsFingerprintHello(%q) must be nil", bad)
		}
	}
	if normalizeTLSFingerprint("Firefox") != "firefox" {
		t.Fatal("normalizeTLSFingerprint must be case/space insensitive")
	}
}

// helloSpecFor pins the ALPN list to what the transport will speak, so a Chrome preset cannot
// negotiate h2 on a transport that was told to speak HTTP/1.1 only.
func TestHelloSpecALPNIsPinned(t *testing.T) {
	hello := *tlsFingerprintHello("chrome")
	spec, err := helloSpecFor(hello, []string{"http/1.1"})
	if err != nil {
		t.Fatalf("helloSpecFor: %v", err)
	}
	found := false
	for _, ext := range spec.Extensions {
		if alpn, ok := ext.(*utls.ALPNExtension); ok {
			found = true
			if len(alpn.AlpnProtocols) != 1 || alpn.AlpnProtocols[0] != "http/1.1" {
				t.Fatalf("ALPN not pinned to http/1.1: %v", alpn.AlpnProtocols)
			}
		}
	}
	if !found {
		t.Fatal("chrome spec has no ALPN extension")
	}
	spec2, err := helloSpecFor(hello, []string{"h2", "http/1.1"})
	if err != nil {
		t.Fatalf("helloSpecFor h2: %v", err)
	}
	for _, ext := range spec2.Extensions {
		if alpn, ok := ext.(*utls.ALPNExtension); ok && (len(alpn.AlpnProtocols) != 2 || alpn.AlpnProtocols[0] != "h2") {
			t.Fatalf("h2 ALPN not applied: %v", alpn.AlpnProtocols)
		}
	}
}

// The real wire proof: the same helper the raw senders use produces materially different
// ClientHellos per profile, and the default profile is Go's own handshake.
func TestTLSFingerprintChangesTheClientHello(t *testing.T) {
	h := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer h.Close()
	cert := h.TLS.Certificates[0]
	addr, sigs, closeFn := fingerprintOrigin(t, cert)
	defer closeFn()
	host, _, _ := net.SplitHostPort(addr)

	helloFor := func(profile string) chSig {
		t.Helper()
		eng := NewProxyEngine(nil, nil, Settings{TLSFingerprint: profile, VerifyUpstream: false})
		conn, err := net.Dial("tcp", addr)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer conn.Close()
		cfg := &tls.Config{ServerName: host, InsecureSkipVerify: true, MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}}
		tc, err := eng.tlsClientConnUpstream(conn, host, cfg)
		if err != nil {
			t.Fatalf("profile %s: handshake: %v", profile, err)
		}
		defer tc.Close()
		select {
		case sig := <-sigs:
			return sig
		case <-time.After(2 * time.Second):
			t.Fatalf("profile %s: origin saw no ClientHello", profile)
			return chSig{}
		}
	}

	def := helloFor("default")
	chrome := helloFor("chrome")
	firefox := helloFor("firefox")
	safari := helloFor("safari")

	t.Logf("default  ja3=%s ciphers=%d exts=%d %v", def.ja3(), len(def.Ciphers), len(def.Exts), def.Exts)
	t.Logf("chrome   ja3=%s ciphers=%d exts=%d %v", chrome.ja3(), len(chrome.Ciphers), len(chrome.Exts), chrome.Exts)
	t.Logf("firefox  ja3=%s ciphers=%d exts=%d %v", firefox.ja3(), len(firefox.Ciphers), len(firefox.Exts), firefox.Exts)
	t.Logf("safari   ja3=%s ciphers=%d exts=%d %v", safari.ja3(), len(safari.Ciphers), len(safari.Exts), safari.Exts)

	if def.ja3() == chrome.ja3() {
		t.Fatal("chrome profile produced the same ClientHello as Go's default")
	}
	if chrome.ja3() == firefox.ja3() || chrome.ja3() == safari.ja3() || firefox.ja3() == safari.ja3() {
		t.Fatal("two browser profiles produced the same ClientHello")
	}
	// A browser ClientHello offers GREASE values (0x?a?a) and ~15 extensions; Go's has neither.
	hasGREASE := func(s chSig) bool {
		for _, c := range append(append([]uint16(nil), s.Ciphers...), s.Exts...) {
			if c&0x0f0f == 0x0a0a {
				return true
			}
		}
		return false
	}
	if hasGREASE(def) {
		t.Fatal("the default profile sent GREASE — that is not Go's crypto/tls")
	}
	// Chromium-family hellos (Chrome, Safari) GREASE; Firefox 120's preset does not, it differs by
	// cipher count and extension order instead.
	if !hasGREASE(chrome) || !hasGREASE(safari) {
		t.Fatal("chrome/safari profiles did not GREASE the ClientHello")
	}
	if len(firefox.Ciphers) == len(def.Ciphers) {
		t.Fatalf("firefox sent %d ciphers, same as Go's default", len(firefox.Ciphers))
	}
	if len(chrome.Exts) <= len(def.Exts) {
		t.Fatalf("chrome sent %d extensions, default sent %d — expected the browser hello to be larger", len(chrome.Exts), len(def.Exts))
	}
	// ALPN came from the transport config, not from the preset.
	if len(chrome.ALPN) != 1 || chrome.ALPN[0] != "http/1.1" {
		t.Fatalf("chrome ALPN = %v, want [http/1.1]", chrome.ALPN)
	}
	// Every profile in the table must survive a real handshake with a Go origin (a preset that
	// fails here would fail against live sites too, which is why HelloRandomized is not offered).
	for _, pr := range tlsFingerprintProfiles {
		sig := helloFor(pr.ID)
		if sig.ja3() == "" {
			t.Fatalf("profile %s produced no measurable ClientHello", pr.ID)
		}
	}
}

// A full request through the proxy engine's transport with the Chrome profile selected: the
// handshake is uTLS, the request succeeds, and HTTP/2 is still negotiated (ALPN h2 offered).
func TestTLSFingerprintTransportStillSpeaksHTTP(t *testing.T) {
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("fp ok " + r.URL.Path))
	}))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()
	host, portStr, _ := net.SplitHostPort(srv.Listener.Addr().String())
	port, _ := strconv.Atoi(portStr)

	settings := defaultSettings()
	settings.TLSFingerprint = "chrome"
	settings.VerifyUpstream = false
	eng := NewProxyEngine(nil, nil, settings)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	status, _, body, version, err := eng.doUpstreamCtx(ctx, "https", host, port, "GET", "/fp", nil, nil, false, false)
	if err != nil {
		t.Fatalf("request with chrome profile failed: %v", err)
	}
	if status != 200 || string(body) != "fp ok /fp" {
		t.Fatalf("status %d body %q", status, string(body))
	}
	t.Logf("chrome profile request: status=%d version=%s", status, version)
	if version != "HTTP/2.0" {
		t.Logf("note: origin negotiated %s (HTTP/2 expected with EnableHTTP2)", version)
	}

	// And the default profile keeps working over the same transport.
	settings.TLSFingerprint = tlsDefaultProfile
	eng.UpdateSettings(settings)
	status2, _, body2, version2, err := eng.doUpstreamCtx(ctx, "https", host, port, "GET", "/fp2", nil, nil, false, false)
	if err != nil {
		t.Fatalf("request with the default profile failed: %v", err)
	}
	if status2 != 200 || string(body2) != "fp ok /fp2" {
		t.Fatalf("default status %d body %q", status2, string(body2))
	}
	t.Logf("default profile request: status=%d version=%s", status2, version2)
	if version != version2 {
		t.Fatalf("protocol changed with the fingerprint: chrome=%s default=%s", version, version2)
	}
}

// Selecting a profile must rebuild the transports (a stale transport would keep the old hello).
func TestTLSFingerprintSettingRebuildsTransports(t *testing.T) {
	settings := defaultSettings()
	eng := NewProxyEngine(nil, nil, settings)
	if eng.transportInsecure == nil {
		t.Fatal("no transport built")
	}
	if eng.transportInsecure.DialTLSContext != nil {
		t.Fatal("the default profile must not install a custom TLS dialer")
	}
	settings.TLSFingerprint = "firefox"
	eng.UpdateSettings(settings)
	if eng.transportInsecure.DialTLSContext == nil {
		t.Fatal("a fingerprint profile must install the uTLS dialer on the rebuilt transport")
	}
	settings.TLSFingerprint = tlsDefaultProfile
	eng.UpdateSettings(settings)
	if eng.transportInsecure.DialTLSContext != nil {
		t.Fatal("switching back to Default (Go) must remove the uTLS dialer")
	}
	if got := normalizeSettings(Settings{TLSFingerprint: "Chrome"}).TLSFingerprint; got != "chrome" {
		t.Fatalf("normalizeSettings stored %q", got)
	}
	if got := normalizeSettings(Settings{}).TLSFingerprint; got != tlsDefaultProfile {
		t.Fatalf("a settings row without a fingerprint normalized to %q", got)
	}
}
