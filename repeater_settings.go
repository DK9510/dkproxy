package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// R79 P8 — Burp's "Repeater settings for this tab" (Settings → Tools → Repeater holds the global
// defaults every tab inherits). The toggles that map onto real behaviour in this engine:
//
//	Update Content-Length       on  = the body length is derived (Go's transport does this)
//	                            off = the request's own Content-Length header is sent verbatim
//	                                  over a raw HTTP/1.1 connection (sendRepeaterVerbatim)
//	Unpack compressed responses on  = a gzip/deflate/br/zstd response body is stored decoded and
//	                                  Content-Encoding is dropped
//	Process cookies in redirects on = a Set-Cookie on a 3xx hop is sent on the next hop
//	Normalize HTTP/1 line endings on = an HTTP/1 body pasted with bare LF is sent as CRLF
//	Enable HTTP/1 / HTTP/2 connection reuse
//	                            off = connection closed after the request (DisableKeepAlives)
//
// Burp's remaining entries (Enforce protocol choice on cross-domain redirects, Strip Connection
// header over HTTP/2, Allow HTTP/2 ALPN override, Streaming response timeout) have no equivalent
// in dkproxy's Go transport, so they are deliberately absent from the menu rather than shipped as
// dead checkboxes.

// repeaterTabSettings resolves the settings a Repeater send uses: the tab's own set once the user
// changed a toggle, otherwise the global Repeater defaults.
func (p *ProxyEngine) repeaterTabSettings(req RepeaterRequest) RepeaterSettings {
	eff := p.Settings().repeaterDefaults()
	if req.Settings != nil {
		return *req.Settings
	}
	return eff
}

// normalizeHTTP1LineEndings turns bare LF into CRLF (existing CRLF pairs are left alone). Used by
// "Normalize HTTP/1 line endings" on the outgoing body of an HTTP/1 request.
func normalizeHTTP1LineEndings(b []byte) []byte {
	if len(b) == 0 || !bytes.Contains(b, []byte("\n")) {
		return b
	}
	out := make([]byte, 0, len(b)+8)
	for i := 0; i < len(b); i++ {
		if b[i] == '\n' && (i == 0 || b[i-1] != '\r') {
			out = append(out, '\r', '\n')
			continue
		}
		out = append(out, b[i])
	}
	return out
}

// unpackCompressedResponse decodes a compressed response body ("Unpack compressed responses") and
// drops its Content-Encoding header, updating Content-Length. A body that cannot be decoded (or
// has no Content-Encoding) is returned untouched.
func unpackCompressedResponse(m Message) Message {
	enc := strings.TrimSpace(headerValue(m.Headers, "Content-Encoding"))
	if enc == "" {
		return m
	}
	out, used, err := decodeContentEncoding(m.Bytes(), enc)
	if err != nil || used == "" {
		return m
	}
	headers := make([]Header, 0, len(m.Headers))
	for _, h := range m.Headers {
		if strings.EqualFold(strings.TrimSpace(h.Name), "Content-Encoding") {
			continue
		}
		headers = append(headers, h)
	}
	nm := messageFromBytes(headers, out)
	for i := range nm.Headers {
		if strings.EqualFold(strings.TrimSpace(nm.Headers[i].Name), "Content-Length") {
			nm.Headers[i].Value = strconv.Itoa(len(out))
		}
	}
	return nm
}

// sendRepeaterVerbatim sends a Repeater request over a raw HTTP/1.1 connection with the request's
// own Content-Length header value untouched (Burp's "Update Content-Length" off — the request
// smuggling / desync case, where Go's transport would always recompute the header). Match &
// Replace request rules have already been applied to flow.Request. Redirect following, the cookie
// jar and HTTP/2 are not used on this path, and the connection is closed when the call returns.
func (p *ProxyEngine) sendRepeaterVerbatim(ctx context.Context, flow Flow, hostHeader string, req RepeaterRequest, eff RepeaterSettings, persist bool) Flow {
	settings := p.Settings()
	scheme, host, port := flow.Scheme, flow.Host, flow.Port
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	start := time.Now()
	conn, err := p.dialOrigin(ctx, host, port, 10*time.Second, 0)
	if err != nil {
		return p.verbatimFail(flow, start, "dial failed: "+err.Error(), persist)
	}
	defer conn.Close()
	if scheme == "https" {
		cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12, InsecureSkipVerify: !settings.VerifyUpstream, NextProtos: []string{"http/1.1"}}
		if sn := strings.TrimSpace(req.SNI); sn != "" {
			cfg.ServerName = sn
		}
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		tc, herr := p.tlsClientConnUpstream(conn, host, cfg) // R79 P27: uTLS ClientHello when a profile is on
		if herr != nil {
			return p.verbatimFail(flow, start, "TLS handshake failed: "+herr.Error(), persist)
		}
		_ = tc.SetDeadline(time.Time{})
		conn = tc
	}
	hostHdr := strings.TrimSpace(hostHeader)
	if hostHdr == "" {
		hostHdr = host
		if (scheme == "http" && port != 80) || (scheme == "https" && port != 443) {
			hostHdr = addr
		}
	}
	clValue := ""
	for _, h := range req.Headers {
		if strings.EqualFold(strings.TrimSpace(h.Name), "Content-Length") {
			clValue = strings.TrimSpace(h.Value)
			break
		}
	}
	body := flow.Request.Bytes()
	if clValue == "" {
		clValue = strconv.Itoa(len(body))
	}
	var wire bytes.Buffer
	fmt.Fprintf(&wire, "%s %s HTTP/1.1\r\n", flow.Method, flow.Path)
	for _, h := range flow.Request.Headers {
		name := strings.TrimSpace(h.Name)
		if name == "" || strings.EqualFold(name, "connection") || strings.EqualFold(name, "content-length") || strings.EqualFold(name, "host") {
			continue
		}
		fmt.Fprintf(&wire, "%s: %s\r\n", name, h.Value)
	}
	fmt.Fprintf(&wire, "Host: %s\r\nContent-Length: %s\r\nConnection: close\r\n\r\n", hostHdr, clValue)
	wire.Write(body)
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	if _, werr := conn.Write(wire.Bytes()); werr != nil {
		return p.verbatimFail(flow, start, "write failed: "+werr.Error(), persist)
	}
	resp, rerr := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: flow.Method})
	// R79 P12 — Burp's Response received / Response completed timings on the raw path too.
	flow.ResponseReceivedMs = time.Since(start).Milliseconds()
	if rerr != nil {
		flow.TimedOut = isTimeoutError(rerr)
		return p.verbatimFail(flow, start, "read failed: "+rerr.Error(), persist)
	}
	respBody, berr := io.ReadAll(resp.Body)
	flow.ResponseCompletedMs = time.Since(start).Milliseconds()
	_ = resp.Body.Close()
	if berr != nil {
		flow.TimedOut = isTimeoutError(berr)
		return p.verbatimFail(flow, start, "response body read failed: "+berr.Error(), persist)
	}
	flow.DurationMs = time.Since(start).Milliseconds()
	flow.Status = resp.StatusCode
	flow.HTTPVersion = resp.Proto
	respHeaders := headersFromHTTP(resp.Header)
	flow.Response = messageFromBytes(respHeaders, respBody)
	flow.Mime = headerValue(respHeaders, "Content-Type")
	flow.HasResponse = true
	applyResponseMatchReplace(&flow, settings.MatchReplace, settings.MatchReplaceInScopeOnly)
	if eff.UnpackCompressed {
		flow.Response = unpackCompressedResponse(flow.Response)
	}
	if persist {
		p.persistFlow(&flow)
		p.logEvent("%s %s -> %d (%d ms) [verbatim Content-Length: %s]", flow.Method, flow.URL, flow.Status, flow.DurationMs, clValue)
	}
	return flow
}

// verbatimFail records a transport failure on the flow (HTTP 502 with the reason in the body), the
// same shape the single-connection group send uses.
func (p *ProxyEngine) verbatimFail(flow Flow, start time.Time, reason string, persist bool) Flow {
	flow.DurationMs = time.Since(start).Milliseconds()
	flow.Error = reason
	flow.Status = 502
	flow.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("dkproxy verbatim send: "+reason))
	flow.HasResponse = true
	flow.Mime = "text/plain"
	if persist {
		p.persistFlow(&flow)
		p.logEvent("%s %s -> %d (%d ms) %s", flow.Method, flow.URL, flow.Status, flow.DurationMs, reason)
	}
	return flow
}
