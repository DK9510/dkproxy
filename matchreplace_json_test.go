package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestApplyJSONParameterRules(t *testing.T) {
	raw := `{
  "user": "oldvalue",
  "nested": {"role": "user", "count": 3, "flag": true},
  "items": [{"name": "oldvalue", "keep": 1}, "oldvalue"],
  "html": "oldvalue"
}`
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_json_name", Mode: "literal", Pattern: "user", Replacement: "username"},
		{Enabled: true, Kind: "request_json_name", Mode: "regex", Pattern: "^role$", Replacement: "access"},
		{Enabled: true, Kind: "request_json_value", Mode: "literal", Pattern: "oldvalue", Replacement: "newvalue"},
		{Enabled: true, Kind: "request_json_value", Mode: "regex", Pattern: "^user$", Replacement: "admin"},
		{Enabled: true, Kind: "response_json_name", Mode: "literal", Pattern: "user", Replacement: "WRONG_SIDE"},
	}
	got, changed := applyJSONParameterRules(raw, rules, "request_json_name")
	if !changed {
		t.Fatal("name rules should change JSON")
	}
	got, changed = applyJSONParameterRules(got, rules, "request_json_value")
	if !changed {
		t.Fatal("value rules should change JSON")
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(got), &obj); err != nil {
		t.Fatalf("rewritten body is not JSON: %v\n%s", err, got)
	}
	if obj["username"] != "newvalue" || obj["user"] != nil {
		t.Fatalf("top-level key/value wrong: %v", obj)
	}
	if obj["html"] != "newvalue" {
		t.Fatalf("value rule missed html field: %v", obj["html"])
	}
	nested := obj["nested"].(map[string]any)
	if nested["access"] != "admin" || nested["role"] != nil {
		t.Fatalf("nested key/value wrong: %v", nested)
	}
	if nested["count"] != float64(3) || nested["flag"] != true {
		t.Fatalf("number/bool not preserved: %v", nested)
	}
	items := obj["items"].([]any)
	if items[0].(map[string]any)["name"] != "newvalue" || items[0].(map[string]any)["keep"] != float64(1) {
		t.Fatalf("array object wrong: %v", items)
	}
	if items[1] != "oldvalue" {
		t.Fatalf("bare array string should not be value-rewritten: %v", items[1])
	}
	if strings.Contains(got, "WRONG_SIDE") {
		t.Fatalf("response-side rule applied to request: %s", got)
	}
	// Regex capture refs work for JSON values, HTML escaping is off.
	rr := []MatchReplaceRule{{Enabled: true, Kind: "response_json_value", Mode: "regex", Pattern: `^v(\d+)$`, Replacement: "val-$1-<ok>"}}
	if out, c := applyJSONParameterRules(`{"a":"v7"}`, rr, "response_json_value"); !c || out != `{"a":"val-7-<ok>"}` {
		t.Fatalf("regex value/capture wrong: %q changed=%v", out, c)
	}
	// No matching rules / disabled rules / empty / invalid JSON keep raw bytes untouched.
	if out, c := applyJSONParameterRules(raw, rules, "response_json_value"); c || out != raw {
		t.Fatalf("no-match JSON should stay byte-identical: %q", out)
	}
	off := []MatchReplaceRule{{Enabled: false, Kind: "request_json_value", Mode: "literal", Pattern: "oldvalue", Replacement: "x"}}
	if out, c := applyJSONParameterRules(`{"a":"oldvalue"}`, off, "request_json_value"); c || out != `{"a":"oldvalue"}` {
		t.Fatalf("disabled value rule applied: %q", out)
	}
	if out, c := applyJSONParameterRules("not json", rules, "request_json_value"); c || out != "not json" {
		t.Fatalf("invalid JSON should be unchanged: %q", out)
	}
	if out, c := applyJSONParameterRules("", rules, "request_json_name"); c || out != "" {
		t.Fatalf("empty body changed: %q", out)
	}
}

func TestMatchReplaceJSONRulesEndToEnd(t *testing.T) {
	var lastBody, lastCT string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		lastBody, lastCT = string(b), r.Header.Get("Content-Type")
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		fmt.Fprint(w, `{"reply":"oldvalue","user":"user","n":3}`)
	}))
	defer origin.Close()
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_json_name", Mode: "literal", Pattern: "user", Replacement: "username"},
		{Enabled: true, Kind: "request_json_value", Mode: "literal", Pattern: "oldvalue", Replacement: "newvalue"},
		{Enabled: true, Kind: "response_json_name", Mode: "regex", Pattern: "^reply$", Replacement: "answer"},
		{Enabled: true, Kind: "response_json_value", Mode: "literal", Pattern: "oldvalue", Replacement: "newvalue"},
		{Enabled: true, Kind: "response_json_value", Mode: "regex", Pattern: "^user$", Replacement: "admin"},
	}
	settings := defaultSettings()
	settings.MatchReplace = rules
	eng, _, _ := testEngine(t, settings)
	u, _ := url.Parse(origin.URL)
	req := RepeaterRequest{
		Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "POST", Path: "/api",
		Headers:  []Header{{Name: "Content-Type", Value: "application/json; charset=utf-8"}},
		BodyText: `{"user":"oldvalue","count":3,"nested":{"role":"user"},"list":[{"name":"oldvalue"},"oldvalue"]}`,
	}
	flow := eng.sendRepeaterFlow(req, "repeater", true)
	if flow.Error != "" {
		t.Fatalf("send error: %s", flow.Error)
	}
	if lastCT != "application/json; charset=utf-8" {
		t.Fatalf("content-type changed: %q", lastCT)
	}
	var sent map[string]any
	if err := json.Unmarshal([]byte(lastBody), &sent); err != nil {
		t.Fatalf("origin got non-JSON: %v body=%q", err, lastBody)
	}
	if sent["username"] != "newvalue" || sent["count"] != float64(3) {
		t.Fatalf("origin request JSON wrong: %v", sent)
	}
	if sent["nested"].(map[string]any)["role"] != "user" {
		t.Fatalf("request value rule should not rewrite role=user: %v", sent["nested"])
	}
	if sent["list"].([]any)[0].(map[string]any)["name"] != "newvalue" || sent["list"].([]any)[1] != "oldvalue" {
		t.Fatalf("request array handling wrong: %v", sent["list"])
	}
	if flow.Request.BodyText != lastBody {
		t.Fatalf("flow request body differs from sent body: %q vs %q", flow.Request.BodyText, lastBody)
	}
	var resp map[string]any
	if err := json.Unmarshal([]byte(flow.Response.BodyText), &resp); err != nil {
		t.Fatalf("response not JSON: %v body=%q", err, flow.Response.BodyText)
	}
	if resp["answer"] != "newvalue" || resp["reply"] != nil || resp["user"] != "admin" || resp["n"] != float64(3) {
		t.Fatalf("response JSON rewrite wrong: %v", resp)
	}
	if flow.Response.BodyLen != len(flow.Response.BodyText) || strings.Contains(flow.Mime, "application/json") == false {
		t.Fatalf("response body metadata wrong: len=%d mime=%q", flow.Response.BodyLen, flow.Mime)
	}

	// Non-JSON content types are not touched by JSON rules.
	plainReq := RepeaterRequest{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "POST", Path: "/plain", Headers: []Header{{Name: "Content-Type", Value: "text/plain"}}, BodyText: `{"user":"oldvalue"}`}
	pf := eng.sendRepeaterFlow(plainReq, "repeater", false)
	if pf.Request.BodyText != `{"user":"oldvalue"}` {
		t.Fatalf("text/plain JSON body should be unchanged by JSON rules: %q", pf.Request.BodyText)
	}

	// Direct flow check: JSON rules gated by content type; invalid JSON unchanged; in-scope-only respected.
	jsonHeaders := []Header{{Name: "Content-Type", Value: "application/json"}}
	f := Flow{InScope: false, Request: messageFromBytes(jsonHeaders, []byte(`{"user":"oldvalue"}`))}
	applyRequestMatchReplace(&f, rules, false)
	if f.Request.BodyText != `{"username":"newvalue"}` {
		t.Fatalf("direct JSON rewrite wrong: %q", f.Request.BodyText)
	}
	bad := Flow{InScope: true, Request: messageFromBytes(jsonHeaders, []byte(`{"user":`))}
	if applyRequestMatchReplace(&bad, rules, false) || bad.Request.BodyText != `{"user":` {
		t.Fatalf("invalid JSON should be unchanged: %q", bad.Request.BodyText)
	}
	skip := Flow{InScope: false, Request: messageFromBytes(jsonHeaders, []byte(`{"user":"oldvalue"}`))}
	if applyRequestMatchReplace(&skip, rules, true) || skip.Request.BodyText != `{"user":"oldvalue"}` {
		t.Fatalf("in-scope-only should skip JSON rules: %q", skip.Request.BodyText)
	}
	rflow := Flow{InScope: true, HasResponse: true, Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte(`{"reply":"oldvalue"}`))}
	if applyResponseMatchReplace(&rflow, rules, false) {
		t.Fatalf("text/plain response should not get JSON rules: %q", rflow.Response.BodyText)
	}
}

func TestMatchReplaceValidationAndIO(t *testing.T) {
	app := &App{}
	if got := app.ValidateRegex(`^a+$`); got != "" {
		t.Fatalf("valid regex reported error: %q", got)
	}
	if got := app.ValidateRegex(`(`); !strings.Contains(got, "missing closing") && got == "" {
		t.Fatalf("invalid regex not reported: %q", got)
	}
	if got := app.ValidateRegex(""); got != "" {
		t.Fatalf("empty regex should validate (no pattern): %q", got)
	}
	rules := []MatchReplaceRule{
		{ID: "a", Enabled: true, Kind: "request_header", Mode: "regex", Pattern: `^Host: .+$`, Replacement: "Host: x", Comment: "c"},
		{ID: "b", Enabled: false, Kind: "request_json_value", Mode: "LITERAL", Pattern: "old", Replacement: "new", Comment: "v"},
		{ID: "c", Enabled: true, Kind: "request_header", Mode: "regex", Pattern: `(`, Replacement: "x"},
		{ID: "d", Enabled: true, Kind: "nope", Mode: "literal", Pattern: "x"},
		{ID: "e", Enabled: true, Kind: "request_body", Mode: "weird", Pattern: "x"},
		{ID: "f", Enabled: true, Kind: "request_body", Mode: "literal", Pattern: "   "},
		{ID: "g", Enabled: true, Kind: "request_body", Mode: "", Pattern: "x", Replacement: "y"},
	}
	msgs := app.ValidateMatchReplaceRules(rules)
	if len(msgs) != len(rules) || msgs[0] != "" || msgs[1] != "" || msgs[6] != "" {
		t.Fatalf("valid rules reported errors: %v", msgs)
	}
	if !strings.Contains(msgs[2], "invalid regex") || !strings.Contains(msgs[3], "unknown rule kind") || !strings.Contains(msgs[4], "unknown match type") || !strings.Contains(msgs[5], "pattern is empty") {
		t.Fatalf("validation messages wrong: %v", msgs)
	}

	exportRules := []MatchReplaceRule{
		{ID: "mr-1", Enabled: true, Kind: "request_header", Mode: "regex", Pattern: `^Host: a$`, Replacement: "Host: b", Comment: "host"},
		{ID: "mr-2", Enabled: false, Kind: "response_json_value", Mode: "regex", Pattern: `"role":"user"`, Replacement: `"role":"admin"`, Comment: "role"},
		{ID: "mr-3", Enabled: true, Kind: "request_body", Mode: "literal", Pattern: "", Replacement: "x"},
	}
	raw, err := buildMatchReplaceExport(exportRules, true)
	if err != nil {
		t.Fatal(err)
	}
	var env map[string]any
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	if env["format"] != matchReplaceFormat || int(env["version"].(float64)) != 1 || env["inScopeOnly"] != true {
		t.Fatalf("export envelope wrong: %v", env)
	}
	if n := len(env["rules"].([]any)); n != 2 {
		t.Fatalf("empty-pattern rule should not be exported, got %d rules", n)
	}
	if strings.Contains(string(raw), `"id": "mr-`) {
		t.Fatalf("export should strip rule IDs: %s", raw)
	}

	existing := []MatchReplaceRule{{ID: "keep", Enabled: true, Kind: "request_header", Mode: "regex", Pattern: `^Host: a$`, Replacement: "Host: b", Comment: "host"}}
	importRaw := `{"format":"dkproxy-match-replace","version":1,"inScopeOnly":false,"rules":[
	  {"enabled":true,"kind":"request_header","mode":"regex","pattern":"^Host: a$","replacement":"Host: b","comment":"host"},
	  {"enabled":false,"kind":"request_json_name","mode":"literal","pattern":"user","replacement":"username","comment":"rename"},
	  {"enabled":false,"kind":"request_json_name","mode":"literal","pattern":"user","replacement":"username","comment":"rename"},
	  {"enabled":true,"kind":"response_body","mode":"literal","pattern":"foo","replacement":"bar"}
	]}`
	res, err := parseMatchReplaceImport([]byte(importRaw), existing, true)
	if err != nil {
		t.Fatal(err)
	}
	if res.Imported != 2 || res.Skipped != 2 || len(res.Rules) != 3 || res.Total != 3 || res.InScopeOnly != false {
		t.Fatalf("import result wrong: %+v", res)
	}
	if res.Rules[0].ID != "keep" || res.Rules[1].ID == "" || res.Rules[2].ID == "" || res.Rules[1].Kind != "request_json_name" || res.Rules[1].Mode != "literal" {
		t.Fatalf("merged rules wrong: %+v", res.Rules)
	}
	if strings.Contains(string(raw), "mr-import") || res.Rules[1].ID == res.Rules[2].ID {
		t.Fatalf("imported IDs should be fresh/unique")
	}
	// Bare {"rules":[…]} keeps the existing in-scope flag and accepts a bare array.
	bare, err := parseMatchReplaceImport([]byte(`{"rules":[{"enabled":true,"kind":"request_body","mode":"literal","pattern":"x","replacement":"y"}]}`), nil, true)
	if err != nil || bare.Imported != 1 || bare.InScopeOnly != true || bare.Rules[0].Mode != "literal" {
		t.Fatalf("bare object import wrong: %+v err=%v", bare, err)
	}
	arr, err := parseMatchReplaceImport([]byte(`[{"enabled":true,"kind":"request_body","mode":"literal","pattern":"x","replacement":"y"}]`), nil, false)
	if err != nil || arr.Imported != 1 || arr.Rules[0].Kind != "request_body" {
		t.Fatalf("bare array import wrong: %+v err=%v", arr, err)
	}
	bad := [][2]string{
		{`not json`, "invalid Match & Replace rules JSON"},
		{`{"format":"other","version":1,"rules":[{"enabled":true,"kind":"request_body","mode":"literal","pattern":"x"}]}`, "unsupported rules file format"},
		{`{"format":"dkproxy-match-replace","version":9,"rules":[]}`, "unsupported rules file version"},
		{`{"format":"dkproxy-match-replace","version":1,"rules":[]}`, "contains no rules"},
		{`{"format":"dkproxy-match-replace","version":1,"rules":[{"enabled":true,"kind":"request_header","mode":"regex","pattern":"(","replacement":"x"}]}`, "rule 1: invalid regex"},
		{`{"rules":[{"enabled":true,"kind":"bogus","mode":"literal","pattern":"x"}]}`, "rule 1: unknown rule kind"},
		{`[{"enabled":true,"kind":"request_body","mode":"literal","pattern":""}]`, "rule 1: pattern is empty"},
	}
	for _, tc := range bad {
		if _, err := parseMatchReplaceImport([]byte(tc[0]), nil, false); err == nil || !strings.Contains(err.Error(), tc[1]) {
			t.Errorf("input %s: want error containing %q, got %v", tc[0], tc[1], err)
		}
	}
}
