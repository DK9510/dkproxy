package main

// R78 C2: interactive WebSocket repeater.
//
// SendWSMessage (websocket_client.go) is a ONE-SHOT: it dials, sends one message, reads replies,
// closes. That is fine for "send a frame once", but it cannot replay a second frame on the same
// socket, which is what a WebSocket repeater is for. This file adds sessions: one open connection
// per session id, and any number of sends on it, so a captured or hand-written frame can be edited
// and replayed again and again within the same connection.
//
// Deliberate limits: at most wsRepeaterMaxSessions open sessions, each idle-closed after
// wsRepeaterIdleMs by the next call into the registry (no background reaper); a session is closed
// explicitly with WSCloseRepeater or when the engine stops. permessage-deflate is not offered, so
// payloads stay readable; control frames are answered (ping -> pong, close ends the session);
// fragmented replies are reassembled. Reloads of the UI re-read the session list — the sessions
// live in the engine, not in the page.

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	wsRepeaterMaxSessions = 8
	wsRepeaterIdleMs      = 10 * 60 * 1000 // a session untouched for 10 minutes is dropped on the next call
	wsRepeaterMaxReply    = 50             // replies collected per send (same cap as the one-shot)
)

// WSRepeaterState is what the UI holds for one open session.
type WSRepeaterState struct {
	SessionID string `json:"sessionId"`
	URL       string `json:"url"`
	Connected bool   `json:"connected"`
	Sent      int    `json:"sent"`
	Received  int    `json:"received"`
	OpenedAt  int64  `json:"openedAt"`
	LastUsed  int64  `json:"lastUsed"`
	Error     string `json:"error"`
}

type wsRepeaterSession struct {
	id       string
	url      string
	conn     net.Conn
	br       *bufio.Reader
	mu       sync.Mutex
	sent     int
	recv     int
	openedAt int64
	lastUsed int64
	closed   bool
}

// wsClientConn is the dialed, handshaken client side of a WebSocket, shared by the one-shot sender
// and the repeater sessions.
type wsClientConn struct {
	conn net.Conn
	br   *bufio.Reader
	u    *url.URL
}

// wsDialClient validates a ws:// or wss:// URL, dials it, performs the opening handshake and
// returns the connection ready to frame messages. verify=false skips TLS verification (upstream
// verify is off), matching the proxy's own setting.
func (p *ProxyEngine) wsDialClient(raw string, verify bool) (*wsClientConn, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, errors.New("WebSocket URL is required")
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "ws" && u.Scheme != "wss") || u.Hostname() == "" {
		return nil, errors.New("URL must be a ws:// or wss:// URL with a host")
	}
	host := u.Hostname()
	port := u.Port()
	if port == "" {
		if u.Scheme == "wss" {
			port = "443"
		} else {
			port = "80"
		}
	}
	portNum, _ := strconv.Atoi(port)
	conn, err := p.dialOrigin(context.Background(), host, portNum, 8*time.Second, 0)
	if err != nil {
		return nil, fmt.Errorf("WebSocket connect failed: %w", err)
	}
	if u.Scheme == "wss" {
		cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12, InsecureSkipVerify: !verify}
		_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
		tc, herr := p.tlsClientConnUpstream(conn, host, cfg) // R79 P27
		if herr != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("WebSocket TLS handshake failed: %w", herr)
		}
		_ = tc.SetDeadline(time.Time{})
		conn = tc
	}
	_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	keyBytes := make([]byte, 16)
	if _, err := rand.Read(keyBytes); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("could not generate WebSocket key: %w", err)
	}
	key := base64.StdEncoding.EncodeToString(keyBytes)
	pathq := u.RequestURI()
	if pathq == "" {
		pathq = "/"
	}
	hostHdr := host
	if (u.Scheme == "ws" && port != "80") || (u.Scheme == "wss" && port != "443") {
		hostHdr = net.JoinHostPort(host, port)
	}
	handshake := fmt.Sprintf("GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\nUser-Agent: dkproxy-desktop/0.2\r\n\r\n", pathq, hostHdr, key)
	if _, err := io.WriteString(conn, handshake); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("WebSocket handshake write failed: %w", err)
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: "GET"})
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("WebSocket handshake failed: %w", err)
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		_ = conn.Close()
		msg := strings.TrimSpace(string(body))
		if msg != "" {
			return nil, fmt.Errorf("WebSocket handshake rejected: HTTP %d — %s", resp.StatusCode, msg)
		}
		return nil, fmt.Errorf("WebSocket handshake rejected: HTTP %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Sec-WebSocket-Accept"); got != wsClientAcceptKey(key) {
		_ = conn.Close()
		return nil, errors.New("WebSocket handshake failed: invalid Sec-WebSocket-Accept")
	}
	_ = conn.SetDeadline(time.Time{})
	return &wsClientConn{conn: conn, br: br, u: u}, nil
}

func (p *ProxyEngine) newWSSessionID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "wsr-" + base64.RawURLEncoding.EncodeToString(b)
}

// reapWSRepeatersLocked drops idle sessions. Caller holds wsRepMu.
func (p *ProxyEngine) reapWSRepeatersLocked() {
	now := nowMs()
	for id, s := range p.wsRep {
		if now-s.lastUsed > wsRepeaterIdleMs {
			_ = s.conn.Close()
			s.closed = true
			delete(p.wsRep, id)
		}
	}
}

// WSRepeaterList returns the open sessions (newest first) for the UI to re-attach after a reload.
func (p *ProxyEngine) WSRepeaterList() []WSRepeaterState {
	p.wsRepMu.Lock()
	defer p.wsRepMu.Unlock()
	p.reapWSRepeatersLocked()
	out := make([]WSRepeaterState, 0, len(p.wsRep))
	for _, s := range p.wsRep {
		out = append(out, WSRepeaterState{
			SessionID: s.id, URL: s.url, Connected: !s.closed, Sent: s.sent, Received: s.recv,
			OpenedAt: s.openedAt, LastUsed: s.lastUsed,
		})
	}
	for i := 0; i < len(out); i++ {
		for j := i + 1; j < len(out); j++ {
			if out[j].OpenedAt > out[i].OpenedAt {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out
}

// WSOpenRepeater opens a persistent WebSocket connection for interactive replay and returns its
// session. When max sessions are already open the oldest idle one is closed to make room.
func (p *ProxyEngine) WSOpenRepeater(rawURL string) WSRepeaterState {
	st := WSRepeaterState{URL: strings.TrimSpace(rawURL)}
	cc, err := p.wsDialClient(rawURL, p.Settings().VerifyUpstream)
	if err != nil {
		st.Error = err.Error()
		return st
	}
	p.wsRepMu.Lock()
	if p.wsRep == nil {
		p.wsRep = map[string]*wsRepeaterSession{}
	}
	p.reapWSRepeatersLocked()
	for len(p.wsRep) >= wsRepeaterMaxSessions {
		// Evict the least recently used session.
		var victim string
		var oldest int64
		for id, s := range p.wsRep {
			if victim == "" || s.lastUsed < oldest {
				victim, oldest = id, s.lastUsed
			}
		}
		if s, ok := p.wsRep[victim]; ok {
			_ = s.conn.Close()
			s.closed = true
			delete(p.wsRep, victim)
		}
	}
	now := nowMs()
	sess := &wsRepeaterSession{id: p.newWSSessionID(), url: st.URL, conn: cc.conn, br: cc.br, openedAt: now, lastUsed: now}
	p.wsRep[sess.id] = sess
	p.wsRepMu.Unlock()
	p.logEvent("ws repeater session %s opened to %s", sess.id, st.URL)
	return WSRepeaterState{SessionID: sess.id, URL: sess.url, Connected: true, OpenedAt: now, LastUsed: now}
}

// WSSendRepeater sends one message on an open session and collects the replies that arrive within
// timeoutMs (up to maxMessages). It is the interactive half of the repeater: call it again for the
// next edited frame — the connection, and anything the server keeps per-connection, stays.
func (p *ProxyEngine) WSSendRepeater(sessionID, opcode, payloadText, payloadBase64 string, maxMessages, timeoutMs int) WSReplayResult {
	res := WSReplayResult{Responses: []WSReplayResponse{}}
	p.wsRepMu.Lock()
	sess := p.wsRep[sessionID]
	p.wsRepMu.Unlock()
	if sess == nil {
		res.Error = "WebSocket repeater session not found (it may have idled out) — reopen the connection"
		return res
	}
	res.URL = sess.url
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.closed {
		res.Error = "WebSocket repeater session is closed"
		return res
	}
	if timeoutMs <= 0 {
		timeoutMs = 1500
	}
	if timeoutMs < 200 {
		timeoutMs = 200
	}
	if timeoutMs > 10000 {
		timeoutMs = 10000
	}
	if maxMessages <= 0 {
		maxMessages = 10
	}
	if maxMessages > wsRepeaterMaxReply {
		maxMessages = wsRepeaterMaxReply
	}
	op := strings.ToLower(strings.TrimSpace(opcode))
	if op != "binary" {
		op = "text"
	}
	payload := []byte(payloadText)
	frameOp := byte(0x1)
	if op == "binary" {
		frameOp = 0x2
		payload = nil
		if strings.TrimSpace(payloadBase64) != "" {
			b, err := base64.StdEncoding.DecodeString(strings.TrimSpace(payloadBase64))
			if err != nil {
				res.Error = "invalid Base64 binary payload: " + err.Error()
				return res
			}
			payload = b
		}
	}
	res.Opcode = op
	res.SentLength = len(payload)
	started := time.Now()
	_ = sess.conn.SetWriteDeadline(time.Now().Add(8 * time.Second))
	if _, err := sess.conn.Write(encodeWSFrame(frameOp, payload, true)); err != nil {
		res.Error = "WebSocket send failed: " + err.Error()
		sess.closed = true
		return res
	}
	_ = sess.conn.SetWriteDeadline(time.Time{})
	sess.sent++

	addResp := func(opcode byte, data []byte) {
		r := WSReplayResponse{Length: len(data), Timestamp: nowMs(), Opcode: "binary", PayloadBase64: base64.StdEncoding.EncodeToString(data)}
		if opcode == 0x1 {
			r.Opcode = "text"
			r.PayloadText = string(data)
			r.PayloadBase64 = ""
		} else if utf8.Valid(data) {
			r.PayloadText = string(data)
		}
		res.Responses = append(res.Responses, r)
		sess.recv++
	}
	_ = sess.conn.SetReadDeadline(time.Now().Add(time.Duration(timeoutMs) * time.Millisecond))
	var frag []byte
	var fragOp byte
	fragActive := false
	timedOut := false
readLoop:
	for len(res.Responses) < maxMessages {
		fr, err := readWSFrame(sess.br)
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				timedOut = true
			} else {
				sess.closed = true
			}
			break
		}
		switch fr.opcode {
		case 0x0:
			if fragActive {
				frag = append(frag, fr.payload...)
				if fr.fin {
					addResp(fragOp, frag)
					frag = nil
					fragActive = false
				}
			}
		case 0x1, 0x2:
			if fr.fin {
				addResp(fr.opcode, fr.payload)
			} else {
				frag = append([]byte(nil), fr.payload...)
				fragOp = fr.opcode
				fragActive = true
			}
		case 0x8:
			sess.closed = true
			break readLoop
		case 0x9:
			_ = sess.conn.SetWriteDeadline(time.Now().Add(500 * time.Millisecond))
			_, _ = sess.conn.Write(encodeWSFrame(0xA, fr.payload, true))
			_ = sess.conn.SetWriteDeadline(time.Time{})
		}
	}
	_ = sess.conn.SetReadDeadline(time.Time{})
	sess.lastUsed = nowMs()
	res.DurationMs = time.Since(started).Milliseconds()
	res.TimedOut = timedOut
	return res
}

// WSCloseRepeater closes one session (and its socket).
func (p *ProxyEngine) WSCloseRepeater(sessionID string) bool {
	p.wsRepMu.Lock()
	sess, ok := p.wsRep[sessionID]
	if ok {
		delete(p.wsRep, sessionID)
	}
	p.wsRepMu.Unlock()
	if !ok {
		return false
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if !sess.closed {
		_ = sess.conn.SetWriteDeadline(time.Now().Add(300 * time.Millisecond))
		_, _ = sess.conn.Write(encodeWSFrame(0x8, []byte{0x03, 0xE8}, true))
		sess.closed = true
	}
	_ = sess.conn.Close()
	p.logEvent("ws repeater session %s closed", sessionID)
	return true
}

// closeAllWSRepeaters is called when the engine stops so sockets are not leaked.
func (p *ProxyEngine) closeAllWSRepeaters() {
	p.wsRepMu.Lock()
	sessions := make([]*wsRepeaterSession, 0, len(p.wsRep))
	for id, s := range p.wsRep {
		sessions = append(sessions, s)
		delete(p.wsRep, id)
	}
	p.wsRepMu.Unlock()
	for _, s := range sessions {
		s.mu.Lock()
		if !s.closed {
			s.closed = true
		}
		_ = s.conn.Close()
		s.mu.Unlock()
	}
}
