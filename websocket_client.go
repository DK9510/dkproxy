package main

import (
	"bytes"
	"crypto/sha1"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"
	"unicode/utf8"
)

// SendWSMessage opens a fresh WebSocket connection directly to a ws:// or wss:// URL, sends one
// text or binary message (masked, client role), and collects up to MaxMessages response data
// messages until that count is reached or TimeoutMs elapses. It is the backend for the
// WebSockets history "Send message…" dialog (a one-shot replay; it does not reuse the captured
// connection and does not append the replay exchange to history).
//
// Upstream TLS uses the same VerifyUpstream setting as the proxy/Repeater; permessage-deflate is
// not offered, so responses are readable. Control frames: ping gets a pong, close ends the read
// loop, pong is ignored; fragmented data messages are reassembled.
func (p *ProxyEngine) SendWSMessage(req WSReplayRequest) (WSReplayResult, error) {
	res := WSReplayResult{URL: strings.TrimSpace(req.URL), Responses: []WSReplayResponse{}}
	raw := strings.TrimSpace(req.URL)
	if raw == "" {
		return res, errors.New("WebSocket URL is required")
	}
	// R78 C2: the dial + opening handshake lives in wsDialClient (websocket_repeater.go) so the
	// one-shot sender and the interactive repeater sessions share one implementation.
	timeoutMs := req.TimeoutMs
	if timeoutMs <= 0 {
		timeoutMs = 1500
	}
	if timeoutMs < 200 {
		timeoutMs = 200
	}
	if timeoutMs > 10000 {
		timeoutMs = 10000
	}
	maxMsgs := req.MaxMessages
	if maxMsgs <= 0 {
		maxMsgs = 10
	}
	if maxMsgs > 50 {
		maxMsgs = 50
	}
	op := strings.ToLower(strings.TrimSpace(req.Opcode))
	if op != "binary" {
		op = "text"
	}
	payload := []byte(req.PayloadText)
	frameOp := byte(0x1)
	if op == "binary" {
		frameOp = 0x2
		if strings.TrimSpace(req.PayloadBase64) != "" {
			b, berr := base64.StdEncoding.DecodeString(strings.TrimSpace(req.PayloadBase64))
			if berr != nil {
				return res, fmt.Errorf("invalid Base64 binary payload: %w", berr)
			}
			payload = b
		}
	}
	res.Opcode = op
	res.SentLength = len(payload)
	started := time.Now()

	cc, err := p.wsDialClient(raw, p.Settings().VerifyUpstream)
	if err != nil {
		return res, err
	}
	conn, br := cc.conn, cc.br
	defer conn.Close()
	if _, err := conn.Write(encodeWSFrame(frameOp, payload, true)); err != nil {
		return res, fmt.Errorf("WebSocket send failed: %w", err)
	}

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
	}
	_ = conn.SetReadDeadline(time.Now().Add(time.Duration(timeoutMs) * time.Millisecond))
	var frag bytes.Buffer
	var fragOp byte
	fragActive := false
	timedOut := false
readLoop:
	for len(res.Responses) < maxMsgs {
		fr, err := readWSFrame(br)
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				timedOut = true
			}
			break
		}
		switch fr.opcode {
		case 0x0: // continuation
			if fragActive {
				frag.Write(fr.payload)
				if fr.fin {
					addResp(fragOp, frag.Bytes())
					frag.Reset()
					fragActive = false
				}
			}
		case 0x1, 0x2: // text / binary
			if fr.fin {
				addResp(fr.opcode, fr.payload)
			} else {
				frag.Reset()
				frag.Write(fr.payload)
				fragOp = fr.opcode
				fragActive = true
			}
		case 0x8: // close
			break readLoop
		case 0x9: // ping -> pong
			_ = conn.SetWriteDeadline(time.Now().Add(500 * time.Millisecond))
			_, _ = conn.Write(encodeWSFrame(0xA, fr.payload, true))
			_ = conn.SetWriteDeadline(time.Time{})
		case 0xA: // pong: ignore
		}
	}
	// Best-effort close handshake.
	_ = conn.SetWriteDeadline(time.Now().Add(300 * time.Millisecond))
	_, _ = conn.Write(encodeWSFrame(0x8, []byte{0x03, 0xE8}, true))
	res.DurationMs = time.Since(started).Milliseconds()
	res.TimedOut = timedOut
	return res, nil
}

// wsClientAcceptKey computes the RFC 6455 Sec-WebSocket-Accept value for a client key.
func wsClientAcceptKey(clientKey string) string {
	h := sha1.Sum([]byte(strings.TrimSpace(clientKey) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	return base64.StdEncoding.EncodeToString(h[:])
}
