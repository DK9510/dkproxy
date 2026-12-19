package main

// R78 C2 tests: fragmented WebSocket messages (reassembly, interception, rewriting), the
// interactive WS repeater sessions, and the WebSocket parameter/JSON Match & Replace rules.

import (
	"bufio"
	"bytes"
	"net"
	"strings"
	"testing"
	"time"
)

// rawWSFrame builds a server-role (unmasked) WebSocket frame with an explicit FIN bit, which
// encodeWSFrame cannot express — that is what makes a fragmented message testable.
func rawWSFrame(fin bool, opcode byte, payload []byte) []byte {
	b0 := opcode & 0x0F
	if fin {
		b0 |= 0x80
	}
	out := []byte{b0}
	n := len(payload)
	switch {
	case n < 126:
		out = append(out, byte(n))
	case n < 65536:
		out = append(out, 126, byte(n>>8), byte(n))
	default:
		out = append(out, 127, 0, 0, 0, 0, byte(n>>24), byte(n>>16), byte(n>>8), byte(n))
	}
	return append(out, payload...)
}

// readAllFrames reads frames from r until it closes or idles, returning payloads + opcodes.
type gotFrame struct {
	opcode byte
	fin    bool
	text   string
}

func readFramesUntilIdle(t *testing.T, conn net.Conn, wait time.Duration) []gotFrame {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(wait))
	br := bufio.NewReader(conn)
	var out []gotFrame
	for {
		fr, err := readWSFrame(br)
		if err != nil {
			return out
		}
		out = append(out, gotFrame{opcode: fr.opcode, fin: fr.fin, text: string(fr.payload)})
	}
}

func wsTestEngine(t *testing.T, s Settings) *ProxyEngine {
	t.Helper()
	eng, _, _ := testEngine(t, s)
	return eng
}

func TestWSFragmentedMessageForwardedByteForByteWhenNothingChanges(t *testing.T) {
	eng := wsTestEngine(t, defaultSettings())
	// "hello secret world" split into three fragments: text(FIN=0), continuation(FIN=0), cont(FIN=1).
	a := rawWSFrame(false, 0x1, []byte("hello "))
	b := rawWSFrame(false, 0x0, []byte("secret "))
	c := rawWSFrame(true, 0x0, []byte("world"))
	input := append(append(append([]byte{}, a...), b...), c...)

	client, server := net.Pipe()
	done := make(chan struct{})
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
		close(done)
	}()
	got := readFramesUntilIdle(t, client, 400*time.Millisecond)
	_ = client.Close()
	<-done

	if len(got) != 3 {
		t.Fatalf("expected the three original fragments to be forwarded, got %d: %+v", len(got), got)
	}
	if got[0].fin || got[1].fin || !got[2].fin {
		t.Errorf("fragment framing changed: fin flags %v %v %v", got[0].fin, got[1].fin, got[2].fin)
	}
	joined := got[0].text + got[1].text + got[2].text
	if joined != "hello secret world" {
		t.Errorf("payload changed: %q", joined)
	}
}

func TestWSFragmentedMessageIsRewrittenAsOneFrame(t *testing.T) {
	s := defaultSettings()
	s.MatchReplace = []MatchReplaceRule{
		{Enabled: true, Kind: "ws_to_server", Mode: "literal", Pattern: "secret", Replacement: "[redacted]"},
	}
	eng := wsTestEngine(t, s)
	input := append(append(
		rawWSFrame(false, 0x1, []byte("hello ")),
		rawWSFrame(false, 0x0, []byte("secret "))...),
		rawWSFrame(true, 0x0, []byte("world"))...)

	client, server := net.Pipe()
	done := make(chan struct{})
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
		close(done)
	}()
	got := readFramesUntilIdle(t, client, 400*time.Millisecond)
	_ = client.Close()
	<-done

	if len(got) != 1 {
		t.Fatalf("a rewritten fragmented message must go out as one frame, got %d: %+v", len(got), got)
	}
	if got[0].opcode != 0x1 || !got[0].fin {
		t.Errorf("expected a single FIN text frame, got opcode=%x fin=%v", got[0].opcode, got[0].fin)
	}
	if got[0].text != "hello [redacted] world" {
		t.Errorf("rewritten payload wrong: %q", got[0].text)
	}
}

func TestWSFragmentedMessageIsIntercepted(t *testing.T) {
	s := defaultSettings()
	s.InterceptWSClientToServer = true
	eng := wsTestEngine(t, s)
	input := append(append(
		rawWSFrame(false, 0x1, []byte("part-one ")),
		rawWSFrame(false, 0x0, []byte("part-two"))...),
		rawWSFrame(true, 0x0, []byte(" part-three"))...)

	client, server := net.Pipe()
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
	}()

	// The reassembled message must show up as a held message with the whole payload.
	var held PendingWSMessage
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		pending := eng.PendingWS()
		if len(pending) > 0 {
			held = pending[0]
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if held.ID == 0 {
		t.Fatalf("reassembled fragmented message was never held for interception")
	}
	if held.Opcode != "text" {
		t.Errorf("held message opcode wrong: %q", held.Opcode)
	}
	if held.PayloadText != "part-one part-two part-three" {
		t.Errorf("held payload is not the reassembled message: %q", held.PayloadText)
	}
	if err := eng.ResolveWSIntercept(held.ID, "forward", WSMessage{PayloadText: "edited by hand"}); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	got := readFramesUntilIdle(t, client, 400*time.Millisecond)
	_ = client.Close()
	if len(got) != 1 || got[0].text != "edited by hand" {
		t.Fatalf("edited reassembled message not forwarded as one frame: %+v", got)
	}
}

func TestWSFragmentedMessageCanBeDropped(t *testing.T) {
	s := defaultSettings()
	s.InterceptWSClientToServer = true
	eng := wsTestEngine(t, s)
	input := append(rawWSFrame(false, 0x1, []byte("drop ")), rawWSFrame(true, 0x0, []byte("me"))...)

	client, server := net.Pipe()
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
	}()
	var held PendingWSMessage
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if p := eng.PendingWS(); len(p) > 0 {
			held = p[0]
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if held.ID == 0 {
		t.Fatalf("fragmented message never held")
	}
	if err := eng.ResolveWSIntercept(held.ID, "drop", WSMessage{}); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	got := readFramesUntilIdle(t, client, 300*time.Millisecond)
	_ = client.Close()
	if len(got) != 0 {
		t.Fatalf("a dropped reassembled message must forward nothing, got %+v", got)
	}
}

func TestWSControlFrameInsideFragmentedMessageIsForwarded(t *testing.T) {
	eng := wsTestEngine(t, defaultSettings())
	// text(FIN=0) -> ping -> continuation(FIN=1)
	input := append(append(append(
		rawWSFrame(false, 0x1, []byte("a")),
		rawWSFrame(true, 0x9, []byte("hb"))...),
		rawWSFrame(true, 0x0, []byte("b"))...), []byte{}...)

	client, server := net.Pipe()
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
	}()
	got := readFramesUntilIdle(t, client, 400*time.Millisecond)
	_ = client.Close()
	// A control frame is forwarded the moment it arrives; the fragments themselves go out when the
	// message completes. So the ping leads and the two fragments follow, in order.
	if len(got) != 3 {
		t.Fatalf("expected ping plus the two fragments, got %+v", got)
	}
	if got[0].opcode != 0x9 || got[0].text != "hb" {
		t.Errorf("ping not forwarded: %+v", got[0])
	}
	if got[1].opcode != 0x1 || got[1].text != "a" || got[2].opcode != 0x0 || got[2].text != "b" {
		t.Errorf("fragments mangled around the control frame: %+v", got)
	}
}

func TestWSParameterRules(t *testing.T) {
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "ws_to_server_parameter_name", Mode: "literal", Pattern: "token", Replacement: "tok"},
		{Enabled: true, Kind: "ws_to_server_parameter_value", Mode: "literal", Pattern: "bob", Replacement: "alice", ParamFilter: "^user$"},
	}
	out, changed := applyWSMatchReplace("to_server", 0x1, []byte("user=bob&token=abc"), rules)
	if !changed {
		t.Fatalf("expected a change")
	}
	if string(out) != "user=alice&tok=abc" {
		t.Fatalf("parameter rules wrong: %q", out)
	}
	// A prose message is not a parameter list, so the parameter rules must not touch it.
	out, changed = applyWSMatchReplace("to_server", 0x1, []byte("hello bob token"), rules)
	if changed {
		t.Fatalf("parameter rules applied to prose: %q", out)
	}
	// Direction matters.
	out, changed = applyWSMatchReplace("to_client", 0x1, []byte("user=bob&token=abc"), rules)
	if changed {
		t.Fatalf("to_server rules applied to a to_client message: %q", out)
	}
}

func TestWSJSONRules(t *testing.T) {
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "ws_to_client_json_name", Mode: "literal", Pattern: "secret", Replacement: "redacted"},
		{Enabled: true, Kind: "ws_to_client_json_value", Mode: "literal", Pattern: "tok_123", Replacement: "tok_000", ParamFilter: "^auth$"},
	}
	out, changed := applyWSMatchReplace("to_client", 0x1, []byte(`{"secret":{"auth":"tok_123","other":"tok_123"}}`), rules)
	if !changed {
		t.Fatalf("expected a change")
	}
	got := string(out)
	if !strings.Contains(got, `"redacted"`) {
		t.Errorf("JSON key not rewritten: %s", got)
	}
	if !strings.Contains(got, `"auth":"tok_000"`) {
		t.Errorf("filtered JSON value not rewritten: %s", got)
	}
	if !strings.Contains(got, `"other":"tok_123"`) {
		t.Errorf("JSON value outside the ^auth$ filter was rewritten: %s", got)
	}
	// Binary messages are never handled by text rules.
	if _, c := applyWSMatchReplace("to_client", 0x2, []byte(`{"secret":1}`), rules); c {
		t.Errorf("binary message was rewritten by text rules")
	}
}

func TestWSRepeaterSessionReusesOneConnection(t *testing.T) {
	origin := startTestWSServer(t, 2, false) // echoes two messages, then says server-done and closes
	defer origin.Close()
	eng := wsTestEngine(t, defaultSettings())
	wsURL := wsURLFromHTTP(t, origin.URL, "ws", "/ws?src=repeater")

	state := eng.WSOpenRepeater(wsURL)
	if state.Error != "" || !state.Connected || state.SessionID == "" {
		t.Fatalf("open failed: %+v", state)
	}
	defer eng.WSCloseRepeater(state.SessionID)

	if list := eng.WSRepeaterList(); len(list) != 1 || list[0].SessionID != state.SessionID {
		t.Fatalf("session not listed: %+v", list)
	}

	first := eng.WSSendRepeater(state.SessionID, "text", "first", "", 5, 1500)
	if first.Error != "" {
		t.Fatalf("first send failed: %s", first.Error)
	}
	if len(first.Responses) == 0 {
		t.Fatalf("no reply to the first send")
	}
	second := eng.WSSendRepeater(state.SessionID, "text", "second", "", 5, 1500)
	if second.Error != "" {
		t.Fatalf("second send on the same session failed: %s", second.Error)
	}
	if len(second.Responses) == 0 {
		t.Fatalf("no reply to the second send — the session did not stay open")
	}
	// The reply echoes what was sent on that same connection.
	joined := ""
	for _, r := range second.Responses {
		joined += r.PayloadText
	}
	if !strings.Contains(joined, "second") {
		t.Errorf("reply did not carry the second frame: %q", joined)
	}
	list := eng.WSRepeaterList()
	if len(list) != 1 || list[0].Sent != 2 {
		t.Errorf("session counters not updated: %+v", list)
	}

	if !eng.WSCloseRepeater(state.SessionID) {
		t.Errorf("close returned false for an open session")
	}
	if list := eng.WSRepeaterList(); len(list) != 0 {
		t.Errorf("closed session still listed: %+v", list)
	}
	after := eng.WSSendRepeater(state.SessionID, "text", "third", "", 5, 500)
	if after.Error == "" {
		t.Errorf("sending on a closed session should error")
	}
}

func TestWSRepeaterSessionSurvivesUntilClosed(t *testing.T) {
	// Two sessions at once must not share a socket or a counter.
	origin := startTestWSServer(t, 2, false)
	defer origin.Close()
	eng := wsTestEngine(t, defaultSettings())
	wsURL := wsURLFromHTTP(t, origin.URL, "ws", "/ws?src=two")

	a := eng.WSOpenRepeater(wsURL)
	b := eng.WSOpenRepeater(wsURL)
	if a.Error != "" || b.Error != "" || a.SessionID == b.SessionID {
		t.Fatalf("sessions not independent: %+v %+v", a, b)
	}
	defer eng.WSCloseRepeater(a.SessionID)
	defer eng.WSCloseRepeater(b.SessionID)
	if res := eng.WSSendRepeater(a.SessionID, "text", "from-a", "", 3, 1200); res.Error != "" {
		t.Fatalf("session a send failed: %s", res.Error)
	}
	list := eng.WSRepeaterList()
	if len(list) != 2 {
		t.Fatalf("expected 2 sessions, got %d", len(list))
	}
	var sentA, sentB int
	for _, s := range list {
		if s.SessionID == a.SessionID {
			sentA = s.Sent
		} else {
			sentB = s.Sent
		}
	}
	if sentA != 1 || sentB != 0 {
		t.Errorf("session counters leaked between sessions: a=%d b=%d", sentA, sentB)
	}
}

// TestWSRelayDropsNothingOnEOF makes sure a truncated fragment stream just ends, without forwarding
// a half message that was never finished.
func TestWSPartialFragmentStreamIsNotForwarded(t *testing.T) {
	eng := wsTestEngine(t, defaultSettings())
	input := rawWSFrame(false, 0x1, []byte("never finished"))
	client, server := net.Pipe()
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
	}()
	got := readFramesUntilIdle(t, client, 300*time.Millisecond)
	_ = client.Close()
	if len(got) != 0 {
		t.Fatalf("an unfinished fragmented message must not be forwarded: %+v", got)
	}
}

func TestWSInterceptHeldMessageCanBeEditedAsBinary(t *testing.T) {
	s := defaultSettings()
	s.InterceptWSClientToServer = true
	eng := wsTestEngine(t, s)
	input := append(rawWSFrame(false, 0x2, []byte{0x00, 0x01}), rawWSFrame(true, 0x0, []byte{0x02, 0x03})...)
	client, server := net.Pipe()
	done := make(chan struct{})
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
		close(done)
	}()
	var held PendingWSMessage
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if p := eng.PendingWS(); len(p) > 0 {
			held = p[0]
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if held.ID == 0 || held.Opcode != "binary" {
		t.Fatalf("binary fragmented message not held as binary: %+v", held)
	}
	// 0x00 0x01 0x02 0x03 is 4 reassembled bytes, base64 "AAECAw==".
	if held.PayloadBase64 != "AAECAw==" {
		t.Errorf("held bytes are not the reassembled message: %q", held.PayloadBase64)
	}
	// Editing the bytes sends ONE unfragmented binary frame with the edited payload.
	if err := eng.ResolveWSIntercept(held.ID, "forward", WSMessage{PayloadBase64: "CQg="}); err != nil { // 0x09 0x08
		t.Fatalf("resolve: %v", err)
	}
	_ = client.SetReadDeadline(time.Now().Add(400 * time.Millisecond))
	br := bufio.NewReader(client)
	fr, err := readWSFrame(br)
	if err != nil {
		t.Fatalf("no frame forwarded: %v", err)
	}
	if fr.opcode != 0x2 || !bytes.Equal(fr.payload, []byte{0x09, 0x08}) {
		t.Errorf("edited reassembled binary message wrong: opcode=%x payload=%v", fr.opcode, fr.payload)
	}
	_ = client.Close()
	<-done // let the relay finish its capture before the test closes the store
}

func TestWSInterceptUnchangedReassembledMessageKeepsItsFragments(t *testing.T) {
	s := defaultSettings()
	s.InterceptWSClientToServer = true
	eng := wsTestEngine(t, s)
	input := append(rawWSFrame(false, 0x2, []byte{0x00, 0x01}), rawWSFrame(true, 0x0, []byte{0x02, 0x03})...)
	client, server := net.Pipe()
	done := make(chan struct{})
	go func() {
		eng.relayWSDirection(bytes.NewReader(input), server, "to_server", wsCaptureMeta{URL: "ws://example.test/ws"})
		_ = server.Close()
		close(done)
	}()
	var held PendingWSMessage
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if p := eng.PendingWS(); len(p) > 0 {
			held = p[0]
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if held.ID == 0 {
		t.Fatalf("message never held")
	}
	// Forward the exact bytes back: nothing was edited, so the wire framing must not change.
	if err := eng.ResolveWSIntercept(held.ID, "forward", WSMessage{PayloadBase64: held.PayloadBase64}); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	got := readFramesUntilIdle(t, client, 400*time.Millisecond)
	_ = client.Close()
	<-done
	if len(got) != 2 {
		t.Fatalf("an unchanged reassembled message should keep its two fragments, got %+v", got)
	}
	if got[0].opcode != 0x2 || got[1].opcode != 0x0 || got[1].fin != true {
		t.Errorf("fragment framing changed: %+v", got)
	}
}
