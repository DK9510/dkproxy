package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAgentToolsSearchIssuePolicyDecodeSend(t *testing.T) {
	a := agentTestApp(t)
	store := a.store
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "agent.test", Port: 80, Method: "POST", Path: "/search/needle?q=one", Status: 200, URL: "http://agent.test/search/needle?q=one", Mime: "text/html"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "agent.test"}, {Name: "Content-Type", Value: "text/plain"}}, []byte("agent-needle request body"))
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/html"}}, []byte("<html>agent-needle response</html>"))
	f.HasResponse = true
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	st := a.CreateAgent("tools")
	token := st.NewToken
	port := agentFreePort(t)
	st = a.StartAgentServer(port, "")
	if st.Error != "" || !st.Running {
		t.Fatalf("agent server not running: %+v", st)
	}
	addr := st.Addr
	defer a.StopAgentServer()

	call := func(name string, args map[string]any) (string, bool) {
		_, out, raw := agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
		text, isErr := agentCallResult(t, out)
		if text == "" && raw == "" {
			t.Fatalf("%s: empty result", name)
		}
		return text, isErr
	}

	// tools/list advertises the 5 new tools too.
	_, out, _ := agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
	tools := out["result"].(map[string]any)["tools"].([]any)
	if len(tools) != len(agentToolDefsAll()) {
		t.Fatalf("expected %d tools, got %d", len(agentToolDefsAll()), len(tools))
	}
	names := map[string]bool{}
	for _, raw := range tools {
		names[raw.(map[string]any)["name"].(string)] = true
	}
	for _, want := range []string{"dkproxy_search_flows", "dkproxy_get_issue", "dkproxy_get_scan_policy", "dkproxy_decode", "dkproxy_send_repeater"} {
		if !names[want] {
			t.Fatalf("tools/list missing %s (got %v)", want, names)
		}
	}

	// dkproxy_search_flows — body match, case sensitivity, regex, invalid regex.
	text, isErr := call("dkproxy_search_flows", map[string]any{"text": "agent-needle"})
	if isErr || !strings.Contains(text, `"count": 1`) || !strings.Contains(text, `/search/needle`) || !strings.Contains(text, `"flowId": 1`) {
		t.Fatalf("search_flows text search wrong: %q", text)
	}
	text, isErr = call("dkproxy_search_flows", map[string]any{"text": "AGENT-NEEDLE", "matchCase": true})
	if isErr || !strings.Contains(text, `"count": 0`) {
		t.Fatalf("search_flows case-sensitive should find nothing: %q", text)
	}
	text, isErr = call("dkproxy_search_flows", map[string]any{"text": "agent-(needle|haystack)", "regex": true, "limit": 5})
	if isErr || !strings.Contains(text, `"count": 1`) {
		t.Fatalf("search_flows regex wrong: %q", text)
	}
	if _, isErr = call("dkproxy_search_flows", map[string]any{"text": "(", "regex": true}); !isErr {
		t.Fatalf("search_flows invalid regex should be an isError result")
	}
	if _, isErr = call("dkproxy_search_flows", map[string]any{}); !isErr {
		t.Fatalf("search_flows without text should be an isError result")
	}

	// Run the passive scan, list issues and fetch one issue in full.
	if text, isErr = call("dkproxy_run_passive_scan", map[string]any{}); isErr || !strings.Contains(text, `"newIssues"`) {
		t.Fatalf("run_passive_scan wrong: %q", text)
	}
	text, isErr = call("dkproxy_list_issues", map[string]any{})
	if isErr {
		t.Fatalf("list_issues wrong: %q", text)
	}
	var list struct {
		Total  int     `json:"total"`
		Issues []Issue `json:"issues"`
	}
	if err := json.Unmarshal([]byte(text), &list); err != nil || list.Total == 0 || len(list.Issues) == 0 {
		t.Fatalf("list_issues JSON wrong: %v / %q", err, text)
	}
	iss := list.Issues[0]
	text, isErr = call("dkproxy_get_issue", map[string]any{"id": iss.ID})
	if isErr || !strings.Contains(text, `"remediation"`) || !strings.Contains(text, `"evidence"`) || !strings.Contains(text, `"checkId"`) || !strings.Contains(text, `"status"`) {
		t.Fatalf("get_issue wrong: %q", text)
	}
	if text, isErr = call("dkproxy_get_issue", map[string]any{"id": 999999}); !isErr || !strings.Contains(text, "not found") {
		t.Fatalf("get_issue missing id should error: %q / %v", text, isErr)
	}
	if _, isErr = call("dkproxy_get_issue", map[string]any{}); !isErr {
		t.Fatalf("get_issue without id should error")
	}

	// Scan policy + check catalogue.
	text, isErr = call("dkproxy_get_scan_policy", map[string]any{})
	if isErr || !strings.Contains(text, `"passiveTotal"`) || !strings.Contains(text, `"thresholds"`) || !strings.Contains(text, `"sec-hsts"`) || !strings.Contains(text, `"policy"`) {
		t.Fatalf("get_scan_policy wrong: %q", text)
	}

	// Decode — smart Base64, explicit URL decode, smart reject, explicit bad input.
	text, isErr = call("dkproxy_decode", map[string]any{"input": "aGVsbG8gYWdlbnQ="})
	if isErr || !strings.Contains(text, `"hello agent"`) || !strings.Contains(text, `"base64_decode"`) || !strings.Contains(text, `"mode": "smart"`) {
		t.Fatalf("decode smart base64 wrong: %q", text)
	}
	text, isErr = call("dkproxy_decode", map[string]any{"input": "a%20b", "op": "url_decode"})
	if isErr || !strings.Contains(text, `"a b"`) || !strings.Contains(text, `"mode": "url_decode"`) {
		t.Fatalf("decode explicit url_decode wrong: %q", text)
	}
	if _, isErr = call("dkproxy_decode", map[string]any{"input": "just plain words"}); !isErr {
		t.Fatalf("smart decode of plain words should be an isError result")
	}
	if _, isErr = call("dkproxy_decode", map[string]any{"input": "zz", "op": "hex_decode"}); !isErr {
		t.Fatalf("bad hex decode should be an isError result")
	}

	// Send one request through the Repeater engine.
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		_ = json.NewEncoder(w).Encode(map[string]any{"got": string(body), "hdr": r.Header.Get("X-Agent"), "path": r.URL.RequestURI(), "method": r.Method})
	}))
	defer origin.Close()
	text, isErr = call("dkproxy_send_repeater", map[string]any{"url": origin.URL + "/agent-send?x=1", "method": "POST", "headers": map[string]any{"X-Agent": "r15"}, "body": "agent-body"})
	if isErr || !strings.Contains(text, `"status": 200`) || !strings.Contains(text, "agent-body") || !strings.Contains(text, "r15") || !strings.Contains(text, `/agent-send?x=1`) || !strings.Contains(text, `"flowId"`) {
		t.Fatalf("send_repeater wrong: %q", text)
	}
	flows, total, err := store.ListFlows(20, 0, "")
	if err != nil || total != 2 {
		t.Fatalf("send_repeater should record one flow: total=%d err=%v", total, err)
	}
	foundRepeater := false
	for _, fl := range flows {
		if fl.Source == "repeater" && fl.Status == 200 {
			foundRepeater = true
		}
	}
	if !foundRepeater {
		t.Fatalf("no recorded repeater flow with status 200: %+v", flows)
	}
	if _, isErr = call("dkproxy_send_repeater", map[string]any{"url": "not-a-url"}); !isErr {
		t.Fatalf("send_repeater with a non-URL should be an isError result")
	}
	if _, isErr = call("dkproxy_send_repeater", map[string]any{}); !isErr {
		t.Fatalf("send_repeater without url should be an isError result")
	}
}
