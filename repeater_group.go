package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// SendRepeaterGroupSingle sends a Repeater group sequentially over ONE persistent HTTP/1.1
// TCP (or TLS) connection. Every request must target the same scheme/host/port. Redirect
// following, the cookie jar, proxy settings, cancellation and HTTP/2 are not used; the
// connection is closed when the call returns. Match & Replace still applies per request and
// each request yields a persisted Flow (source "repeater"). Per-request write/read errors are
// recorded on that flow (HTTP 502 body "dkproxy single connection: …"); after the server closes
// the connection, remaining requests are marked as not sent without reconnecting. A top-level
// error is returned only for invalid input or a failed dial / TLS handshake.
func (p *ProxyEngine) SendRepeaterGroupSingle(reqs []RepeaterRequest) ([]Flow, error) {
	if len(reqs) == 0 {
		return nil, errors.New("no Repeater requests to send")
	}
	if len(reqs) > 100 {
		return nil, errors.New("single-connection group is limited to 100 requests")
	}
	scheme := normalizeScheme(reqs[0].Scheme)
	host := strings.TrimSpace(reqs[0].Host)
	port := reqs[0].Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	if host == "" {
		return nil, errors.New("host is required")
	}
	for i, r := range reqs {
		rs := normalizeScheme(r.Scheme)
		rp := r.Port
		if rp == 0 {
			rp = defaultPort(rs)
		}
		if rs != scheme || !strings.EqualFold(strings.TrimSpace(r.Host), host) || rp != port {
			return nil, fmt.Errorf("single-connection group requires every tab to target the same scheme/host/port (%s://%s:%d); tab %d targets %s://%s:%d", scheme, host, port, i+1, rs, r.Host, rp)
		}
	}
	settings := p.Settings()
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	conn, err := p.dialOrigin(context.Background(), host, port, 10*time.Second, 0)
	if err != nil {
		return nil, fmt.Errorf("single connection dial failed (%s): %w", addr, err)
	}
	defer conn.Close()
	if scheme == "https" {
		cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12, InsecureSkipVerify: !settings.VerifyUpstream}
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		tc, herr := p.tlsClientConnUpstream(conn, host, cfg) // R79 P27
		if herr != nil {
			return nil, fmt.Errorf("single connection TLS handshake failed: %w", herr)
		}
		_ = tc.SetDeadline(time.Time{})
		conn = tc
	}
	br := bufio.NewReader(conn)
	hostHdr := host
	if (scheme == "http" && port != 80) || (scheme == "https" && port != 443) {
		hostHdr = net.JoinHostPort(host, strconv.Itoa(port))
	}
	flows := make([]Flow, 0, len(reqs))
	connDead := ""
	finish := func(flow Flow) {
		if flow.Error != "" || flow.HasResponse {
			p.persistFlow(&flow)
			kind := "ok"
			if flow.Error != "" {
				kind = "error"
			}
			p.logEvent("repeater(single) %s %s -> %d (%d ms, %s)", flow.Method, flow.URL, flow.Status, flow.DurationMs, kind)
		}
		flows = append(flows, flow)
	}
	errorFlow := func(flow *Flow, start time.Time, reason string) {
		flow.DurationMs = time.Since(start).Milliseconds()
		flow.Error = reason
		flow.Status = 502
		flow.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("dkproxy single connection: "+reason))
		flow.HasResponse = true
		flow.Mime = "text/plain"
	}
	for i, rawReq := range reqs {
		path := rawReq.Path
		if path == "" {
			path = "/"
		}
		flow := Flow{
			Source: "repeater", StartedAt: nowMs(), Scheme: scheme, Host: host, Port: port,
			Method: normalizeMethod(rawReq.Method), Path: path, HTTPVersion: "HTTP/1.1",
			InScope: scopeAllows(settings, buildURL(scheme, host, port, path)),
			Request: messageFromBytes(filterHeaders(rawReq.Headers), []byte(rawReq.BodyText)),
		}
		flow.ensureURL()
		applyRequestMatchReplace(&flow, settings.MatchReplace, settings.MatchReplaceInScopeOnly)
		start := time.Now()
		if connDead != "" {
			errorFlow(&flow, start, connDead)
			finish(flow)
			continue
		}
		// Build the wire request: request line + user headers (hop-by-hop/Host/Content-Length
		// already filtered) + Host + Connection: keep-alive + Content-Length + body.
		var wire bytes.Buffer
		fmt.Fprintf(&wire, "%s %s HTTP/1.1\r\n", flow.Method, flow.Path)
		for _, h := range flow.Request.Headers {
			name := strings.TrimSpace(h.Name)
			if name == "" {
				continue
			}
			fmt.Fprintf(&wire, "%s: %s\r\n", name, h.Value)
		}
		bodyBytes := flow.Request.Bytes()
		fmt.Fprintf(&wire, "Host: %s\r\nConnection: keep-alive\r\nContent-Length: %d\r\n\r\n", hostHdr, len(bodyBytes))
		wire.Write(bodyBytes)
		_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
		if _, werr := conn.Write(wire.Bytes()); werr != nil {
			errorFlow(&flow, start, "write failed: "+werr.Error())
			finish(flow)
			connDead = "single connection closed after request " + strconv.Itoa(i+1)
			continue
		}
		resp, rerr := http.ReadResponse(br, &http.Request{Method: flow.Method})
		if rerr != nil {
			errorFlow(&flow, start, "read failed: "+rerr.Error())
			finish(flow)
			connDead = "single connection closed after request " + strconv.Itoa(i+1)
			continue
		}
		respBody, berr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if berr != nil {
			errorFlow(&flow, start, "response body read failed: "+berr.Error())
			finish(flow)
			connDead = "single connection closed after request " + strconv.Itoa(i+1)
			continue
		}
		flow.DurationMs = time.Since(start).Milliseconds()
		flow.Status = resp.StatusCode
		flow.HTTPVersion = resp.Proto
		flow.Response = messageFromBytes(headersFromHTTP(resp.Header), respBody)
		flow.HasResponse = true
		flow.Mime = headerValue(flow.Response.Headers, "Content-Type")
		applyResponseMatchReplace(&flow, settings.MatchReplace, settings.MatchReplaceInScopeOnly)
		finish(flow)
		if resp.Close {
			connDead = "connection closed by server after request " + strconv.Itoa(i+1)
		}
	}
	return flows, nil
}
