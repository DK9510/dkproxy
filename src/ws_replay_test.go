package main

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func wsURLFromHTTP(t *testing.T, raw, scheme, path string) string {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return scheme + "://" + u.Host + path
}

func TestWSReplayTextEchoAndMultipleResponses(t *testing.T) {
	origin := startTestWSServer(t, 1, false)
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	wsURL := wsURLFromHTTP(t, origin.URL, "ws", "/ws?src=replay")
	// collect echo + server-done (server closes after both)
	res, err := eng.SendWSMessage(WSReplayRequest{URL: wsURL, Opcode: "text", PayloadText: "hi", TimeoutMs: 2000, MaxMessages: 5})
	if err != nil {
		t.Fatal(err)
	}
	if res.URL != wsURL || res.Opcode != "text" || res.SentLength != 2 || res.TimedOut {
		t.Fatalf("result metadata wrong: %+v", res)
	}
	if len(res.Responses) != 2 {
		t.Fatalf("expected echo + server-done, got %+v", res.Responses)
	}
	if res.Responses[0].Opcode != "text" || res.Responses[0].PayloadText != "echo:hi" || res.Responses[0].Length != 7 || res.Responses[0].PayloadBase64 != "" {
		t.Fatalf("echo response wrong: %+v", res.Responses[0])
	}
	if res.Responses[1].PayloadText != "server-done" {
		t.Fatalf("second response wrong: %+v", res.Responses[1])
	}
	if res.DurationMs < 0 {
		t.Fatalf("duration suspicious: %d", res.DurationMs)
	}
}

func TestWSReplayTimeoutCollectsPartial(t *testing.T) {
	origin := startTestWSServer(t, 2, false) // waits for a second client frame after echoing the first
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	wsURL := wsURLFromHTTP(t, origin.URL, "ws", "/ws")
	res, err := eng.SendWSMessage(WSReplayRequest{URL: wsURL, Opcode: "text", PayloadText: "only-one", TimeoutMs: 300, MaxMessages: 5})
	if err != nil {
		t.Fatal(err)
	}
	if !res.TimedOut {
		t.Fatalf("expected TimedOut after %d ms, got %+v", 300, res)
	}
	if len(res.Responses) != 1 || res.Responses[0].PayloadText != "echo:only-one" {
		t.Fatalf("partial responses wrong: %+v", res.Responses)
	}
	if res.DurationMs < 250 || res.DurationMs > 3000 {
		t.Fatalf("timeout duration unexpected: %d ms", res.DurationMs)
	}
}

func TestWSReplayTLSAndVerifySetting(t *testing.T) {
	origin := startTestWSServer(t, 1, true)
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings()) // VerifyUpstream defaults to false
	wsURL := wsURLFromHTTP(t, origin.URL, "wss", "/ws")
	res, err := eng.SendWSMessage(WSReplayRequest{URL: wsURL, Opcode: "text", PayloadText: "secure", TimeoutMs: 1500, MaxMessages: 1})
	if err != nil {
		t.Fatalf("wss replay with default verify off failed: %v", err)
	}
	if len(res.Responses) != 1 || res.Responses[0].PayloadText != "echo:secure" {
		t.Fatalf("wss echo wrong: %+v", res.Responses)
	}
	// With VerifyUpstream enabled the self-signed test cert must be rejected.
	s := eng.Settings()
	s.VerifyUpstream = true
	eng.UpdateSettings(s)
	if _, err := eng.SendWSMessage(WSReplayRequest{URL: wsURL, Opcode: "text", PayloadText: "secure", TimeoutMs: 800, MaxMessages: 1}); err == nil || !strings.Contains(err.Error(), "TLS handshake") {
		t.Fatalf("expected TLS verification failure, got %v", err)
	}
}

func TestWSReplayBinary(t *testing.T) {
	origin := startTestWSServer(t, 1, false)
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	payload := []byte{0x00, 0x01, 'b', 'i', 'n', 0xff}
	wsURL := wsURLFromHTTP(t, origin.URL, "ws", "/ws")
	res, err := eng.SendWSMessage(WSReplayRequest{URL: wsURL, Opcode: "binary", PayloadBase64: base64.StdEncoding.EncodeToString(payload), TimeoutMs: 1500, MaxMessages: 1})
	if err != nil {
		t.Fatalf("binary replay failed: %v", err)
	}
	if res.Opcode != "binary" || res.SentLength != len(payload) {
		t.Fatalf("binary request metadata wrong: %+v", res)
	}
	if len(res.Responses) != 1 {
		t.Fatalf("binary response count: %+v", res.Responses)
	}
	r := res.Responses[0]
	want := append([]byte("echo:"), payload...)
	if r.Opcode != "binary" || r.PayloadBase64 != base64.StdEncoding.EncodeToString(want) || r.PayloadText != "" || r.Length != len(want) {
		t.Fatalf("binary echo wrong: %+v wantBase64=%s", r, base64.StdEncoding.EncodeToString(want))
	}
}

func TestWSReplayErrors(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	for _, raw := range []string{"", "http://example.test/ws", "ws://", "not a url"} {
		if _, err := eng.SendWSMessage(WSReplayRequest{URL: raw}); err == nil {
			t.Errorf("URL %q should be rejected", raw)
		}
	}
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		_, _ = w.Write([]byte("not a websocket"))
	}))
	defer plain.Close()
	wsURL := wsURLFromHTTP(t, plain.URL, "ws", "/ws")
	if _, err := eng.SendWSMessage(WSReplayRequest{URL: wsURL, Opcode: "text", PayloadText: "x"}); err == nil || !strings.Contains(err.Error(), "handshake rejected") {
		t.Fatalf("non-101 handshake should fail cleanly, got %v", err)
	}
	if _, err := eng.SendWSMessage(WSReplayRequest{URL: wsURL, Opcode: "binary", PayloadBase64: "!!!not-base64!!!"}); err == nil || !strings.Contains(err.Error(), "Base64") {
		t.Fatalf("invalid base64 should fail cleanly, got %v", err)
	}
}
