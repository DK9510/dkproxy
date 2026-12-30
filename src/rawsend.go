package main

// R79 P41 — raw HTTP/1.1 send for the MCP server (`dkproxy_send_raw`).
//
// The request text is written to the origin byte for byte, so everything Go's http.Transport would
// normalise reaches the server exactly as the caller typed it: duplicate or oddly-cased header
// names, a hand-set Content-Length (request smuggling / desync), a header line with no space after
// the colon, bare LF line endings, a request target with spaces. Modelled on
// ProxyEngine.pmSendRaw (the Param Miner raw writer) and sendRepeaterVerbatim (Repeater's "Update
// Content-Length off"): raw dial through dialOrigin, optional TLS through tlsClientConnUpstream
// (uTLS when a fingerprint profile is on), one response read with http.ReadResponse, and the
// exchange recorded as an ordinary flow with source "repeater" so it appears in Logger, HTTP
// history and the Repeater tab history like any other Repeater send.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// RawSendRequest is one verbatim HTTP/1.1 send.
type RawSendRequest struct {
	// Scheme is http or https (default http).
	Scheme string `json:"scheme"`
	// Host is the origin host, or host:port (default: the Host header inside Raw).
	Host string `json:"host"`
	// Port overrides the port (default from Scheme, or the port in Host).
	Port int `json:"port"`
	// Raw is the complete request text: request line, header lines, blank line, body.
	Raw string `json:"raw"`
	// TabID records the send on this Repeater tab's history (optional).
	TabID int64 `json:"tabId"`
	// Note becomes the flow's Logger comment (optional).
	Note string `json:"note"`
}

// SendRaw sends one raw HTTP/1.1 request verbatim and returns the recorded flow.
func (a *App) SendRaw(req RawSendRequest) (Flow, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return Flow{}, err
	}
	if strings.TrimSpace(req.Raw) == "" {
		return Flow{}, fmt.Errorf("raw is required (the complete HTTP/1.1 request text)")
	}
	scheme, host, port, perr := rawSendTarget(req)
	if perr != nil {
		return Flow{}, perr
	}
	flow := engine.sendRawVerbatim(scheme, host, port, []byte(req.Raw), "repeater", strings.TrimSpace(req.Note), store)
	if req.TabID > 0 {
		// Record the send on the tab's history, so the raw exchange shows up in the Repeater tab's
		// history dropdown exactly like a UI send.
		path := flow.Path
		if path == "" {
			path = "/"
		}
		a.agentSendRepeaterTab(req.TabID, RepeaterRequest{
			Scheme: scheme, Host: host, Port: port, Method: flow.Method, Path: path,
			Headers: flow.Request.Headers, BodyText: flow.Request.BodyText,
		}, flow)
	}
	return flow, nil
}

// rawSendTarget resolves scheme/host/port for a raw send: explicit fields win, then the raw
// request's Host header, then the scheme defaults.
func rawSendTarget(req RawSendRequest) (string, string, int, error) {
	scheme := strings.ToLower(strings.TrimSpace(req.Scheme))
	host := strings.TrimSpace(req.Host)
	port := req.Port
	hostHdr := rawHeaderValue(req.Raw, "Host")
	if host == "" {
		host = hostHdr
	}
	if host == "" {
		return "", "", 0, fmt.Errorf("host is required (pass host, or a Host header inside raw)")
	}
	// host may carry a port (host:port, or [v6]:port)
	if i := strings.LastIndex(host, ":"); i > 0 && !strings.Contains(host[i:], "]") {
		if pn, perr := atoiSafe(strings.TrimSpace(host[i+1:])); perr == nil && pn > 0 && pn < 65536 {
			host = strings.TrimSpace(host[:i])
			if port == 0 {
				port = pn
			}
		}
	}
	host = strings.Trim(host, "[]")
	if scheme == "" {
		if port == 443 {
			scheme = "https"
		} else {
			scheme = "http"
		}
	}
	if scheme != "http" && scheme != "https" {
		return "", "", 0, fmt.Errorf("scheme must be http or https, got %q", scheme)
	}
	if port == 0 {
		port = defaultPort(scheme)
	}
	if port < 1 || port > 65535 {
		return "", "", 0, fmt.Errorf("port must be 1-65535, got %d", port)
	}
	if host == "" {
		return "", "", 0, fmt.Errorf("host is required")
	}
	return scheme, host, port, nil
}

// rawHeaderValue returns the first value of a header in a raw request text (case-insensitive).
func rawHeaderValue(raw, name string) string {
	for _, l := range rawHeadLines(raw) {
		if i := strings.Index(l, ":"); i > 0 && strings.EqualFold(strings.TrimSpace(l[:i]), name) {
			return strings.TrimSpace(l[i+1:])
		}
	}
	return ""
}

// rawHeadLines returns the lines of the head (before the blank line) after the request line.
func rawHeadLines(raw string) []string {
	head, _ := splitRawRequest(raw)
	lines := strings.Split(head, "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], "\r")
	}
	if len(lines) > 0 {
		lines = lines[1:] // drop the request line
	}
	out := make([]string, 0, len(lines))
	for _, l := range lines {
		if l != "" {
			out = append(out, l)
		}
	}
	return out
}

// splitRawRequest splits a raw request into its head (request line + header lines) and body.
func splitRawRequest(raw string) (string, string) {
	if i := strings.Index(raw, "\r\n\r\n"); i >= 0 {
		return raw[:i], raw[i+4:]
	}
	if i := strings.Index(raw, "\n\n"); i >= 0 {
		return raw[:i], raw[i+2:]
	}
	return raw, ""
}

// parseRawRequestLine extracts METHOD and TARGET from the request line (best effort — the raw bytes
// are sent verbatim either way, this is only for the recorded flow).
func parseRawRequestLine(raw string) (method, target string) {
	head, _ := splitRawRequest(raw)
	line := head
	if i := strings.IndexByte(head, '\n'); i >= 0 {
		line = head[:i]
	}
	line = strings.TrimRight(line, "\r")
	parts := strings.SplitN(line, " ", 3)
	if len(parts) >= 2 {
		return strings.ToUpper(strings.TrimSpace(parts[0])), strings.TrimSpace(parts[1])
	}
	return "GET", "/"
}

// sendRawVerbatim writes raw to the origin exactly as given, reads one response and persists the
// exchange as a flow (source is "repeater" for the MCP raw send). Mirrors pmSendRaw.
func (p *ProxyEngine) sendRawVerbatim(scheme, host string, port int, raw []byte, source, note string, store *Store) Flow {
	settings := p.Settings()
	if scheme == "" {
		scheme = "http"
	}
	if port == 0 {
		port = defaultPort(scheme)
	}
	method, path := parseRawRequestLine(string(raw))
	if path == "" {
		path = "/"
	}
	start := time.Now()
	flow := Flow{Source: source, StartedAt: start.UnixMilli(), Scheme: scheme, Host: host, Port: port, Method: method, Path: path,
		HTTPVersion: "HTTP/1.1", InScope: scopeAllows(settings, buildURL(scheme, host, port, path))}
	head, body := splitRawRequest(string(raw))
	headLines := strings.Split(head, "\n")
	if len(headLines) > 0 {
		headLines = headLines[1:] // drop the request line
	}
	for i := range headLines {
		headLines[i] = strings.TrimRight(headLines[i], "\r")
	}
	flow.Request = messageFromBytes(pmLinesToHeaders(headLines), []byte(body))
	flow.ensureURL()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	conn, derr := p.dialOrigin(ctx, host, port, 10*time.Second, 0)
	if derr != nil {
		return p.rawSendFail(&flow, start, "dial failed: "+derr.Error(), store, note)
	}
	defer conn.Close()
	if scheme == "https" {
		cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12, InsecureSkipVerify: !settings.VerifyUpstream, NextProtos: []string{"http/1.1"}}
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		tc, herr := p.tlsClientConnUpstream(conn, host, cfg) // R79 P27: uTLS ClientHello when a profile is on
		if herr != nil {
			return p.rawSendFail(&flow, start, "TLS handshake failed: "+herr.Error(), store, note)
		}
		_ = tc.SetDeadline(time.Time{})
		conn = tc
	}

	wire := raw
	// A raw request with no blank line would leave the server waiting for headers until the read
	// times out, so the missing terminator is appended (everything else stays byte for byte).
	if !bytes.Contains(raw, []byte("\r\n\r\n")) && !bytes.Contains(raw, []byte("\n\n")) {
		if bytes.HasSuffix(raw, []byte("\r\n")) || bytes.HasSuffix(raw, []byte("\n")) {
			wire = append(append([]byte{}, raw...), []byte("\r\n")...)
		} else {
			wire = append(append([]byte{}, raw...), []byte("\r\n\r\n")...)
		}
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	if _, werr := conn.Write(wire); werr != nil {
		return p.rawSendFail(&flow, start, "write failed: "+werr.Error(), store, note)
	}
	resp, rerr := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: method})
	if rerr != nil {
		// A server that slams the connection on a malformed request is a result, not a failure.
		flow.DurationMs = time.Since(start).Milliseconds()
		flow.Error = "read failed: " + rerr.Error()
		flow.Status = 0
		flow.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("dkproxy raw send: "+rerr.Error()))
		flow.HasResponse = false
		p.persistRawSend(&flow, store, note)
		return flow
	}
	respBody, berr := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	flow.DurationMs = time.Since(start).Milliseconds()
	flow.ResponseReceivedMs = flow.DurationMs
	flow.ResponseCompletedMs = flow.DurationMs
	flow.Status = resp.StatusCode
	flow.HTTPVersion = resp.Proto
	respHeaders := headersFromHTTP(resp.Header)
	flow.Response = messageFromBytes(respHeaders, respBody)
	flow.Mime = headerValue(respHeaders, "Content-Type")
	flow.HasResponse = true
	if berr != nil {
		flow.Error = "response body read failed: " + berr.Error()
	}
	p.persistRawSend(&flow, store, note)
	return flow
}

// rawSendFail records a raw send that could not reach the origin or get a response.
func (p *ProxyEngine) rawSendFail(flow *Flow, start time.Time, reason string, store *Store, note string) Flow {
	flow.DurationMs = time.Since(start).Milliseconds()
	flow.Error = reason
	flow.Status = 0
	flow.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("dkproxy raw send: "+reason))
	flow.HasResponse = false
	p.persistRawSend(flow, store, note)
	return *flow
}

// persistRawSend stores the raw exchange as a flow (source "repeater") with its Logger note.
func (p *ProxyEngine) persistRawSend(flow *Flow, store *Store, note string) {
	if store == nil {
		return
	}
	if err := store.InsertFlow(flow); err == nil && flow.ID > 0 && note != "" {
		_ = store.UpdateFlowMeta(flow.ID, note, "")
	}
}
