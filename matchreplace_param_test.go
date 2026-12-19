package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestApplyParameterRules(t *testing.T) {
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_parameter_name", Mode: "literal", Pattern: "q", Replacement: "query"},
		{Enabled: true, Kind: "request_parameter_value", Mode: "literal", Pattern: "hello world", Replacement: "hi there"},
	}
	got, changed := applyParameterRules("q=hello+world&keep=a%20b&flag", rules, "request_parameter_name")
	if !changed || got != "query=hello+world&keep=a%20b&flag" {
		t.Fatalf("name rule: changed=%v got=%q", changed, got)
	}
	got, changed = applyParameterRules(got, rules, "request_parameter_value")
	if !changed || got != "query=hi+there&keep=a%20b&flag" {
		t.Fatalf("value rule: changed=%v got=%q", changed, got)
	}
	// untouched parameters keep their raw encoding even when rules exist
	if out, changed := applyParameterRules("a=a%20b&c=1%2F2", rules, "request_parameter_value"); changed || out != "a=a%20b&c=1%2F2" {
		t.Fatalf("untouched raw encoding changed: %q changed=%v", out, changed)
	}
	// regex capture refs in parameter name
	rr := []MatchReplaceRule{{Enabled: true, Kind: "request_parameter_name", Mode: "regex", Pattern: "^(id)(\\d+)$", Replacement: "item_$2"}}
	if out, changed := applyParameterRules("id42=x&other=y", rr, "request_parameter_name"); !changed || out != "item_42=x&other=y" {
		t.Fatalf("regex name rule: %q changed=%v", out, changed)
	}
	// disabled and empty rules are ignored
	off := []MatchReplaceRule{{Enabled: false, Kind: "request_parameter_value", Mode: "literal", Pattern: "x", Replacement: "y"}}
	if out, changed := applyParameterRules("k=x", off, "request_parameter_value"); changed || out != "k=x" {
		t.Fatalf("disabled rule applied: %q", out)
	}
	if out, changed := applyParameterRules("", rules, "request_parameter_value"); changed || out != "" {
		t.Fatalf("empty raw should be unchanged: %q", out)
	}
	// invalid percent escapes are tolerated
	if out, _ := applyParameterRules("bad=%zz&q=ok", rules, "request_parameter_name"); out != "bad=%zz&query=ok" {
		t.Fatalf("invalid escape handling wrong: %q", out)
	}
}

func TestMatchReplaceParameterRulesRepeaterAndProxy(t *testing.T) {
	var lastPath, lastBody, lastCT string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		lastPath, lastBody, lastCT = r.URL.RequestURI(), string(b), r.Header.Get("Content-Type")
		fmt.Fprintf(w, "echo path=%s body=%s ct=%s", lastPath, lastBody, lastCT)
	}))
	defer origin.Close()
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_parameter_name", Mode: "literal", Pattern: "q", Replacement: "query"},
		{Enabled: true, Kind: "request_parameter_value", Mode: "regex", Pattern: "old", Replacement: "new"},
	}
	settings := defaultSettings()
	settings.MatchReplace = rules
	eng, store, _ := testEngine(t, settings)
	u, _ := url.Parse(origin.URL)
	req := RepeaterRequest{
		Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "POST",
		Path:     "/search?q=old+value&keep=a%20b",
		Headers:  []Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}},
		BodyText: "token=oldsecret&user=bob",
	}
	flow := eng.sendRepeaterFlow(req, "repeater", true)
	if flow.Error != "" {
		t.Fatalf("repeater send error: %s", flow.Error)
	}
	if flow.Path != "/search?query=new+value&keep=a%20b" {
		t.Fatalf("flow.Path not rewritten: %q", flow.Path)
	}
	if flow.URL != origin.URL+"/search?query=new+value&keep=a%20b" {
		t.Fatalf("flow.URL not rebuilt: %q", flow.URL)
	}
	if flow.Request.BodyText != "token=newsecret&user=bob" || flow.Request.BodyLen != len("token=newsecret&user=bob") {
		t.Fatalf("flow request body not rewritten: %q len=%d", flow.Request.BodyText, flow.Request.BodyLen)
	}
	if lastPath != "/search?query=new+value&keep=a%20b" {
		t.Fatalf("origin path = %q", lastPath)
	}
	if lastBody != "token=newsecret&user=bob" {
		t.Fatalf("origin body = %q", lastBody)
	}
	if !strings.Contains(string(flow.Response.Bytes()), "echo path=/search?query=new+value&keep=a%20b body=token=newsecret&user=bob") {
		t.Fatalf("origin echo response unexpected: %q", flow.Response.Bytes())
	}
	if _, total, _ := store.ListFlows(10, 0, ""); total != 1 {
		t.Fatalf("persisted flow count = %d", total)
	}

	// JSON body parameters are not touched by parameter rules; URL query still is.
	jsonReq := RepeaterRequest{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "POST", Path: "/json?q=old&keep=1", Headers: []Header{{Name: "Content-Type", Value: "application/json"}}, BodyText: `{"q":"old","keep":"a"}`}
	jf := eng.sendRepeaterFlow(jsonReq, "repeater", false)
	if jf.Path != "/json?query=new&keep=1" || jf.Request.BodyText != `{"q":"old","keep":"a"}` {
		t.Fatalf("JSON request handling wrong: path=%q body=%q", jf.Path, jf.Request.BodyText)
	}

	// Direct flow application (Proxy pipeline path) and in-scope-only behaviour.
	headers := []Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}}
	f := Flow{Scheme: "http", Host: "example.test", Port: 80, Method: "POST", Path: "/p?q=old&keep=a%20b", HTTPVersion: "HTTP/1.1", InScope: false, Request: messageFromBytes(headers, []byte("token=old&x=1"))}
	applyRequestMatchReplace(&f, rules, false)
	if f.Path != "/p?query=new&keep=a%20b" || f.Request.BodyText != "token=new&x=1" || f.URL != "http://example.test/p?query=new&keep=a%20b" {
		t.Fatalf("direct flow rewrite wrong: path=%q body=%q url=%q", f.Path, f.Request.BodyText, f.URL)
	}
	f2 := Flow{Scheme: "http", Host: "example.test", Port: 80, Method: "POST", Path: "/p?q=old", HTTPVersion: "HTTP/1.1", InScope: false, Request: messageFromBytes(headers, []byte("token=old"))}
	if applyRequestMatchReplace(&f2, rules, true) || f2.Path != "/p?q=old" || f2.Request.BodyText != "token=old" {
		t.Fatalf("in-scope-only should skip out-of-scope flow: path=%q body=%q", f2.Path, f2.Request.BodyText)
	}

	// Parameter rules are request-only: response body is never rewritten by them.
	rflow := Flow{InScope: true, HasResponse: true, Request: messageFromBytes(nil, nil), Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}}, []byte("q=old&token=old"))}
	if applyResponseMatchReplace(&rflow, rules, false) {
		t.Fatalf("request parameter rules must not alter responses: %q", rflow.Response.Bytes())
	}
}
