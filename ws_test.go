package main

import (
	"bufio"
	"crypto/sha1"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const wsTestGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

func wsAcceptKey(key string) string {
	h := sha1.Sum([]byte(strings.TrimSpace(key) + wsTestGUID))
	return base64.StdEncoding.EncodeToString(h[:])
}

// startTestWSServer starts an HTTP test server that accepts WebSocket upgrades at /ws and /wss.
// For each client text frame it echoes "echo:<payload>"; after `pushes` frames it also sends a
// server-initiated "server-done" message.
func startTestWSServer(t *testing.T, pushes int, useTLS bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			http.Error(w, "upgrade required", http.StatusBadRequest)
			return
		}
		hj, ok := w.(http.Hijacker)
		if !ok {
			http.Error(w, "no hijacker", http.StatusInternalServerError)
			return
		}
		conn, brw, err := hj.Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		key := r.Header.Get("Sec-WebSocket-Key")
		fmt.Fprintf(conn, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", wsAcceptKey(key))
		for i := 0; i < pushes; i++ {
			fr, err := readWSFrame(brw.Reader)
			if err != nil {
				return
			}
			if fr.opcode == 0x8 {
				return
			}
			if fr.opcode == 0x1 || fr.opcode == 0x2 {
				_ = writeWSTestFrame(conn, fr.opcode, append([]byte("echo:"), fr.payload...))
			}
		}
		_ = writeWSTestFrame(conn, 0x1, []byte("server-done"))
	}))
	if useTLS {
		srv.StartTLS()
	} else {
		srv.Start()
	}
	return srv
}

// writeWSTestFrame writes an unmasked frame (server -> client) or, when masked, a masked frame.
func writeWSTestFrame(w io.Writer, opcode byte, payload []byte) error {
	return writeWSTestFrameMasked(w, opcode, payload, false)
}

func writeWSTestFrameMasked(w io.Writer, opcode byte, payload []byte, masked bool) error {
	hdr := []byte{0x80 | opcode}
	maskBit := byte(0)
	if masked {
		maskBit = 0x80
	}
	n := len(payload)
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
	var mask [4]byte
	if masked {
		mask = [4]byte{0x12, 0x34, 0x56, 0x78}
		hdr = append(hdr, mask[:]...)
		data := append([]byte(nil), payload...)
		for i := range data {
			data[i] ^= mask[i%4]
		}
		_, err := w.Write(append(hdr, data...))
		return err
	}
	_, err := w.Write(append(hdr, payload...))
	return err
}

func readWSHTTPResponse(br *bufio.Reader) (*http.Response, error) {
	return http.ReadResponse(br, &http.Request{Method: "GET"})
}

func readUntilWSFrame(t *testing.T, br *bufio.Reader, timeout time.Duration) *wsFrame {
	t.Helper()
	type res struct {
		fr  *wsFrame
		err error
	}
	ch := make(chan res, 1)
	go func() { fr, err := readWSFrame(br); ch <- res{fr, err} }()
	select {
	case r := <-ch:
		if r.err != nil {
			t.Fatalf("read WS frame: %v", r.err)
		}
		return r.fr
	case <-time.After(timeout):
		t.Fatal("timed out reading WS frame")
		return nil
	}
}

func waitWSMessages(t *testing.T, store *Store, wantCount int, timeout time.Duration) []WSMessage {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		msgs, total, _ := store.ListWSMessages(100, 0, "")
		if total >= wantCount {
			return msgs
		}
		time.Sleep(20 * time.Millisecond)
	}
	msgs, total, _ := store.ListWSMessages(100, 0, "")
	t.Fatalf("timed out waiting for %d WS messages, got %d (%+v)", wantCount, total, msgs)
	return nil
}

func TestWebSocketPlainProxyCapture(t *testing.T) {
	origin := startTestWSServer(t, 2, false)
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	u := strings.TrimPrefix(origin.URL, "http://")
	host, port := splitHostPort(u, 80)

	conn, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))
	hs := fmt.Sprintf("GET http://%s/ws?x=1 HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n", u, u, key)
	if _, err := conn.Write([]byte(hs)); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	resp, err := readWSHTTPResponse(br)
	if err != nil {
		t.Fatalf("handshake response: %v", err)
	}
	if resp.StatusCode != 101 {
		t.Fatalf("expected 101, got %d; logs=%v", resp.StatusCode, eng.Logs())
	}
	if resp.Header.Get("Sec-WebSocket-Accept") != wsAcceptKey(key) {
		t.Fatalf("bad accept header: %q", resp.Header.Get("Sec-WebSocket-Accept"))
	}
	_ = writeWSTestFrameMasked(conn, 0x1, []byte("hello"), true)
	_ = writeWSTestFrameMasked(conn, 0x1, []byte("world"), true)
	// echo:hello, echo:world, server-done
	wantFrames := [][]byte{[]byte("echo:hello"), []byte("echo:world"), []byte("server-done")}
	for _, want := range wantFrames {
		fr := readUntilWSFrame(t, br, 5*time.Second)
		if string(fr.payload) != string(want) {
			t.Fatalf("client received %q, want %q", fr.payload, want)
		}
	}
	msgs := waitWSMessages(t, store, 5, 5*time.Second)
	if len(msgs) != 5 {
		t.Fatalf("expected 5 WS messages, got %d", len(msgs))
	}
	// Both directions are captured concurrently, so insertion order across directions is not
	// deterministic; assert the multiset of captured messages instead.
	seen := map[string]int{}
	var serverDone *WSMessage
	for i := range msgs {
		m := msgs[i]
		if m.Opcode != "text" || m.Length != len(m.PayloadText) || m.Edited {
			t.Fatalf("msg[%d] bad fields: %+v", i, m)
		}
		seen[m.Direction+"|"+m.PayloadText]++
		if m.PayloadText == "server-done" {
			serverDone = &msgs[i]
		}
	}
	want := []string{"to_server|hello", "to_server|world", "to_client|echo:hello", "to_client|echo:world", "to_client|server-done"}
	for _, k := range want {
		if seen[k] != 1 {
			t.Fatalf("missing/duplicate WS message %q in %v", k, seen)
		}
	}
	urlWant := fmt.Sprintf("ws://%s/ws?x=1", u)
	for _, m := range msgs {
		if m.URL != urlWant || m.Host != host || m.Port != port || m.ListenerPort != originPort("http://"+eng.Addr()) {
			t.Fatalf("WS meta wrong: %+v", m)
		}
	}
	// Search + notes + persistence round-trip
	filtered, ftotal, err := store.ListWSMessages(100, 0, "echo:world")
	if err != nil || ftotal != 1 || filtered[0].PayloadText != "echo:world" {
		t.Fatalf("WS search failed: total=%d msgs=%+v err=%v", ftotal, filtered, err)
	}
	if serverDone == nil {
		t.Fatal("server-done message not captured")
	}
	if err := store.UpdateWSMessageNote(serverDone.ID, "interesting push"); err != nil {
		t.Fatal(err)
	}
	if err := store.InsertWSMessage(&WSMessage{URL: "wss://persist.test/x", Host: "persist.test", Port: 443, Direction: "to_server", Opcode: "binary", PayloadBase64: "AAEC", Length: 3, StartedAt: nowMs(), ListenerPort: 8080}); err != nil {
		t.Fatal(err)
	}
	// reopen project DB -> WS messages + note survive
	dir := store.Dir()
	_ = store.Close()
	store2, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store2.Close()
	all, total, err := store2.ListWSMessages(100, 0, "")
	if err != nil || total != 6 {
		t.Fatalf("WS messages not persisted: total=%d err=%v", total, err)
	}
	var noted string
	for _, m := range all {
		if m.ID == serverDone.ID {
			noted = m.Notes
		}
	}
	if noted != "interesting push" {
		t.Fatalf("WS note not persisted: %q", noted)
	}
	// Clear all
	if err := store2.ClearWSMessages(); err != nil {
		t.Fatal(err)
	}
	if _, total, _ := store2.ListWSMessages(100, 0, ""); total != 0 {
		t.Fatalf("ClearWSMessages failed: %d", total)
	}
}

func TestWebSocketWSSMITMCapture(t *testing.T) {
	origin := startTestWSServer(t, 1, true)
	defer origin.Close()
	eng, store, ca := testEngine(t, defaultSettings())
	u := strings.TrimPrefix(origin.URL, "https://")
	host, _ := splitHostPort(u, 443)

	raw, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	if _, err := fmt.Fprintf(raw, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", u, u); err != nil {
		t.Fatal(err)
	}
	cbr := bufio.NewReader(raw)
	connectResp, err := http.ReadResponse(cbr, &http.Request{Method: "CONNECT"})
	if err != nil || connectResp.StatusCode != 200 {
		t.Fatalf("CONNECT failed: %v %+v", err, connectResp)
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM([]byte(ca.CertPEM()))
	tc := tls.Client(&bufferedConn{Conn: raw, r: cbr}, &tls.Config{RootCAs: pool, ServerName: host, NextProtos: []string{"http/1.1"}})
	if err := tc.Handshake(); err != nil {
		t.Fatalf("TLS to MITM failed: %v", err)
	}
	defer tc.Close()
	key := base64.StdEncoding.EncodeToString([]byte("securekey1234567"))
	hs := fmt.Sprintf("GET /wss HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n", u, key)
	if _, err := tc.Write([]byte(hs)); err != nil {
		t.Fatal(err)
	}
	tbr := bufio.NewReader(tc)
	resp, err := readWSHTTPResponse(tbr)
	if err != nil {
		t.Fatalf("wss handshake response: %v", err)
	}
	if resp.StatusCode != 101 {
		t.Fatalf("expected 101, got %d; logs=%v", resp.StatusCode, eng.Logs())
	}
	_ = writeWSTestFrameMasked(tc, 0x1, []byte("secure"), true)
	fr := readUntilWSFrame(t, tbr, 5*time.Second)
	if string(fr.payload) != "echo:secure" {
		t.Fatalf("wss echo wrong: %q", fr.payload)
	}
	// server-done follows
	fr2 := readUntilWSFrame(t, tbr, 5*time.Second)
	if string(fr2.payload) != "server-done" {
		t.Fatalf("wss server-done wrong: %q", fr2.payload)
	}
	msgs := waitWSMessages(t, store, 3, 5*time.Second)
	urlWant := fmt.Sprintf("wss://%s/wss", u)
	for _, m := range msgs {
		if m.URL != urlWant {
			t.Fatalf("wss URL = %q, want %q", m.URL, urlWant)
		}
		if m.ListenerPort != originPort("http://"+eng.Addr()) {
			t.Fatalf("wss listener port wrong: %+v", m)
		}
	}
}

func TestWebSocketHandshakeRejected(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "no websockets here", http.StatusForbidden)
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	u := strings.TrimPrefix(origin.URL, "http://")
	conn, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))
	fmt.Fprintf(conn, "GET http://%s/ws HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n", u, u, key)
	br := bufio.NewReader(conn)
	resp, err := readWSHTTPResponse(br)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 403 {
		t.Fatalf("expected 403 from origin, got %d", resp.StatusCode)
	}
	body, _ := io.ReadAll(resp.Body)
	if !strings.Contains(string(body), "no websockets here") {
		t.Fatalf("rejected handshake body wrong: %q", string(body))
	}
	if _, total, _ := store.ListWSMessages(10, 0, ""); total != 0 {
		t.Fatalf("rejected handshake should not record WS messages: %d", total)
	}
}

func waitWSPendingMatch(t *testing.T, eng *ProxyEngine, direction, text string) PendingWSMessage {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		for _, p := range eng.PendingWS() {
			if p.Direction == direction && p.PayloadText == text {
				return p
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for WS pending %s %q; pending=%+v", direction, text, eng.PendingWS())
	return PendingWSMessage{}
}

func dialPlainWSProxy(t *testing.T, eng *ProxyEngine, originURL, path string) (net.Conn, *bufio.Reader) {
	t.Helper()
	u := strings.TrimPrefix(originURL, "http://")
	conn, err := net.DialTimeout("tcp", eng.Addr(), 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	key := base64.StdEncoding.EncodeToString([]byte("wsinttestkey1234"))
	fmt.Fprintf(conn, "GET http://%s%s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n", u, path, u, key)
	br := bufio.NewReader(conn)
	resp, err := readWSHTTPResponse(br)
	if err != nil || resp.StatusCode != 101 {
		t.Fatalf("WS handshake failed: %v %+v", err, resp)
	}
	return conn, br
}

func TestWebSocketInterceptionEditAndDrop(t *testing.T) {
	origin := startTestWSServer(t, 1, false)
	defer origin.Close()
	settings := defaultSettings()
	settings.InterceptWSClientToServer = true
	settings.InterceptWSServerToClient = true
	eng, store, _ := testEngine(t, settings)
	conn, br := dialPlainWSProxy(t, eng, origin.URL, "/ws-int?x=1")
	defer conn.Close()

	// 1) client -> server message held; edit it and forward
	_ = writeWSTestFrameMasked(conn, 0x1, []byte("hello"), true)
	p := waitWSPendingMatch(t, eng, "to_server", "hello")
	if p.Opcode != "text" || p.URL != fmt.Sprintf("ws://%s/ws-int?x=1", strings.TrimPrefix(origin.URL, "http://")) || p.Length != 5 || p.ListenerPort != originPort("http://"+eng.Addr()) {
		t.Fatalf("pending WS meta wrong: %+v", p)
	}
	edit := WSMessage{ID: p.ID, Opcode: "text", PayloadText: "edited-hello", PayloadBase64: base64.StdEncoding.EncodeToString([]byte("edited-hello"))}
	if err := eng.ResolveWSIntercept(p.ID, "resume", edit); err != nil {
		t.Fatal(err)
	}

	// 2) origin echoes edited payload; server->client message held; edit it
	p2 := waitWSPendingMatch(t, eng, "to_client", "echo:edited-hello")
	if err := eng.ResolveWSIntercept(p2.ID, "resume", WSMessage{ID: p2.ID, Opcode: "text", PayloadText: "edited-echo"}); err != nil {
		t.Fatal(err)
	}
	fr := readUntilWSFrame(t, br, 5*time.Second)
	if string(fr.payload) != "edited-echo" {
		t.Fatalf("client got %q after editing to_client, want edited-echo", fr.payload)
	}

	// 3) server push held; forwarding unedited keeps payload and Edited=false
	p3 := waitWSPendingMatch(t, eng, "to_client", "server-done")
	if err := eng.ResolveWSIntercept(p3.ID, "resume", WSMessage{ID: p3.ID, Opcode: "text", PayloadText: "server-done"}); err != nil {
		t.Fatal(err)
	}
	fr2 := readUntilWSFrame(t, br, 5*time.Second)
	if string(fr2.payload) != "server-done" {
		t.Fatalf("client got %q for unedited push", fr2.payload)
	}
	// wait for captured rows
	var msgs []WSMessage
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		msgs, _, _ = store.ListWSMessages(50, 0, "")
		if len(msgs) >= 3 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	seen := map[string]WSMessage{}
	for _, m := range msgs {
		seen[m.Direction+"|"+m.PayloadText] = m
	}
	srv, ok := seen["to_server|edited-hello"]
	if !ok || !srv.Edited || srv.Length != len("edited-hello") || srv.PayloadBase64 != base64.StdEncoding.EncodeToString([]byte("edited-hello")) {
		t.Fatalf("edited to_server message not captured correctly: %+v (all=%+v)", srv, seen)
	}
	cli, ok := seen["to_client|edited-echo"]
	if !ok || !cli.Edited {
		t.Fatalf("edited to_client message not captured correctly: %+v", cli)
	}
	push, ok := seen["to_client|server-done"]
	if !ok || push.Edited {
		t.Fatalf("unedited push should have Edited=false: %+v", push)
	}
	if _, bad := seen["to_server|hello"]; bad {
		t.Fatalf("original payload should not be captured when edited: %+v", seen)
	}

	// 4) drop: new connection; client sends a message; intercept drops it; origin never echoes it
	conn2, _ := dialPlainWSProxy(t, eng, origin.URL, "/ws-drop")
	defer conn2.Close()
	before, _, _ := store.ListWSMessages(100, 0, "")
	_ = writeWSTestFrameMasked(conn2, 0x1, []byte("dropme"), true)
	pd := waitWSPendingMatch(t, eng, "to_server", "dropme")
	if err := eng.ResolveWSIntercept(pd.ID, "drop", WSMessage{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(250 * time.Millisecond)
	after, _, _ := store.ListWSMessages(100, 0, "")
	if len(after) != len(before) {
		t.Fatalf("dropped WS message should not be captured/forwarded: before=%d after=%d (%+v)", len(before), len(after), after)
	}
	// pending queue is empty
	if pend := eng.PendingWS(); len(pend) != 0 {
		t.Fatalf("WS pending queue not empty after drop: %+v", pend)
	}
	// unknown/double resolve errors
	if err := eng.ResolveWSIntercept(pd.ID, "drop", WSMessage{}); err == nil {
		t.Fatal("resolving an already resolved WS intercept should error")
	}
}
