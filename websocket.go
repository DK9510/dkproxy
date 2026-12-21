package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// WebSocket proxying (ws:// and wss:// through the HTTPS CONNECT MITM).
// The proxy performs the HTTP Upgrade handshake with the origin, then relays raw RFC 6455 frames in
// both directions while reassembling data messages (text/binary, including fragmented messages) for
// the WebSockets history. Control frames (ping/pong/close) are forwarded but not recorded.
// Captured messages are persisted to ws_messages (project DB). WebSocket interception/editing and
// per-message replay are not implemented yet.

type wsCaptureMeta struct {
	URL          string
	Host         string
	Port         int
	ListenerPort int
}

type wsFrame struct {
	raw     []byte
	fin     bool
	opcode  byte
	payload []byte
	masked  bool
}

// wsMaxReassembledBytes bounds how much of a fragmented message is buffered for reassembly. Past
// this the relay stops buffering and forwards fragments raw (no intercept, no rewrite, no capture).
const wsMaxReassembledBytes = 8 << 20

func isWebSocketUpgrade(req *http.Request) bool {
	if req == nil {
		return false
	}
	up := strings.ToLower(req.Header.Get("Upgrade"))
	if !strings.Contains(up, "websocket") {
		return false
	}
	// Browsers always send "Connection: Upgrade"; be lenient if a minimal client omits it.
	return true
}

func (p *ProxyEngine) listenerPort() int {
	addr := p.Addr()
	if addr == "" {
		return p.Settings().ProxyPort
	}
	_, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return p.Settings().ProxyPort
	}
	n, _ := strconv.Atoi(portStr)
	return n
}

func buildWSURL(scheme, host string, port int, path string) string {
	wsScheme := "ws"
	if scheme == "https" {
		wsScheme = "wss"
	}
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) {
		return wsScheme + "://" + host + path
	}
	return fmt.Sprintf("%s://%s:%d%s", wsScheme, host, port, path)
}

// handleWebSocketMITM relays one WebSocket connection after an Upgrade request. clientReader may
// already hold buffered bytes after the HTTP request; the same for the origin reader after the
// handshake response. Both connections are closed before this returns.
func (p *ProxyEngine) handleWebSocketMITM(clientConn net.Conn, clientReader *bufio.Reader, req *http.Request, scheme string, host string, port int, path string) {
	if path == "" {
		path = "/"
	}
	settings := p.Settings()
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	rawConn, err := p.dialOrigin(context.Background(), host, port, 10*time.Second, 0)
	if err != nil {
		p.logEvent("websocket dial failed %s: %v", addr, err)
		_, _ = clientConn.Write([]byte("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
		return
	}
	var originConn net.Conn = rawConn
	if scheme == "https" {
		_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
		tc, herr := p.tlsClientConnUpstream(rawConn, host, &tls.Config{
			ServerName:         host,
			InsecureSkipVerify: !settings.VerifyUpstream,
			NextProtos:         []string{"http/1.1"},
			MinVersion:         tls.VersionTLS12,
		}) // R79 P27
		if herr != nil {
			p.logEvent("websocket origin TLS failed %s: %v", addr, herr)
			_ = rawConn.Close()
			_, _ = clientConn.Write([]byte("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
			return
		}
		_ = tc.SetDeadline(time.Time{})
		originConn = tc
	}
	_ = originConn.SetDeadline(time.Time{})

	// Build the origin handshake request. Preserve WebSocket headers/cookies/origin/etc.
	var hb bytes.Buffer
	method := req.Method
	if method == "" {
		method = "GET"
	}
	fmt.Fprintf(&hb, "%s %s HTTP/1.1\r\n", method, path)
	hostHeader := strings.TrimSpace(req.Host)
	if hostHeader == "" {
		if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) {
			hostHeader = host
		} else {
			hostHeader = net.JoinHostPort(host, strconv.Itoa(port))
		}
	}
	fmt.Fprintf(&hb, "Host: %s\r\n", hostHeader)
	hasUpgrade, hasConnection := false, false
	for k, vals := range req.Header {
		kl := strings.ToLower(k)
		if kl == "host" || kl == "proxy-connection" || kl == "proxy-authorization" || kl == "content-length" || kl == "sec-websocket-extensions" {
			continue
		}
		if kl == "upgrade" {
			hasUpgrade = true
		}
		if kl == "connection" {
			hasConnection = true
		}
		for _, v := range vals {
			fmt.Fprintf(&hb, "%s: %s\r\n", k, v)
		}
	}
	if !hasUpgrade {
		hb.WriteString("Upgrade: websocket\r\n")
	}
	if !hasConnection {
		hb.WriteString("Connection: Upgrade\r\n")
	}
	hb.WriteString("\r\n")
	_ = originConn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	if _, err := originConn.Write(hb.Bytes()); err != nil {
		p.logEvent("websocket handshake write failed: %v", err)
		_ = originConn.Close()
		_, _ = clientConn.Write([]byte("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
		return
	}
	_ = originConn.SetWriteDeadline(time.Time{})

	obr := bufio.NewReaderSize(originConn, 16*1024)
	_ = originConn.SetReadDeadline(time.Now().Add(15 * time.Second))
	resp, err := http.ReadResponse(obr, req)
	if err != nil {
		p.logEvent("websocket handshake response failed: %v", err)
		_ = originConn.Close()
		_, _ = clientConn.Write([]byte("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
		return
	}
	_ = originConn.SetReadDeadline(time.Time{})

	if resp.StatusCode != http.StatusSwitchingProtocols {
		// Handshake rejected (e.g. 401/400): forward the HTTP response and close.
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		_ = resp.Body.Close()
		_ = writeHTTPResponse(clientConn, resp.StatusCode, headersFromHTTP(resp.Header), body)
		_ = originConn.Close()
		p.logEvent("websocket upgrade rejected by origin: %d %s", resp.StatusCode, buildWSURL(scheme, host, port, path))
		return
	}

	// Relay the 101 response to the client.
	var rb bytes.Buffer
	fmt.Fprintf(&rb, "HTTP/1.1 101 Switching Protocols\r\n")
	for k, vals := range resp.Header {
		kl := strings.ToLower(k)
		if kl == "content-length" || kl == "transfer-encoding" {
			continue
		}
		for _, v := range vals {
			fmt.Fprintf(&rb, "%s: %s\r\n", k, v)
		}
	}
	rb.WriteString("\r\n")
	if _, err := clientConn.Write(rb.Bytes()); err != nil {
		_ = originConn.Close()
		return
	}

	meta := wsCaptureMeta{
		URL:          buildWSURL(scheme, host, port, path),
		Host:         host,
		Port:         port,
		ListenerPort: p.listenerPort(),
	}
	p.logEvent("websocket connected %s", meta.URL)
	p.relayWebSockets(clientConn, clientReader, originConn, obr, meta)
	p.logEvent("websocket closed %s", meta.URL)
}

func (p *ProxyEngine) relayWebSockets(clientConn net.Conn, clientReader *bufio.Reader, originConn net.Conn, originReader *bufio.Reader, meta wsCaptureMeta) {
	var wg sync.WaitGroup
	var once sync.Once
	closeBoth := func() {
		once.Do(func() {
			_ = clientConn.Close()
			_ = originConn.Close()
		})
	}
	wg.Add(2)
	go func() {
		defer wg.Done()
		p.relayWSDirection(clientReader, originConn, "to_server", meta)
		closeBoth()
	}()
	go func() {
		defer wg.Done()
		p.relayWSDirection(originReader, clientConn, "to_client", meta)
		closeBoth()
	}()
	wg.Wait()
}

// ---- WebSocket interception (unfragmented data messages only) ----

type heldWSIntercept struct {
	item   PendingWSMessage
	opcode byte
	ch     chan wsDecision
}

type wsDecision struct {
	action  string
	payload []byte
}

func (p *ProxyEngine) wsInterceptEnabled(direction string) bool {
	s := p.Settings()
	if direction == "to_server" {
		return s.InterceptWSClientToServer
	}
	return s.InterceptWSServerToClient
}

// holdWS stores an unfragmented data message for editing in the UI and waits for a decision.
func (p *ProxyEngine) holdWS(meta wsCaptureMeta, direction string, opcode byte, payload []byte) (newPayload []byte, edited bool, drop bool) {
	p.wsMu.Lock()
	p.wsNextID++
	id := p.wsNextID
	item := PendingWSMessage{
		ID: id, URL: meta.URL, Host: meta.Host, Port: meta.Port, Direction: direction,
		Opcode: "binary", Length: len(payload), Timestamp: nowMs(), ListenerPort: meta.ListenerPort,
		PayloadBase64: base64.StdEncoding.EncodeToString(payload),
	}
	if opcode == 0x1 {
		item.Opcode = "text"
		item.PayloadText = string(payload)
	} else if utf8.Valid(payload) {
		item.PayloadText = string(payload)
	}
	h := &heldWSIntercept{item: item, opcode: opcode, ch: make(chan wsDecision, 1)}
	p.wsPending[id] = h
	p.wsMu.Unlock()
	p.logEvent("ws intercept #%d held %s %s %s (%d bytes)", id, direction, item.Opcode, meta.URL, len(payload))

	dec := <-h.ch
	p.wsMu.Lock()
	delete(p.wsPending, id)
	p.wsMu.Unlock()
	if dec.action == "drop" {
		return nil, false, true
	}
	return dec.payload, !bytes.Equal(dec.payload, payload), false
}

// PendingWS returns held WebSocket messages ordered by id.
func (p *ProxyEngine) PendingWS() []PendingWSMessage {
	p.wsMu.Lock()
	defer p.wsMu.Unlock()
	out := make([]PendingWSMessage, 0, len(p.wsPending))
	ids := make([]int64, 0, len(p.wsPending))
	for id := range p.wsPending {
		ids = append(ids, id)
	}
	for i := 0; i < len(ids); i++ {
		for j := i + 1; j < len(ids); j++ {
			if ids[j] < ids[i] {
				ids[i], ids[j] = ids[j], ids[i]
			}
		}
	}
	for _, id := range ids {
		out = append(out, p.wsPending[id].item)
	}
	return out
}

// ResolveWSIntercept resumes (with optional edited payload) or drops a held WebSocket message.
func (p *ProxyEngine) ResolveWSIntercept(id int64, action string, message WSMessage) error {
	p.wsMu.Lock()
	h, ok := p.wsPending[id]
	p.wsMu.Unlock()
	if !ok {
		return fmt.Errorf("WebSocket intercept %d not found", id)
	}
	dec := wsDecision{action: action}
	if action != "drop" {
		var payload []byte
		if h.opcode == 0x1 {
			payload = []byte(message.PayloadText)
		} else if message.PayloadBase64 != "" {
			b, err := base64.StdEncoding.DecodeString(message.PayloadBase64)
			if err != nil {
				return fmt.Errorf("invalid base64 payload: %w", err)
			}
			payload = b
		} else {
			payload = []byte(message.PayloadText)
		}
		dec.payload = payload
	}
	select {
	case h.ch <- dec:
		return nil
	default:
		return fmt.Errorf("WebSocket intercept %d already resolved", id)
	}
}

// encodeWSFrame builds a fresh WebSocket frame with the given opcode/payload. Client-to-server
// frames are masked; server-to-client frames are unmasked.
func encodeWSFrame(opcode byte, payload []byte, masked bool) []byte {
	hdr := []byte{0x80 | opcode}
	n := len(payload)
	maskBit := byte(0)
	if masked {
		maskBit = 0x80
	}
	switch {
	case n < 126:
		hdr = append(hdr, maskBit|byte(n))
	case n <= 0xffff:
		hdr = append(hdr, maskBit|126, byte(n>>8), byte(n))
	default:
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(n))
		hdr = append(hdr, maskBit|127)
		hdr = append(hdr, ext[:]...)
	}
	if masked {
		var mask [4]byte
		_, _ = rand.Read(mask[:])
		hdr = append(hdr, mask[:]...)
		out := make([]byte, len(payload))
		for i := range payload {
			out[i] = payload[i] ^ mask[i%4]
		}
		return append(hdr, out...)
	}
	return append(hdr, payload...)
}

// relayWSDirection forwards frames and reassembles data messages for capture. Unfragmented data
// messages are held for editing when WebSocket interception is enabled for their direction;
// fragmented messages are reassembled/recorded but not intercepted (they pass through raw).
// relayWSDirection forwards one direction of a proxied WebSocket connection.
//
// R78 C2: a fragmented data message is reassembled first and then goes through exactly the same
// path as an unfragmented one — intercept (Edit/Drop), Match & Replace, capture. Nothing changes
// wire-wise unless something else changed the message: if no rule and no intercept edited it, the
// original fragment frames are forwarded byte for byte. A rewritten fragmented message is sent on
// as ONE unfragmented frame carrying the reassembled (rewritten) payload, because re-fragmenting a
// payload the user edited has no meaning. Control frames (ping/pong/close) are forwarded as they
// arrive, including in the middle of a fragmented message, and are never held.
func (p *ProxyEngine) relayWSDirection(src io.Reader, dst net.Conn, direction string, meta wsCaptureMeta) {
	var fragOp byte
	var frag bytes.Buffer
	var rawFrags [][]byte
	fragActive := false
	for {
		fr, err := readWSFrame(src)
		if err != nil {
			return
		}
		isData := fr.opcode == 0x1 || fr.opcode == 0x2
		switch {
		case isData && fr.fin && !fragActive:
			p.forwardWSDataMessage(dst, direction, meta, fr.opcode, fr.payload, [][]byte{fr.raw})
		case isData && !fr.fin && !fragActive:
			fragActive = true
			fragOp = fr.opcode
			frag.Reset()
			frag.Write(fr.payload)
			rawFrags = [][]byte{fr.raw}
		case fr.opcode == 0x0 && fragActive:
			frag.Write(fr.payload)
			rawFrags = append(rawFrags, fr.raw)
			if frag.Len() > wsMaxReassembledBytes {
				// Too large to reassemble: from here on the fragments are forwarded raw as they
				// arrive — no interception, no rewriting, no capture — and memory stays bounded.
				p.logEvent("ws fragmented message exceeded %d bytes - forwarding fragments raw", wsMaxReassembledBytes)
				for _, r := range rawFrags {
					if _, err := dst.Write(r); err != nil {
						return
					}
				}
				fragActive = false
				frag.Reset()
				rawFrags = nil
				continue
			}
			if fr.fin {
				reassembled := append([]byte(nil), frag.Bytes()...)
				frames := rawFrags
				op := fragOp
				fragActive = false
				frag.Reset()
				rawFrags = nil
				p.forwardWSDataMessage(dst, direction, meta, op, reassembled, frames)
			}
		default:
			// Control frames (0x8 close, 0x9 ping, 0xA pong) and stray continuations: forwarded
			// raw, never held, not captured as messages.
			if _, err := dst.Write(fr.raw); err != nil {
				return
			}
		}
	}
}

// forwardWSDataMessage sends one complete data message (unfragmented, or reassembled from
// fragments) through intercept -> Match & Replace -> capture. rawFrames is the exact wire framing
// to reuse when nothing changed it.
func (p *ProxyEngine) forwardWSDataMessage(dst net.Conn, direction string, meta wsCaptureMeta, opcode byte, payload []byte, rawFrames [][]byte) {
	settings := p.Settings()
	mrRules := settings.MatchReplace
	if settings.MatchReplaceInScopeOnly && !scopeAllows(settings, meta.URL) {
		mrRules = nil
	}
	out := payload
	edited := false
	if p.wsInterceptEnabled(direction) {
		np, ed, drop := p.holdWS(meta, direction, opcode, out)
		if drop {
			p.logEvent("ws intercept dropped %s %s (%d bytes)", direction, meta.URL, len(payload))
			return
		}
		out = np
		edited = ed
	}
	// Match & Replace applies to the payload that is actually forwarded (after any interception
	// edit); a rewritten payload is re-framed and flagged Edited.
	if np, mc := applyWSMatchReplace(direction, opcode, out, mrRules); mc {
		out = np
		edited = true
	}
	// R79 P20 — capture BEFORE forwarding: the WebSocket history id must follow the order frames
	// arrived, not the order the two relay directions finished writing them. Capturing after the
	// write let a fast reply on the other direction be stored before the message that caused it
	// (the newest row could be the client's request instead of the server's last push).
	if edited {
		p.captureWSMessageFlag(meta, direction, opcode, out, true)
		if _, err := dst.Write(encodeWSFrame(opcode, out, direction == "to_server")); err != nil {
			return
		}
		return
	}
	p.captureWSMessageFlag(meta, direction, opcode, payload, false)
	for _, r := range rawFrames {
		if _, err := dst.Write(r); err != nil {
			return
		}
	}
}

func (p *ProxyEngine) captureWSMessage(meta wsCaptureMeta, direction string, opcode byte, payload []byte) {
	p.captureWSMessageFlag(meta, direction, opcode, payload, false)
}

func (p *ProxyEngine) captureWSMessageFlag(meta wsCaptureMeta, direction string, opcode byte, payload []byte, edited bool) {
	if !p.Settings().LoggingEnabled {
		return
	}
	msg := WSMessage{
		URL: meta.URL, Host: meta.Host, Port: meta.Port, Direction: direction,
		Length: len(payload), StartedAt: nowMs(), ListenerPort: meta.ListenerPort, Edited: edited,
		Opcode: "binary", PayloadBase64: base64.StdEncoding.EncodeToString(payload),
	}
	if opcode == 0x1 {
		msg.Opcode = "text"
		msg.PayloadText = string(payload)
	} else if utf8.Valid(payload) {
		msg.PayloadText = string(payload)
	}
	if err := p.store.InsertWSMessage(&msg); err == nil {
		p.logEvent("ws %s %s %s (%d bytes)%s", direction, msg.Opcode, meta.URL, msg.Length, map[bool]string{true: " [edited]", false: ""}[edited])
	}
}

// readWSFrame reads one complete RFC 6455 frame and returns the raw bytes to forward plus the
// unmasked payload. Frames larger than 64 MiB are rejected (relay aborts).
func readWSFrame(r io.Reader) (*wsFrame, error) {
	var h [2]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return nil, err
	}
	fin := h[0]&0x80 != 0
	opcode := h[0] & 0x0f
	masked := h[1]&0x80 != 0
	ln := uint64(h[1] & 0x7f)
	raw := make([]byte, 0, 14+int(ln))
	raw = append(raw, h[:]...)
	if ln == 126 {
		var ext [2]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return nil, err
		}
		raw = append(raw, ext[:]...)
		ln = uint64(binary.BigEndian.Uint16(ext[:]))
	} else if ln == 127 {
		var ext [8]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return nil, err
		}
		raw = append(raw, ext[:]...)
		ln = binary.BigEndian.Uint64(ext[:])
	}
	if ln > 64<<20 {
		return nil, fmt.Errorf("websocket frame too large: %d bytes", ln)
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(r, mask[:]); err != nil {
			return nil, err
		}
		raw = append(raw, mask[:]...)
	}
	payload := make([]byte, int(ln))
	if _, err := io.ReadFull(r, payload); err != nil {
		return nil, err
	}
	raw = append(raw, payload...)
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return &wsFrame{raw: raw, fin: fin, opcode: opcode, payload: payload, masked: masked}, nil
}
