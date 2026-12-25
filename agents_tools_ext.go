package main

// R79 P18 — the second half of the MCP tool pack. The original 10 tools (agents.go) cover status,
// flows list/get, issues, passive scan, text search, scan policy, decode and one Repeater send.
// This file adds the rest of the app over the same loopback JSON-RPC server, so an agent can do
// everything the UI can do:
//
//	history / code        dkproxy_get_flow_body, dkproxy_list_organizer
//	global search         dkproxy_global_search (flows + Repeater tabs + Organizer + saved attacks + issues)
//	Repeater              dkproxy_list_repeater_tabs, dkproxy_get_repeater_tab, dkproxy_save_repeater_tab,
//	                      dkproxy_delete_repeater_tab, dkproxy_repeater_history (tabId optional + query
//	                      search across tabs), dkproxy_send_raw (verbatim HTTP/1.1), and
//	                      dkproxy_send_repeater grew an optional tabId
//	WebSocket history     dkproxy_list_ws_messages (query + direction/opcode), dkproxy_get_ws_message
//	Intruder              dkproxy_list_intruder_attacks, dkproxy_get_intruder_attack,
//	                      dkproxy_save_intruder_attack, dkproxy_delete_intruder_attack,
//	                      dkproxy_run_intruder, dkproxy_intruder_status, dkproxy_intruder_control,
//	                      dkproxy_list_intruder_runs, dkproxy_get_intruder_run, dkproxy_set_intruder_comment
//	Collaborator / OAST   dkproxy_collab_status, dkproxy_collab_list_tabs, dkproxy_collab_create_tab,
//	                      dkproxy_collab_close_tab, dkproxy_collab_generate, dkproxy_collab_poll,
//	                      dkproxy_collab_interactions, dkproxy_collab_comment
//	Param Miner           dkproxy_param_mine
//
// Patent rule: a tool never widens what the operator allowed — handles are resolved through the
// same App methods the UI calls, and every network-sending tool carries the "authorised targets
// only" wording in its description.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

// agentArgJSON marshals one argument value and decodes it into dst (for nested objects/arrays such
// as an Intruder attack config or its options).
func agentArgJSON(args map[string]any, key string, dst any) (bool, error) {
	raw, ok := args[key]
	if !ok || raw == nil {
		return false, nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(b, dst); err != nil {
		return true, err
	}
	return true, nil
}

// agentSendRepeaterTab records a Repeater send on a tab's history so an agent's send shows up in the
// tab's history dropdown exactly like a UI send.
func (a *App) agentSendRepeaterTab(tabID int64, req RepeaterRequest, flow Flow) {
	if tabID <= 0 {
		return
	}
	u := fmt.Sprintf("%s://%s:%d%s", req.Scheme, req.Host, req.Port, req.Path)
	if req.Scheme == "http" && req.Port == 80 || req.Scheme == "https" && req.Port == 443 {
		u = fmt.Sprintf("%s://%s%s", req.Scheme, req.Host, req.Path)
	}
	_, _ = a.AddRepeaterHistory(RepeaterHistoryEntry{TabID: tabID, At: nowMs(), URL: u, Request: req, Flow: flow})
}

// agentAttackPlan summarises what an Intruder config will do: positions, request count and the
// payload sets after payload processing and skip rules (capped).
func agentAttackPlan(req IntruderRequest, opts IntruderOptions, capValues int) (map[string]any, error) {
	plan, err := planIntruder(req, opts)
	if err != nil {
		return nil, err
	}
	sets := make([]map[string]any, 0, len(plan.expanded))
	for i, vals := range plan.expanded {
		typ := "list"
		if i < len(opts.PayloadSets) && opts.PayloadSets[i].Type != "" {
			typ = opts.PayloadSets[i].Type
		}
		shown := vals
		truncated := false
		if capValues > 0 && len(shown) > capValues {
			shown = shown[:capValues]
			truncated = true
		}
		sets = append(sets, map[string]any{"index": i + 1, "type": typ, "count": len(vals), "values": shown, "valuesTruncated": truncated})
	}
	return map[string]any{
		"attackType":    opts.AttackType,
		"positions":     plan.positions,
		"totalRequests": len(plan.items),
		"payloadSets":   sets,
	}, nil
}

// agentIntruderAttackFromArgs reads the attack (request + options [+ id/name]) out of MCP arguments.
func agentIntruderAttackFromArgs(args map[string]any) (IntruderAttackConfig, error) {
	var cfg IntruderAttackConfig
	cfg.ID = int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
	cfg.Name = strings.TrimSpace(agentArgStr(args, "name"))
	if _, err := agentArgJSON(args, "request", &cfg.Request); err != nil {
		return cfg, fmt.Errorf("request: %w", err)
	}
	if _, err := agentArgJSON(args, "options", &cfg.Options); err != nil {
		return cfg, fmt.Errorf("options: %w", err)
	}
	if cfg.Request.Host == "" {
		return cfg, errors.New("request.host is required (plus request.path with ~ markers for payload positions)")
	}
	if cfg.Request.Method == "" {
		cfg.Request.Method = "GET"
	}
	if cfg.Request.Scheme == "" {
		cfg.Request.Scheme = "https"
	}
	if cfg.Request.Port == 0 {
		if cfg.Request.Scheme == "https" {
			cfg.Request.Port = 443
		} else {
			cfg.Request.Port = 80
		}
	}
	if cfg.Request.Path == "" {
		cfg.Request.Path = "/"
	}
	cfg.Options.AttackType = strings.ToLower(strings.TrimSpace(cfg.Options.AttackType))
	if cfg.Options.AttackType == "" {
		cfg.Options.AttackType = "sniper"
	}
	switch cfg.Options.AttackType {
	case "sniper", "battering_ram", "batteringram", "pitchfork", "cluster_bomb", "clusterbomb":
	default:
		return cfg, fmt.Errorf("options.attackType must be sniper | battering_ram | pitchfork | cluster_bomb (got %q)", cfg.Options.AttackType)
	}
	if len(cfg.Options.PayloadSets) == 0 {
		return cfg, errors.New("options.payloadSets is required — at least one set with {\"type\":\"list\",\"values\":[...]} (or numbers/case_modification/…)")
	}
	return cfg, nil
}

func agentToolDefsExt() []agentToolDef {
	obj := func(props map[string]any, required []string) map[string]any {
		m := map[string]any{"type": "object", "properties": props}
		if len(required) > 0 {
			m["required"] = required
		}
		return m
	}
	si := func(desc string) map[string]any { return map[string]any{"type": "integer", "description": desc} }
	ss := func(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }
	sb := func(desc string) map[string]any { return map[string]any{"type": "boolean", "description": desc} }
	so := func(desc string) map[string]any { return map[string]any{"type": "object", "description": desc} }
	return []agentToolDef{
		// ---- history / code ----
		{Name: "dkproxy_get_flow_body", Description: "Read one captured flow's request or response body in full (use offset/limit to page through large bodies; binary bodies come back base64 with binary=true).", InputSchema: obj(map[string]any{
			"id": si("Flow id"), "part": ss("request | response (default response)"), "offset": si("Byte offset into the body text (default 0)"), "limit": si("Max characters to return (100-200000, default 40000)"),
		}, []string{"id"})},
		{Name: "dkproxy_list_organizer", Description: "List Organizer items (notes saved from flows) with optional collection, status (New|In progress|Postponed|Done|Ignored) and text filters.", InputSchema: obj(map[string]any{
			"collection": ss("Collection name"), "status": ss("Status"), "query": ss("Text filter"), "limit": si("Max rows (1-200, default 50)"),
		}, nil)},
		// ---- global search ----
		{Name: "dkproxy_global_search", Description: "Global search across the project (like the UI's Ctrl+K quick search): captured flows, Repeater tabs, Organizer items, saved Intruder attacks and scanner issues.", InputSchema: obj(map[string]any{
			"query": ss("Search text"), "limit": si("Max results per section (1-50, default 10)"),
		}, []string{"query"})},
		// ---- Repeater ----
		{Name: "dkproxy_list_repeater_tabs", Description: "List saved Repeater tabs (id, title, group, method, URL, updatedAt), optionally filtered by text.", InputSchema: obj(map[string]any{
			"query": ss("Optional text filter (title, group, host, path)"), "limit": si("Max tabs (1-200, default 50)"),
		}, nil)},
		{Name: "dkproxy_get_repeater_tab", Description: "Get one Repeater tab in full: the saved request draft (scheme, host, port, method, path, headers, body), notes and group.", InputSchema: obj(map[string]any{"id": si("Repeater tab id from dkproxy_list_repeater_tabs")}, []string{"id"})},
		{Name: "dkproxy_save_repeater_tab", Description: "Create (omit id) or update (pass id) a Repeater tab from a URL + method + headers + body, so an agent's requests live in the UI's Repeater list.", InputSchema: obj(map[string]any{
			"id": si("Existing tab id to update (omit to create)"), "title": ss("Tab title"), "group": ss("Tab group (optional)"), "notes": ss("Notes (optional)"),
			"url": ss("Absolute http(s) URL"), "method": ss("HTTP method (default GET)"), "headers": so("Headers as name -> value"), "body": ss("Request body text"),
			"followRedirects": sb("Follow 3xx redirects"),
		}, []string{"url"})},
		{Name: "dkproxy_repeater_history", Description: "List Repeater sends (newest first): url, time, flow id, status and duration. Pass tabId for one tab's history, or omit it (with a query) to search across every tab; query is a case-insensitive substring match over the URL and the stored request (host, path, headers, body).", InputSchema: obj(map[string]any{
			"tabId": si("Repeater tab id (omit to search every tab)"), "query": ss("Optional text filter (URL, host, path, headers, body)"), "limit": si("Max entries (1-200, default 20)"),
		}, nil)},
		{Name: "dkproxy_delete_repeater_tab", Description: "Delete a saved Repeater tab by id (its stored send history is deleted with it).", InputSchema: obj(map[string]any{"id": si("Repeater tab id from dkproxy_list_repeater_tabs")}, []string{"id"})},
		{Name: "dkproxy_send_raw", Description: "Send one raw HTTP/1.1 request byte for byte (whatever the bytes say: duplicate or oddly-cased headers, a hand-set Content-Length, no space after the colon, bare LF, a target with spaces — none of it is normalised) and return status, timings and a capped response body. The exchange is recorded as a flow with source Repeater; pass tabId to also log it on that Repeater tab's history. Only use against targets you are authorised to test.", InputSchema: obj(map[string]any{
			"raw": ss("The complete request text: request line, header lines, blank line, body"), "scheme": ss("http | https (default http, or https when port is 443)"),
			"host": ss("Origin host or host:port (default: the Host header inside raw)"), "port": si("Origin port (default from scheme / host)"),
			"tabId": si("Optional Repeater tab id to log the send on"), "note": ss("Optional Logger comment for the recorded flow"),
		}, []string{"raw"})},
		// ---- WebSocket history ----
		{Name: "dkproxy_list_ws_messages", Description: "List captured WebSocket messages (newest first): id, url, host, direction (to_server|to_client), opcode (text|binary), length, time, notes and a capped payload preview. Pass query to search URL, host, payload and notes; direction and opcode narrow the list.", InputSchema: obj(map[string]any{
			"query": ss("Optional text filter (URL, host, payload, notes)"), "direction": ss("to_server | to_client"), "opcode": ss("text | binary"),
			"limit": si("Max messages (1-200, default 50)"), "offset": si("Row offset (default 0)"),
		}, nil)},
		{Name: "dkproxy_get_ws_message", Description: "Read one captured WebSocket message by id: full payload text (or base64 when binary) with offset/limit paging, direction, opcode, length, time and notes.", InputSchema: obj(map[string]any{
			"id": si("WebSocket message id from dkproxy_list_ws_messages"), "offset": si("Character offset into the payload (default 0)"), "limit": si("Max characters to return (100-200000, default 40000)"),
		}, []string{"id"})},
		// ---- Intruder ----
		{Name: "dkproxy_list_intruder_attacks", Description: "List saved Intruder attack configurations: id, name, attack type, target, payload set types and updatedAt.", InputSchema: obj(map[string]any{"query": ss("Optional text filter"), "limit": si("Max attacks (1-100, default 50)")}, nil)},
		{Name: "dkproxy_get_intruder_attack", Description: "Get one saved Intruder attack in full — the request template (with ~ payload markers), options (attack type, payload sets, payload processing rules, grep, resource pool, …) and the computed plan (positions, request count, expanded payload sets).", InputSchema: obj(map[string]any{"id": si("Saved attack id")}, []string{"id"})},
		{Name: "dkproxy_save_intruder_attack", Description: "Create or update a saved Intruder attack. Pass request {scheme,host,port,method,path,headers,bodyText} with ~ markers for payload positions and options {attackType: sniper|battering_ram|pitchfork|cluster_bomb, payloadSets:[{type,values|numbers|caseModification|…}], processing:[{kind,value,find,replace,start,length,mode,scheme,algorithm}], concurrency, delayMs, maxRequests, grepmatch, followRedirects, updateHostHeader (rewrite each request's Host header to the target authority), sniHostHeader (use the request's Host header as the TLS SNI), resourcePoolId, …}. Returns the saved config plus the computed plan and any validation error. Only use against targets you are authorised to test.", InputSchema: obj(map[string]any{
			"id": si("Existing attack id to update (omit to create)"), "name": ss("Attack name"), "request": so("IntruderRequest: scheme, host, port, method, path, headers[{name,value}], bodyText, protocol"), "options": so("IntruderOptions: attackType, payloadSets[], processing[], concurrency, delayMs, maxRequests, grepMatch[], grepExtract, followRedirects, resourcePoolId, …"),
		}, []string{"request", "options"})},
		{Name: "dkproxy_delete_intruder_attack", Description: "Delete a saved Intruder attack configuration by id.", InputSchema: obj(map[string]any{"id": si("Saved attack id")}, []string{"id"})},
		{Name: "dkproxy_run_intruder", Description: "Run an Intruder attack: either a saved attack (id) or an inline request+options. Returns immediately with a runKey; poll dkproxy_intruder_status and read dkproxy_get_intruder_run for the result table. Pass waitMs to wait up to that long before returning (useful for small attacks). Only use against targets you are authorised to test.", InputSchema: obj(map[string]any{
			"id": si("Saved attack id to run"), "name": ss("Attack name (inline attacks)"), "request": so("IntruderRequest (inline attack)"), "options": so("IntruderOptions (inline attack)"),
			"runKey": ss("Client-chosen run key (default auto)"), "waitMs": si("Wait up to this many ms for the attack to finish before returning (0-120000, default 0)"),
		}, nil)},
		{Name: "dkproxy_intruder_status", Description: "Live status of a running Intruder attack by runKey: running/paused/stopped, auto-pause reason, paused index/payloads.", InputSchema: obj(map[string]any{"runKey": ss("Run key from dkproxy_run_intruder")}, []string{"runKey"})},
		{Name: "dkproxy_intruder_control", Description: "Control a running Intruder attack: action = pause | resume | stop.", InputSchema: obj(map[string]any{"runKey": ss("Run key"), "action": ss("pause | resume | stop")}, []string{"runKey", "action"})},
		{Name: "dkproxy_list_intruder_runs", Description: "List past Intruder runs (newest first): id, attack type, target, status, total/completed requests, started/finished time. Use dkproxy_get_intruder_run for the result rows.", InputSchema: obj(map[string]any{"limit": si("Max runs (1-50, default 10)")}, nil)},
		{Name: "dkproxy_get_intruder_run", Description: "Read one Intruder run's result table: the payload sets that run used, the positions, and the result rows (index, payloads, status, length, duration, timeouts, grep matches/extracts/reflected payloads, error, comment, flow id). Supports status/grep filters, sorting and paging.", InputSchema: obj(map[string]any{
			"id": si("Run id from dkproxy_list_intruder_runs / dkproxy_run_intruder"), "status": si("Only rows with this HTTP status (e.g. 200)"), "statusClass": ss("Only rows in this class: 2xx|3xx|4xx|5xx"),
			"grep": ss("Only rows whose payloads/grep matches/body preview contain this text"), "onlyErrors": sb("Only rows with an error/timeout"), "sort": ss("index | status | length | duration (default index)"),
			"limit": si("Max rows (1-500, default 100)"), "offset": si("Row offset (default 0)"),
		}, []string{"id"})},
		{Name: "dkproxy_set_intruder_comment", Description: "Set the comment on one Intruder result row of a saved run.", InputSchema: obj(map[string]any{"runId": si("Run id"), "index": si("Result row index (0-based)"), "comment": ss("Comment text")}, []string{"runId", "index", "comment"})},
		// ---- Collaborator / OAST ----
		{Name: "dkproxy_collab_status", Description: "Collaborator / OAST status: local listener (running, address, base URL), Interactsh client (connected, server, correlation), Burp Collaborator client (server location, polling host, poll interval, payload counter) and the interaction count.", InputSchema: obj(map[string]any{}, nil)},
		{Name: "dkproxy_collab_list_tabs", Description: "List Collaborator tabs with the payloads stored in each (provider, id, host, url).", InputSchema: obj(map[string]any{}, nil)},
		{Name: "dkproxy_collab_create_tab", Description: "Create a Collaborator payload tab (empty name → the next free number).", InputSchema: obj(map[string]any{"name": ss("Tab name (optional)")}, nil)},
		{Name: "dkproxy_collab_close_tab", Description: "Close a Collaborator payload tab by id.", InputSchema: obj(map[string]any{"id": si("Tab id")}, []string{"id"})},
		{Name: "dkproxy_collab_generate", Description: "Generate OAST payloads into a Collaborator tab. provider = burpcollab (public Burp Collaborator server, works offline), interactsh (needs the Interactsh client connected in Settings) or local (needs the local listener running). Returns the new payloads with their ids/hosts/URLs. Use only against targets you are authorised to test.", InputSchema: obj(map[string]any{
			"provider": ss("burpcollab | interactsh | local (default burpcollab)"), "count": si("How many payloads (1-20, default 1)"), "tabId": si("Tab to store them on (default: the first tab, created if needed)"),
		}, nil)},
		{Name: "dkproxy_collab_poll", Description: "Poll the OAST sources now (Interactsh + Burp Collaborator) and return how many new interactions arrived plus any errors.", InputSchema: obj(map[string]any{}, nil)},
		{Name: "dkproxy_collab_interactions", Description: "List recorded OAST interactions (newest first), optionally filtered by Collaborator tab (only that tab's payloads), provider (burpcollab|interactsh|local), protocol (http|https|dns|smtp|ldap) or text.", InputSchema: obj(map[string]any{
			"tabId": si("Only interactions of the payloads stored on this tab"), "provider": ss("burpcollab | interactsh | local"), "protocol": ss("http | https | dns | smtp | ldap"), "query": ss("Text filter (payload, path, source IP, comment, …)"), "limit": si("Max rows (1-500, default 50)"),
		}, nil)},
		{Name: "dkproxy_collab_comment", Description: "Set the comment on one recorded OAST interaction.", InputSchema: obj(map[string]any{"id": si("Interaction id"), "comment": ss("Comment text")}, []string{"id", "comment"})},
		// ---- Param Miner (R79 P24) ----
		{Name: "dkproxy_param_mine", Description: "Param Miner: guess hidden query params, cookies and headers on one captured flow (embedded port of burpsuite/param-miner — built-in plus harvested wordlist, baseline response diff, confirmed hits reported as Target issues). Sends one probe per candidate to the flow's target, so only call it on targets you are authorised to test.", InputSchema: obj(map[string]any{"flowId": si("Flow id from dkproxy_list_flows"), "kinds": ss("Comma list: params, cookies, headers (default all three)")}, []string{"flowId"})},
	}
}

// runAgentToolExt dispatches the R79 P18 tools. handled=false means "not one of mine" so
// agents.go falls through to its own cases and then to the unknown-tool error.
func (a *App) runAgentToolExt(store *Store, name string, args map[string]any) (out string, handled bool, err error) {
	marshal := func(v any) (string, bool, error) {
		b, merr := json.MarshalIndent(v, "", "  ")
		if merr != nil {
			return "", true, merr
		}
		return string(b), true, nil
	}
	switch name {
	// ---------------------------------------------------------------- history / code
	case "dkproxy_get_flow_body":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("id is required (an integer flow id from dkproxy_list_flows)")
		}
		f, gerr := store.GetFlow(id)
		if gerr != nil {
			return "", true, fmt.Errorf("flow #%d not found", id)
		}
		part := strings.ToLower(strings.TrimSpace(agentArgStr(args, "part")))
		if part == "" {
			part = "response"
		}
		var msg Message
		switch part {
		case "request":
			msg = f.Request
		case "response":
			msg = f.Response
		default:
			return "", true, errors.New("part must be request or response")
		}
		off := agentArgInt(args, "offset", 0, 0, 1<<30)
		lim := agentArgInt(args, "limit", 40000, 100, 200000)
		text, binary := msg.BodyText, false
		if text == "" && msg.BodyBase64 != "" {
			if raw, derr := base64.StdEncoding.DecodeString(msg.BodyBase64); derr == nil {
				text, binary = string(raw), true
			}
		}
		total := len(text)
		if off > total {
			off = total
		}
		end := off + lim
		if end > total {
			end = total
		}
		sliced := text[off:end]
		if binary {
			sliced = base64.StdEncoding.EncodeToString([]byte(sliced))
		}
		return marshal(map[string]any{"flowId": f.ID, "url": f.URL, "status": f.Status, "mime": f.Mime, "part": part,
			"offset": off, "limit": lim, "totalLength": total, "more": end < total, "binary": binary,
			"body": sliced, "headers": msg.Headers})
	case "dkproxy_list_organizer":
		items, gerr := a.GetOrganizerItems(agentArgStr(args, "collection"), agentArgStr(args, "status"), agentArgStr(args, "query"))
		if gerr != nil {
			return "", true, gerr
		}
		limit := agentArgInt(args, "limit", 50, 1, 200)
		if len(items) > limit {
			items = items[:limit]
		}
		rows := make([]map[string]any, 0, len(items))
		for _, it := range items {
			rows = append(rows, map[string]any{"id": it.ID, "flowId": it.FlowID, "collection": it.Collection, "status": it.Status,
				"note": agentClip(it.Note, 2000), "highlight": it.Highlight, "updatedAt": it.UpdatedAt,
				"method": it.Flow.Method, "url": it.Flow.URL, "statusCode": it.Flow.Status})
		}
		return marshal(map[string]any{"count": len(rows), "items": rows})
	// ---------------------------------------------------------------- global search
	case "dkproxy_global_search":
		q := strings.TrimSpace(agentArgStr(args, "query"))
		if q == "" {
			return "", true, errors.New("query is required")
		}
		limit := agentArgInt(args, "limit", 10, 1, 50)
		ql := strings.ToLower(q)
		flowRes, _ := a.GetFlows(limit, 0, q)
		flows := make([]map[string]any, 0, len(flowRes.Flows))
		for _, f := range flowRes.Flows {
			flows = append(flows, map[string]any{"id": f.ID, "method": f.Method, "url": f.URL, "status": f.Status, "source": f.Source, "startedAt": f.StartedAt})
		}
		tabsAll, _ := a.ListRepeaterTabs()
		tabs := []map[string]any{}
		for _, t := range tabsAll {
			if !strings.Contains(strings.ToLower(t.Title+" "+t.Group+" "+t.Request.Host+" "+t.Request.Path), ql) {
				continue
			}
			tabs = append(tabs, map[string]any{"id": t.ID, "title": t.Title, "group": t.Group, "method": t.Request.Method, "url": t.Request.Scheme + "://" + t.Request.Host + t.Request.Path, "updatedAt": t.UpdatedAt})
			if len(tabs) >= limit {
				break
			}
		}
		orgAll, _ := a.GetOrganizerItems("", "", q)
		orgs := []map[string]any{}
		for _, it := range orgAll {
			if !strings.Contains(strings.ToLower(it.Note+" "+it.Collection+" "+it.Status), ql) {
				continue
			}
			orgs = append(orgs, map[string]any{"id": it.ID, "flowId": it.FlowID, "collection": it.Collection, "status": it.Status, "note": agentClip(it.Note, 300)})
			if len(orgs) >= limit {
				break
			}
		}
		attAll, _ := a.GetIntruderAttacks()
		attacks := []map[string]any{}
		for _, c := range attAll {
			if !strings.Contains(strings.ToLower(c.Name+" "+c.Request.Host+" "+c.Request.Path+" "+c.Options.AttackType), ql) {
				continue
			}
			attacks = append(attacks, map[string]any{"id": c.ID, "name": c.Name, "attackType": c.Options.AttackType, "target": strings.ToUpper(c.Request.Method) + " " + c.Request.Host + c.Request.Path, "updatedAt": c.UpdatedAt})
			if len(attacks) >= limit {
				break
			}
		}
		issAll, _, _ := store.ListIssues(IssueFilter{Query: q})
		issues := []map[string]any{}
		for _, is := range issAll {
			issues = append(issues, map[string]any{"id": is.ID, "severity": is.Severity, "title": is.Title, "url": is.URL, "checkId": is.CheckID})
			if len(issues) >= limit {
				break
			}
		}
		return marshal(map[string]any{"query": q, "flows": flows, "flowsTotal": flowRes.Total, "repeaterTabs": tabs, "organizer": orgs, "intruderAttacks": attacks, "issues": issues})

	// ---------------------------------------------------------------- Repeater
	case "dkproxy_list_repeater_tabs":
		all, lerr := a.ListRepeaterTabs()
		if lerr != nil {
			return "", true, lerr
		}
		q := strings.ToLower(strings.TrimSpace(agentArgStr(args, "query")))
		limit := agentArgInt(args, "limit", 50, 1, 200)
		rows := make([]map[string]any, 0, len(all))
		for _, t := range all {
			if q != "" && !strings.Contains(strings.ToLower(t.Title+" "+t.Group+" "+t.Request.Host+" "+t.Request.Path), q) {
				continue
			}
			u := fmt.Sprintf("%s://%s%s", t.Request.Scheme, t.Request.Host, t.Request.Path)
			rows = append(rows, map[string]any{"id": t.ID, "title": t.Title, "group": t.Group, "updatedAt": t.UpdatedAt,
				"method": t.Request.Method, "url": u, "host": t.Request.Host, "path": t.Request.Path, "notes": agentClip(t.Notes, 500)})
			if len(rows) >= limit {
				break
			}
		}
		return marshal(map[string]any{"count": len(rows), "tabs": rows})
	case "dkproxy_get_repeater_tab":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		all, lerr := a.ListRepeaterTabs()
		if lerr != nil {
			return "", true, lerr
		}
		for _, t := range all {
			if t.ID != id {
				continue
			}
			return marshal(map[string]any{"tab": t, "request": t.Request, "headers": t.Request.Headers})
		}
		return "", true, fmt.Errorf("repeater tab #%d not found", id)
	case "dkproxy_save_repeater_tab":
		rawURL := strings.TrimSpace(agentArgStr(args, "url"))
		if rawURL == "" {
			return "", true, errors.New("url is required (an absolute http:// or https:// URL)")
		}
		u, uerr := parseAbsURL(rawURL)
		if uerr != nil {
			return "", true, uerr
		}
		tab := RepeaterTab{ID: int64(agentArgInt(args, "id", 0, 0, 1<<31-1)), Title: agentArgStr(args, "title"), Group: agentArgStr(args, "group"), Notes: agentArgStr(args, "notes")}
		method := strings.ToUpper(strings.TrimSpace(agentArgStr(args, "method")))
		if method == "" {
			method = "GET"
		}
		tab.Request = RepeaterRequest{Scheme: u.Scheme, Host: u.Host, Port: u.Port, Method: method, Path: u.Path, Headers: agentArgHeaders(args, "headers"), BodyText: agentArgStr(args, "body"), FollowRedirects: agentArgBool(args, "followRedirects")}
		if tab.Title == "" {
			tab.Title = u.Scheme + "://" + u.Host + u.Path
		}
		saved, serr := a.SaveRepeaterTab(tab)
		if serr != nil {
			return "", true, serr
		}
		return marshal(map[string]any{"saved": true, "tab": saved})
	case "dkproxy_repeater_history":
		tabID := int64(agentArgInt(args, "tabId", 0, 0, 1<<31-1))
		q := strings.TrimSpace(agentArgStr(args, "query"))
		limit := agentArgInt(args, "limit", 20, 1, 200)
		if tabID <= 0 && q == "" {
			return "", true, errors.New("tabId or query is required (tabId for one tab's history, query to search every tab)")
		}
		// One tab keeps its original oldest-first read reversed to newest-first; across tabs (or with
		// a query) the search runs in SQL newest-first so the limit applies to matching rows.
		var hist []RepeaterHistoryEntry
		var herr error
		if tabID > 0 && q == "" {
			hist, herr = a.ListRepeaterHistory(tabID)
			if herr == nil {
				// newest-first, then capped
				rows := make([]RepeaterHistoryEntry, 0, len(hist))
				for i := len(hist) - 1; i >= 0 && len(rows) < limit; i-- {
					rows = append(rows, hist[i])
				}
				hist = rows
			}
		} else {
			hist, herr = a.SearchRepeaterHistory(tabID, q, limit)
		}
		if herr != nil {
			return "", true, herr
		}
		titles := map[int64]string{}
		if all, terr := a.ListRepeaterTabs(); terr == nil {
			for _, t := range all {
				titles[t.ID] = t.Title
			}
		}
		rows := make([]map[string]any, 0, len(hist))
		for _, e := range hist {
			title := titles[e.TabID]
			if title == "" {
				title = fmt.Sprintf("tab #%d", e.TabID)
			}
			rows = append(rows, map[string]any{"id": e.ID, "tabId": e.TabID, "tabTitle": title, "at": e.At, "url": e.URL, "method": e.Request.Method, "flowId": e.Flow.ID, "status": e.Flow.Status, "durationMs": e.Flow.DurationMs, "len": e.Flow.Response.BodyLen})
		}
		res := map[string]any{"query": q, "count": len(rows), "history": rows}
		if tabID > 0 {
			res["tabId"] = tabID
		}
		return marshal(res)
	case "dkproxy_delete_repeater_tab":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("id is required (a Repeater tab id from dkproxy_list_repeater_tabs)")
		}
		if derr := a.DeleteRepeaterTab(id); derr != nil {
			return "", true, derr
		}
		return marshal(map[string]any{"deleted": true, "id": id})
	case "dkproxy_send_raw":
		raw := agentArgStr(args, "raw")
		if strings.TrimSpace(raw) == "" {
			return "", true, errors.New("raw is required (the complete HTTP/1.1 request text)")
		}
		flow, serr := a.SendRaw(RawSendRequest{
			Scheme: agentArgStr(args, "scheme"), Host: agentArgStr(args, "host"),
			Port: agentArgInt(args, "port", 0, 0, 65535), Raw: raw,
			TabID: int64(agentArgInt(args, "tabId", 0, 0, 1<<31-1)), Note: agentArgStr(args, "note"),
		})
		if serr != nil {
			return "", true, serr
		}
		return marshal(map[string]any{"flowId": flow.ID, "status": flow.Status, "url": flow.URL, "durationMs": flow.DurationMs, "mime": flow.Mime, "error": flow.Error, "responseHeaders": flow.Response.Headers, "responseBody": agentClip(agentMessageText(flow.Response), 8000)})

	// ---------------------------------------------------------------- WebSocket history
	case "dkproxy_list_ws_messages":
		limit := agentArgInt(args, "limit", 50, 1, 200)
		offset := agentArgInt(args, "offset", 0, 0, 1<<31-1)
		res, werr := a.SearchWSMessages(limit, offset, WSMessageFilter{Query: agentArgStr(args, "query"), Direction: agentArgStr(args, "direction"), Opcode: agentArgStr(args, "opcode")})
		if werr != nil {
			return "", true, werr
		}
		rows := make([]map[string]any, 0, len(res.Messages))
		for _, m := range res.Messages {
			payload := m.PayloadText
			if payload == "" && m.PayloadBase64 != "" {
				payload = "(binary, " + strconv.Itoa(m.Length) + " bytes — read it with dkproxy_get_ws_message)"
			}
			rows = append(rows, map[string]any{"id": m.ID, "url": m.URL, "host": m.Host, "port": m.Port, "direction": m.Direction, "opcode": m.Opcode,
				"length": m.Length, "edited": m.Edited, "notes": agentClip(m.Notes, 300), "startedAt": m.StartedAt,
				"payloadPreview": agentClip(payload, 500), "payloadTruncated": len(payload) > 500})
		}
		return marshal(map[string]any{"count": len(rows), "total": res.Total, "offset": offset, "messages": rows})
	case "dkproxy_get_ws_message":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("id is required (a WebSocket message id from dkproxy_list_ws_messages)")
		}
		m, ok, gerr := a.GetWSMessage(id)
		if gerr != nil {
			return "", true, gerr
		}
		if !ok {
			return "", true, fmt.Errorf("websocket message #%d not found", id)
		}
		offset := agentArgInt(args, "offset", 0, 0, 1<<31-1)
		limit := agentArgInt(args, "limit", 40000, 100, 200000)
		payload := m.PayloadText
		binary := false
		if payload == "" && m.PayloadBase64 != "" {
			payload = m.PayloadBase64
			binary = true
		}
		if offset > len(payload) {
			offset = len(payload)
		}
		end := offset + limit
		if end > len(payload) {
			end = len(payload)
		}
		return marshal(map[string]any{"id": m.ID, "url": m.URL, "host": m.Host, "port": m.Port, "direction": m.Direction, "opcode": m.Opcode,
			"length": m.Length, "edited": m.Edited, "notes": m.Notes, "startedAt": m.StartedAt,
			"binary": binary, "payload": payload[offset:end], "totalLength": len(payload), "offset": offset, "more": end < len(payload)})

	// ---------------------------------------------------------------- Intruder
	case "dkproxy_list_intruder_attacks":
		all, lerr := a.GetIntruderAttacks()
		if lerr != nil {
			return "", true, lerr
		}
		q := strings.ToLower(strings.TrimSpace(agentArgStr(args, "query")))
		limit := agentArgInt(args, "limit", 50, 1, 100)
		rows := make([]map[string]any, 0, len(all))
		for _, c := range all {
			if q != "" && !strings.Contains(strings.ToLower(c.Name+" "+c.Request.Host+" "+c.Request.Path+" "+c.Options.AttackType), q) {
				continue
			}
			setTypes := make([]string, 0, len(c.Options.PayloadSets))
			for _, ps := range c.Options.PayloadSets {
				typ := ps.Type
				if typ == "" {
					typ = "list"
				}
				setTypes = append(setTypes, typ)
			}
			rows = append(rows, map[string]any{"id": c.ID, "name": c.Name, "attackType": c.Options.AttackType,
				"target": strings.ToUpper(c.Request.Method) + " " + c.Request.Host + c.Request.Path, "payloadSetTypes": setTypes,
				"processingRules": len(c.Options.Processing), "updatedAt": c.UpdatedAt})
			if len(rows) >= limit {
				break
			}
		}
		return marshal(map[string]any{"count": len(rows), "attacks": rows})
	case "dkproxy_get_intruder_attack":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		all, lerr := a.GetIntruderAttacks()
		if lerr != nil {
			return "", true, lerr
		}
		for _, c := range all {
			if c.ID != id {
				continue
			}
			plan, perr := agentAttackPlan(c.Request, c.Options, 10)
			res := map[string]any{"attack": c}
			if perr != nil {
				res["planError"] = perr.Error()
			} else {
				res["plan"] = plan
			}
			return marshal(res)
		}
		return "", true, fmt.Errorf("intruder attack #%d not found", id)
	case "dkproxy_save_intruder_attack":
		cfg, perr := agentIntruderAttackFromArgs(args)
		if perr != nil {
			return "", true, perr
		}
		plan, plerr := agentAttackPlan(cfg.Request, cfg.Options, 10)
		if plerr != nil {
			return "", true, fmt.Errorf("attack plan failed: %w", plerr)
		}
		saved, serr := a.SaveIntruderAttack(cfg)
		if serr != nil {
			return "", true, serr
		}
		return marshal(map[string]any{"saved": true, "attack": saved, "plan": plan})
	case "dkproxy_delete_intruder_attack":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("id is required")
		}
		if derr := a.DeleteIntruderAttack(id); derr != nil {
			return "", true, derr
		}
		return marshal(map[string]any{"deleted": true, "id": id})
	case "dkproxy_run_intruder":
		cfg, perr := agentIntruderAttackFromArgs(args)
		if perr != nil {
			// running by id with no inline request/options
			if id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1)); id > 0 {
				all, lerr := a.GetIntruderAttacks()
				if lerr != nil {
					return "", true, lerr
				}
				found := false
				for _, c := range all {
					if c.ID == id {
						cfg, found = c, true
						break
					}
				}
				if !found {
					return "", true, fmt.Errorf("intruder attack #%d not found", id)
				}
				perr = nil
			}
		}
		if perr != nil {
			return "", true, perr
		}
		plan, plerr := agentAttackPlan(cfg.Request, cfg.Options, 5)
		if plerr != nil {
			return "", true, fmt.Errorf("attack plan failed: %w", plerr)
		}
		runKey := strings.TrimSpace(agentArgStr(args, "runKey"))
		if runKey == "" {
			runKey = fmt.Sprintf("mcp-%d", nowMs())
		}
		attack := IntruderAttack{Request: cfg.Request, Options: cfg.Options}
		done := make(chan int64, 1)
		go func() {
			res := a.RunIntruderWithKey(attack, runKey)
			done <- res.RunID
		}()
		waitMs := agentArgInt(args, "waitMs", 0, 0, 120000)
		runID := int64(0)
		finished := false
		if waitMs > 0 {
			select {
			case runID = <-done:
				finished = true
			case <-time.After(time.Duration(waitMs) * time.Millisecond):
			}
		} else {
			select {
			case runID = <-done:
				finished = true
			default:
			}
		}
		base := map[string]any{"runKey": runKey, "finished": finished, "plan": plan, "note": "Poll dkproxy_intruder_status with runKey; read the result table with dkproxy_get_intruder_run once finished (id from dkproxy_list_intruder_runs)."}
		if finished {
			base["runId"] = runID
		}
		return marshal(base)
	case "dkproxy_intruder_status":
		runKey := strings.TrimSpace(agentArgStr(args, "runKey"))
		if runKey == "" {
			return "", true, errors.New("runKey is required")
		}
		st := a.GetIntruderRunStatus(runKey)
		return marshal(map[string]any{"runKey": runKey, "status": st})
	case "dkproxy_intruder_control":
		runKey := strings.TrimSpace(agentArgStr(args, "runKey"))
		action := strings.ToLower(strings.TrimSpace(agentArgStr(args, "action")))
		if runKey == "" || action == "" {
			return "", true, errors.New("runKey and action are required")
		}
		var ok bool
		switch action {
		case "pause":
			ok = a.PauseIntruder(runKey)
		case "resume":
			ok = a.ResumeIntruder(runKey)
		case "stop":
			ok = a.StopIntruder(runKey)
		default:
			return "", true, errors.New("action must be pause, resume or stop")
		}
		return marshal(map[string]any{"runKey": runKey, "action": action, "applied": ok, "status": a.GetIntruderRunStatus(runKey)})
	case "dkproxy_list_intruder_runs":
		limit := agentArgInt(args, "limit", 10, 1, 50)
		runs, rerr := a.GetIntruderRuns(limit)
		if rerr != nil {
			return "", true, rerr
		}
		rows := make([]map[string]any, 0, len(runs))
		for _, r := range runs {
			rows = append(rows, map[string]any{"id": r.ID, "attackType": r.AttackType, "target": r.Target, "status": r.Status,
				"totalRequests": r.TotalRequests, "completed": r.Completed, "stopped": r.Stopped, "paused": r.Paused, "error": r.Error,
				"startedAt": r.StartedAt, "finishedAt": r.FinishedAt})
		}
		return marshal(map[string]any{"count": len(rows), "runs": rows})
	case "dkproxy_get_intruder_run":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("id is required (a run id from dkproxy_list_intruder_runs)")
		}
		run, gerr := a.GetIntruderRun(id)
		if gerr != nil {
			return "", true, fmt.Errorf("intruder run #%d not found", id)
		}
		rows := run.Results
		if wantStatus := agentArgInt(args, "status", 0, 0, 999); wantStatus > 0 {
			rows = filterIntruderRows(rows, func(r IntruderResult) bool { return r.Status == wantStatus })
		}
		if class := strings.ToLower(strings.TrimSpace(agentArgStr(args, "statusClass"))); class != "" {
			prefix := strings.TrimSuffix(class, "xx")
			rows = filterIntruderRows(rows, func(r IntruderResult) bool { return strings.HasPrefix(fmt.Sprintf("%d", r.Status), prefix) })
		}
		if agentArgBool(args, "onlyErrors") {
			rows = filterIntruderRows(rows, func(r IntruderResult) bool { return r.Error != "" || r.TimedOut || r.Stopped })
		}
		if g := strings.ToLower(strings.TrimSpace(agentArgStr(args, "grep"))); g != "" {
			rows = filterIntruderRows(rows, func(r IntruderResult) bool {
				hay := strings.Join(r.Payloads, " ") + " " + strings.Join(r.GrepMatch, " ") + " " + strings.Join(r.GrepExtract, " ") + " " + strings.Join(r.GrepPayloads, " ") + " " + r.BodyPreview + " " + r.Comment + " " + r.Error
				return strings.Contains(strings.ToLower(hay), g)
			})
		}
		switch strings.ToLower(strings.TrimSpace(agentArgStr(args, "sort"))) {
		case "status":
			sort.SliceStable(rows, func(i, j int) bool { return rows[i].Status < rows[j].Status })
		case "length":
			sort.SliceStable(rows, func(i, j int) bool { return rows[i].BodyLen < rows[j].BodyLen })
		case "duration":
			sort.SliceStable(rows, func(i, j int) bool { return rows[i].DurationMs < rows[j].DurationMs })
		}
		total := len(rows)
		offset := agentArgInt(args, "offset", 0, 0, 1<<20)
		limit := agentArgInt(args, "limit", 100, 1, 500)
		if offset > total {
			offset = total
		}
		end := offset + limit
		if end > total {
			end = total
		}
		return marshal(map[string]any{"run": map[string]any{"id": run.ID, "attackType": run.AttackType, "target": run.Target, "status": run.Status,
			"totalRequests": run.TotalRequests, "completed": run.Completed, "stopped": run.Stopped, "paused": run.Paused, "error": run.Error,
			"startedAt": run.StartedAt, "finishedAt": run.FinishedAt, "payloadSets": run.PayloadSets},
			"totalRows": total, "offset": offset, "returned": end - offset, "rows": rows[offset:end]})
	case "dkproxy_set_intruder_comment":
		runID := int64(agentArgInt(args, "runId", 0, 0, 1<<31-1))
		index := agentArgInt(args, "index", -1, 0, 1<<30)
		comment := agentArgStr(args, "comment")
		if runID <= 0 || index < 0 {
			return "", true, errors.New("runId and index (0-based row index) are required")
		}
		if cerr := a.SetIntruderResultComment(runID, index, comment); cerr != nil {
			return "", true, cerr
		}
		return marshal(map[string]any{"saved": true, "runId": runID, "index": index, "comment": comment})

	// ---------------------------------------------------------------- Collaborator / OAST
	case "dkproxy_collab_status":
		listener := a.GetCollaboratorState()
		is := a.GetInteractshState()
		bc := a.GetBurpCollabState()
		page := a.GetCollaboratorInteractions(1)
		tabs := a.ListCollabTabs()
		return marshal(map[string]any{
			"listener":         map[string]any{"running": listener.Running, "address": listener.ListenerAddr, "bind": listener.Bind, "port": listener.Port, "baseURL": listener.BaseURL, "error": listener.Error},
			"interactsh":       map[string]any{"running": is.Running, "server": is.ServerURL, "domain": is.Domain, "correlationID": is.CorrelationID, "pollInterval": is.PollInterval, "payloads": len(is.Payloads), "error": is.Error},
			"burpCollaborator": map[string]any{"domain": bc.Domain, "pollHost": bc.PollHost, "pollInterval": bc.PollInterval, "counter": bc.Counter, "payloads": len(bc.Payloads), "lastError": bc.LastError},
			"tabs":             len(tabs),
			"interactions":     page.Total,
		})
	case "dkproxy_collab_list_tabs":
		tabs := a.ListCollabTabs()
		if tabs == nil {
			tabs = []CollabTab{}
		}
		return marshal(map[string]any{"count": len(tabs), "tabs": tabs})
	case "dkproxy_collab_create_tab":
		tab := a.CreateCollabTab(agentArgStr(args, "name"))
		return marshal(map[string]any{"created": true, "tab": tab})
	case "dkproxy_collab_close_tab":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("id is required")
		}
		if cerr := a.CloseCollabTab(id); cerr != nil {
			return "", true, cerr
		}
		return marshal(map[string]any{"closed": true, "id": id})
	case "dkproxy_collab_generate":
		provider := strings.ToLower(strings.TrimSpace(agentArgStr(args, "provider")))
		if provider == "" {
			provider = "burpcollab"
		}
		switch provider {
		case "burpcollab", "interactsh", "local":
		default:
			return "", true, errors.New("provider must be burpcollab, interactsh or local")
		}
		count := agentArgInt(args, "count", 1, 1, 20)
		tabID := int64(agentArgInt(args, "tabId", 0, 0, 1<<31-1))
		if tabID <= 0 {
			tabs := a.ListCollabTabs()
			if len(tabs) == 0 {
				tabID = a.CreateCollabTab("").ID
			} else {
				tabID = tabs[0].ID
			}
		}
		res := a.GenerateCollabTabPayloads(tabID, provider, count)
		if res.Error != "" {
			return marshal(map[string]any{"error": res.Error, "tab": res.Tab})
		}
		return marshal(map[string]any{"provider": provider, "tab": res.Tab, "generated": res.Added})
	case "dkproxy_collab_poll":
		sum := a.PollCollaborator()
		return marshal(map[string]any{"newBurpCollaborator": sum.BurpCollabNew, "newInteractsh": sum.InteractshNew, "errors": sum.Errors})
	case "dkproxy_collab_interactions":
		limit := agentArgInt(args, "limit", 50, 1, 500)
		page := a.GetCollaboratorInteractions(limit)
		items := page.Items
		tabID := int64(agentArgInt(args, "tabId", 0, 0, 1<<31-1))
		if tabID > 0 {
			allowed := map[string]bool{}
			for _, t := range a.ListCollabTabs() {
				if t.ID == tabID {
					for _, p := range t.Payloads {
						allowed[p.ID] = true
					}
				}
			}
			items = filterCollabItems(items, func(m CollaboratorInteraction) bool { return allowed[m.Token] })
		}
		if prov := strings.ToLower(strings.TrimSpace(agentArgStr(args, "provider"))); prov != "" {
			items = filterCollabItems(items, func(m CollaboratorInteraction) bool { return strings.ToLower(m.Source) == prov })
		}
		if proto := strings.ToLower(strings.TrimSpace(agentArgStr(args, "protocol"))); proto != "" {
			items = filterCollabItems(items, func(m CollaboratorInteraction) bool { return collabProtoOfInteraction(m) == proto })
		}
		if q := strings.ToLower(strings.TrimSpace(agentArgStr(args, "query"))); q != "" {
			items = filterCollabItems(items, func(m CollaboratorInteraction) bool {
				hay := strings.Join([]string{m.Token, m.Method, m.Path, m.Query, m.RemoteAddr, m.Host, m.Comment, m.RawText, m.BodyText}, " ")
				return strings.Contains(strings.ToLower(hay), q)
			})
		}
		if items == nil {
			items = []CollaboratorInteraction{}
		}
		return marshal(map[string]any{"total": page.Total, "returned": len(items), "interactions": items})
	case "dkproxy_collab_comment":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("id is required (an interaction id from dkproxy_collab_interactions)")
		}
		comment := agentArgStr(args, "comment")
		if cerr := a.SetCollaboratorComment(id, comment); cerr != nil {
			return "", true, cerr
		}
		return marshal(map[string]any{"saved": true, "id": id, "comment": comment})

	// ---------------------------------------------------------------- Param Miner (R79 P24)
	case "dkproxy_param_mine":
		id := int64(agentArgInt(args, "flowId", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", true, errors.New("flowId is required (an integer flow id from dkproxy_list_flows)")
		}
		res, perr := a.ParamMineFlow(id, agentArgStr(args, "kinds"))
		if perr != nil {
			return "", true, perr
		}
		return marshal(res)
	}
	return "", false, nil
}

func filterIntruderRows(rows []IntruderResult, keep func(IntruderResult) bool) []IntruderResult {
	out := make([]IntruderResult, 0, len(rows))
	for _, r := range rows {
		if keep(r) {
			out = append(out, r)
		}
	}
	return out
}

func filterCollabItems(items []CollaboratorInteraction, keep func(CollaboratorInteraction) bool) []CollaboratorInteraction {
	out := make([]CollaboratorInteraction, 0, len(items))
	for _, m := range items {
		if keep(m) {
			out = append(out, m)
		}
	}
	return out
}

// collabProtoOfInteraction flattens the interaction protocol for the MCP filter (dns/http/smtp/…).
func collabProtoOfInteraction(m CollaboratorInteraction) string {
	p := strings.ToLower(strings.TrimSpace(m.Protocol))
	if p == "" {
		p = "http"
	}
	return p
}

// parseAbsURL splits an absolute http(s) URL into scheme/host/port/path for Repeater and crawl calls.
type agentAbsURL struct {
	Scheme   string
	Host     string
	Port     int
	Path     string
	Method   string
	RawQuery string
}

func parseAbsURL(raw string) (agentAbsURL, error) {
	out := agentAbsURL{Method: "GET"}
	s := strings.TrimSpace(raw)
	var rest string
	switch {
	case strings.HasPrefix(strings.ToLower(s), "http://"):
		out.Scheme, rest, out.Port = "http", s[len("http://"):], 80
	case strings.HasPrefix(strings.ToLower(s), "https://"):
		out.Scheme, rest, out.Port = "https", s[len("https://"):], 443
	default:
		return out, errors.New("url must be an absolute http:// or https:// URL")
	}
	hostport := rest
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		hostport = rest[:i]
		out.Path = rest[i:]
	}
	if hostport == "" {
		return out, errors.New("url has no host")
	}
	if i := strings.LastIndex(hostport, ":"); i > 0 {
		if pn, perr := atoiSafe(hostport[i+1:]); perr == nil && pn > 0 && pn < 65536 {
			out.Port = pn
			hostport = hostport[:i]
		}
	}
	out.Host = hostport
	if out.Path == "" {
		out.Path = "/"
	}
	if i := strings.Index(out.Path, "?"); i >= 0 {
		out.RawQuery = out.Path[i+1:]
	}
	return out, nil
}
