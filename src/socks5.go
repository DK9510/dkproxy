package main

// R79 P11 — SOCKS5 upstream proxy (RFC 1928 + RFC 1929 username/password auth) and custom DNS
// servers.
//
// Normal sends ride Go's http.Transport, which speaks the socks5:// and socks5h:// proxy schemes by
// itself. The raw paths do not: Repeater's verbatim sender, Repeater group sends over a single
// connection, the WebSocket dials and the TLS-passthrough tunnel each open their own TCP connection.
// They all go through ProxyEngine.dialOrigin below, so one enabled SOCKS5 upstream-proxy rule with
// destination "*" routes every path dkproxy uses through the proxy.
//
// DNS: Settings → Network → DNS can point name resolution at explicit DNS servers instead of the
// system resolvers. net.Dialer.Resolver is set to a net.Resolver whose Dial function talks to those
// servers (UDP first, TCP for truncation), so every dial — transport and raw — resolves through
// them. Per-host IP overrides (DNSOverrides) still win over any resolver.

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	socks5Version    = 0x05
	socks5CmdConnect = 0x01
	socks5UserPwd    = 0x02
	socks5NoAuth     = 0x00
)

// isSOCKS5Protocol reports whether an upstream-proxy rule asks for a SOCKS5 proxy.
func isSOCKS5Protocol(proto string) bool {
	switch strings.ToLower(strings.TrimSpace(proto)) {
	case "socks5", "socks5h", "socks":
		return true
	}
	return false
}

// normalizeUpstreamProtocol folds a stored protocol value to "" (the HTTP default), "http" or
// "socks5". Anything unrecognised keeps the historical HTTP behaviour.
func normalizeUpstreamProtocol(proto string) string {
	switch strings.ToLower(strings.TrimSpace(proto)) {
	case "socks5", "socks5h", "socks":
		return "socks5"
	case "http", "https", "connect":
		return "http"
	}
	return ""
}

// matchUpstreamRule returns the first enabled upstream-proxy rule whose destination host glob
// matches host ("*" or empty = every host). An empty host matches wildcard rules only.
func matchUpstreamRule(rules []UpstreamProxyRule, host string) (UpstreamProxyRule, bool) {
	h := strings.ToLower(strings.TrimSpace(host))
	for _, r := range rules {
		if !r.Enabled || strings.TrimSpace(r.ProxyHost) == "" || r.ProxyPort <= 0 || r.ProxyPort > 65535 {
			continue
		}
		dest := strings.ToLower(strings.TrimSpace(r.DestinationHost))
		if dest == "" || dest == "*" || (h != "" && globMatch(dest, h)) {
			return r, true
		}
	}
	return UpstreamProxyRule{}, false
}

// socks5Connect opens a TCP connection to targetHost:targetPort through the rule's SOCKS5 proxy.
// The hostname is sent as a domain name (ATYP 3) so the proxy resolves it — the same behaviour as
// curl --socks5-hostname and Go's socks5h:// — which is what makes the proxy useful when the target
// only resolves on the proxy's side.
func (p *ProxyEngine) socks5Connect(ctx context.Context, rule UpstreamProxyRule, targetHost string, targetPort int, timeout time.Duration) (net.Conn, error) {
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	proxyAddr := net.JoinHostPort(strings.TrimSpace(rule.ProxyHost), strconv.Itoa(rule.ProxyPort))
	// The dial to the proxy itself goes through the configured resolver (Settings → Network → DNS),
	// so a proxy that only resolves on the custom DNS servers is reachable too.
	conn, err := p.dialerFor(timeout, 0).DialContext(ctx, "tcp", proxyAddr)
	if err != nil {
		return nil, fmt.Errorf("SOCKS5 proxy %s: %w", proxyAddr, err)
	}
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	} else {
		_ = conn.SetDeadline(time.Now().Add(timeout))
	}
	if err := socks5Handshake(conn, rule.Username, rule.Password, targetHost, targetPort); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("SOCKS5 proxy %s: %w", proxyAddr, err)
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

// socks5Handshake runs the SOCKS5 greeting, optional username/password auth and CONNECT exchange.
func socks5Handshake(conn net.Conn, user, pass, host string, port int) error {
	// 1. Greeting: offer no-auth, plus username/password when credentials are configured.
	methods := []byte{socks5NoAuth}
	if user != "" {
		methods = append(methods, socks5UserPwd)
	}
	greet := append([]byte{socks5Version, byte(len(methods))}, methods...)
	if _, err := conn.Write(greet); err != nil {
		return fmt.Errorf("greeting write failed: %w", err)
	}
	rep := make([]byte, 2)
	if _, err := io.ReadFull(conn, rep); err != nil {
		return fmt.Errorf("greeting reply failed: %w", err)
	}
	if rep[0] != socks5Version {
		return fmt.Errorf("not a SOCKS5 proxy (version byte %d)", rep[0])
	}
	switch rep[1] {
	case socks5NoAuth:
		// nothing to do
	case socks5UserPwd:
		if user == "" {
			return errors.New("proxy requires username/password authentication but the rule has no username")
		}
		if len(user) > 255 || len(pass) > 255 {
			return errors.New("SOCKS5 username/password must be at most 255 bytes each")
		}
		auth := []byte{0x01, byte(len(user))}
		auth = append(auth, []byte(user)...)
		auth = append(auth, byte(len(pass)))
		auth = append(auth, []byte(pass)...)
		if _, err := conn.Write(auth); err != nil {
			return fmt.Errorf("auth write failed: %w", err)
		}
		ar := make([]byte, 2)
		if _, err := io.ReadFull(conn, ar); err != nil {
			return fmt.Errorf("auth reply failed: %w", err)
		}
		if ar[1] != 0x00 {
			return errors.New("proxy rejected the username/password")
		}
	default:
		return errors.New("proxy offered no acceptable authentication method")
	}

	// 2. CONNECT.
	req := []byte{socks5Version, socks5CmdConnect, 0x00}
	if ip := net.ParseIP(strings.Trim(host, "[]")); ip != nil {
		if v4 := ip.To4(); v4 != nil {
			req = append(req, 0x01)
			req = append(req, v4...)
		} else {
			req = append(req, 0x04)
			req = append(req, ip.To16()...)
		}
	} else {
		if len(host) == 0 || len(host) > 255 {
			return errors.New("invalid target hostname for SOCKS5 CONNECT")
		}
		req = append(req, 0x03, byte(len(host)))
		req = append(req, []byte(host)...)
	}
	var p2 [2]byte
	binary.BigEndian.PutUint16(p2[:], uint16(port))
	req = append(req, p2[:]...)
	if _, err := conn.Write(req); err != nil {
		return fmt.Errorf("CONNECT write failed: %w", err)
	}

	// 3. Reply: VER REP RSV ATYP BND.ADDR BND.PORT
	head := make([]byte, 4)
	if _, err := io.ReadFull(conn, head); err != nil {
		return fmt.Errorf("CONNECT reply failed: %w", err)
	}
	if head[0] != socks5Version {
		return fmt.Errorf("bad reply version %d", head[0])
	}
	if head[1] != 0x00 {
		return fmt.Errorf("CONNECT %s:%d refused: %s", host, port, socks5ReplyText(head[1]))
	}
	var addrLen int
	switch head[3] {
	case 0x01:
		addrLen = 4
	case 0x04:
		addrLen = 16
	case 0x03:
		ln := make([]byte, 1)
		if _, err := io.ReadFull(conn, ln); err != nil {
			return fmt.Errorf("CONNECT reply address failed: %w", err)
		}
		addrLen = int(ln[0])
	default:
		return fmt.Errorf("CONNECT reply has unknown address type %d", head[3])
	}
	if _, err := io.ReadFull(conn, make([]byte, addrLen+2)); err != nil {
		return fmt.Errorf("CONNECT reply bind address failed: %w", err)
	}
	return nil
}

// socks5ReplyText maps an RFC 1928 reply code to a readable reason.
func socks5ReplyText(code byte) string {
	switch code {
	case 0x01:
		return "general SOCKS server failure"
	case 0x02:
		return "connection not allowed by ruleset"
	case 0x03:
		return "network unreachable"
	case 0x04:
		return "host unreachable"
	case 0x05:
		return "connection refused"
	case 0x06:
		return "TTL expired"
	case 0x07:
		return "command not supported"
	case 0x08:
		return "address type not supported"
	}
	return fmt.Sprintf("reply code %d", code)
}

// dnsServerList normalises the configured custom DNS servers to host:port (port 53 when missing).
func dnsServerList(settings Settings) []string {
	out := make([]string, 0, len(settings.DNSServers))
	seen := map[string]bool{}
	for _, raw := range settings.DNSServers {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		host, port, err := net.SplitHostPort(s)
		if err != nil {
			host, port = strings.Trim(s, "[]"), "53"
		}
		if net.ParseIP(host) == nil || port == "" {
			continue
		}
		addr := net.JoinHostPort(host, port)
		if seen[addr] {
			continue
		}
		seen[addr] = true
		out = append(out, addr)
	}
	return out
}

// dnsResolverFor returns a resolver bound to the custom DNS servers, or nil when the feature is
// switched off (or no usable server is configured) — nil means "use the system resolver".
func dnsResolverFor(settings Settings) *net.Resolver {
	if !settings.DNSCustomServers {
		return nil
	}
	servers := dnsServerList(settings)
	if len(servers) == 0 {
		return nil
	}
	return &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			// network is "udp" or "tcp" (Go retries over TCP when a reply is truncated).
			var lastErr error
			for _, srv := range servers {
				d := &net.Dialer{Timeout: 5 * time.Second}
				c, err := d.DialContext(ctx, network, srv)
				if err == nil {
					return c, nil
				}
				lastErr = err
			}
			if lastErr == nil {
				lastErr = errors.New("no custom DNS servers configured")
			}
			return nil, lastErr
		},
	}
}

// dialerFor builds the net.Dialer for an outgoing connection: timeout, keep-alive, and the custom
// DNS resolver when Settings → Network → DNS → custom servers is enabled.
func (p *ProxyEngine) dialerFor(timeout, keepAlive time.Duration) *net.Dialer {
	d := &net.Dialer{Timeout: timeout, KeepAlive: keepAlive}
	if r := dnsResolverFor(p.Settings()); r != nil {
		d.Resolver = r
	}
	return d
}

// dialOrigin opens a TCP connection to host:port for the raw send paths (Repeater verbatim and
// group sends, WebSocket dials, TLS passthrough). It honours, in order: the SOCKS proxy section
// when it is enabled (every connection is tunnelled through it), an enabled SOCKS5 upstream-proxy
// rule for the host, a DNS override for the host, and otherwise the configured resolver (custom DNS
// servers or the system).
func (p *ProxyEngine) dialOrigin(ctx context.Context, host string, port int, timeout, keepAlive time.Duration) (net.Conn, error) {
	s := p.Settings()
	h := strings.TrimSpace(host)
	// R79 P51 — Settings → Network → Connections → SOCKS proxy: one proxy for every connection.
	if rule, ok := socksProxyRule(s); ok {
		if socksProxyUsesDNS(s) {
			return p.socks5Connect(ctx, rule, h, port, timeout)
		}
		// "Use SOCKS proxy for DNS lookups" unticked: resolve here and send the IP through the proxy.
		if ip, err := p.resolveLocally(ctx, h); err == nil && ip != "" {
			return p.socks5Connect(ctx, rule, ip, port, timeout)
		}
		return p.socks5Connect(ctx, rule, h, port, timeout)
	}
	// R79 P76 — an enabled upstream proxy rule covers the raw paths too, whichever protocol it is:
	// before this only SOCKS5 rules were applied here, so an HTTP upstream proxy rule was silently
	// bypassed by every send that opens its own TCP connection (Repeater verbatim + group sends,
	// WebSocket dials, TLS pass-through, Param Miner raw probes).
	if rule, ok := matchUpstreamRule(s.UpstreamProxyRules, h); ok {
		if isSOCKS5Protocol(rule.Protocol) {
			return p.socks5Connect(ctx, rule, h, port, timeout)
		}
		return p.httpProxyConnect(ctx, rule, net.JoinHostPort(h, strconv.Itoa(port)), timeout)
	}
	addr := net.JoinHostPort(h, strconv.Itoa(port))
	if ip := matchDNSOverride(s.DNSOverrides, h); ip != "" {
		addr = net.JoinHostPort(ip, strconv.Itoa(port))
	}
	return p.dialerFor(timeout, keepAlive).DialContext(ctx, "tcp", addr)
}

// httpProxyConnect opens a TCP tunnel to addr through an HTTP upstream proxy: a CONNECT request
// with optional Basic Proxy-Authorization, then the same buffered read the transport path leaves
// behind. The uTLS dialer and every raw dial path use it so an HTTP upstream proxy rule is honoured
// there exactly as it is on the transport path.
func (p *ProxyEngine) httpProxyConnect(ctx context.Context, rule UpstreamProxyRule, addr string, timeout time.Duration) (net.Conn, error) {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	proxyAddr := net.JoinHostPort(strings.TrimSpace(rule.ProxyHost), strconv.Itoa(rule.ProxyPort))
	conn, err := p.dialerFor(timeout, timeout).DialContext(ctx, "tcp", proxyAddr)
	if err != nil {
		return nil, fmt.Errorf("upstream proxy %s: %w", proxyAddr, err)
	}
	_ = conn.SetDeadline(time.Now().Add(timeout))
	req := &http.Request{Method: "CONNECT", URL: &url.URL{Opaque: addr}, Host: addr, Header: make(http.Header)}
	req.Close = false
	if rule.Username != "" {
		req.Header.Set("Proxy-Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(rule.Username+":"+rule.Password)))
	}
	if err := req.Write(conn); err != nil {
		conn.Close()
		return nil, fmt.Errorf("upstream proxy CONNECT %s: %w", addr, err)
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

// socksProxyRule turns the SOCKS proxy settings section into an upstream rule, so the transport
// path (proxyForURL) and the raw dial paths (dialOrigin) apply it through the same code. ok is
// false when the section is off or has no usable host:port.
func socksProxyRule(s Settings) (UpstreamProxyRule, bool) {
	if !s.SocksProxyEnabled {
		return UpstreamProxyRule{}, false
	}
	host := strings.TrimSpace(s.SocksProxyHost)
	if host == "" || s.SocksProxyPort <= 0 || s.SocksProxyPort > 65535 {
		return UpstreamProxyRule{}, false
	}
	return UpstreamProxyRule{
		Enabled: true, Protocol: "socks5", DestinationHost: "*",
		ProxyHost: host, ProxyPort: s.SocksProxyPort,
		Username: strings.TrimSpace(s.SocksProxyUsername), Password: s.SocksProxyPassword,
	}, true
}

// socksProxyUsesDNS reports Burp's "Use SOCKS proxy for DNS lookups" (ticked unless stored off).
func socksProxyUsesDNS(s Settings) bool {
	return s.SocksProxyUseForDNS == nil || *s.SocksProxyUseForDNS
}

// resolveLocally resolves host with the configured resolver (DNS overrides, custom DNS servers or
// the system resolvers) — used when the SOCKS proxy must not do the lookup itself.
func (p *ProxyEngine) resolveLocally(ctx context.Context, host string) (string, error) {
	s := p.Settings()
	if ip := matchDNSOverride(s.DNSOverrides, host); ip != "" {
		return ip, nil
	}
	if net.ParseIP(host) != nil {
		return host, nil
	}
	r := dnsResolverFor(s)
	if r == nil {
		r = net.DefaultResolver
	}
	addrs, err := r.LookupIPAddr(ctx, host)
	if err != nil {
		return "", err
	}
	if len(addrs) == 0 {
		return "", fmt.Errorf("no address for %s", host)
	}
	return addrs[0].IP.String(), nil
}
