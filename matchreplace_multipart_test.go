package main

// R78 C4 tests: multipart/form-data part rules, response form parameter rules, parameter filters.

import (
	"strings"
	"testing"
)

func multipartFlow() Flow {
	body := "--X1\r\n" +
		"Content-Disposition: form-data; name=\"username\"\r\n\r\n" +
		"alice\r\n" +
		"--X1\r\n" +
		"Content-Disposition: form-data; name=\"role\"\r\n\r\n" +
		"user\r\n" +
		"--X1--\r\n"
	return Flow{
		Scheme: "https", Host: "app.example.test", Port: 443, Method: "POST", Path: "/account",
		URL: "https://app.example.test/account",
		Request: Message{
			Headers:  []Header{{Name: "Content-Type", Value: "multipart/form-data; boundary=X1"}, {Name: "Host", Value: "app.example.test"}},
			BodyText: body, BodyLen: len(body),
		},
	}
}

func TestMultipartPartNameAndValueRules(t *testing.T) {
	flow := multipartFlow()
	orig := flow.Request.BodyText
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_multipart_name", Mode: "literal", Pattern: "username", Replacement: "user_name"},
		{Enabled: true, Kind: "request_multipart_value", Mode: "literal", Pattern: "user", Replacement: "admin"},
	}
	if !applyRequestMatchReplace(&flow, rules, false) {
		t.Fatalf("expected the multipart rules to change the body")
	}
	got := flow.Request.BodyText
	if !strings.Contains(got, `name="user_name"`) {
		t.Errorf("part name not renamed: %q", got)
	}
	// The value rule ran on both parts ("user" appears in alice's part too via the word "user"? no —
	// only the role part holds the bare value "user"), so role is now admin.
	if !strings.Contains(got, "\r\n\r\nadmin\r\n") {
		t.Errorf("part value not rewritten: %q", got)
	}
	// Structure preserved: same boundary, same part count, closing boundary intact.
	if strings.Count(got, "--X1") != strings.Count(orig, "--X1") {
		t.Errorf("boundary count changed: %q", got)
	}
	if !strings.HasSuffix(got, "--X1--\r\n") {
		t.Errorf("closing boundary lost: %q", got)
	}
	if flow.Request.BodyLen != len(got) {
		t.Errorf("BodyLen not updated: %d vs %d", flow.Request.BodyLen, len(got))
	}
}

func TestMultipartValueRuleIsScopedByParamFilter(t *testing.T) {
	flow := multipartFlow()
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_multipart_value", Mode: "literal", Pattern: "user", Replacement: "admin",
			ParamFilter: "^role$"},
	}
	if !applyRequestMatchReplace(&flow, rules, false) {
		t.Fatalf("expected a change on the role part")
	}
	got := flow.Request.BodyText
	if !strings.Contains(got, "\r\n\r\nadmin\r\n") {
		t.Errorf("role part value not rewritten: %q", got)
	}
	if !strings.Contains(got, "\r\n\r\nalice\r\n") {
		t.Errorf("username part value must be untouched by the ^role$ filter: %q", got)
	}
}

func TestMultipartRuleNeedsAParsableBoundary(t *testing.T) {
	flow := multipartFlow()
	flow.Request.Headers = []Header{{Name: "Content-Type", Value: "multipart/form-data"}} // no boundary
	before := flow.Request.BodyText
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_multipart_value", Mode: "literal", Pattern: "user", Replacement: "admin"},
	}
	if applyRequestMatchReplace(&flow, rules, false) {
		t.Errorf("a multipart body without a boundary must not be rewritten: %q", flow.Request.BodyText)
	}
	if flow.Request.BodyText != before {
		t.Errorf("body changed: %q", flow.Request.BodyText)
	}
}

func TestMultipartRulesIgnoreNonMultipartBodies(t *testing.T) {
	flow := multipartFlow()
	flow.Request.Headers = []Header{{Name: "Content-Type", Value: "application/json"}}
	flow.Request.BodyText = `{"user":"alice"}`
	flow.Request.BodyLen = len(flow.Request.BodyText)
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_multipart_value", Mode: "literal", Pattern: "alice", Replacement: "mallory"},
	}
	if applyRequestMatchReplace(&flow, rules, false) {
		t.Errorf("multipart rules must not touch a JSON body: %q", flow.Request.BodyText)
	}
}

func TestResponseFormParameterRules(t *testing.T) {
	flow := Flow{
		Scheme: "https", Host: "app.example.test", Port: 443, Method: "GET", Path: "/return",
		URL: "https://app.example.test/return", HasResponse: true, Status: 200,
		Response: Message{
			Headers:  []Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}},
			BodyText: "state=abc&redirect=https%3A%2F%2Fold.example&user=bob", BodyLen: 51,
		},
	}
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "response_parameter_name", Mode: "literal", Pattern: "state", Replacement: "status"},
		{Enabled: true, Kind: "response_parameter_value", Mode: "literal", Pattern: "bob", Replacement: "alice", ParamFilter: "^user$"},
	}
	if !applyResponseMatchReplace(&flow, rules, false) {
		t.Fatalf("expected the response form rules to change the body")
	}
	got := flow.Response.BodyText
	if !strings.HasPrefix(got, "status=abc&") {
		t.Errorf("response parameter name not rewritten: %q", got)
	}
	if !strings.HasSuffix(got, "user=alice") {
		t.Errorf("response parameter value not rewritten: %q", got)
	}
	// The untouched parameter keeps its raw encoding.
	if !strings.Contains(got, "redirect=https%3A%2F%2Fold.example") {
		t.Errorf("untouched parameter was re-encoded: %q", got)
	}
}

func TestResponseParameterRulesSkipNonFormResponses(t *testing.T) {
	flow := Flow{
		Scheme: "https", Host: "app.example.test", Port: 443, Method: "GET", Path: "/return",
		URL: "https://app.example.test/return", HasResponse: true, Status: 200,
		Response: Message{
			Headers:  []Header{{Name: "Content-Type", Value: "text/html"}},
			BodyText: "state=abc&user=bob", BodyLen: 19,
		},
	}
	rules := []MatchReplaceRule{{Enabled: true, Kind: "response_parameter_value", Mode: "literal", Pattern: "bob", Replacement: "alice"}}
	if applyResponseMatchReplace(&flow, rules, false) {
		t.Errorf("response parameter rules must not touch an HTML body: %q", flow.Response.BodyText)
	}
}

func TestParamFilterOnQueryParameterRules(t *testing.T) {
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_parameter_value", Mode: "literal", Pattern: "1", Replacement: "9", ParamFilter: "^id_"},
	}
	got, changed := applyParameterRules("id_1=1&other=1", rules, "request_parameter_value")
	if !changed {
		t.Fatalf("expected the id_1 parameter to change")
	}
	if got != "id_1=9&other=1" {
		t.Fatalf("filter not applied to values: %q", got)
	}
	// A filter that does not compile skips the rule rather than matching everything.
	bad := []MatchReplaceRule{{Enabled: true, Kind: "request_parameter_value", Mode: "literal", Pattern: "1", Replacement: "9", ParamFilter: "("}}
	if out, c := applyParameterRules("id_1=1", bad, "request_parameter_value"); c || out != "id_1=1" {
		t.Fatalf("invalid filter should skip the rule: %q changed=%v", out, c)
	}
	// No filter means every parameter.
	all := []MatchReplaceRule{{Enabled: true, Kind: "request_parameter_value", Mode: "literal", Pattern: "1", Replacement: "9"}}
	if out, c := applyParameterRules("a=1&b=1", all, "request_parameter_value"); !c || out != "a=9&b=9" {
		t.Fatalf("no filter should match all: %q changed=%v", out, c)
	}
}

func TestMatchReplaceFormatsAcceptTheNewKinds(t *testing.T) {
	for _, k := range []string{"request_multipart_name", "request_multipart_value", "response_parameter_name", "response_parameter_value"} {
		if !matchReplaceKinds[k] {
			t.Errorf("kind %q rejected by import validation", k)
		}
	}
	// Round-trip through the import validator, with a filter carried along.
	raw := `{"format":"dkproxy-match-replace","version":1,"rules":[{"id":"mr-1","enabled":true,"kind":"request_multipart_name","mode":"literal","pattern":"a","replacement":"b","paramFilter":"^user"}]}`
	res, err := parseMatchReplaceImport([]byte(raw), nil, false)
	if err != nil {
		t.Fatalf("import parse failed: %v", err)
	}
	if res.Imported != 1 || res.Skipped != 0 || len(res.Rules) != 1 {
		t.Fatalf("expected 1 imported rule, got imported=%d skipped=%d rules=%d", res.Imported, res.Skipped, len(res.Rules))
	}
	if res.Rules[0].ParamFilter != "^user" {
		t.Errorf("paramFilter lost in import: %+v", res.Rules[0])
	}
}
