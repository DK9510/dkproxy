package main

import (
	"bufio"
	"encoding/base64"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"
)

func TestApplyWSMatchReplace(t *testing.T) {
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "ws_to_server", Mode: "literal", Pattern: "secret", Replacement: "[redacted]"},
		{Enabled: true, Kind: "ws_to_server", Mode: "regex", Pattern: `^hi (.+)$`, Replacement: "hello $1"},
		{Enabled: true, Kind: "ws_to_client", Mode: "regex", Pattern: `^echo:(.*)$`, Replacement: "ECHO[$1]"},
		{Enabled: false, Kind: "ws_to_server", Mode: "literal", Pattern: "secret", Replacement: "OFF"},
	}
	if out, c := applyWSMatchReplace("to_server", 0x1, []byte("my secret"), rules); !c || string(out) != "my [redacted]" {
		t.Fatalf("to_server literal: %q changed=%v", out, c)
	}
	if out, c := applyWSMatchReplace("to_server", 0x1, []byte("hi bob"), rules); !c || string(out) != "hello bob" {
		t.Fatalf("to_server regex capture: %q changed=%v", out, c)
	}
	// Chained rules apply in list order.
	if out, c := applyWSMatchReplace("to_server", 0x1, []byte("hi secret"), rules); !c || string(out) != "hello [redacted]" {
		t.Fatalf("chained rules: %q changed=%v", out, c)
	}
	if out, c := applyWSMatchReplace("to_client", 0x1, []byte("echo:hi bob"), rules); !c || string(out) != "ECHO[hi bob]" {
		t.Fatalf("to_client rule: %q changed=%v", out, c)
	}
	if out, c := applyWSMatchReplace("to_server", 0x1, []byte("echo:hi bob"), rules); c || string(out) != "echo:hi bob" {
		t.Fatalf("direction isolation: %q changed=%v", out, c)
	}
	if out, c := applyWSMatchReplace("to_server", 0x2, []byte("secret"), rules); c || string(out) != "secret" {
		t.Fatalf("binary must not be rewritten: %q changed=%v", out, c)
	}
	if out, c := applyWSMatchReplace("to_client", 0x1, []byte("nothing"), rules); c || string(out) != "nothing" {
		t.Fatalf("no-match must be untouched: %q changed=%v", out, c)
	}
	if out, c := applyWSMatchReplace("to_server", 0x1, []byte("secret"), nil); c || string(out) != "secret" {
		t.Fatalf("nil rules must be untouched: %q changed=%v", out, c)
	}
}

// wsMRRun drives one proxied WS session with two text messages against startTestWSServer and
// returns the frames the client received plus the captured WS messages.
func wsMRRun(t *testing.T, settings Settings) ([]string, []WSMessage) {
	t.Helper()
	origin := startTestWSServer(t, 2, false)
	defer origin.Close()
	eng, store, _ := testEngine(t, settings)
	u := strings.TrimPrefix(origin.URL, "http://")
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
	if err != nil || resp.StatusCode != 101 {
		t.Fatalf("WS handshake failed: resp=%v err=%v", resp, err)
	}
	_ = writeWSTestFrameMasked(conn, 0x1, []byte("secret"), true)
	_ = writeWSTestFrameMasked(conn, 0x1, []byte("hi bob"), true)
	got := []string{}
	for i := 0; i < 3; i++ {
		fr := readUntilWSFrame(t, br, 5*time.Second)
		got = append(got, string(fr.payload))
	}
	msgs := waitWSMessages(t, store, 5, 5*time.Second)
	return got, msgs
}

func TestWSMatchReplaceThroughProxy(t *testing.T) {
	settings := defaultSettings()
	settings.MatchReplace = []MatchReplaceRule{
		{Enabled: true, Kind: "ws_to_server", Mode: "literal", Pattern: "secret", Replacement: "[redacted]"},
		{Enabled: true, Kind: "ws_to_server", Mode: "regex", Pattern: `^hi (.+)$`, Replacement: "hello $1"},
		{Enabled: true, Kind: "ws_to_client", Mode: "regex", Pattern: `^echo:(.*)$`, Replacement: "ECHO[$1]"},
	}
	got, msgs := wsMRRun(t, settings)
	wantGot := []string{"ECHO[[redacted]]", "ECHO[hello bob]", "server-done"}
	if strings.Join(got, "|") != strings.Join(wantGot, "|") {
		t.Fatalf("client received %v, want %v", got, wantGot)
	}
	// Captured history reflects the rewritten payloads and Edited flags.
	seen := map[string]string{}
	edited := map[string]bool{}
	for _, m := range msgs {
		key := m.Direction + "|" + m.PayloadText
		seen[key] = m.Opcode
		edited[key] = m.Edited
		if m.Length != len(m.PayloadText) {
			t.Fatalf("length mismatch for %q: %d vs %d", m.PayloadText, m.Length, len(m.PayloadText))
		}
	}
	for _, k := range []string{"to_server|secret", "to_server|hi bob", "to_client|echo:secret", "to_client|echo:hi bob"} {
		if _, ok := seen[k]; ok {
			t.Fatalf("unrewritten message captured: %q in %v", k, seen)
		}
	}
	for _, k := range []string{"to_server|[redacted]", "to_server|hello bob", "to_client|ECHO[[redacted]]", "to_client|ECHO[hello bob]"} {
		if _, ok := seen[k]; !ok {
			t.Fatalf("rewritten message missing from capture: %q in %v", k, seen)
		}
		if !edited[k] {
			t.Fatalf("rewritten message should be flagged Edited: %q", k)
		}
	}
	if _, ok := seen["to_client|server-done"]; !ok || edited["to_client|server-done"] {
		t.Fatalf("server-done should be captured unedited: seen=%v edited=%v", seen, edited)
	}
}

func TestWSMatchReplaceInScopeOnlySkipsOutOfScope(t *testing.T) {
	settings := defaultSettings()
	settings.MatchReplace = []MatchReplaceRule{
		{Enabled: true, Kind: "ws_to_server", Mode: "literal", Pattern: "secret", Replacement: "[redacted]"},
		{Enabled: true, Kind: "ws_to_client", Mode: "regex", Pattern: `^echo:(.*)$`, Replacement: "ECHO[$1]"},
	}
	settings.MatchReplaceInScopeOnly = true
	settings.ScopeInclude = []string{"https://only.example/*"}
	got, msgs := wsMRRun(t, settings)
	if got[0] != "echo:secret" || got[1] != "echo:hi bob" {
		t.Fatalf("out-of-scope WS rules should not apply, client received %v", got)
	}
	for _, m := range msgs {
		if m.Edited {
			t.Fatalf("out-of-scope WS message should not be Edited: %+v", m)
		}
		if strings.Contains(m.PayloadText, "redacted") || strings.Contains(m.PayloadText, "ECHO[") {
			t.Fatalf("out-of-scope WS message was rewritten: %+v", m)
		}
	}
}
