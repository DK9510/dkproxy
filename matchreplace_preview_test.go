package main

import (
	"strings"
	"testing"
	"time"
)

// R79 P61 — the rule dialog's preview must run the real engine, not a JS copy of it.

const mrSampleRequest = "POST /update HTTP/2\n" +
	"Host: example.com\n" +
	"Content-Type: application/json\n" +
	"User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64)\n" +
	"Content-Length: 34\n" +
	"\n" +
	"{\n" +
	"  \"key1\": \"value1\",\n" +
	"  \"key2\": \"value2\"\n" +
	"}"

const mrSampleResponse = "HTTP/1.1 200 OK\n" +
	"Content-Type: application/json\n" +
	"Cache-Control: no-store\n" +
	"\n" +
	"{\"status\":\"ok\",\"user\":\"guest\"}"

func TestPreviewMatchReplaceRequestHeaderRegex(t *testing.T) {
	a := &App{}
	res, err := a.PreviewMatchReplace("request_header", "regex", "^User-Agent:.*$",
		"User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", "", "", mrSampleRequest)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !res.Changed {
		t.Fatalf("preview reported no change: %+v", res)
	}
	if !strings.Contains(res.Output, "User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)") {
		t.Fatalf("replacement missing from preview output:\n%s", res.Output)
	}
	if strings.Contains(res.Output, "Windows NT") {
		t.Fatalf("original User-Agent survived:\n%s", res.Output)
	}
	if !strings.HasPrefix(res.Output, "POST /update HTTP/2\nHost: example.com\n") {
		t.Fatalf("other lines were disturbed:\n%s", res.Output)
	}
	if !strings.Contains(res.Output, "\n\n{\n  \"key1\": \"value1\",") {
		t.Fatalf("body was disturbed:\n%s", res.Output)
	}
}

func TestPreviewMatchReplaceBlankMatchRemovesHeader(t *testing.T) {
	a := &App{}
	res, err := a.PreviewMatchReplace("request_header", "regex", "^Content-Length:.*$", "", "", "", mrSampleRequest)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !res.Changed || strings.Contains(res.Output, "Content-Length") {
		t.Fatalf("blank replacement should remove the header: changed=%v\n%s", res.Changed, res.Output)
	}
}

func TestPreviewMatchReplaceBlankMatchAddsHeader(t *testing.T) {
	a := &App{}
	first, err := a.PreviewMatchReplace("request_header", "regex", "", "X-Added: yes", "", "", mrSampleRequest)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !first.Changed || !strings.Contains(first.Output, "X-Added: yes") {
		t.Fatalf("blank match + header replacement should add the header: %+v", first)
	}
	if !strings.Contains(first.Note, "added as a new header") {
		t.Fatalf("note should explain the add: %q", first.Note)
	}
	// idempotent: running the same rule again (engine, not preview) must not duplicate it
	flow := flowFromRequestSample("POST /update HTTP/2", []Header{{"Host", "example.com"}}, "")
	rule := MatchReplaceRule{Enabled: true, Kind: "request_header", Mode: "regex", Replacement: "X-Added: yes"}
	applyRequestMatchReplace(flow, []MatchReplaceRule{rule}, false)
	applyRequestMatchReplace(flow, []MatchReplaceRule{rule}, false)
	n := 0
	for _, h := range flow.Request.Headers {
		if strings.EqualFold(h.Name, "X-Added") {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("the add-header rule should stay idempotent, found %d X-Added headers", n)
	}
}

func TestPreviewMatchReplaceResponseBodyAndStatus(t *testing.T) {
	a := &App{}
	res, err := a.PreviewMatchReplace("response_body", "literal", "guest", "admin", "", "", mrSampleResponse)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !res.Changed || !strings.Contains(res.Output, `"user":"admin"`) {
		t.Fatalf("literal body replace failed: %+v", res)
	}
	if !strings.HasPrefix(res.Output, "HTTP/1.1 200 OK\nContent-Type: application/json\n") {
		t.Fatalf("response head disturbed:\n%s", res.Output)
	}
	st, err := a.PreviewMatchReplace("response_first_line", "regex", "^HTTP/1\\.1 200 OK$", "HTTP/1.1 418 I am a teapot", "", "", mrSampleResponse)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !st.Changed || !strings.HasPrefix(st.Output, "HTTP/1.1 418 ") {
		t.Fatalf("status line replace failed: %+v", st)
	}
}

func TestPreviewMatchReplaceJSONAndParamKinds(t *testing.T) {
	a := &App{}
	js, err := a.PreviewMatchReplace("request_json_value", "literal", "value1", "patched", "", "", mrSampleRequest)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !js.Changed || !strings.Contains(js.Output, `"key1":"patched"`) {
		t.Fatalf("json value rule failed: %+v", js)
	}
	q := "GET /search?q=old&page=2 HTTP/1.1\nHost: example.com\n\n"
	pr, err := a.PreviewMatchReplace("request_parameter_value", "literal", "old", "new", "^q$", "", q)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !pr.Changed || !strings.Contains(pr.Output, "q=new") || !strings.Contains(pr.Output, "page=2") {
		t.Fatalf("parameter value rule failed: %+v", pr)
	}
}

func TestPreviewMatchReplaceInvalidRegexReportsIt(t *testing.T) {
	a := &App{}
	res, err := a.PreviewMatchReplace("request_header", "regex", "(", "X", "", "", mrSampleRequest)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if res.Changed {
		t.Fatalf("an invalid regex must not change anything: %+v", res)
	}
	if !strings.Contains(res.Note, "does not compile") {
		t.Fatalf("note should name the regex error: %q", res.Note)
	}
	if res.Output != mrSampleRequest {
		t.Fatalf("output should be the untouched sample")
	}
}

func TestPreviewMatchReplaceWebSocket(t *testing.T) {
	a := &App{}
	res, err := a.PreviewMatchReplace("ws_to_server", "literal", "secret", "[redacted]", "", "", `{"token":"secret","n":1}`)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !res.Changed || res.Output != `{"token":"[redacted]","n":1}` {
		t.Fatalf("ws preview wrong: %+v", res)
	}
	noMatch, err := a.PreviewMatchReplace("ws_to_client", "literal", "nothing", "x", "", "", "hello")
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if noMatch.Changed || noMatch.Note == "" {
		t.Fatalf("a non-matching ws rule should report why: %+v", noMatch)
	}
}

func TestPreviewMatchReplaceEmptySample(t *testing.T) {
	a := &App{}
	if _, err := a.PreviewMatchReplace("request_header", "regex", "^X:.*$", "X: y", "", "", "   "); err == nil {
		t.Fatalf("an empty sample should be refused")
	}
}

// ---- Script mode ---------------------------------------------------------

func TestScriptModeRewritesTraffic(t *testing.T) {
	rules := []MatchReplaceRule{{
		Enabled: true, Kind: "request_header", Mode: "script",
		Script: `return text.replace(/^User-Agent:.*$/, "User-Agent: scripted/" + text.length);`,
	}}
	flow := flowFromRequestSample("GET / HTTP/1.1", []Header{{"Host", "example.com"}, {"User-Agent", "curl/8"}}, "")
	if !applyRequestMatchReplace(flow, rules, false) {
		t.Fatalf("script rule did not change the request")
	}
	got := headerValue(flow.Request.Headers, "User-Agent")
	if !strings.HasPrefix(got, "scripted/") {
		t.Fatalf("script output wrong: %q", got)
	}
	body := []MatchReplaceRule{{Enabled: true, Kind: "request_body", Mode: "script", Script: "return text.toUpperCase();"}}
	flow2 := flowFromRequestSample("POST /x HTTP/1.1", []Header{{"Host", "e"}}, "abc")
	if !applyRequestMatchReplace(flow2, body, false) || flow2.Request.BodyText != "ABC" {
		t.Fatalf("body script failed: %q", flow2.Request.BodyText)
	}
}

func TestScriptModeBrokenScriptLeavesTextAlone(t *testing.T) {
	if out, changed := applyScriptRule("hello", MatchReplaceRule{Enabled: true, Mode: "script", Script: "throw new Error('boom')"}); changed || out != "hello" {
		t.Fatalf("a throwing script must not change the text: %q %v", out, changed)
	}
	if out, changed := applyScriptRule("hello", MatchReplaceRule{Enabled: true, Mode: "script", Script: "return (((;"}); changed || out != "hello" {
		t.Fatalf("a script that does not compile must not change the text: %q %v", out, changed)
	}
	if out, changed := applyScriptRule("hello", MatchReplaceRule{Enabled: true, Mode: "script", Script: "text.length"}); changed || out != "hello" {
		t.Fatalf("returning a number must not rewrite the text: %q %v", out, changed)
	}
}

func TestScriptModeIsInterruptedWhenItLoops(t *testing.T) {
	start := time.Now()
	out, changed := applyScriptRule("hello", MatchReplaceRule{Enabled: true, Mode: "script", Script: "while (true) {}"})
	elapsed := time.Since(start)
	if changed || out != "hello" {
		t.Fatalf("an endless script must leave the text alone: %q %v", out, changed)
	}
	if elapsed > 3*time.Second {
		t.Fatalf("the script budget did not interrupt the loop: %v", elapsed)
	}
}

func TestScriptModeWebSocket(t *testing.T) {
	rules := []MatchReplaceRule{{Enabled: true, Kind: "ws_to_server", Mode: "script", Script: `return text.replace(/token=[^&]+/, "token=***");`}}
	out, changed := applyWSMatchReplace("to_server", 0x1, []byte("user=bob&token=abc"), rules)
	if !changed || string(out) != "user=bob&token=***" {
		t.Fatalf("ws script wrong: %q %v", out, changed)
	}
}

func TestPreviewScriptMode(t *testing.T) {
	a := &App{}
	res, err := a.PreviewMatchReplace("request_header", "script", "", "",
		"", `return text.replace(/^User-Agent:.*$/, "User-Agent: from-script");`, mrSampleRequest)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if !res.Changed || !strings.Contains(res.Output, "User-Agent: from-script") {
		t.Fatalf("script preview failed: %+v", res)
	}
	bad, err := a.PreviewMatchReplace("request_header", "script", "", "", "", "return (((;", mrSampleRequest)
	if err != nil {
		t.Fatalf("preview error: %v", err)
	}
	if bad.Changed || !strings.Contains(bad.Note, "does not compile") {
		t.Fatalf("broken script preview should explain itself: %+v", bad)
	}
}
