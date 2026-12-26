package main

// R67 — Proxy TLS pass-through (Burp: Settings → Proxy → TLS pass through).
// Rules match the target host (regex, case-insensitive, with literal fallback) and optionally a
// port (0 = any). Matching CONNECT tunnels are relayed raw after the 200 Connection Established:
// the client's TLS session goes straight to the origin server, so no certificate is forged and
// the traffic is neither decrypted nor recorded in HTTP history. When "Automatically add on
// client TLS negotiation failure" is enabled, a host:port is added to the list after the client
// rejects the MITM handshake, so the retry passes through.

import (
	"bufio"
	"context"
	"io"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// TlsPassThroughRule is one TLS pass-through rule.
type TlsPassThroughRule struct {
	Enabled     bool   `json:"enabled"`
	HostPattern string `json:"hostPattern"` // regex (case-insensitive) or literal host / IP text
	Port        int    `json:"port"`        // 0 = any port
}

func normalizeTlsPassThroughRules(rules []TlsPassThroughRule) []TlsPassThroughRule {
	out := make([]TlsPassThroughRule, 0, len(rules))
	for _, r := range rules {
		r.HostPattern = strings.TrimSpace(r.HostPattern)
		if r.HostPattern == "" {
			continue
		}
		if r.Port < 0 || r.Port > 65535 {
			r.Port = 0
		}
		out = append(out, r)
	}
	return out
}

// tlsPassThroughHostMatch matches host against a case-insensitive regex; an invalid regex falls
// back to a literal case-insensitive substring check.
func tlsPassThroughHostMatch(pattern, host string) bool {
	pattern = strings.TrimSpace(pattern)
	host = strings.TrimSpace(host)
	if pattern == "" || host == "" {
		return false
	}
	if re, err := regexp.Compile("(?i)" + pattern); err == nil {
		return re.MatchString(host)
	}
	return strings.Contains(strings.ToLower(host), strings.ToLower(pattern))
}

// tlsPassThroughMatches reports whether host (or the TLS SNI host) and port match an enabled
// pass-through rule.
func tlsPassThroughMatches(settings Settings, host, sni string, port int) bool {
	for _, r := range settings.TlsPassThroughRules {
		if !r.Enabled || r.HostPattern == "" {
			continue
		}
		if r.Port != 0 && r.Port != port {
			continue
		}
		if tlsPassThroughHostMatch(r.HostPattern, host) || (sni != "" && tlsPassThroughHostMatch(r.HostPattern, sni)) {
			return true
		}
	}
	return false
}

// tunnelTLSPassThrough relays bytes between the client (already answered 200 Connection
// Established; ClientHello still buffered in br) and the upstream TLS server without decrypting.
func (p *ProxyEngine) tunnelTLSPassThrough(conn net.Conn, br *bufio.Reader, host string, port int) {
	p.tunnelRaw(conn, br, host, port, "TLS pass through")
}

// tunnelRaw relays conn/br to host:port as raw TCP, without decrypting or storing anything. R67 uses
// it for TLS pass-through; R79 P44 uses it for "Support invisible proxying" when a CONNECT tunnel
// turns out not to carry TLS.
func (p *ProxyEngine) tunnelRaw(conn net.Conn, br *bufio.Reader, host string, port int, reason string) {
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	_ = reason // R79 P50: a pass-through tunnel is per-connection traffic, not an Event-log line
	up, err := p.dialOrigin(context.Background(), host, port, 15*time.Second, 0)
	if err != nil {
		p.logEvent("TLS pass through dial %s failed: %v", addr, err)
		return
	}
	defer up.Close()
	defer conn.Close()
	client := &bufferedConn{Conn: conn, r: br}
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(up, client)
		if tc, ok := up.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(conn, up)
		if tc, ok := conn.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
		done <- struct{}{}
	}()
	<-done
}

// addTlsPassThroughAuto adds host:port to the pass-through list after a client TLS handshake
// failure, when "Automatically add on client TLS negotiation failure" is enabled.
func (p *ProxyEngine) addTlsPassThroughAuto(host string, port int) {
	s := p.Settings()
	if !s.TlsPassThroughAutoOnFail {
		return
	}
	if tlsPassThroughMatches(s, host, "", port) {
		return
	}
	pattern := regexp.QuoteMeta(host)
	s.TlsPassThroughRules = append(s.TlsPassThroughRules, TlsPassThroughRule{Enabled: true, HostPattern: pattern, Port: port})
	p.UpdateSettings(s)
	p.logEvent("TLS pass through: automatically added %s:%d after client TLS negotiation failure", host, port)
	if p.onSettingsAutoSave != nil {
		p.onSettingsAutoSave(s)
	}
}
