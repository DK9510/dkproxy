package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestAgentToolPermissions(t *testing.T) {
	a := agentTestApp(t)
	st := a.CreateAgent("restricted")
	token := st.NewToken
	id := st.Agents[0].ID
	port := agentFreePort(t)
	st = a.StartAgentServer(port, "")
	if st.Error != "" || !st.Running {
		t.Fatalf("agent server not running: %+v", st)
	}
	addr := st.Addr
	defer a.StopAgentServer()

	call := func(name string, args map[string]any) (string, bool) {
		_, out, _ := agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
		return agentCallResult(t, out)
	}
	listNames := func() []string {
		_, out, raw := agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
		res, ok := out["result"].(map[string]any)
		if !ok {
			t.Fatalf("tools/list failed: %s", raw)
		}
		names := []string{}
		for _, rawTool := range res["tools"].([]any) {
			names = append(names, rawTool.(map[string]any)["name"].(string))
		}
		return names
	}

	// Default: unrestricted → all 10 tools.
	if names := listNames(); len(names) != len(agentToolDefsAll()) {
		t.Fatalf("unrestricted agent should list %d tools, got %v", len(agentToolDefsAll()), names)
	}
	if st0 := a.GetAgentsState(); len(st0.Agents) != 1 || len(st0.Agents[0].Tools) != 0 {
		t.Fatalf("new agent should have no tool restrictions: %+v", st0.Agents)
	}

	// Restrict to two valid tools (unknown names dropped, duplicates removed, catalogue order).
	ns := a.SetAgentTools(id, []string{"dkproxy_decode", "dkproxy_status", "not_a_tool", "dkproxy_decode"})
	if ns.Error != "" {
		t.Fatalf("SetAgentTools error: %s", ns.Error)
	}
	if len(ns.Agents) != 1 || len(ns.Agents[0].Tools) != 2 || ns.Agents[0].Tools[0] != "dkproxy_status" || ns.Agents[0].Tools[1] != "dkproxy_decode" {
		t.Fatalf("restricted tool list wrong: %+v", ns.Agents)
	}
	names := listNames()
	if len(names) != 2 || names[0] != "dkproxy_status" || names[1] != "dkproxy_decode" {
		t.Fatalf("tools/list should honour the allow-list, got %v", names)
	}
	// Allowed tool works; disallowed tool is an isError result and a failed call record.
	if text, isErr := call("dkproxy_decode", map[string]any{"input": "aGVsbG8="}); isErr || !strings.Contains(text, "hello") {
		t.Fatalf("allowed tool should work: %q / %v", text, isErr)
	}
	if text, isErr := call("dkproxy_search_flows", map[string]any{"text": "x"}); !isErr || !strings.Contains(text, "not permitted") || !strings.Contains(text, "Tool permissions") {
		t.Fatalf("disallowed tool should be refused: %q / %v", text, isErr)
	}
	agState := a.GetAgentsState()
	denied := false
	for _, c := range agState.Calls {
		if c.Tool == "dkproxy_search_flows" && !c.OK && strings.Contains(c.Error, "not permitted") {
			denied = true
		}
	}
	if !denied {
		t.Fatalf("disallowed call should be recorded as failed: %+v", agState.Calls)
	}

	// Invalid-only selection is refused and leaves the existing permissions untouched.
	bad := a.SetAgentTools(id, []string{"nope"})
	if bad.Error == "" || !strings.Contains(bad.Error, "no valid tools") {
		t.Fatalf("invalid-only tools should error: %+v", bad)
	}
	if names := listNames(); len(names) != 2 {
		t.Fatalf("refused update must not change permissions: %v", names)
	}
	unknown := a.SetAgentTools(99999, []string{"dkproxy_status"})
	if !strings.Contains(unknown.Error, "not found") {
		t.Fatalf("unknown agent should error: %+v", unknown)
	}

	// Persisted in the agents table and returned by GetAgentsState.
	if got := a.GetAgentsState(); len(got.Agents) != 1 || len(got.Agents[0].Tools) != 2 {
		t.Fatalf("permissions not visible in state: %+v", got.Agents)
	}

	// Allow all again (empty list) → all 10 tools and the previously denied tool works.
	all := a.SetAgentTools(id, []string{})
	if all.Error != "" || len(all.Agents) != 1 || len(all.Agents[0].Tools) != 0 {
		t.Fatalf("allow-all failed: %+v", all)
	}
	names = listNames()
	if len(names) != len(agentToolDefsAll()) {
		t.Fatalf("allow-all should list %d tools, got %v", len(agentToolDefsAll()), names)
	}
	if text, isErr := call("dkproxy_search_flows", map[string]any{"text": "x"}); isErr || !strings.Contains(text, `"count": 0`) {
		t.Fatalf("search should work after allow-all: %q / %v", text, isErr)
	}

	// A restricted agent is also remembered by the token lookup used on every request.
	restricted := a.SetAgentTools(id, []string{"dkproxy_status"})
	if restricted.Error != "" {
		t.Fatal(restricted.Error)
	}
	_, out, _ := agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
	raw, _ := json.Marshal(out)
	if !strings.Contains(string(raw), "dkproxy_status") || strings.Contains(string(raw), "dkproxy_decode") {
		t.Fatalf("token lookup should carry the allow-list: %s", raw)
	}
}
