package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

func agentTestApp(t *testing.T) *App {
	t.Helper()
	// R79 P77 — agents now live in the global registry (<config dir>/dkproxy/agents.db); give each
	// test its own config dir so one test's agents do not leak into the next.
	isolateAgentsRegistry(t)
	eng, store, ca := testEngine(t, defaultSettings())
	return &App{store: store, engine: eng, ca: ca}
}

func agentFreePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func agentPost(t *testing.T, addr, token string, body any) (int, map[string]any, string) {
	t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/mcp", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("agent POST failed: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out, string(raw)
}

func agentCallResult(t *testing.T, out map[string]any) (string, bool) {
	t.Helper()
	res, ok := out["result"].(map[string]any)
	if !ok {
		t.Fatalf("missing result: %v", out)
	}
	content, _ := res["content"].([]any)
	if len(content) == 0 {
		t.Fatalf("missing content: %v", out)
	}
	text, _ := content[0].(map[string]any)["text"].(string)
	isErr, _ := res["isError"].(bool)
	return text, isErr
}

func TestAgentsLifecycleAndStore(t *testing.T) {
	a := agentTestApp(t)
	st := a.GetAgentsState()
	if st.Error != "" || len(st.Agents) != 0 || len(st.Tools) != len(agentToolDefsAll()) || st.Running || st.Port != agentDefaultPort {
		t.Fatalf("initial agents state wrong: %+v", st)
	}
	if st.AllPaused {
		t.Fatalf("allPaused should default false")
	}
	// Create returns the plain token once.
	st = a.CreateAgent("Claude Code")
	if st.Error != "" || len(st.Agents) != 1 || len(st.NewToken) != 48 || st.NewAgentName != "Claude Code" {
		t.Fatalf("create agent wrong: %+v", st)
	}
	token := st.NewToken
	ag := st.Agents[0]
	if ag.Name != "Claude Code" || ag.TokenHint != token[len(token)-4:] || ag.Paused || ag.Calls != 0 {
		t.Fatalf("agent row wrong: %+v", ag)
	}
	// Token is not returned again by GetAgentsState.
	if st2 := a.GetAgentsState(); st2.NewToken != "" || len(st2.Agents) != 1 || strings.Contains(fmt.Sprintf("%+v", st2), token) {
		t.Fatalf("token leaked into state: %+v", st2)
	}
	// Blank name falls back to "Agent"; second agent gets a different id/token.
	st = a.CreateAgent("   ")
	if len(st.Agents) != 2 || st.Agents[1].Name != "Agent" || st.NewToken == "" || st.NewToken == token {
		t.Fatalf("second agent wrong: %+v", st)
	}
	// Pause + all paused flags persist in store.
	st = a.SetAgentPaused(ag.ID, true)
	if !st.Agents[0].Paused || st.Agents[1].Paused {
		t.Fatalf("pause agent wrong: %+v", st.Agents)
	}
	st = a.SetAllAgentsPaused(true)
	if !st.AllPaused {
		t.Fatalf("all paused not set")
	}
	a.SetAllAgentsPaused(false)
	a.SetAgentPaused(ag.ID, false)
	// Rotate invalidates the old token, returns a new one.
	st = a.RotateAgentToken(ag.ID)
	if st.Error != "" || st.NewToken == "" || st.NewToken == token || st.NewAgentName != "Claude Code" {
		t.Fatalf("rotate wrong: %+v", st)
	}
	if _, found, _ := a.store.FindAgentByTokenHash(agentHashToken(token)); found {
		t.Fatalf("old token should no longer resolve")
	}
	newToken := st.NewToken
	if got, found, _ := a.store.FindAgentByTokenHash(agentHashToken(newToken)); !found || got.ID != ag.ID {
		t.Fatalf("new token should resolve to same agent: %+v %v", got, found)
	}
	// Delete removes agent and its calls.
	_ = a.store.InsertAgentCall(&AgentCallInfo{AgentID: ag.ID, Tool: "t", OK: true, At: nowMs()})
	st = a.DeleteAgent(ag.ID)
	if len(st.Agents) != 1 || st.TotalCalls != 0 {
		t.Fatalf("delete agent wrong: %+v", st)
	}
	// Unknown ids are harmless.
	if st = a.DeleteAgent(9999); st.Error != "" {
		t.Fatalf("deleting unknown agent should not error: %q", st.Error)
	}
}

func TestAgentServerMCP(t *testing.T) {
	a := agentTestApp(t)
	store := a.store
	// Seed one flow so list/get tools have data.
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "agent.test", Port: 80, Method: "GET", Path: "/hello", Status: 200, URL: "http://agent.test/hello", Mime: "text/html"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "agent.test"}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/html"}}, []byte("<h1>hello agent</h1>"))
	f.HasResponse = true
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	st := a.CreateAgent("Claude Code")
	token := st.NewToken
	agentID := st.Agents[0].ID
	port := agentFreePort(t)
	st = a.StartAgentServer(port, "")
	if st.Error != "" || !st.Running || st.Addr != fmt.Sprintf("127.0.0.1:%d", port) {
		t.Fatalf("start agent server wrong: %+v", st)
	}
	addr := st.Addr
	defer a.StopAgentServer()

	// initialize
	code, out, raw := agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": map[string]any{"protocolVersion": "2025-03-26", "clientInfo": map[string]any{"name": "test"}}})
	if code != 200 || !strings.Contains(raw, `"protocolVersion":"2025-03-26"`) || !strings.Contains(raw, `"name":"dkproxy"`) {
		t.Fatalf("initialize wrong: %d %s", code, raw)
	}
	// notification â†’ 202 no body
	code, _, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"})
	if code != 202 {
		t.Fatalf("notification status = %d", code)
	}
	// tools/list
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
	res := out["result"].(map[string]any)
	tools := res["tools"].([]any)
	if len(tools) != len(agentToolDefsAll()) {
		t.Fatalf("expected %d tools, got %d", len(agentToolDefsAll()), len(tools))
	}
	// dkproxy_status
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": map[string]any{"name": "dkproxy_status", "arguments": map[string]any{}}})
	text, isErr := agentCallResult(t, out)
	if isErr || !strings.Contains(text, `"flows": 1`) || !strings.Contains(text, "dkproxy_status") && !strings.Contains(text, `"project"`) {
		t.Fatalf("status tool wrong: %q (isErr=%v)", text, isErr)
	}
	// dkproxy_list_flows with limit
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": map[string]any{"name": "dkproxy_list_flows", "arguments": map[string]any{"limit": 5}}})
	text, isErr = agentCallResult(t, out)
	if isErr || !strings.Contains(text, "http://agent.test/hello") || !strings.Contains(text, `"id": 1`) {
		t.Fatalf("list_flows tool wrong: %q", text)
	}
	// dkproxy_get_flow
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": map[string]any{"name": "dkproxy_get_flow", "arguments": map[string]any{"id": f.ID}}})
	text, isErr = agentCallResult(t, out)
	if isErr || !strings.Contains(text, "hello agent") || !strings.Contains(text, "Host: agent.test") {
		t.Fatalf("get_flow tool wrong: %q", text)
	}
	// dkproxy_list_issues (empty)
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": map[string]any{"name": "dkproxy_list_issues", "arguments": map[string]any{}}})
	text, isErr = agentCallResult(t, out)
	if isErr || !strings.Contains(text, `"total": 0`) {
		t.Fatalf("list_issues tool wrong: %q", text)
	}
	// dkproxy_run_passive_scan â†’ finds issues on the flow (missing security headers etc.)
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": map[string]any{"name": "dkproxy_run_passive_scan", "arguments": map[string]any{}}})
	text, isErr = agentCallResult(t, out)
	if isErr || !strings.Contains(text, `"newIssues"`) || !strings.Contains(text, `"flowsScanned": 1`) {
		t.Fatalf("run_passive_scan tool wrong: %q", text)
	}
	// unknown tool â†’ isError, record grows
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": map[string]any{"name": "nope", "arguments": map[string]any{}}})
	text, isErr = agentCallResult(t, out)
	if !isErr || !strings.Contains(text, "unknown tool") {
		t.Fatalf("unknown tool should be an isError result: %q / %v", text, isErr)
	}
	// unknown method â†’ JSON-RPC error
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 9, "method": "bogus"})
	if e, ok := out["error"].(map[string]any); !ok || e["code"].(float64) != -32601 {
		t.Fatalf("unknown method should error -32601: %v", out)
	}
	// unauthorized: no token / wrong token â†’ 401
	code, _, _ = agentPost(t, addr, "", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
	if code != 401 {
		t.Fatalf("missing token status = %d", code)
	}
	code, _, _ = agentPost(t, addr, "not-a-real-token", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
	if code != 401 {
		t.Fatalf("bad token status = %d", code)
	}
	// pause â†’ tools/call returns isError without running the tool.
	a.SetAgentPaused(agentID, true)
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": map[string]any{"name": "dkproxy_status", "arguments": map[string]any{}}})
	text, isErr = agentCallResult(t, out)
	if !isErr || !strings.Contains(text, "paused") {
		t.Fatalf("paused agent should get isError: %q / %v", text, isErr)
	}
	// all-paused
	a.SetAgentPaused(agentID, false)
	a.SetAllAgentsPaused(true)
	_, out, _ = agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": map[string]any{"name": "dkproxy_status", "arguments": map[string]any{}}})
	text, _ = agentCallResult(t, out)
	if !strings.Contains(text, "paused") {
		t.Fatalf("all-paused should block: %q", text)
	}
	a.SetAllAgentsPaused(false)

	// State records calls (7 successful/failed tool calls + 2 paused + 1 when paused = as above).
	st = a.GetAgentsState()
	if st.TotalCalls != 8 || len(st.Calls) == 0 || st.Calls[0].AgentName != "Claude Code" {
		t.Fatalf("calls not recorded properly: total=%d first=%+v", st.TotalCalls, st.Calls)
	}
	if st.Agents[0].Calls != 8 || st.Agents[0].LastCallAt == 0 {
		t.Fatalf("agent call counters wrong: %+v", st.Agents[0])
	}
	// Clear calls for one agent.
	st = a.ClearAgentCalls(agentID)
	if st.TotalCalls != 0 {
		t.Fatalf("clear calls wrong: %d", st.TotalCalls)
	}
	// Port conflict: start while already running just returns running state; a second App on same port errors.
	if st2 := a.StartAgentServer(port, ""); st2.Error != "" || !st2.Running {
		t.Fatalf("start while running should be idempotent: %+v", st2)
	}
	a.StopAgentServer()
	st = a.GetAgentsState()
	if st.Running {
		t.Fatalf("server should be stopped")
	}
	// stopped server is unreachable
	client := &http.Client{Timeout: 800 * time.Millisecond}
	if _, err := client.Post("http://"+addr+"/mcp", "application/json", strings.NewReader("{}")); err == nil {
		t.Fatalf("server still reachable after stop")
	}
	// invalid port error
	if st = a.StartAgentServer(70000, ""); st.Error == "" || !strings.Contains(st.Error, "invalid port") {
		t.Fatalf("invalid port error wrong: %q", st.Error)
	}
}

func TestExtensionsLibrary(t *testing.T) {
	a := agentTestApp(t)
	st := a.GetExtensionsState()
	if st.Error != "" || len(st.Items) != 0 || len(st.Hooks) != 10 {
		t.Fatalf("extensions initial state wrong: %+v", st)
	}
	if st.Hooks[0].Status != "available" {
		t.Fatalf("first hook should be available")
	}
	// Validation: empty name
	if s := a.SaveExtension(ExtensionItem{Name: "  ", Body: "x"}); s.Error == "" || !strings.Contains(s.Error, "Name is required") {
		t.Fatalf("empty name should error: %+v", s)
	}
	// Create script
	st = a.SaveExtension(ExtensionItem{Name: "Auth header note", Kind: "script", Language: "javascript", Description: "Adds auth header", Body: "headers['X-Token'] = 'abc'"})
	if st.Error != "" || len(st.Items) != 1 {
		t.Fatalf("create extension wrong: %+v", st)
	}
	item := st.Items[0]
	if item.ID == 0 || item.Name != "Auth header note" || !item.Enabled || item.Kind != "script" || item.CreatedAt == 0 {
		t.Fatalf("created item wrong: %+v", item)
	}
	// Create a custom check; unknown kind normalised
	st = a.SaveExtension(ExtensionItem{Name: "Missing flag check", Kind: "weird", Description: "note", Body: "if (!res.headers['X-Flag']) { report('Missing flag', 'low', 'no X-Flag'); }"})
	if st.Error != "" || len(st.Items) != 2 {
		t.Fatalf("create second extension wrong: %+v", st)
	}
	var check ExtensionItem
	for _, it := range st.Items {
		if it.Name == "Missing flag check" {
			check = it
		}
	}
	if check.Kind != "script" || check.Language != "javascript" {
		t.Fatalf("kind/language normalisation wrong: %+v", check)
	}
	// Update
	check.Kind = "check"
	check.Description = "Reports when X-Flag missing"
	check.Body = "// updated check body"
	st = a.SaveExtension(check)
	if st.Error != "" {
		t.Fatalf("update extension error: %q", st.Error)
	}
	found := false
	for _, it := range st.Items {
		if it.ID == check.ID && it.Kind == "check" && it.Body == "// updated check body" && it.Description == "Reports when X-Flag missing" {
			found = true
		}
	}
	if !found {
		t.Fatalf("updated extension not persisted: %+v", st.Items)
	}
	// Disable / enable
	st = a.SetExtensionEnabled(check.ID, false)
	if st.Error != "" {
		t.Fatalf("disable error: %q", st.Error)
	}
	for _, it := range st.Items {
		if it.ID == check.ID && it.Enabled {
			t.Fatalf("extension should be disabled")
		}
	}
	st = a.SetExtensionEnabled(check.ID, true)
	// Delete
	st = a.DeleteExtension(check.ID)
	if st.Error != "" || len(st.Items) != 1 || st.Items[0].Name != "Auth header note" {
		t.Fatalf("delete extension wrong: %+v", st)
	}
	if st = a.DeleteExtension(0); st.Error == "" {
		t.Fatalf("delete with id 0 should error")
	}
	// Persistence across a second App using the same store (project reload).
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	if s2 := a2.GetExtensionsState(); len(s2.Items) != 1 || s2.Items[0].Name != "Auth header note" {
		t.Fatalf("extensions not persisted: %+v", s2)
	}
	// No project
	empty := &App{}
	if s := empty.GetExtensionsState(); s.Error != "no project is open" {
		t.Fatalf("no-project error wrong: %q", s.Error)
	}
	if s := empty.GetAgentsState(); s.Error != "no project is open" {
		t.Fatalf("no-project agents error wrong: %q", s.Error)
	}
}
