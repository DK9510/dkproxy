package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptrace"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ProxyEngine is the Go implementation of dkproxy's core proxy: HTTP forwarding, HTTPS CONNECT
// MITM with the local CA, request/response interception, capture to the project store, and the
// shared upstream sender used by Repeater/Intruder.
type ProxyEngine struct {
	mu       sync.RWMutex
	store    *Store
	ca       *CertificateAuthority
	settings Settings

	// R79 P25: loaded JavaScript extensions (onRequest / onResponse hooks). nil = none attached.
	ext *ExtRuntime
	// R79 P63: depth of api.sendRequest() sends in flight. An extension's own request skips the
	// extension hooks — the hook holds the extension's mutex, so re-entering it would deadlock.
	extSendDepth int32

	listener  net.Listener
	running   bool
	proxyAddr string
	stopOnce  chan struct{}

	// R78 A3: set when the configured proxy port was unavailable and the listener bound a
	// fallback port instead, so the UI can show that the address is not the configured one.
	portFallbackFrom int
	portFallbackTo   int

	interceptMu sync.Mutex
	pending     map[int64]*heldIntercept
	nextID      int64

	wsMu      sync.Mutex
	wsPending map[int64]*heldWSIntercept
	wsNextID  int64

	// R78 C2: interactive WebSocket repeater sessions (websocket_repeater.go).
	wsRepMu sync.Mutex
	wsRep   map[string]*wsRepeaterSession

	// R78 C3: pause gates for running active scans, keyed by runKey (scan_pause.go).
	scanGateMu sync.Mutex
	scanGates  map[string]*scanGate

	cancelMu        sync.Mutex
	repeaterCancels map[string]context.CancelFunc

	intruderRunsMu sync.Mutex
	intruderRuns   map[string]*intruderRunState
	intruderNext   int64
	// R79 P13 — live resource-pool state per running attack (editable from the results window).
	intruderLiveMu sync.Mutex
	intruderLive   map[string]*intruderLivePool

	logMu sync.Mutex
	logs  []string

	// R78 B1: live streaming (SSE) responses. streams is the registry the UI polls via
	// GetStream/ListStreams; streamCancels holds the cancel func of each in-flight stream.
	streamMu      sync.Mutex
	streams       map[int64]*StreamState
	streamCancels map[int64]context.CancelFunc
	streamNext    int64

	transportInsecure *http.Transport
	transportVerified *http.Transport
	jar               *projectCookieJar // R63: project cookie jar (full-attribute, listable)

	// R67: callback used when the engine itself updates settings (TLS pass-through auto-add).
	onSettingsAutoSave func(Settings)

	sendTrMu       sync.Mutex
	sendTransports map[string]*http.Transport
}

type heldIntercept struct {
	item PendingIntercept
	ch   chan InterceptDecision
}

type InterceptDecision struct {
	Action string
	Flow   *Flow
}

func NewProxyEngine(store *Store, ca *CertificateAuthority, settings Settings) *ProxyEngine {
	jar := newProjectCookieJar()
	eng := &ProxyEngine{
		store:           store,
		ca:              ca,
		settings:        settings,
		pending:         map[int64]*heldIntercept{},
		wsPending:       map[int64]*heldWSIntercept{},
		repeaterCancels: map[string]context.CancelFunc{},
		intruderRuns:    map[string]*intruderRunState{},
		jar:             jar,
		sendTransports:  map[string]*http.Transport{},
		streams:         map[int64]*StreamState{},
		streamCancels:   map[int64]context.CancelFunc{},
	}
	eng.rebuildTransports()
	return eng
}

func (p *ProxyEngine) Settings() Settings {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.settings
}

func (p *ProxyEngine) UpdateSettings(s Settings) {
	prev := p.Settings()
	p.mu.Lock()
	p.settings = s
	p.mu.Unlock()
	// Network settings (timeouts, TLS minimum version, upstream proxy rules, DNS overrides) affect
	// transports: rebuild the shared transports and drop cached per-config send transports.
	p.rebuildTransports()
	// R79 P50 — changing the upstream proxy / SOCKS5 configuration is a lifecycle event worth a
	// line in the Event log (it is the only place the user can see which proxy egress is in force).
	if upstreamProxySignature(prev.UpstreamProxyRules) != upstreamProxySignature(s.UpstreamProxyRules) {
		p.logUpstreamProxyRules(s.UpstreamProxyRules)
	}
}

// ---- Network settings plumbing (R48): timeouts, TLS minimum version, upstream HTTP proxy rules,
// DNS overrides. Every upstream transport (shared and Repeater/Intruder per-config) uses
// p.proxyForURL for upstream proxies and p.dialContext for DNS overrides + connect timeout.

func (p *ProxyEngine) timeoutDurations() (connect, response time.Duration) {
	s := p.Settings()
	c, r := s.ConnectTimeoutSec, s.ResponseTimeoutSec
	if c <= 0 {
		c = 120
	}
	if r <= 0 {
		r = 120
	}
	return time.Duration(c) * time.Second, time.Duration(r) * time.Second
}

func (p *ProxyEngine) tlsMinVersion() uint16 {
	if strings.TrimSpace(p.Settings().TLSMinVersion) == "1.3" {
		return tls.VersionTLS13
	}
	return tls.VersionTLS12
}

// matchDNSOverride returns the mapped IP for host (exact, *.suffix or .suffix match) or "".
func matchDNSOverride(rules []DNSOverride, host string) string {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	for _, r := range rules {
		pat := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(r.Hostname), "."))
		ip := strings.TrimSpace(r.IP)
		if pat == "" || ip == "" {
			continue
		}
		if pat == h {
			return ip
		}
		if strings.HasPrefix(pat, "*.") && strings.HasSuffix(h, pat[1:]) && h != pat[2:] {
			return ip
		}
		if strings.HasPrefix(pat, ".") && strings.HasSuffix(h, pat) {
			return ip
		}
	}
	return ""
}

// remoteIPOf extracts the peer IP from a connection (nil-safe; returns "" when unknown).
func remoteIPOf(c net.Conn) string {
	if c == nil || c.RemoteAddr() == nil {
		return ""
	}
	if ta, ok := c.RemoteAddr().(*net.TCPAddr); ok {
		return ta.IP.String()
	}
	if h, _, err := net.SplitHostPort(c.RemoteAddr().String()); err == nil {
		return h
	}
	return ""
}

// dialContext applies DNS overrides and the configured connect timeout before dialling, and uses
// the custom DNS servers (R79 P11) when Settings → Network → DNS enables them.
func (p *ProxyEngine) dialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	s := p.Settings()
	connectTO, _ := p.timeoutDurations()
	d := p.dialerFor(connectTO, 30*time.Second)
	if host, port, err := net.SplitHostPort(addr); err == nil {
		if ip := matchDNSOverride(s.DNSOverrides, host); ip != "" {
			addr = net.JoinHostPort(ip, port)
		}
	}
	return d.DialContext(ctx, network, addr)
}

// proxyForURL selects the upstream proxy for a request: the SOCKS proxy section when it is enabled
// (R79 P51 — it applies to every connection), otherwise the first enabled upstream proxy rule whose
// destination host glob matches the request host ("*" or empty = every host). The protocol picks
// the scheme Go's transport speaks: "http" (CONNECT for https targets) or "socks5" — sent as
// socks5h:// so the proxy resolves the hostname (R79 P11), or socks5:// when the SOCKS proxy
// section has "Use SOCKS proxy for DNS lookups" unticked.
func (p *ProxyEngine) proxyForURL(req *http.Request) (*url.URL, error) {
	if req == nil || req.URL == nil {
		return nil, nil
	}
	s := p.Settings()
	if r, ok := socksProxyRule(s); ok {
		scheme := "socks5h"
		if !socksProxyUsesDNS(s) {
			scheme = "socks5"
		}
		u := &url.URL{Scheme: scheme, Host: net.JoinHostPort(strings.TrimSpace(r.ProxyHost), strconv.Itoa(r.ProxyPort))}
		if r.Username != "" {
			u.User = url.UserPassword(r.Username, r.Password)
		}
		return u, nil
	}
	r, ok := matchUpstreamRule(s.UpstreamProxyRules, req.URL.Hostname())
	if !ok {
		return nil, nil
	}
	scheme := "http"
	if isSOCKS5Protocol(r.Protocol) {
		scheme = "socks5h"
	}
	u := &url.URL{Scheme: scheme, Host: net.JoinHostPort(strings.TrimSpace(r.ProxyHost), strconv.Itoa(r.ProxyPort))}
	if r.Username != "" {
		u.User = url.UserPassword(r.Username, r.Password)
	}
	return u, nil
}

func (p *ProxyEngine) buildTransport(protos *http.Protocols, verify bool, sni string, roots *x509.CertPool) *http.Transport {
	_, respTO := p.timeoutDurations()
	forceH2 := protos == nil || protos.HTTP2() || protos.UnencryptedHTTP2()
	tr := &http.Transport{
		Proxy:                 p.proxyForURL,
		DialContext:           p.dialContext,
		Protocols:             protos,
		ForceAttemptHTTP2:     forceH2,
		DisableCompression:    true,
		MaxIdleConns:          64,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: respTO,
		ExpectContinueTimeout: 1 * time.Second,
	}
	cfg := &tls.Config{InsecureSkipVerify: !verify, MinVersion: p.tlsMinVersion()}
	if verify {
		cfg.RootCAs = roots
	}
	if sni != "" {
		cfg.ServerName = sni
	}
	tr.TLSClientConfig = cfg
	p.attachFingerprintDialer(tr) // R79 P27: uTLS ClientHello when a fingerprint profile is selected
	return tr
}

func (p *ProxyEngine) rebuildTransports() {
	roots, _ := x509.SystemCertPool()
	if roots == nil {
		roots = x509.NewCertPool()
	}
	insecure := p.buildTransport(nil, false, "", nil)
	verified := p.buildTransport(nil, true, "", roots)
	p.mu.Lock()
	p.transportInsecure = insecure
	p.transportVerified = verified
	p.mu.Unlock()
	p.sendTrMu.Lock()
	p.sendTransports = map[string]*http.Transport{}
	p.sendTrMu.Unlock()
}

func (p *ProxyEngine) Addr() string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.proxyAddr
}

func (p *ProxyEngine) Running() bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.running
}

// setPortFallback records that the listener could not take the configured port and is running on
// to instead. Pass 0, 0 to clear it (a normal start on the configured port).
func (p *ProxyEngine) setPortFallback(from, to int) {
	p.mu.Lock()
	p.portFallbackFrom, p.portFallbackTo = from, to
	p.mu.Unlock()
}

// PortFallback reports the configured port the listener could not bind and the port it is actually
// using. active is false when the listener is on the configured port.
func (p *ProxyEngine) PortFallback() (from int, to int, active bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.portFallbackFrom, p.portFallbackTo,
		p.portFallbackFrom != 0 && p.portFallbackTo != 0 && p.portFallbackFrom != p.portFallbackTo
}

// R79 P50 — the Event log is the *lifecycle* log: listener state (started on which port, stopped,
// fallback), the upstream proxy / SOCKS5 configuration in force, TLS negotiation failures,
// extension load/unload, backup and project events. Per-request traffic ("GET /x -> 200", "BLOCK",
// "STREAM", "held", websocket frames) is deliberately NOT logged here: that is what Proxy → HTTP
// history and Logger are for, and a per-request line pushed every real event out of the 500-line
// ring within seconds.
func (p *ProxyEngine) logEvent(format string, args ...any) {
	line := fmt.Sprintf("%s  %s", time.Now().Format("15:04:05"), fmt.Sprintf(format, args...))
	p.logMu.Lock()
	p.logs = append(p.logs, line)
	if len(p.logs) > 500 {
		p.logs = p.logs[len(p.logs)-500:]
	}
	p.logMu.Unlock()
}

// upstreamProxyLabel describes one upstream proxy rule for the Event log: protocol, proxy address,
// the destinations it matches and whether credentials are configured (the password is never
// printed). SOCKS5 rules say SOCKS5, everything else HTTP.
func upstreamProxyLabel(r UpstreamProxyRule) string {
	proto := "HTTP"
	if isSOCKS5Protocol(r.Protocol) {
		proto = "SOCKS5"
	}
	dest := strings.TrimSpace(r.DestinationHost)
	if dest == "" || dest == "*" {
		dest = "all hosts"
	}
	creds := ""
	if r.Username != "" || r.Password != "" {
		creds = ", auth configured"
	}
	host := strings.TrimSpace(r.ProxyHost)
	if host == "" {
		host = "?"
	}
	return fmt.Sprintf("%s proxy %s for %s%s", proto, net.JoinHostPort(host, strconv.Itoa(r.ProxyPort)), dest, creds)
}

// logUpstreamProxyRules writes the enabled upstream proxy / SOCKS5 rules the engine will use, or
// that connections go direct when there are none.
func (p *ProxyEngine) logUpstreamProxyRules(rules []UpstreamProxyRule) {
	if p == nil {
		return
	}
	n := 0
	for _, r := range rules {
		if !r.Enabled {
			continue
		}
		n++
		p.logEvent("upstream %s", upstreamProxyLabel(r))
	}
	if n == 0 {
		p.logEvent("upstream proxy: none — connections go direct")
	}
}

// upstreamProxySignature compares the effective upstream proxy configuration without the password,
// so changing a rule (protocol, host, port, destination, credentials present) is detectable.
func upstreamProxySignature(rules []UpstreamProxyRule) string {
	var b strings.Builder
	for _, r := range rules {
		if !r.Enabled {
			continue
		}
		fmt.Fprintf(&b, "%s|%s|%s|%d|%t;", strings.ToLower(strings.TrimSpace(r.Protocol)), strings.TrimSpace(r.DestinationHost), strings.TrimSpace(r.ProxyHost), r.ProxyPort, r.Username != "" || r.Password != "")
	}
	return b.String()
}

// persistFlow stores a captured flow when logging is enabled (Settings.LoggingEnabled). When
// logging is off, requests still work; only the capture/logging side effect is skipped.
func (p *ProxyEngine) persistFlow(f *Flow) {
	st := p.Settings()
	if !st.LoggingEnabled {
		return
	}
	// R79 P33 — "ignore" out-of-scope traffic: keep forwarding it to the upstream, but do not record
	// it in history (or hand it to the other tools), which is what Burp's "Proxy history logging"
	// prompt sets. "log" and "block" both record.
	if !f.InScope && st.ScopeOOSPolicy == "ignore" {
		return
	}
	_ = p.store.InsertFlow(f)
}

func (p *ProxyEngine) Logs() []string {
	p.logMu.Lock()
	defer p.logMu.Unlock()
	out := make([]string, len(p.logs))
	copy(out, p.logs)
	return out
}

func (p *ProxyEngine) ClearLogs() {
	p.logMu.Lock()
	p.logs = nil
	p.logMu.Unlock()
}

// Start binds the proxy listener (host:port) and starts accepting connections.
func (p *ProxyEngine) Start(host string, port int) error {
	p.mu.Lock()
	if p.running {
		p.mu.Unlock()
		return nil
	}
	if host == "" {
		host = "127.0.0.1"
	}
	addr := fmt.Sprintf("%s:%d", host, port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		p.mu.Unlock()
		return fmt.Errorf("cannot listen on %s: %w", addr, err)
	}
	p.listener = ln
	p.running = true
	p.proxyAddr = ln.Addr().String()
	stop := make(chan struct{})
	p.stopOnce = stop
	p.mu.Unlock()
	// R79 P50 — listener lifecycle: which port the proxy actually bound, and which upstream proxy /
	// SOCKS5 rules are in force for the connections it will make. The bound address comes from the
	// listener (port 0 picks a free port), not from the requested one.
	p.logEvent("proxy listening on http://%s (HTTP proxy + HTTPS CONNECT)", ln.Addr().String())
	p.logUpstreamProxyRules(p.Settings().UpstreamProxyRules)
	go p.acceptLoop(ln, stop)
	return nil
}

func (p *ProxyEngine) Stop() {
	p.closeAllWSRepeaters()
	p.resumeAllScanGates()
	p.mu.Lock()
	if !p.running {
		p.mu.Unlock()
		return
	}
	p.running = false
	if p.stopOnce != nil {
		close(p.stopOnce)
		p.stopOnce = nil
	}
	if p.listener != nil {
		_ = p.listener.Close()
		p.listener = nil
	}
	p.mu.Unlock()
	p.logEvent("proxy stopped")
}

func (p *ProxyEngine) acceptLoop(ln net.Listener, stop chan struct{}) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			select {
			case <-stop:
				return
			default:
				p.logEvent("accept error: %v", err)
				return
			}
		}
		go p.handleConn(conn)
	}
}

func (p *ProxyEngine) handleConn(conn net.Conn) {
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Minute))
	br := bufio.NewReaderSize(conn, 16*1024)
	// R79 P44 — "Support invisible proxying": a client that does not know it is talking to a proxy (a
	// device told this listener is its gateway, an iptables redirect, ...) opens TLS straight on the
	// listener port with no CONNECT. The destination then comes from the SNI, or from "Redirect to
	// host" when the hello carries none.
	if st := p.Settings(); st.ProxyInvisible {
		if first, err := br.Peek(1); err == nil && len(first) == 1 && first[0] == 0x16 {
			p.handleInvisibleTLS(conn, br, st)
			return
		}
	}
	req, err := http.ReadRequest(br)
	if err != nil {
		if !errors.Is(err, io.EOF) {
			p.logEvent("proxy read error: %v", err)
		}
		return
	}
	if strings.EqualFold(req.Method, http.MethodConnect) {
		p.handleConnect(conn, br, req)
		return
	}
	p.handlePlainHTTP(conn, br, req)
}

func (p *ProxyEngine) handlePlainHTTP(conn net.Conn, br *bufio.Reader, req *http.Request) {
	targetHost := ""
	port := 80
	path := req.URL.RequestURI()
	if req.URL.IsAbs() {
		targetHost = req.URL.Hostname()
		if p := req.URL.Port(); p != "" {
			fmt.Sscanf(p, "%d", &port)
		}
		path = req.URL.RequestURI()
	} else {
		h, prt := splitHostPort(req.Host, 80)
		targetHost, port = h, prt
	}
	if targetHost == "" {
		_, _ = conn.Write([]byte("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
		return
	}
	if isWebSocketUpgrade(req) {
		p.handleWebSocketMITM(conn, br, req, "http", targetHost, port, path)
		return
	}
	body, _ := io.ReadAll(io.LimitReader(req.Body, 128<<20))
	_ = req.Body.Close()
	headers := headersFromHTTP(req.Header)
	bw := bufio.NewWriter(conn)
	flow, respStatus, respHeaders, respBody, respVersion, streamed := p.forward(&proxyRequest{
		Scheme: "http", Host: targetHost, Port: port, Method: req.Method, Path: path, Headers: headers, Body: body,
		ClientW: bw,
	})
	_ = respVersion
	if !streamed {
		_ = writeHTTPResponse(bw, respStatus, respHeaders, respBody)
	}
	_ = bw.Flush()
	_ = flow
}

// listenerRedirect applies Burp's "Edit proxy listener -> Request handling" options to one request
// the listener received: Redirect to host / Redirect to port move the destination, and Force use of
// TLS makes the upstream connection TLS even for a plain-HTTP request (a plain request to port 80
// then goes to 443 unless a redirect port says otherwise). The upstream Host header follows the
// redirect target because doUpstreamOpts derives it from host/port. The bool reports a change.
func listenerRedirect(s Settings, scheme, host string, port int) (string, string, int, bool) {
	if s.ProxyRedirectHost == "" && s.ProxyRedirectPort == 0 && !s.ProxyForceTLS {
		return scheme, host, port, false
	}
	outScheme, outHost, outPort := scheme, host, port
	if s.ProxyRedirectHost != "" {
		outHost = s.ProxyRedirectHost
	}
	if s.ProxyRedirectPort > 0 {
		outPort = s.ProxyRedirectPort
	}
	if s.ProxyForceTLS {
		outScheme = "https"
		if s.ProxyRedirectPort == 0 && outPort == 80 {
			outPort = 443
		}
	}
	changed := outScheme != scheme || outHost != host || outPort != port
	return outScheme, outHost, outPort, changed
}

type proxyRequest struct {
	Scheme  string
	Host    string
	Port    int
	Method  string
	Path    string
	Headers []Header
	Body    []byte
	// ClientW, when non-nil, is the connection the response will be written to. It lets forward()
	// relay a streaming (SSE) response chunk-by-chunk instead of buffering it (R78 B1). Nil means
	// "buffer everything" — the behaviour every other caller had before streaming existed.
	ClientW io.Writer
}

// forward executes one request through the proxy pipeline: flow capture -> request intercept ->
// upstream send -> response intercept -> store -> return what to write to the client.
// The final bool reports that the response was already written to pr.ClientW (streaming, R78 B1)
// and must not be written again by the caller.
func (p *ProxyEngine) forward(pr *proxyRequest) (Flow, int, []Header, []byte, string, bool) {
	settings := p.Settings()
	start := time.Now()
	// R79 P44 — Burp's "Edit proxy listener -> Request handling" options. forward() is only reached
	// from the listener paths (handlePlainHTTP / handleConnect), so redirecting here is exactly
	// "every request received by the listener".
	// R79 P50: the redirect lands on the flow itself; the Event log carries no per-request lines.
	if s2, h2, p2, changed := listenerRedirect(settings, pr.Scheme, pr.Host, pr.Port); changed {
		pr.Scheme, pr.Host, pr.Port = s2, h2, p2
	}
	method := normalizeMethod(pr.Method)
	headers := append([]Header{}, pr.Headers...)
	// strip hop-by-hop headers and Host/Content-Length (derived)
	headers = filterHeaders(headers)
	flow := Flow{
		Source:      "proxy",
		StartedAt:   start.UnixMilli(),
		Scheme:      pr.Scheme,
		Host:        pr.Host,
		Port:        pr.Port,
		Method:      method,
		Path:        pr.Path,
		HTTPVersion: "HTTP/1.1",
		InScope:     scopeAllows(settings, buildURL(pr.Scheme, pr.Host, pr.Port, pr.Path)),
		Request:     messageFromBytes(headers, pr.Body),
	}
	flow.ensureURL()
	// R79 P33 — "block" policy: an out-of-scope request is answered locally with a 403 and never
	// leaves the box, so the upstream never sees it. The flow still goes through persistFlow (so it
	// appears in history unless the policy is "ignore"), marked as blocked.
	if !flow.InScope && settings.ScopeOOSPolicy == "block" {
		body := append([]byte("dkproxy: request blocked — out of scope: "+flow.URL), '\n')
		flow.Error = "blocked: out of scope"
		flow.Status = 403
		flow.Response = messageFromBytes([]Header{{"Content-Type", "text/plain; charset=utf-8"}}, body)
		flow.HasResponse = true
		flow.DurationMs = time.Since(start).Milliseconds()
		p.persistFlow(&flow)
		return flow, 403, []Header{{"Content-Type", "text/plain; charset=utf-8"}}, body, "HTTP/1.1", false
	}
	// HTTP Match & Replace request rules (before request interception, so held traffic shows
	// the modified request and can still be edited further).
	applyRequestMatchReplace(&flow, settings.MatchReplace, settings.MatchReplaceInScopeOnly)

	// Request interception (master switch AND in-scope-only AND conditional interception rules).
	if settings.InterceptRequests && (!settings.InterceptInScopeOnly || flow.InScope) && interceptRulesAllow(&flow, settings.InterceptRequestRules, "request") {
		edited, drop := p.hold(flow, "request")
		if drop {
			flow.Error = "request dropped by intercept"
			flow.Status = 502
			flow.Response = messageFromBytes([]Header{{"Content-Type", "text/plain"}}, []byte("dropped by intercept"))
			flow.HasResponse = true
			flow.DurationMs = time.Since(start).Milliseconds()
			p.persistFlow(&flow)
			return flow, 502, []Header{{"Content-Type", "text/plain"}}, []byte("dropped by intercept"), "HTTP/1.1", false
		}
		if edited != nil {
			flow = *edited
			flow.Edited = true
			flow.Source = "proxy"
			flow.ensureURL()
		}
		flow.Intercepted = true
	}

	// R79 P25: extension onRequest hooks (an extension may rewrite the request before it goes
	// upstream — the flow is marked Edited when something changed).
	if p.extHooksReady() {
		p.ext.OnRequest(&flow)
	}

	// Upstream send (no redirect following for proxy). R78 B1: when the caller gave us a client
	// writer, a streaming (SSE) response is relayed to it chunk-by-chunk instead of buffered.
	var respStatus int
	var respHeaders []Header
	var respBody []byte
	var respVersion string
	var err error
	streamed := false
	if pr.ClientW != nil {
		respStatus, respHeaders, respBody, respVersion, err, streamed = p.upstreamForProxy(pr.ClientW, &flow, settings, start)
	} else {
		var remoteIP string
		respStatus, respHeaders, respBody, respVersion, err = p.doUpstreamOpts(context.Background(), flow.Scheme, flow.Host, flow.Port, flow.Method, flow.Path, flow.Request.Headers, flow.Request.Bytes(), false, false, false, upstreamOptions{Protocol: httpProtocolAuto, RemoteIP: &remoteIP})
		if remoteIP != "" {
			flow.IP = remoteIP
		}
	}
	flow.DurationMs = time.Since(start).Milliseconds()
	flow.HTTPVersion = respVersion
	if err != nil {
		flow.Error = err.Error()
		flow.Status = 502
		flow.Response = messageFromBytes([]Header{{"Content-Type", "text/plain"}}, []byte("dkproxy upstream error: "+err.Error()))
		flow.HasResponse = true
		p.persistFlow(&flow)
		return flow, 502, []Header{{"Content-Type", "text/plain"}}, []byte("dkproxy upstream error: " + err.Error()), "HTTP/1.1", false
	}
	if streamed {
		// The body already reached the client, so response Match & Replace and response
		// interception cannot affect it. Store exactly what was sent and finish.
		flow.Status = respStatus
		flow.Mime = headerValue(respHeaders, "Content-Type")
		flow.Response = messageFromBytes(respHeaders, respBody)
		flow.HasResponse = true
		flow.DurationMs = time.Since(start).Milliseconds()
		p.persistFlow(&flow)
		return flow, respStatus, respHeaders, respBody, respVersion, true
	}
	flow.Status = respStatus
	flow.Mime = headerValue(respHeaders, "Content-Type")
	flow.Response = messageFromBytes(respHeaders, respBody)
	flow.HasResponse = true
	// HTTP Match & Replace response rules (before response interception).
	applyResponseMatchReplace(&flow, settings.MatchReplace, settings.MatchReplaceInScopeOnly)
	// Response modification rules (R62 — Settings → Proxy → Response modification rules). Applied
	// before response interception, so held responses and the served client response both carry
	// the modified HTML / cookies.
	applyResponseModification(&flow, settings)

	// Response interception (master switch AND in-scope-only AND conditional interception rules).
	if settings.InterceptResponses && (!settings.InterceptInScopeOnly || flow.InScope) && interceptRulesAllow(&flow, settings.InterceptResponseRules, "response") {
		edited, drop := p.hold(flow, "response")
		if drop {
			flow.Error = "response dropped by intercept"
			flow.Status = 502
			flow.Response = messageFromBytes([]Header{{"Content-Type", "text/plain"}}, []byte("dropped by intercept"))
			flow.HasResponse = true
			p.persistFlow(&flow)
			return flow, 502, []Header{{"Content-Type", "text/plain"}}, []byte("dropped by intercept"), "HTTP/1.1", false
		}
		if edited != nil {
			flow = *edited
			flow.Edited = true
			flow.ensureURL()
		}
		flow.Intercepted = true
	}

	p.persistFlow(&flow)
	// R79 P25: extension onResponse hooks run on the finished response — after the flow is stored,
	// so the issues they report carry the flow id.
	if p.extHooksReady() {
		p.ext.OnResponse(p.store, flow)
	}
	if flow.HasResponse {
		return flow, flow.Status, flow.Response.Headers, flow.Response.Bytes(), "HTTP/1.1", false
	}
	return flow, flow.Status, nil, nil, "HTTP/1.1", false
}

// SetExtensions attaches the loaded JavaScript extension runtime (R79 P25). nil detaches it.
func (p *ProxyEngine) SetExtensions(rt *ExtRuntime) {
	p.mu.Lock()
	p.ext = rt
	p.mu.Unlock()
}

// doUpstream performs the actual HTTP(S) request via Go's HTTP transport.
func (p *ProxyEngine) doUpstream(scheme, host string, port int, method, path string, headers []Header, body []byte, followRedirects bool, useSystemVerify bool, useJar ...bool) (status int, respHeaders []Header, respBody []byte, version string, err error) {
	return p.doUpstreamCtx(context.Background(), scheme, host, port, method, path, headers, body, followRedirects, useSystemVerify, useJar...)
}

// HTTP protocol modes for Repeater/Intruder sends (Burp-style protocol selection).
const (
	httpProtocolAuto = "auto"
	httpProtocol11   = "http1.1"
	httpProtocol2    = "http2"
)

// normalizeHTTPProtocol maps API/UI values onto the canonical sender modes:
//   - "auto" (default, empty): TLS ALPN negotiates h2 when the server offers it, otherwise
//     HTTP/1.1; plaintext http:// targets use HTTP/1.1.
//   - "http1.1": force HTTP/1.1 (TLS ALPN offers only http/1.1).
//   - "http2": force HTTP/2 — ALPN h2 for https:// targets, h2c prior knowledge for http://.
func normalizeHTTPProtocol(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "auto", "negotiate", "default":
		return httpProtocolAuto, nil
	case "http1.1", "http/1.1", "http1", "1.1", "h1":
		return httpProtocol11, nil
	case "http2", "http/2", "http/2.0", "h2", "h2c", "2":
		return httpProtocol2, nil
	}
	return "", fmt.Errorf("unsupported HTTP protocol %q (use auto, http1.1 or http2)", raw)
}

// normalizeSNIOverride validates the optional Repeater SNI override (a bare hostname).
func normalizeSNIOverride(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if strings.Contains(s, "://") || strings.ContainsAny(s, "/\\ \t\r\n:") {
		return "", fmt.Errorf("invalid SNI override %q (use a bare hostname without scheme, port or path, e.g. virtual.example.com)", raw)
	}
	return s, nil
}

// normalizeResponseVersion reports HTTP/2 responses the way Burp Suite displays them
// ("HTTP/2 200" rather than Go's "HTTP/2.0 200").
func normalizeResponseVersion(proto string) string {
	p := strings.TrimSpace(proto)
	if p == "" {
		return "HTTP/1.1"
	}
	if strings.HasPrefix(strings.ToUpper(p), "HTTP/2") {
		return "HTTP/2"
	}
	return p
}

// upstreamOptions carries per-request transport choices for Repeater/Intruder sends.
type upstreamOptions struct {
	Protocol     string // "" / auto | http1.1 | http2
	SNI          string // optional TLS SNI + certificate hostname override (https only)
	HostHeader   string // optional outgoing Host header override (raw Host edits, Host payloads)
	RedirectMode string // "" (derive from followRedirects) | never | onsite | inscope | always
	// R78 B3: when non-nil, receives the URL the response actually came from after redirects were
	// followed. Callers that do not care pass nil, so the signature stays unchanged.
	FinalURL *string
	// R79 H1b: when non-nil, receives the remote IP of the upstream connection (Flow.IP).
	RemoteIP *string
	// R79 P12: when non-nil, receive Burp's Response received / Response completed timings (ms from
	// the send: response headers, then body fully read).
	ResponseReceivedMs  *int64
	ResponseCompletedMs *int64
	// R79 P8: DisableKeepAlive closes the connection after the request (Repeater's "Enable HTTP/1
	// / HTTP/2 connection reuse" off). SkipRedirectCookies stops the redirect chain from keeping a
	// Set-Cookie cookie jar ("Process cookies in redirections" off).
	DisableKeepAlive    bool
	SkipRedirectCookies bool
}

// R56 — Burp-style Repeater redirect modes.
const (
	redirectModeNever   = "never"
	redirectModeOnsite  = "onsite"
	redirectModeInscope = "inscope"
	redirectModeAlways  = "always"
)

// normalizeRedirectMode maps user/API spellings to never|onsite|inscope|always; "" = unknown/empty.
func normalizeRedirectMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "never", "none", "false", "off", "no":
		return redirectModeNever
	case "onsite", "on-site", "on_site", "on site", "same-site", "same site", "same-site-only":
		return redirectModeOnsite
	case "inscope", "in-scope", "in_scope", "in scope", "scope":
		return redirectModeInscope
	case "always", "true", "on", "yes", "follow":
		return redirectModeAlways
	}
	return ""
}

// transportForSend returns the http.Transport for one send configuration. Auto with no SNI
// override reuses the shared proxy transports (existing behaviour); explicit HTTP/1.1, HTTP/2
// and SNI override use cached per-configuration transports so HTTP/2 connections are reused.
func (p *ProxyEngine) transportForSend(scheme, protocol string, verify bool, sni string, disableKeepAlive bool) *http.Transport {
	s := p.Settings()
	if protocol == httpProtocolAuto && sni == "" && !disableKeepAlive {
		p.mu.RLock()
		tr := p.transportInsecure
		if verify {
			tr = p.transportVerified
		}
		p.mu.RUnlock()
		return tr
	}
	key := fmt.Sprintf("%s|%s|%s|%t|%s|%d|%d|%t", scheme, protocol, sni, verify, s.TLSMinVersion, s.ConnectTimeoutSec, s.ResponseTimeoutSec, disableKeepAlive)
	p.sendTrMu.Lock()
	defer p.sendTrMu.Unlock()
	if tr, ok := p.sendTransports[key]; ok {
		return tr
	}
	protos := &http.Protocols{}
	switch protocol {
	case httpProtocol11:
		protos.SetHTTP1(true)
	case httpProtocol2:
		if scheme == "https" {
			protos.SetHTTP2(true) // ALPN h2 only
		} else {
			protos.SetUnencryptedHTTP2(true) // h2c prior knowledge
		}
	default:
		protos.SetHTTP1(true)
		protos.SetHTTP2(true)
	}
	roots, _ := x509.SystemCertPool()
	if roots == nil {
		roots = x509.NewCertPool()
	}
	tr := p.buildTransport(protos, verify, sni, roots)
	// R79 P8: "Enable HTTP/1 / HTTP/2 connection reuse" off → a fresh connection per request
	// (Go's Transport.DisableKeepAlives covers both HTTP/1 keep-alive and HTTP/2 connection reuse).
	tr.DisableKeepAlives = disableKeepAlive
	if p.sendTransports == nil {
		p.sendTransports = map[string]*http.Transport{}
	}
	p.sendTransports[key] = tr
	return tr
}

func (p *ProxyEngine) doUpstreamCtx(ctx context.Context, scheme, host string, port int, method, path string, headers []Header, body []byte, followRedirects bool, useSystemVerify bool, useJar ...bool) (status int, respHeaders []Header, respBody []byte, version string, err error) {
	jarOn := len(useJar) > 0 && useJar[0]
	return p.doUpstreamOpts(ctx, scheme, host, port, method, path, headers, body, followRedirects, useSystemVerify, jarOn, upstreamOptions{Protocol: httpProtocolAuto})
}

// doUpstreamOpts performs the actual HTTP(S) request through Go's HTTP transport, optionally
// forcing HTTP/1.1 or HTTP/2 (TLS ALPN h2 / h2c prior knowledge) and overriding TLS SNI + the
// certificate hostname or the outgoing Host header.
func (p *ProxyEngine) doUpstreamOpts(ctx context.Context, scheme, host string, port int, method, path string, headers []Header, body []byte, followRedirects bool, useSystemVerify, useJar bool, opts upstreamOptions) (status int, respHeaders []Header, respBody []byte, version string, err error) {
	settings := p.Settings()
	protocol, perr := normalizeHTTPProtocol(opts.Protocol)
	if perr != nil {
		return 0, nil, nil, "HTTP/1.1", perr
	}
	sni, serr := normalizeSNIOverride(opts.SNI)
	if serr != nil {
		return 0, nil, nil, "HTTP/1.1", serr
	}
	if !useSystemVerify {
		useSystemVerify = settings.VerifyUpstream
	}
	scheme = normalizeScheme(scheme)
	if port == 0 {
		port = defaultPort(scheme)
	}
	targetURL := buildURL(scheme, host, port, path)
	var rd io.Reader
	if len(body) > 0 {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, targetURL, rd)
	if err != nil {
		return 0, nil, nil, "HTTP/1.1", err
	}
	req.Header = http.Header{}
	for _, h := range headers {
		if isHopByHop(h.Name) || strings.EqualFold(h.Name, "host") || strings.EqualFold(h.Name, "content-length") {
			continue
		}
		req.Header.Add(h.Name, h.Value)
	}
	if len(body) > 0 || method == "POST" || method == "PUT" || method == "PATCH" {
		req.ContentLength = int64(len(body))
	} else {
		req.ContentLength = 0
	}
	req.Host = host
	if (scheme == "http" && port != 80) || (scheme == "https" && port != 443) {
		req.Host = fmt.Sprintf("%s:%d", host, port)
	}
	if hh := strings.TrimSpace(opts.HostHeader); hh != "" {
		req.Host = hh // raw Host header / Intruder Host payload override (dial target stays host:port)
	}
	tr := p.transportForSend(scheme, protocol, useSystemVerify, sni, opts.DisableKeepAlive)
	// R68 — mTLS: when a client-certificate rule matches this host, use a transport clone that
	// presents the configured PEM certificate during the upstream TLS handshake.
	if scheme == "https" {
		if tc := p.clientCertTransport(tr, host, sni, settings); tc != nil {
			tr = tc
		}
	}
	client := &http.Client{Transport: tr, Timeout: 60 * time.Second}
	redirectMode := normalizeRedirectMode(opts.RedirectMode)
	if redirectMode == "" {
		if followRedirects {
			redirectMode = redirectModeAlways
		} else {
			redirectMode = redirectModeNever
		}
	}
	if useJar && p.jar != nil {
		client.Jar = p.jar
	} else if redirectMode != redirectModeNever && !opts.SkipRedirectCookies {
		// "Process cookies in redirects": keep an in-memory jar for this redirect chain so a
		// Set-Cookie on a 3xx hop is sent on the next hop (Burp's default behaviour).
		if j, jerr := cookiejar.New(nil); jerr == nil {
			client.Jar = j
		}
	}
	origHost := req.URL.Hostname()
	switch redirectMode {
	case redirectModeNever:
		client.CheckRedirect = func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }
	case redirectModeOnsite:
		// On-site only: follow redirects only to the same domain (hostname), like Burp.
		client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			if !strings.EqualFold(next.URL.Hostname(), origHost) {
				return http.ErrUseLastResponse
			}
			return nil
		}
	case redirectModeInscope:
		// In-scope only: follow only when the destination URL matches the project scope.
		client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			if !scopeAllows(settings, next.URL.String()) {
				return http.ErrUseLastResponse
			}
			return nil
		}
	default: // always
		client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			return nil
		}
	}
	sendStart := time.Now()
	// R79 H1b: record the remote IP of the connection that actually served the response.
	var remoteIP string
	if opts.RemoteIP != nil {
		req = req.WithContext(httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
			GotConn: func(info httptrace.GotConnInfo) { remoteIP = remoteIPOf(info.Conn) },
		}))
		defer func() {
			if remoteIP != "" {
				*opts.RemoteIP = remoteIP
			}
		}()
	}
	resp, err := client.Do(req)
	if opts.ResponseReceivedMs != nil {
		*opts.ResponseReceivedMs = time.Since(sendStart).Milliseconds()
	}
	if err != nil {
		if protocol == httpProtocol2 && scheme == "https" && strings.Contains(err.Error(), "application protocol") {
			return 0, nil, nil, "HTTP/1.1", fmt.Errorf("HTTP/2 was requested, but the server did not negotiate h2 via TLS ALPN (it may only support HTTP/1.1): %w", err)
		}
		return 0, nil, nil, "HTTP/1.1", err
	}
	if opts.FinalURL != nil && resp.Request != nil && resp.Request.URL != nil {
		*opts.FinalURL = resp.Request.URL.String()
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 256<<20))
	if opts.ResponseCompletedMs != nil {
		*opts.ResponseCompletedMs = time.Since(sendStart).Milliseconds()
	}
	if err != nil {
		return 0, nil, nil, "HTTP/1.1", err
	}
	hs := headersFromHTTP(resp.Header)
	version = normalizeResponseVersion(resp.Proto)
	return resp.StatusCode, hs, b, version, nil
}

// isTimeoutError reports whether an upstream error means the request ran out of time — Burp's
// results table shows this in its own Timeout column next to the Error text (R79 P12).
func isTimeoutError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, os.ErrDeadlineExceeded) || os.IsTimeout(err) {
		return true
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "timeout") || strings.Contains(msg, "timed out") || strings.Contains(msg, "deadline exceeded")
}

func headersFromHTTP(h http.Header) []Header {
	keys := make([]string, 0, len(h))
	for k := range h {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := []Header{}
	for _, k := range keys {
		for _, v := range h[k] {
			out = append(out, Header{Name: k, Value: v})
		}
	}
	return out
}

func filterHeaders(in []Header) []Header {
	out := make([]Header, 0, len(in))
	for _, h := range in {
		if isHopByHop(h.Name) || strings.EqualFold(h.Name, "host") || strings.EqualFold(h.Name, "content-length") {
			continue
		}
		out = append(out, h)
	}
	return out
}

func isHopByHop(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "connection", "proxy-connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authenticate", "proxy-authorization":
		return true
	}
	return false
}

func headerValue(headers []Header, name string) string {
	for _, h := range headers {
		if strings.EqualFold(h.Name, name) {
			return h.Value
		}
	}
	return ""
}

var statusText = map[int]string{
	100: "Continue", 101: "Switching Protocols", 200: "OK", 201: "Created", 204: "No Content", 206: "Partial Content",
	301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 307: "Temporary Redirect", 308: "Permanent Redirect",
	400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 408: "Request Timeout", 413: "Payload Too Large", 429: "Too Many Requests",
	500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
}

func writeHTTPResponse(w io.Writer, status int, headers []Header, body []byte) error {
	if status == 0 {
		status = 502
	}
	reason := statusText[status]
	if reason == "" {
		reason = "Status"
	}
	var b bytes.Buffer
	fmt.Fprintf(&b, "HTTP/1.1 %d %s\r\n", status, reason)
	hasCT := false
	for _, h := range headers {
		if isHopByHop(h.Name) || strings.EqualFold(h.Name, "content-length") {
			continue
		}
		if strings.EqualFold(h.Name, "content-type") {
			hasCT = true
		}
		fmt.Fprintf(&b, "%s: %s\r\n", h.Name, h.Value)
	}
	if !hasCT {
		b.WriteString("Content-Type: text/plain; charset=utf-8\r\n")
	}
	fmt.Fprintf(&b, "Content-Length: %d\r\nConnection: close\r\n\r\n", len(body))
	b.Write(body)
	_, err := w.Write(b.Bytes())
	return err
}

// ---- HTTPS CONNECT / MITM ----

func (p *ProxyEngine) handleConnect(conn net.Conn, br *bufio.Reader, req *http.Request) {
	host, port := splitHostPort(req.Host, 443)
	if host == "" {
		_, _ = conn.Write([]byte("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n"))
		return
	}
	if _, err := conn.Write([]byte("HTTP/1.1 200 Connection Established\r\nProxy-Agent: dkproxy\r\n\r\n")); err != nil {
		return
	}
	settings := p.Settings()
	_ = conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	hello, _ := peekClientHello(br)
	_ = conn.SetReadDeadline(time.Time{})
	sni := parseSNI(hello)
	// R79 P44 — "Support invisible proxying": a CONNECT tunnel whose first bytes are not a TLS
	// ClientHello (a non-HTTP protocol, a server-first protocol that sent nothing yet) is relayed raw
	// to the CONNECT target instead of failing a TLS handshake.
	if settings.ProxyInvisible && (len(hello) == 0 || hello[0] != 0x16) {
		p.tunnelRaw(conn, br, host, port, "invisible proxying")
		return
	}
	// R67 — TLS pass-through: matching CONNECT targets are relayed raw (no certificate is forged
	// and the session is not decrypted / stored).
	if tlsPassThroughMatches(settings, host, sni, port) {
		p.tunnelTLSPassThrough(conn, br, host, port)
		return
	}
	p.mitmTLS(conn, br, host, port, sni)
}

// handleInvisibleTLS serves a TLS connection that arrived on the listener port without CONNECT
// ("Support invisible proxying"). The destination is the SNI host:443, or the Redirect to host/port
// target when the hello carries no SNI.
func (p *ProxyEngine) handleInvisibleTLS(conn net.Conn, br *bufio.Reader, settings Settings) {
	_ = conn.SetReadDeadline(time.Now().Add(800 * time.Millisecond))
	hello, _ := peekClientHello(br)
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Minute))
	sni := parseSNI(hello)
	host, port := sni, 443
	if host == "" && settings.ProxyRedirectHost != "" {
		host = settings.ProxyRedirectHost
		if settings.ProxyRedirectPort > 0 {
			port = settings.ProxyRedirectPort
		}
	}
	if host == "" {
		p.logEvent("invisible proxying: TLS on the listener port without SNI and no Redirect to host — no destination, closing")
		return
	}
	if tlsPassThroughMatches(settings, host, sni, port) {
		p.tunnelTLSPassThrough(conn, br, host, port)
		return
	}
	p.mitmTLS(conn, br, host, port, sni)
}

// mitmTLS forges a leaf certificate for the client-facing host (the SNI when present) and relays the
// HTTP requests inside the tunnel through forward().
func (p *ProxyEngine) mitmTLS(conn net.Conn, br *bufio.Reader, host string, port int, sni string) {
	certHost := host
	if sni != "" {
		certHost = sni
	}
	// R79 P45 — the certificate / TLS protocols / HTTP choices of Burp's "Edit proxy listener" dialog
	// (listener_tls.go) decide what this listener presents and which versions / protocols it offers.
	tlsCfg, cerr := p.listenerTLSConfig(certHost, p.Settings())
	if cerr != nil {
		p.logEvent("listener TLS config error for %s: %v", certHost, cerr)
		return
	}
	wrapped := &bufferedConn{Conn: conn, r: br}
	tlsConn := tls.Server(wrapped, tlsCfg)
	if err := tlsConn.Handshake(); err != nil {
		// R79 P50 — a TLS negotiation failure is exactly what the Event log is for; name the
		// host:port the client was reaching so it can be matched against the target.
		p.logEvent("TLS MITM handshake failed for %s: %v", net.JoinHostPort(host, strconv.Itoa(port)), err)
		// R67 — "Automatically add on client TLS negotiation failure": remember the target so the
		// client's retry is tunneled raw.
		p.addTlsPassThroughAuto(host, port)
		return
	}
	defer tlsConn.Close()
	// R79 P45 — "Allow clients to use HTTP/2" (the dialog's HTTP tab, on by default): when the client
	// negotiated h2 in ALPN the tunnel is served as HTTP/2 instead of the HTTP/1.1 loop below.
	if tlsConn.ConnectionState().NegotiatedProtocol == "h2" {
		p.serveMITMH2(tlsConn, host, port)
		return
	}
	_ = tlsConn.SetReadDeadline(time.Now().Add(2 * time.Minute))
	tbr := bufio.NewReaderSize(tlsConn, 16*1024)
	for {
		inner, err := http.ReadRequest(tbr)
		if err != nil {
			return
		}
		if isWebSocketUpgrade(inner) {
			p.handleWebSocketMITM(tlsConn, tbr, inner, "https", host, port, inner.URL.RequestURI())
			return
		}
		body, _ := io.ReadAll(io.LimitReader(inner.Body, 128<<20))
		_ = inner.Body.Close()
		headers := headersFromHTTP(inner.Header)
		path := inner.URL.RequestURI()
		tbw := bufio.NewWriter(tlsConn)
		flow, st, rh, rb, _, streamed := p.forward(&proxyRequest{Scheme: "https", Host: host, Port: port, Method: inner.Method, Path: path, Headers: headers, Body: body, ClientW: tbw})
		_ = flow
		if !streamed {
			if err := writeHTTPResponse(tbw, st, rh, rb); err != nil {
				return
			}
		}
		if err := tbw.Flush(); err != nil {
			return
		}
		return // one request per TLS connection for MVP simplicity
	}
}

// serveMITMH2 serves an intercepted TLS connection whose client negotiated HTTP/2 (Burp's HTTP tab:
// "Allow clients to use HTTP/2"). Go's http.Server drives the HTTP/2 connection and every request
// goes through forward(), so scope, match & replace, interception, scanning and the history are
// identical to the HTTP/1.1 path. WebSocket upgrades cannot be hijacked on an HTTP/2 connection
// (RFC 8441 is not implemented by Go's server), so they are answered 502 with an event-log line.
func (p *ProxyEngine) serveMITMH2(tlsConn *tls.Conn, host string, port int) {
	ln := &singleTLSConnListener{conn: tlsConn, release: make(chan struct{}), addr: tlsConn.LocalAddr()}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p.forwardMITMH2(w, r, host, port)
		}),
		ConnState: func(_ net.Conn, st http.ConnState) {
			if st == http.StateClosed || st == http.StateHijacked {
				ln.releaseOnce()
			}
		},
		ErrorLog: log.New(io.Discard, "", 0),
	}
	_ = srv.Serve(ln)
}

// forwardMITMH2 runs one HTTP/2 request from an intercepted client through the proxy pipeline.
func (p *ProxyEngine) forwardMITMH2(w http.ResponseWriter, r *http.Request, host string, port int) {
	if isWebSocketUpgrade(r) {
		p.logEvent("websocket upgrade over HTTP/2 on the proxy listener is not supported — the client must use HTTP/1.1")
		http.Error(w, "dkproxy: WebSocket over HTTP/2 is not supported; connect with HTTP/1.1", http.StatusBadGateway)
		return
	}
	body, _ := io.ReadAll(io.LimitReader(r.Body, 128<<20))
	_ = r.Body.Close()
	headers := headersFromHTTP(r.Header)
	_, st, rh, rb, _, _ := p.forward(&proxyRequest{Scheme: "https", Host: host, Port: port, Method: r.Method, Path: r.URL.RequestURI(), Headers: headers, Body: body})
	h := w.Header()
	for _, hd := range rh {
		if isHopByHop(hd.Name) || strings.EqualFold(hd.Name, "content-length") {
			continue
		}
		h.Add(hd.Name, hd.Value)
	}
	w.WriteHeader(st)
	_, _ = w.Write(rb)
}

// singleTLSConnListener hands one accepted connection to http.Server.Serve and blocks until the
// server reports that connection closed, so the caller keeps the tunnel open for its lifetime.
type singleTLSConnListener struct {
	mu      sync.Mutex
	conn    *tls.Conn
	addr    net.Addr
	release chan struct{}
	once    sync.Once
}

func (l *singleTLSConnListener) Accept() (net.Conn, error) {
	l.mu.Lock()
	c := l.conn
	l.conn = nil
	l.mu.Unlock()
	if c != nil {
		return c, nil
	}
	<-l.release
	return nil, io.EOF
}
func (l *singleTLSConnListener) Close() error   { return nil }
func (l *singleTLSConnListener) Addr() net.Addr { return l.addr }
func (l *singleTLSConnListener) releaseOnce()   { l.once.Do(func() { close(l.release) }) }

type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (b *bufferedConn) Read(p []byte) (int, error) { return b.r.Read(p) }

func peekClientHello(br *bufio.Reader) ([]byte, error) {
	// Peek enough bytes for the TLS record containing the ClientHello. The read deadline above
	// bounds the wait; if fewer bytes arrive we parse what is buffered.
	buf := make([]byte, 0, 4096)
	_, _ = br.Peek(1)
	n := br.Buffered()
	if n > 4096 {
		n = 4096
	}
	b, err := br.Peek(n)
	if err != nil && len(b) == 0 {
		return nil, err
	}
	buf = append(buf, b...)
	return buf, nil
}

// parseSNI extracts the server_name extension from a TLS ClientHello record.
func parseSNI(data []byte) string {
	if len(data) < 5 || data[0] != 0x16 {
		return ""
	}
	recLen := int(binary.BigEndian.Uint16(data[3:5]))
	if len(data) < 5+recLen {
		// truncated: parse what we have (peek may have returned partial hello)
		recLen = len(data) - 5
	}
	hs := data[5 : 5+recLen]
	if len(hs) < 4 || hs[0] != 0x01 {
		return ""
	}
	// handshake header: type(1) + len(3)
	if len(hs) < 4+2+32+1 {
		return ""
	}
	p := 4 + 2 + 32
	if p >= len(hs) {
		return ""
	}
	sidLen := int(hs[p])
	p += 1 + sidLen
	if p+2 > len(hs) {
		return ""
	}
	csLen := int(binary.BigEndian.Uint16(hs[p : p+2]))
	p += 2 + csLen
	if p >= len(hs) {
		return ""
	}
	compLen := int(hs[p])
	p += 1 + compLen
	if p+2 > len(hs) {
		return ""
	}
	extLen := int(binary.BigEndian.Uint16(hs[p : p+2]))
	p += 2
	end := p + extLen
	if end > len(hs) {
		end = len(hs)
	}
	for p+4 <= end {
		typ := binary.BigEndian.Uint16(hs[p : p+2])
		l := int(binary.BigEndian.Uint16(hs[p+2 : p+4]))
		p += 4
		if p+l > end {
			break
		}
		if typ == 0 {
			ext := hs[p : p+l]
			if len(ext) >= 5 {
				listLen := int(binary.BigEndian.Uint16(ext[0:2]))
				q := 2
				_ = listLen
				for q+3 <= len(ext) {
					nameType := ext[q]
					nameLen := int(binary.BigEndian.Uint16(ext[q+1 : q+3]))
					q += 3
					if q+nameLen > len(ext) {
						break
					}
					if nameType == 0 {
						return string(ext[q : q+nameLen])
					}
					q += nameLen
				}
			}
		}
		p += l
	}
	return ""
}

// ---- intercept broker ----

func (p *ProxyEngine) hold(flow Flow, direction string) (edited *Flow, drop bool) {
	p.interceptMu.Lock()
	p.nextID++
	id := p.nextID
	item := PendingIntercept{ID: id, FlowID: flow.ID, Direction: direction, Flow: flow}
	h := &heldIntercept{item: item, ch: make(chan InterceptDecision, 1)}
	p.pending[id] = h
	p.interceptMu.Unlock()
	dec := <-h.ch
	p.interceptMu.Lock()
	delete(p.pending, id)
	p.interceptMu.Unlock()
	if dec.Action == "drop" {
		return nil, true
	}
	if dec.Flow != nil {
		return dec.Flow, false
	}
	return nil, false
}

func (p *ProxyEngine) PendingIntercepts() []PendingIntercept {
	p.interceptMu.Lock()
	defer p.interceptMu.Unlock()
	out := make([]PendingIntercept, 0, len(p.pending))
	ids := make([]int64, 0, len(p.pending))
	for id := range p.pending {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
		out = append(out, p.pending[id].item)
	}
	return out
}

func (p *ProxyEngine) ResolveIntercept(id int64, action string, edited Flow) error {
	p.interceptMu.Lock()
	h, ok := p.pending[id]
	p.interceptMu.Unlock()
	if !ok {
		return fmt.Errorf("intercept %d not found", id)
	}
	dec := InterceptDecision{Action: action}
	if action != "drop" && (edited.ID != 0 || edited.Host != "" || edited.Path != "") {
		f := edited
		dec.Flow = &f
	}
	select {
	case h.ch <- dec:
		return nil
	default:
		return fmt.Errorf("intercept %d already resolved", id)
	}
}

// ---- scope matching ----

func scopeAllows(s Settings, rawURL string) bool {
	// R79 P23 — "Use advanced scope control": component rules decide when they have an enabled
	// include rule; otherwise the full-URL glob lists below stay in charge.
	if s.ScopeAdvanced {
		if ok, decided := advancedScopeAllows(s, rawURL); decided {
			return ok
		}
	}
	for _, pat := range s.ScopeExclude {
		if globMatch(strings.TrimSpace(pat), rawURL) {
			return false
		}
	}
	inc := 0
	for _, pat := range s.ScopeInclude {
		if strings.TrimSpace(pat) == "" {
			continue
		}
		inc++
		if globMatch(strings.TrimSpace(pat), rawURL) {
			return true
		}
	}
	if inc == 0 {
		return true
	}
	return false
}

func globMatch(pattern, s string) bool {
	if pattern == "" {
		return false
	}
	var b strings.Builder
	b.WriteString("^")
	for _, r := range pattern {
		switch r {
		case '*':
			b.WriteString(".*")
		case '?':
			b.WriteString(".")
		default:
			b.WriteString(regexp.QuoteMeta(string(r)))
		}
	}
	b.WriteString("$")
	re, err := regexp.Compile("(?i)" + b.String())
	if err != nil {
		return false
	}
	return re.MatchString(s)
}

// Repeater / Intruder share the upstream sender. sendRepeaterFlow persists a flow and returns it.
func (p *ProxyEngine) sendRepeaterFlow(req RepeaterRequest, source string, persist bool) Flow {
	return p.sendRepeaterFlowCtx(context.Background(), req, source, persist)
}

func (p *ProxyEngine) sendRepeaterFlowCtx(ctx context.Context, req RepeaterRequest, source string, persist bool) Flow {
	scheme := normalizeScheme(req.Scheme)
	// R79 P8: Burp's "Repeater settings for this tab" — the tab's own set when the user changed a
	// toggle, otherwise the global Repeater defaults (Settings → Tools → Repeater).
	eff := p.repeaterTabSettings(req)
	port := req.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	method := normalizeMethod(req.Method)
	path := req.Path
	if path == "" {
		path = "/"
	}
	headers := filterHeaders(req.Headers)
	body := []byte(req.BodyText)
	// R78 C5: a binary body arrives Base64-encoded (BodyText is empty then). A malformed Base64 is
	// refused rather than silently sending an empty body.
	if req.BodyText == "" && strings.TrimSpace(req.BodyBase64) != "" {
		dec, derr := base64.StdEncoding.DecodeString(strings.TrimSpace(req.BodyBase64))
		if derr != nil {
			flow := Flow{Source: source, StartedAt: nowMs(), Scheme: scheme, Host: req.Host, Port: port, Method: method, Path: path,
				Error: "invalid Base64 request body: " + derr.Error()}
			flow.ensureURL()
			return flow
		}
		body = dec
	}
	// R79 P8 — "Normalize HTTP/1 line endings": an HTTP/1 request is sent with CRLF line endings
	// throughout (a body pasted with bare LF is sent as CRLF). Off sends the bytes verbatim.
	if eff.NormalizeLineEndings {
		if pr, nerr := normalizeHTTPProtocol(req.Protocol); nerr == nil && pr != httpProtocol2 {
			body = normalizeHTTP1LineEndings(body)
		}
	}
	hostHeader := ""
	for _, h := range req.Headers {
		if strings.EqualFold(strings.TrimSpace(h.Name), "Host") && strings.TrimSpace(h.Value) != "" {
			hostHeader = strings.TrimSpace(h.Value)
			break
		}
	}
	proto, perr := normalizeHTTPProtocol(req.Protocol)
	sni, serr := normalizeSNIOverride(req.SNI)
	start := time.Now()
	settings := p.Settings()
	flow := Flow{
		Source: source, StartedAt: start.UnixMilli(), Scheme: scheme, Host: req.Host, Port: port,
		Method: method, Path: path, HTTPVersion: "HTTP/1.1", InScope: scopeAllows(settings, buildURL(scheme, req.Host, port, path)),
		Request: messageFromBytes(headers, body),
	}
	flow.ensureURL()
	if perr != nil || serr != nil {
		if perr != nil {
			flow.Error = perr.Error()
		} else {
			flow.Error = serr.Error()
		}
		flow.DurationMs = time.Since(start).Milliseconds()
		return flow
	}
	applyRequestMatchReplace(&flow, settings.MatchReplace, settings.MatchReplaceInScopeOnly)
	// R79 P25: extension onRequest hooks also apply to Repeater / Intruder sends.
	if p.extHooksReady() {
		p.ext.OnRequest(&flow)
	}
	if !eff.UpdateContentLength {
		// "Update Content-Length" off: the request's own Content-Length header is sent verbatim
		// over a raw HTTP/1.1 connection (Go's transport always recomputes it), see
		// sendRepeaterVerbatim.
		return p.sendRepeaterVerbatim(ctx, flow, hostHeader, req, eff, persist)
	}
	redirectMode := normalizeRedirectMode(req.RedirectMode)
	if redirectMode == "" {
		if req.FollowRedirects {
			redirectMode = redirectModeAlways
		} else {
			redirectMode = redirectModeNever
		}
	}
	// R79 P8: connection reuse toggles → DisableKeepAlives. With Protocol Auto both must be off to
	// close the connection (the wire protocol of an Auto send is only known after ALPN).
	disableKA := false
	switch proto {
	case httpProtocol11:
		disableKA = !eff.HTTP1ConnectionReuse
	case httpProtocol2:
		disableKA = !eff.HTTP2ConnectionReuse
	default:
		disableKA = !eff.HTTP1ConnectionReuse || !eff.HTTP2ConnectionReuse
	}
	finalURL := ""
	var remoteIP string
	var receivedMs, completedMs int64
	st, rh, rb, ver, err := p.doUpstreamOpts(ctx, flow.Scheme, flow.Host, flow.Port, flow.Method, flow.Path, flow.Request.Headers, flow.Request.Bytes(), req.FollowRedirects, false, req.UseCookieJar, upstreamOptions{Protocol: proto, SNI: sni, HostHeader: hostHeader, RedirectMode: redirectMode, FinalURL: &finalURL, RemoteIP: &remoteIP, ResponseReceivedMs: &receivedMs, ResponseCompletedMs: &completedMs, DisableKeepAlive: disableKA, SkipRedirectCookies: !eff.ProcessCookiesInRedirects})
	if remoteIP != "" {
		flow.IP = remoteIP
	}
	flow.ResponseReceivedMs = receivedMs
	flow.ResponseCompletedMs = completedMs
	if err != nil {
		flow.TimedOut = isTimeoutError(err)
	}
	flow.DurationMs = time.Since(start).Milliseconds()
	// R78 B3: record where the response actually came from when a redirect was followed.
	if finalURL != "" && finalURL != flow.URL {
		flow.FinalURL = finalURL
		flow.Redirected = true
	}
	flow.HTTPVersion = ver
	if err != nil {
		if ctx.Err() != nil {
			flow.Canceled = true
			flow.Error = "request canceled by user"
			flow.Status = 0
			return flow
		}
		flow.Error = err.Error()
		flow.Status = 502
		flow.Response = messageFromBytes([]Header{{"Content-Type", "text/plain"}}, []byte("dkproxy upstream error: "+err.Error()))
		flow.HasResponse = true
	} else {
		flow.Status = st
		flow.Mime = headerValue(rh, "Content-Type")
		flow.Response = messageFromBytes(rh, rb)
		flow.HasResponse = true
		applyResponseMatchReplace(&flow, settings.MatchReplace, settings.MatchReplaceInScopeOnly)
		if eff.UnpackCompressed {
			flow.Response = unpackCompressedResponse(flow.Response)
		}
	}
	if persist {
		p.persistFlow(&flow)
	}
	// R79 P25: extension onResponse hooks (Repeater / Intruder sends).
	if p.extHooksReady() {
		p.ext.OnResponse(p.store, flow)
	}
	return flow
}

func (p *ProxyEngine) SendRepeater(req RepeaterRequest) (Flow, error) {
	if strings.TrimSpace(req.Host) == "" {
		return Flow{}, errors.New("host is required")
	}
	if _, err := normalizeHTTPProtocol(req.Protocol); err != nil {
		return Flow{}, err
	}
	if _, err := normalizeSNIOverride(req.SNI); err != nil {
		return Flow{}, err
	}
	if strings.TrimSpace(req.RedirectMode) != "" && normalizeRedirectMode(req.RedirectMode) == "" {
		return Flow{}, fmt.Errorf("unsupported redirect mode %q (want never, onsite, inscope or always)", req.RedirectMode)
	}
	if req.Port == 0 {
		req.Port = defaultPort(normalizeScheme(req.Scheme))
	}
	return p.sendRepeaterFlow(req, "repeater", true), nil
}

// SendRepeaterCancelable sends one Repeater request with a cancellation key. CancelRepeater(key)
// aborts the in-flight upstream request; the returned Flow has Canceled=true and is not persisted.
func (p *ProxyEngine) SendRepeaterCancelable(req RepeaterRequest, key string) (Flow, error) {
	if strings.TrimSpace(req.Host) == "" {
		return Flow{}, errors.New("host is required")
	}
	if _, err := normalizeHTTPProtocol(req.Protocol); err != nil {
		return Flow{}, err
	}
	if _, err := normalizeSNIOverride(req.SNI); err != nil {
		return Flow{}, err
	}
	if strings.TrimSpace(req.RedirectMode) != "" && normalizeRedirectMode(req.RedirectMode) == "" {
		return Flow{}, fmt.Errorf("unsupported redirect mode %q (want never, onsite, inscope or always)", req.RedirectMode)
	}
	if req.Port == 0 {
		req.Port = defaultPort(normalizeScheme(req.Scheme))
	}
	ctx, cancel := context.WithCancel(context.Background())
	if key != "" {
		p.cancelMu.Lock()
		if p.repeaterCancels == nil {
			p.repeaterCancels = map[string]context.CancelFunc{}
		}
		p.repeaterCancels[key] = cancel
		p.cancelMu.Unlock()
		defer func() {
			p.cancelMu.Lock()
			delete(p.repeaterCancels, key)
			p.cancelMu.Unlock()
			cancel()
		}()
	} else {
		defer cancel()
	}
	return p.sendRepeaterFlowCtx(ctx, req, "repeater", true), nil
}

// CancelRepeater aborts the in-flight cancelable Repeater send registered under key.
func (p *ProxyEngine) CancelRepeater(key string) bool {
	p.cancelMu.Lock()
	c, ok := p.repeaterCancels[key]
	p.cancelMu.Unlock()
	if !ok {
		return false
	}
	c()
	return true
}

// helper for tests: create an engine with an in-memory/temp store.
func newTestEngine(t interface{ Cleanup(func()) }, dir string) (*ProxyEngine, *Store, *CertificateAuthority) {
	store, err := OpenStore(dir)
	if err != nil {
		panic(err)
	}
	ca, err := EnsureCA(dir)
	if err != nil {
		panic(err)
	}
	eng := NewProxyEngine(store, ca, defaultSettings())
	return eng, store, ca
}
