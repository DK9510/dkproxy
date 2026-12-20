package main

// R78 B1 (P1-10): streaming responses / Server-Sent Events.
//
// The buffered path in forward() reads the whole response body with io.ReadAll before anything is
// written to the client, so an SSE/streaming response is invisible until it closes (or never, for
// an endless event stream). This file adds a parallel path used only when the caller supplied a
// client writer:
//
//   - the upstream request is issued with no client timeout (the context carries
//     Settings.StreamingTimeoutMs instead, default 10 minutes);
//   - if the response is a stream (Settings.StreamingRules, else Content-Type text/event-stream)
//     the status line and headers are written to the client immediately and each read is appended
//     to the client and to a live StreamState the UI polls via GetStream(id, fromSeq);
//   - when the stream ends (EOF, cancel or timeout) the accumulated body is stored on the flow
//     exactly as a buffered response would be, so history stays complete.
//
// Non-streaming responses are read here too and returned to forward(), which continues through the
// normal Match & Replace / intercept / persist pipeline. Response Match & Replace and response
// interception therefore do not apply to a streamed response body: it has already reached the
// client by the time the body is known.

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptrace"
	"strconv"
	"strings"
	"time"
)

const (
	streamModeAuto  = "auto"
	streamModeForce = "force"
	streamModeDeny  = "deny"

	defaultStreamingTimeoutMs = 600000 // 10 minutes
	maxStreamChunks           = 20000  // cap on retained chunks per stream (UI view only)
)

// normalizeStreamingRules trims and defaults the rule set persisted in Settings.
func normalizeStreamingRules(rules []StreamingRule) []StreamingRule {
	out := make([]StreamingRule, 0, len(rules))
	for _, r := range rules {
		r.HostPattern = strings.TrimSpace(r.HostPattern)
		r.PathPattern = strings.TrimSpace(r.PathPattern)
		r.Description = strings.TrimSpace(r.Description)
		r.Mode = strings.ToLower(strings.TrimSpace(r.Mode))
		switch r.Mode {
		case "", streamModeAuto, streamModeForce, streamModeDeny:
		default:
			r.Mode = streamModeAuto
		}
		out = append(out, r)
	}
	return out
}

// streamingModeFor returns the mode of the first enabled rule matching host+path, "" if none
// matches. An empty HostPattern/PathPattern means "any".
func streamingModeFor(settings Settings, host, path string) string {
	for _, r := range settings.StreamingRules {
		if !r.Enabled {
			continue
		}
		if r.HostPattern != "" && !globMatch(r.HostPattern, host) {
			continue
		}
		if r.PathPattern != "" && !globMatch(r.PathPattern, path) {
			continue
		}
		if r.Mode == "" {
			return streamModeAuto
		}
		return r.Mode
	}
	return ""
}

// isEventStream reports whether a Content-Type header value is Server-Sent Events.
func isEventStream(contentType string) bool {
	ct := strings.ToLower(contentType)
	if i := strings.IndexByte(ct, ';'); i >= 0 {
		ct = ct[:i]
	}
	return strings.TrimSpace(ct) == "text/event-stream"
}

// shouldStream decides whether a response must be relayed chunk-by-chunk. Rules win; with no
// matching rule the decision falls back to the response Content-Type.
func shouldStream(settings Settings, host, path, contentType string) bool {
	switch streamingModeFor(settings, host, path) {
	case streamModeDeny:
		return false
	case streamModeForce:
		return true
	}
	return isEventStream(contentType)
}

func streamingTimeout(settings Settings) time.Duration {
	ms := settings.StreamingTimeoutMs
	if ms <= 0 {
		ms = defaultStreamingTimeoutMs
	}
	return time.Duration(ms) * time.Millisecond
}

// ---- live stream registry (read by the UI through the App bindings) ----

func (p *ProxyEngine) newStreamState(flow *Flow) *StreamState {
	p.streamMu.Lock()
	defer p.streamMu.Unlock()
	if p.streams == nil {
		p.streams = map[int64]*StreamState{}
	}
	p.streamNext++
	st := &StreamState{
		ID:        p.streamNext,
		Method:    flow.Method,
		URL:       flow.URL,
		StartedAt: time.Now().UnixMilli(),
		Chunks:    []StreamChunk{},
	}
	p.streams[st.ID] = st
	return st
}

func (p *ProxyEngine) appendStreamChunk(st *StreamState, data []byte) {
	if len(data) == 0 {
		return
	}
	p.streamMu.Lock()
	defer p.streamMu.Unlock()
	st.Bytes += int64(len(data))
	if len(st.Chunks) >= maxStreamChunks {
		return // keep the live view bounded; the full body still lands on the flow
	}
	st.ChunkSeq++
	st.Chunks = append(st.Chunks, StreamChunk{Seq: st.ChunkSeq, Data: string(data), AtMs: time.Now().UnixMilli()})
}

func (p *ProxyEngine) finishStream(st *StreamState, err error) {
	p.streamMu.Lock()
	defer p.streamMu.Unlock()
	st.Done = true
	if err != nil {
		st.Err = err.Error()
	}
}

// ListStreams returns every stream in the registry, newest last, for the UI's live panel.
func (p *ProxyEngine) ListStreams() []StreamState {
	p.streamMu.Lock()
	defer p.streamMu.Unlock()
	out := make([]StreamState, 0, len(p.streams))
	for _, st := range p.streams {
		out = append(out, cloneStreamLocked(st, 0))
	}
	for i := 0; i < len(out); i++ {
		for j := i + 1; j < len(out); j++ {
			if out[j].ID < out[i].ID {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out
}

// GetStream returns the stream state with only the chunks after fromSeq, so a polling UI does not
// re-receive the whole body on every tick.
func (p *ProxyEngine) GetStream(id int64, fromSeq int) (StreamState, error) {
	p.streamMu.Lock()
	defer p.streamMu.Unlock()
	st, ok := p.streams[id]
	if !ok {
		return StreamState{}, fmt.Errorf("stream %d not found", id)
	}
	return cloneStreamLocked(st, fromSeq), nil
}

// cloneStreamLocked copies a stream state; chunks with Seq <= fromSeq are dropped. Caller holds
// p.streamMu.
func cloneStreamLocked(st *StreamState, fromSeq int) StreamState {
	cp := *st
	cp.Chunks = make([]StreamChunk, 0, len(st.Chunks))
	for _, c := range st.Chunks {
		if c.Seq > fromSeq {
			cp.Chunks = append(cp.Chunks, c)
		}
	}
	return cp
}

// CancelStream stops a live stream: its upstream request is cancelled, the stream is marked done
// with an error, and the client connection is closed by the writer side.
func (p *ProxyEngine) CancelStream(id int64) bool {
	p.streamMu.Lock()
	cancel := p.streamCancels[id]
	p.streamMu.Unlock()
	if cancel == nil {
		return false
	}
	cancel()
	return true
}

// ---- upstream send + streaming relay ----

// upstreamForProxy is the proxy-path upstream call. It returns the fully read body for a normal
// response (streamed=false, forward() continues down the usual pipeline) or writes the response to
// w chunk-by-chunk for a stream (streamed=true, body is the accumulated content).
func (p *ProxyEngine) upstreamForProxy(w io.Writer, flow *Flow, settings Settings, start time.Time) (status int, respHeaders []Header, body []byte, version string, err error, streamed bool) {
	timeout := streamingTimeout(settings)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	req, err := p.buildProxyUpstreamRequest(ctx, flow, settings)
	if err != nil {
		return 0, nil, nil, "HTTP/1.1", err, false
	}
	useVerify := settings.VerifyUpstream
	tr := p.transportForSend(flow.Scheme, "auto", useVerify, "", false)
	// mTLS (R68): a matching client-certificate rule must be presented on this path too — the
	// buffered doUpstreamOpts path applies it, and this streaming path replaced it for proxied
	// requests. Omitting it broke ui-desktop-client-certs-smoke.
	if flow.Scheme == "https" {
		if tc := p.clientCertTransport(tr, flow.Host, "", settings); tc != nil {
			tr = tc
		}
	}
	client := &http.Client{Transport: tr} // no Timeout: the context bounds the stream
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

	// R79 H1b: record the remote IP of the connection that actually served the response.
	var remoteIP string
	req = req.WithContext(httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) { remoteIP = remoteIPOf(info.Conn) },
	}))
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, nil, "HTTP/1.1", err, false
	}
	if remoteIP != "" {
		flow.IP = remoteIP
	}
	defer resp.Body.Close()

	hs := headersFromHTTP(resp.Header)
	ver := normalizeResponseVersion(resp.Proto)
	ct := headerValue(hs, "Content-Type")

	if !shouldStream(settings, flow.Host, flow.Path, ct) {
		b, rerr := io.ReadAll(io.LimitReader(resp.Body, 256<<20))
		if rerr != nil {
			return 0, nil, nil, "HTTP/1.1", rerr, false
		}
		return resp.StatusCode, hs, b, ver, nil, false
	}

	// Streaming: register a live state, cancel function, and relay as bytes arrive.
	st := p.newStreamState(flow)
	st.Status = resp.StatusCode
	st.Mime = ct
	flow.Streaming = true
	flow.StreamID = st.ID

	p.streamMu.Lock()
	if p.streamCancels == nil {
		p.streamCancels = map[int64]context.CancelFunc{}
	}
	p.streamCancels[st.ID] = cancel
	p.streamMu.Unlock()
	defer func() {
		p.streamMu.Lock()
		delete(p.streamCancels, st.ID)
		p.streamMu.Unlock()
	}()

	if err := writeStreamHeaders(w, resp.StatusCode, hs); err != nil {
		p.finishStream(st, err)
		return resp.StatusCode, hs, nil, ver, err, true
	}
	// Get the status line and headers onto the wire now: an SSE client waits for them before it
	// starts reading events, and the first event may be minutes away.
	if f, ok := w.(flusher); ok {
		f.Flush()
	}

	var acc bytes.Buffer
	buf := make([]byte, 4096)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			acc.Write(chunk)
			p.appendStreamChunk(st, chunk)
			if _, werr := w.Write(chunk); werr != nil {
				p.finishStream(st, werr)
				return resp.StatusCode, hs, acc.Bytes(), ver, werr, true
			}
			if f, ok := w.(flusher); ok {
				f.Flush()
			}
		}
		if rerr != nil {
			if rerr == io.EOF {
				p.finishStream(st, nil)
				return resp.StatusCode, hs, acc.Bytes(), ver, nil, true
			}
			p.finishStream(st, rerr)
			return resp.StatusCode, hs, acc.Bytes(), ver, rerr, true
		}
	}
}

// flusher is satisfied by *bufio.Writer / http.ResponseWriter — both used as the client writer.
type flusher interface{ Flush() error }

// buildProxyUpstreamRequest builds the outgoing request for a proxied flow.
func (p *ProxyEngine) buildProxyUpstreamRequest(ctx context.Context, flow *Flow, settings Settings) (*http.Request, error) {
	scheme := normalizeScheme(flow.Scheme)
	port := flow.Port
	if port == 0 {
		port = defaultPort(scheme)
	}
	targetURL := buildURL(scheme, flow.Host, port, flow.Path)
	body := flow.Request.Bytes()
	var rd io.Reader
	if len(body) > 0 {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, flow.Method, targetURL, rd)
	if err != nil {
		return nil, err
	}
	for _, h := range flow.Request.Headers {
		if isHopByHop(h.Name) || strings.EqualFold(h.Name, "content-length") {
			continue
		}
		if strings.EqualFold(h.Name, "host") {
			req.Host = h.Value
			continue
		}
		req.Header.Add(h.Name, h.Value)
	}
	return req, nil
}

// writeStreamHeaders writes the status line and headers for a streamed response. No Content-Length
// is sent (the length is unknown) and the connection is closed at the end, so the client reads the
// body until EOF — the same framing an SSE server uses.
func writeStreamHeaders(w io.Writer, status int, headers []Header) error {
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
		b.WriteString("Content-Type: text/event-stream\r\n")
	}
	b.WriteString("Connection: close\r\n\r\n")
	_, err := w.Write(b.Bytes())
	return err
}

// streamStatusLine is used by tests and the UI to describe a stream in one line.
func streamStatusLine(st StreamState) string {
	state := "streaming"
	if st.Done {
		if st.Err != "" {
			state = "stopped: " + st.Err
		} else {
			state = "done"
		}
	}
	return fmt.Sprintf("%s %s -> %d (%s, %s bytes, %s)", st.Method, st.URL, st.Status, st.Mime, strconv.FormatInt(st.Bytes, 10), state)
}
