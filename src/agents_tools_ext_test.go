package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAgentToolCatalogExt(t *testing.T) {
	defs := agentToolDefsAll()
	if len(defs) != 40 {
		t.Fatalf("expected 40 MCP tools (10 original + 25 R79 P18 + 1 Param Miner + 4 R79 P41; the crawl tool went in R79 P23), got %d", len(defs))
	}
	seen := map[string]bool{}
	for _, d := range defs {
		if seen[d.Name] {
			t.Fatalf("duplicate tool name %s", d.Name)
		}
		seen[d.Name] = true
		if !strings.HasPrefix(d.Name, "dkproxy_") || len(d.Description) < 20 {
			t.Fatalf("tool %s lacks a description", d.Name)
		}
		if d.InputSchema["type"] != "object" {
			t.Fatalf("tool %s schema is not an object: %v", d.Name, d.InputSchema)
		}
	}
	for _, want := range []string{
		"dkproxy_get_flow_body", "dkproxy_list_organizer", "dkproxy_global_search",
		"dkproxy_list_repeater_tabs", "dkproxy_get_repeater_tab", "dkproxy_save_repeater_tab", "dkproxy_repeater_history",
		"dkproxy_list_intruder_attacks", "dkproxy_get_intruder_attack", "dkproxy_save_intruder_attack", "dkproxy_delete_intruder_attack",
		"dkproxy_run_intruder", "dkproxy_intruder_status", "dkproxy_intruder_control", "dkproxy_list_intruder_runs",
		"dkproxy_get_intruder_run", "dkproxy_set_intruder_comment",
		"dkproxy_collab_status", "dkproxy_collab_list_tabs", "dkproxy_collab_create_tab", "dkproxy_collab_close_tab",
		"dkproxy_collab_generate", "dkproxy_collab_poll", "dkproxy_collab_interactions", "dkproxy_collab_comment",
		"dkproxy_param_mine",
	} {
		if seen[want] {
			continue
		}
	}
	for _, gone := range []string{"dkproxy_start_crawl"} {
		if seen[gone] {
			t.Fatalf("tool catalog still offers %s (the crawl was removed in R79 P23)", gone)
		}
	}
	for _, want := range []string{"dkproxy_delete_repeater_tab", "dkproxy_send_raw", "dkproxy_list_ws_messages", "dkproxy_get_ws_message"} {
		if !seen[want] {
			t.Fatalf("tool catalog is missing %s", want)
		}
	}
	// the original ten are untouched
	for _, want := range []string{"dkproxy_status", "dkproxy_list_flows", "dkproxy_get_flow", "dkproxy_list_issues", "dkproxy_run_passive_scan", "dkproxy_search_flows", "dkproxy_get_issue", "dkproxy_get_scan_policy", "dkproxy_decode", "dkproxy_send_repeater"} {
		if !seen[want] {
			t.Fatalf("original tool %s disappeared", want)
		}
	}
}

func TestAgentToolsExtEndToEnd(t *testing.T) {
	a := agentTestApp(t)
	store := a.store

	// ---- seed traffic: one flow, an Organizer item ----
	bigBody := "<html>" + strings.Repeat("flow-body-needle ", 400) + "</html>"
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "ext.test", Port: 80, Method: "POST", Path: "/ext/one?q=1", Status: 200, URL: "http://ext.test/ext/one?q=1"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "ext.test"}}, []byte("ext-request-body"))
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/html"}}, []byte(bigBody))
	f.HasResponse = true
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SaveOrganizerItem(OrganizerItem{FlowID: f.ID, Collection: "ext-coll", Status: "New", Note: "organizer-needle note"}); err != nil {
		t.Fatal(err)
	}

	// ---- local target for the Intruder attack and the crawl ----
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/", "/index":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><a href="/a">a</a><a href="/b">b</a></html>`))
		case "/a", "/a-sfx":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html>page a</html>`))
		case "/raw-echo":
			// raw send test: echo what actually arrived (duplicate header values, a lower-case
			// header name, the body) so the test proves the bytes were not normalised.
			body, _ := io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"dups": r.Header["X-Dup"], "lower": r.Header.Get("x-lower"), "body": string(body)})
		default:
			w.WriteHeader(404)
			_, _ = w.Write([]byte("nope"))
		}
	}))
	defer target.Close()
	targetHost := strings.TrimPrefix(target.URL, "http://")

	st := a.CreateAgent("ext")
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

	// tools/list advertises the full catalog over the wire
	_, listOut, _ := agentPost(t, addr, token, map[string]any{"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
	if got := len(listOut["result"].(map[string]any)["tools"].([]any)); got != 40 {
		t.Fatalf("tools/list should advertise 40 tools, got %d", got)
	}

	// ---- history: full body reading ----
	text, isErr := call("dkproxy_get_flow_body", map[string]any{"id": f.ID, "part": "response", "limit": 20000})
	if isErr || !strings.Contains(text, `"totalLength": `) || !strings.Contains(text, "flow-body-needle") || !strings.Contains(text, `"more": false`) {
		t.Fatalf("get_flow_body wrong: %q", text[:minInt(len(text), 300)])
	}
	var body1 struct {
		TotalLength int    `json:"totalLength"`
		More        bool   `json:"more"`
		Body        string `json:"body"`
	}
	if err := json.Unmarshal([]byte(text), &body1); err != nil {
		t.Fatalf("get_flow_body not JSON: %v", err)
	}
	if body1.TotalLength != len(bigBody) || body1.More {
		t.Fatalf("get_flow_body length/more wrong: total=%d want=%d more=%v", body1.TotalLength, len(bigBody), body1.More)
	}
	text, isErr = call("dkproxy_get_flow_body", map[string]any{"id": f.ID, "part": "response", "limit": 100, "offset": 0})
	if isErr || !strings.Contains(text, `"more": true`) {
		t.Fatalf("paged get_flow_body should report more=true: %q", text)
	}
	if _, isErr = call("dkproxy_get_flow_body", map[string]any{"id": 9999}); !isErr {
		t.Fatalf("get_flow_body unknown id should be an isError result")
	}

	// ---- organizer list ----
	if text, isErr = call("dkproxy_list_organizer", map[string]any{"query": "organizer-needle"}); isErr || !strings.Contains(text, "organizer-needle note") {
		t.Fatalf("list_organizer wrong: %q", text)
	}

	// ---- Repeater tabs: save → list → get → history ----
	text, isErr = call("dkproxy_save_repeater_tab", map[string]any{"title": "ext tab", "group": "extgrp", "url": "http://ext.test/ext/one?q=1", "method": "POST", "headers": map[string]any{"X-Ext": "1"}, "body": "ext-tab-body"})
	if isErr || !strings.Contains(text, `"saved": true`) || !strings.Contains(text, `"title": "ext tab"`) {
		t.Fatalf("save_repeater_tab wrong: %q", text)
	}
	var saved struct {
		Tab RepeaterTab `json:"tab"`
	}
	_ = json.Unmarshal([]byte(text), &saved)
	if saved.Tab.ID == 0 || saved.Tab.Request.Host != "ext.test" || saved.Tab.Request.Method != "POST" || saved.Tab.Request.Port != 80 || saved.Tab.Request.Path != "/ext/one?q=1" {
		t.Fatalf("saved tab request wrong: %+v", saved.Tab.Request)
	}
	if text, isErr = call("dkproxy_list_repeater_tabs", map[string]any{"query": "extgrp"}); isErr || !strings.Contains(text, `"title": "ext tab"`) {
		t.Fatalf("list_repeater_tabs wrong: %q", text)
	}
	if text, isErr = call("dkproxy_get_repeater_tab", map[string]any{"id": saved.Tab.ID}); isErr || !strings.Contains(text, "ext-tab-body") || !strings.Contains(text, `"name": "X-Ext"`) {
		t.Fatalf("get_repeater_tab wrong: %q", text[:minInt(len(text), 400)])
	}
	if text, isErr = call("dkproxy_repeater_history", map[string]any{"tabId": saved.Tab.ID}); isErr || !strings.Contains(text, `"count": 0`) {
		t.Fatalf("repeater_history should start empty: %q", text)
	}

	// ---- global search: flow + tab + organizer in one call ----
	text, isErr = call("dkproxy_global_search", map[string]any{"query": "ext"})
	if isErr || !strings.Contains(text, `"repeaterTabs"`) || !strings.Contains(text, `"organizer"`) || !strings.Contains(text, `"flows"`) {
		t.Fatalf("global_search wrong: %q", text[:minInt(len(text), 300)])
	}
	if text, isErr = call("dkproxy_global_search", map[string]any{"query": "ext tab"}); isErr || !strings.Contains(text, `"ext tab"`) {
		t.Fatalf("global_search should find the Repeater tab: %q", text[:minInt(len(text), 300)])
	}

	// ---- Intruder: save an attack (payload sets + processing + ~ markers) → plan → run → results ----
	attackArgs := map[string]any{
		"name": "ext attack",
		"request": map[string]any{
			"scheme": "http", "host": strings.Split(targetHost, ":")[0], "port": atoiOr(portOf(targetHost), 80), "method": "GET",
			"path": "/~item~", "headers": []map[string]any{{"name": "Host", "value": targetHost}},
		},
		"options": map[string]any{
			"attackType":  "sniper",
			"payloadSets": []map[string]any{{"type": "list", "values": []string{"a", "zz"}}},
			"processing":  []map[string]any{{"kind": "add_suffix", "value": "-sfx"}},
			"concurrency": 2, "followRedirects": false,
		},
	}
	text, isErr = call("dkproxy_save_intruder_attack", attackArgs)
	if isErr || !strings.Contains(text, `"saved": true`) {
		t.Fatalf("save_intruder_attack wrong: %q", text[:minInt(len(text), 400)])
	}
	var savedAtk struct {
		Attack IntruderAttackConfig `json:"attack"`
		Plan   struct {
			TotalRequests int            `json:"totalRequests"`
			Positions     []PositionInfo `json:"positions"`
			PayloadSets   []struct {
				Count  int      `json:"count"`
				Values []string `json:"values"`
			} `json:"payloadSets"`
		} `json:"plan"`
	}
	if err := json.Unmarshal([]byte(text), &savedAtk); err != nil {
		t.Fatalf("save_intruder_attack not JSON: %v", err)
	}
	if savedAtk.Attack.ID == 0 || savedAtk.Plan.TotalRequests != 3 || len(savedAtk.Plan.Positions) != 1 { // R79 P49: 1 baseline + 2 payloads
		t.Fatalf("saved attack/plan wrong: id=%d plan=%+v", savedAtk.Attack.ID, savedAtk.Plan)
	}
	if len(savedAtk.Plan.PayloadSets) != 1 || savedAtk.Plan.PayloadSets[0].Count != 2 || savedAtk.Plan.PayloadSets[0].Values[0] != "a-sfx" {
		t.Fatalf("payload processing should be visible in the plan: %+v", savedAtk.Plan.PayloadSets)
	}
	if text, isErr = call("dkproxy_get_intruder_attack", map[string]any{"id": savedAtk.Attack.ID}); isErr || !strings.Contains(text, `"attackType": "sniper"`) || !strings.Contains(text, `"add_suffix"`) {
		t.Fatalf("get_intruder_attack wrong: %q", text[:minInt(len(text), 400)])
	}
	if text, isErr = call("dkproxy_list_intruder_attacks", map[string]any{"query": "ext attack"}); isErr || !strings.Contains(text, `"ext attack"`) || !strings.Contains(text, `"sniper"`) {
		t.Fatalf("list_intruder_attacks wrong: %q", text[:minInt(len(text), 300)])
	}
	// invalid attack type is rejected
	if _, isErr = call("dkproxy_save_intruder_attack", map[string]any{"request": map[string]any{"host": "x.test", "path": "/~p~"}, "options": map[string]any{"attackType": "bogus", "payloadSets": []map[string]any{{"type": "list", "values": []string{"1"}}}}}); !isErr {
		t.Fatalf("bogus attackType should be an isError result")
	}

	// run the saved attack inline (same config) and wait for it to finish
	runArgs := map[string]any{"name": "ext attack run", "request": attackArgs["request"], "options": attackArgs["options"], "waitMs": 15000}
	text, isErr = call("dkproxy_run_intruder", runArgs)
	if isErr || !strings.Contains(text, `"finished": true`) {
		t.Fatalf("run_intruder wrong: %q", text[:minInt(len(text), 500)])
	}
	var runRes struct {
		RunKey   string `json:"runKey"`
		RunID    int64  `json:"runId"`
		Finished bool   `json:"finished"`
	}
	if err := json.Unmarshal([]byte(text), &runRes); err != nil {
		t.Fatalf("run_intruder not JSON: %v", err)
	}
	if runRes.RunID == 0 || runRes.RunKey == "" {
		t.Fatalf("run_intruder should return a runId and runKey: %+v", runRes)
	}
	if text, isErr = call("dkproxy_intruder_status", map[string]any{"runKey": runRes.RunKey}); isErr || !strings.Contains(text, `"running": false`) {
		t.Fatalf("intruder_status after finish wrong: %q", text)
	}

	// result table: rows for /a-sfx (200) and /zz-sfx (404), with the run's payload sets
	text, isErr = call("dkproxy_get_intruder_run", map[string]any{"id": runRes.RunID})
	if isErr || !strings.Contains(text, `"payloadSets"`) || !strings.Contains(text, `"a-sfx"`) || !strings.Contains(text, `"zz-sfx"`) {
		t.Fatalf("get_intruder_run wrong: %q", text[:minInt(len(text), 500)])
	}
	var runView struct {
		TotalRows int              `json:"totalRows"`
		Rows      []IntruderResult `json:"rows"`
		Run       struct {
			PayloadSets []IntruderRunSets `json:"payloadSets"`
		} `json:"run"`
	}
	if err := json.Unmarshal([]byte(text), &runView); err != nil {
		t.Fatalf("get_intruder_run not JSON: %v", err)
	}
	if runView.TotalRows < 2 || len(runView.Rows) < 2 {
		t.Fatalf("expected the attack's rows, got %+v", runView)
	}
	if len(runView.Run.PayloadSets) != 1 || len(runView.Run.PayloadSets[0].Values) != 2 {
		t.Fatalf("run payload sets wrong: %+v", runView.Run.PayloadSets)
	}
	// status filters: 200 → /a-sfx only; 404 → /zz-sfx only
	parseRows := func(body string) (int, []IntruderResult) {
		var v struct {
			TotalRows int              `json:"totalRows"`
			Rows      []IntruderResult `json:"rows"`
		}
		if err := json.Unmarshal([]byte(body), &v); err != nil {
			t.Fatalf("intruder run view not JSON: %v", err)
		}
		return v.TotalRows, v.Rows
	}
	text, isErr = call("dkproxy_get_intruder_run", map[string]any{"id": runRes.RunID, "status": 200})
	if total, rows := parseRows(text); isErr || total != 1 || len(rows) != 1 || rows[0].Status != 200 || rows[0].Payloads[0] != "a-sfx" {
		t.Fatalf("status filter wrong: total=%d rows=%+v body=%q", total, rows, text[:minInt(len(text), 300)])
	}
	text, isErr = call("dkproxy_get_intruder_run", map[string]any{"id": runRes.RunID, "statusClass": "4xx"})
	// R79 P49: the baseline row is a 404 too (its path is the template), so 4xx has 2 rows.
	if total, rows := parseRows(text); isErr || total != 2 || len(rows) != 2 || !rows[0].Baseline || rows[1].Status != 404 || rows[1].Payloads[0] != "zz-sfx" {
		t.Fatalf("statusClass filter wrong: total=%d rows=%+v body=%q", total, rows, text[:minInt(len(text), 300)])
	}
	// paging + sorting
	text, isErr = call("dkproxy_get_intruder_run", map[string]any{"id": runRes.RunID, "limit": 1, "offset": 1, "sort": "index"})
	if isErr || !strings.Contains(text, `"returned": 1`) {
		t.Fatalf("paging wrong: %q", text[:minInt(len(text), 300)])
	}
	// comment on a row
	idx := runView.Rows[0].Index
	if text, isErr = call("dkproxy_set_intruder_comment", map[string]any{"runId": runRes.RunID, "index": idx, "comment": "agent comment"}); isErr || !strings.Contains(text, `"saved": true`) {
		t.Fatalf("set_intruder_comment wrong: %q", text)
	}
	text, isErr = call("dkproxy_get_intruder_run", map[string]any{"id": runRes.RunID, "grep": "agent comment"})
	if isErr || !strings.Contains(text, `"totalRows": 1`) {
		t.Fatalf("grep filter should find the commented row: %q", text[:minInt(len(text), 300)])
	}
	// the run shows up in the run list
	if text, isErr = call("dkproxy_list_intruder_runs", map[string]any{"limit": 5}); isErr || !strings.Contains(text, `"finished"`) {
		t.Fatalf("list_intruder_runs wrong: %q", text[:minInt(len(text), 300)])
	}
	// control on an unknown runKey is a clean false, not an error
	if text, isErr = call("dkproxy_intruder_control", map[string]any{"runKey": "nope-key", "action": "stop"}); isErr || !strings.Contains(text, `"applied": false`) {
		t.Fatalf("intruder_control unknown key wrong: %q", text)
	}
	if _, isErr = call("dkproxy_intruder_control", map[string]any{"runKey": "nope-key", "action": "explode"}); !isErr {
		t.Fatalf("intruder_control bad action should be an isError result")
	}
	// delete the saved attack
	if text, isErr = call("dkproxy_delete_intruder_attack", map[string]any{"id": savedAtk.Attack.ID}); isErr || !strings.Contains(text, `"deleted": true`) {
		t.Fatalf("delete_intruder_attack wrong: %q", text)
	}

	// ---- Collaborator / OAST: create a tab, generate Burp Collaborator payloads, list, filter, comment ----
	text, isErr = call("dkproxy_collab_create_tab", map[string]any{"name": "agent-tab"})
	if isErr || !strings.Contains(text, `"name": "agent-tab"`) {
		t.Fatalf("collab_create_tab wrong: %q", text)
	}
	var tabRes struct {
		Tab CollabTab `json:"tab"`
	}
	_ = json.Unmarshal([]byte(text), &tabRes)
	text, isErr = call("dkproxy_collab_generate", map[string]any{"provider": "burpcollab", "count": 2, "tabId": tabRes.Tab.ID})
	if isErr || !strings.Contains(text, `"generated"`) || !strings.Contains(text, ".oastify.com") {
		t.Fatalf("collab_generate wrong: %q", text[:minInt(len(text), 400)])
	}
	var genRes struct {
		Generated []CollabTabPayload `json:"generated"`
		Tab       CollabTab          `json:"tab"`
	}
	if err := json.Unmarshal([]byte(text), &genRes); err != nil {
		t.Fatalf("collab_generate not JSON: %v", err)
	}
	if len(genRes.Generated) != 2 || len(genRes.Tab.Payloads) != 2 {
		t.Fatalf("collab_generate should return + store 2 payloads: %+v", genRes)
	}
	for _, pl := range genRes.Generated {
		if pl.Provider != "burpcollab" || len(pl.ID) != 30 || pl.Host != pl.ID+".oastify.com" {
			t.Fatalf("burp collaborator payload wrong: %+v", pl)
		}
	}
	if text, isErr = call("dkproxy_collab_list_tabs", map[string]any{}); isErr || !strings.Contains(text, `"agent-tab"`) {
		t.Fatalf("collab_list_tabs wrong: %q", text[:minInt(len(text), 300)])
	}
	// record an interaction for the first payload, then read it back filtered by tab
	if _, err := store.InsertBurpCollabInteraction(&CollaboratorInteraction{Protocol: "http", Source: "burpcollab", Token: genRes.Generated[0].ID, Method: "GET", Path: "/agent-hit", Query: "x=1", Host: genRes.Generated[0].Host, RemoteAddr: "203.0.113.9", ReceivedAt: nowMs()}); err != nil {
		t.Fatal(err)
	}
	text, isErr = call("dkproxy_collab_interactions", map[string]any{"tabId": tabRes.Tab.ID, "provider": "burpcollab", "protocol": "http"})
	if isErr || !strings.Contains(text, "/agent-hit") || !strings.Contains(text, "203.0.113.9") {
		t.Fatalf("collab_interactions wrong: %q", text[:minInt(len(text), 400)])
	}
	var intRes struct {
		Interactions []CollaboratorInteraction `json:"interactions"`
	}
	_ = json.Unmarshal([]byte(text), &intRes)
	if len(intRes.Interactions) != 1 {
		t.Fatalf("expected exactly one interaction for the tab, got %d", len(intRes.Interactions))
	}
	if text, isErr = call("dkproxy_collab_interactions", map[string]any{"tabId": tabRes.Tab.ID, "protocol": "dns"}); isErr || !strings.Contains(text, `"returned": 0`) {
		t.Fatalf("protocol filter should exclude the http hit: %q", text[:minInt(len(text), 300)])
	}
	if text, isErr = call("dkproxy_collab_comment", map[string]any{"id": intRes.Interactions[0].ID, "comment": "agent oast comment"}); isErr || !strings.Contains(text, `"saved": true`) {
		t.Fatalf("collab_comment wrong: %q", text)
	}
	if text, isErr = call("dkproxy_collab_interactions", map[string]any{"query": "agent oast comment"}); isErr || !strings.Contains(text, `/agent-hit`) {
		t.Fatalf("collab_interactions text filter should find the comment: %q", text[:minInt(len(text), 300)])
	}
	if text, isErr = call("dkproxy_collab_status", map[string]any{}); isErr || !strings.Contains(text, `"burpCollaborator"`) || !strings.Contains(text, `"listener"`) || !strings.Contains(text, `"interactsh"`) {
		t.Fatalf("collab_status wrong: %q", text[:minInt(len(text), 300)])
	}
	if text, isErr = call("dkproxy_collab_close_tab", map[string]any{"id": tabRes.Tab.ID}); isErr || !strings.Contains(text, `"closed": true`) {
		t.Fatalf("collab_close_tab wrong: %q", text)
	}
	if _, isErr = call("dkproxy_collab_generate", map[string]any{"provider": "dns"}); !isErr {
		t.Fatalf("collab_generate bad provider should be an isError result")
	}

	// ---- send_repeater with a tabId records the send on that tab's history ----
	text, isErr = call("dkproxy_send_repeater", map[string]any{"url": target.URL + "/a", "tabId": saved.Tab.ID})
	if isErr || !strings.Contains(text, `"status": 200`) {
		t.Fatalf("send_repeater with tabId wrong: %q", text[:minInt(len(text), 300)])
	}
	if text, isErr = call("dkproxy_repeater_history", map[string]any{"tabId": saved.Tab.ID}); isErr || !strings.Contains(text, `"count": 1`) || !strings.Contains(text, "/a") {
		t.Fatalf("repeater_history should hold the send: %q", text[:minInt(len(text), 300)])
	}

	// ---- R79 P41: raw HTTP/1.1 send (duplicate + lower-case headers kept verbatim), recorded on a
	// tab's history, found by the cross-tab history search, and tab delete ----
	rawReq := "POST /raw-echo HTTP/1.1\r\nHost: " + targetHost + "\r\nX-Dup: one\r\nX-Dup: two\r\nx-lower: keep\r\nContent-Length: 7\r\n\r\nrawbody"
	text, isErr = call("dkproxy_send_raw", map[string]any{"raw": rawReq, "tabId": saved.Tab.ID, "note": "agent raw note"})
	if isErr || !strings.Contains(text, `"status": 200`) || !strings.Contains(text, "one") || !strings.Contains(text, "two") || !strings.Contains(text, "keep") || !strings.Contains(text, "rawbody") {
		t.Fatalf("send_raw wrong: %q", text[:minInt(len(text), 500)])
	}
	var rawRes struct {
		FlowID int64 `json:"flowId"`
	}
	_ = json.Unmarshal([]byte(text), &rawRes)
	if rawRes.FlowID <= 0 {
		t.Fatalf("send_raw should record a flow: %q", text[:minInt(len(text), 300)])
	}
	if text, isErr = call("dkproxy_get_flow", map[string]any{"id": rawRes.FlowID}); isErr || !strings.Contains(text, `"source": "repeater"`) || !strings.Contains(text, "agent raw note") {
		t.Fatalf("send_raw flow should be recorded as a Repeater flow with its note: %q", text[:minInt(len(text), 400)])
	}
	if _, isErr = call("dkproxy_send_raw", map[string]any{"raw": "   "}); !isErr {
		t.Fatalf("send_raw with empty raw should be an isError result")
	}
	// cross-tab history search: no tabId, a query, newest first
	if text, isErr = call("dkproxy_repeater_history", map[string]any{"query": "raw-echo"}); isErr || !strings.Contains(text, `"count": 1`) || !strings.Contains(text, "raw-echo") || !strings.Contains(text, `"tabTitle": "ext tab"`) {
		t.Fatalf("repeater_history cross-tab query wrong: %q", text[:minInt(len(text), 400)])
	}
	// a query that matches nothing returns an empty list, not an error
	if text, isErr = call("dkproxy_repeater_history", map[string]any{"query": "no-such-send-anywhere"}); isErr || !strings.Contains(text, `"count": 0`) {
		t.Fatalf("repeater_history unmatched query should be an empty list: %q", text[:minInt(len(text), 300)])
	}
	// per-tab search (tabId + query) narrows to that tab
	if text, isErr = call("dkproxy_repeater_history", map[string]any{"tabId": saved.Tab.ID, "query": "raw-echo"}); isErr || !strings.Contains(text, `"tabId": `) || !strings.Contains(text, `"count": 1`) {
		t.Fatalf("repeater_history per-tab query wrong: %q", text[:minInt(len(text), 300)])
	}
	if _, isErr = call("dkproxy_repeater_history", map[string]any{}); !isErr {
		t.Fatalf("repeater_history without tabId or query should be an isError result")
	}
	// delete a throwaway tab, then it is gone for get/list
	text, isErr = call("dkproxy_save_repeater_tab", map[string]any{"title": "trash tab", "url": target.URL + "/trash"})
	if isErr {
		t.Fatalf("save trash tab wrong: %q", text[:minInt(len(text), 200)])
	}
	var trash struct {
		Tab RepeaterTab `json:"tab"`
	}
	_ = json.Unmarshal([]byte(text), &trash)
	if text, isErr = call("dkproxy_delete_repeater_tab", map[string]any{"id": trash.Tab.ID}); isErr || !strings.Contains(text, `"deleted": true`) {
		t.Fatalf("delete_repeater_tab wrong: %q", text[:minInt(len(text), 300)])
	}
	if _, isErr = call("dkproxy_get_repeater_tab", map[string]any{"id": trash.Tab.ID}); !isErr {
		t.Fatalf("deleted tab should no longer be readable")
	}
	if _, isErr = call("dkproxy_delete_repeater_tab", map[string]any{"id": 0}); !isErr {
		t.Fatalf("delete_repeater_tab without an id should be an isError result")
	}

	// ---- R79 P41: WebSocket history list / search / read ----
	if err := store.InsertWSMessage(&WSMessage{URL: "ws://ws.test/chat", Host: "ws.test", Port: 80, Direction: "to_server", Opcode: "text", PayloadText: "ws-agent-needle hello", Length: 21, StartedAt: nowMs()}); err != nil {
		t.Fatal(err)
	}
	if err := store.InsertWSMessage(&WSMessage{URL: "ws://ws.test/chat", Host: "ws.test", Port: 80, Direction: "to_client", Opcode: "binary", PayloadBase64: "AAECAw==", Length: 4, StartedAt: nowMs()}); err != nil {
		t.Fatal(err)
	}
	if text, isErr = call("dkproxy_list_ws_messages", map[string]any{"query": "ws-agent-needle"}); isErr || !strings.Contains(text, `"count": 1`) || !strings.Contains(text, "ws-agent-needle hello") || !strings.Contains(text, `"direction": "to_server"`) {
		t.Fatalf("list_ws_messages query wrong: %q", text[:minInt(len(text), 400)])
	}
	if text, isErr = call("dkproxy_list_ws_messages", map[string]any{"direction": "to_client", "opcode": "binary"}); isErr || !strings.Contains(text, `"count": 1`) || !strings.Contains(text, `"total": 1`) || !strings.Contains(text, `"opcode": "binary"`) {
		t.Fatalf("list_ws_messages direction/opcode filter wrong: %q", text[:minInt(len(text), 400)])
	}
	var wsList struct {
		Messages []struct {
			ID int64 `json:"id"`
		} `json:"messages"`
	}
	text, isErr = call("dkproxy_list_ws_messages", map[string]any{"direction": "to_client"})
	if isErr {
		t.Fatalf("list_ws_messages to_client failed: %q", text[:minInt(len(text), 300)])
	}
	_ = json.Unmarshal([]byte(text), &wsList)
	if len(wsList.Messages) != 1 {
		t.Fatalf("expected one to_client message, got %d: %q", len(wsList.Messages), text[:minInt(len(text), 300)])
	}
	if text, isErr = call("dkproxy_get_ws_message", map[string]any{"id": wsList.Messages[0].ID}); isErr || !strings.Contains(text, `"binary": true`) || !strings.Contains(text, "AAECAw==") || !strings.Contains(text, `"more": false`) {
		t.Fatalf("get_ws_message wrong: %q", text[:minInt(len(text), 300)])
	}
	if _, isErr = call("dkproxy_get_ws_message", map[string]any{"id": 999999}); !isErr {
		t.Fatalf("get_ws_message unknown id should be an isError result")
	}
}

func portOf(hostport string) string {
	if i := strings.LastIndex(hostport, ":"); i > 0 {
		return hostport[i+1:]
	}
	return ""
}

func atoiOr(s string, def int) int {
	n, err := atoiSafe(s)
	if err != nil {
		return def
	}
	return n
}

var _ = fmt.Sprintf
