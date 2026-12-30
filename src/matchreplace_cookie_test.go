package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestApplyCookieRules(t *testing.T) {
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_cookie_name", Mode: "literal", Pattern: "theme", Replacement: "mode"},
		{Enabled: true, Kind: "request_cookie_value", Mode: "literal", Pattern: "old", Replacement: "new"},
		{Enabled: true, Kind: "response_cookie_name", Mode: "regex", Pattern: `^sid$`, Replacement: "sessionid"},
		{Enabled: true, Kind: "response_cookie_value", Mode: "literal", Pattern: "old", Replacement: "fresh"},
		{Enabled: false, Kind: "request_cookie_value", Mode: "literal", Pattern: "old", Replacement: "OFF"},
	}
	raw := "session=old; theme=dark; keep=a=b"
	got, c := applyCookiePairRules(raw, rules, "request_cookie_name")
	if !c || got != "session=old; mode=dark; keep=a=b" {
		t.Fatalf("request cookie name: %q changed=%v", got, c)
	}
	got, c = applyCookiePairRules(got, rules, "request_cookie_value")
	if !c || got != "session=new; mode=dark; keep=a=b" {
		t.Fatalf("request cookie value: %q changed=%v", got, c)
	}
	// Original whitespace before a changed part is preserved.
	if out, c := applyCookiePairRules(" a=1;  b=2; c=3", []MatchReplaceRule{{Enabled: true, Kind: "request_cookie_name", Mode: "literal", Pattern: "b", Replacement: "bb"}}, "request_cookie_name"); !c || out != " a=1;  bb=2; c=3" {
		t.Fatalf("cookie whitespace preservation: %q changed=%v", out, c)
	}
	if out, c := applyCookiePairRules("a=1; flag; b=2", rules, "request_cookie_name"); c || out != "a=1; flag; b=2" {
		t.Fatalf("no-match cookie header must stay byte-identical: %q changed=%v", out, c)
	}
	if out, c := applyCookiePairRules("", rules, "request_cookie_value"); c || out != "" {
		t.Fatalf("empty cookie header changed: %q", out)
	}
	// Set-Cookie: only leading name=value is rewritten; attributes preserved.
	if out, c := applySetCookieRules("sid=old; Path=/; HttpOnly; SameSite=Lax", rules, "response_cookie_value"); !c || out != "sid=fresh; Path=/; HttpOnly; SameSite=Lax" {
		t.Fatalf("set-cookie value: %q changed=%v", out, c)
	}
	if out, c := applySetCookieRules("sid=old; Path=/; HttpOnly", rules, "response_cookie_name"); !c || out != "sessionid=old; Path=/; HttpOnly" {
		t.Fatalf("set-cookie name: %q changed=%v", out, c)
	}
	if out, c := applySetCookieRules("sid=old; Path=/", rules, "request_cookie_value"); c || out != "sid=old; Path=/" {
		t.Fatalf("set-cookie side isolation: %q changed=%v", out, c)
	}
	if out, c := applySetCookieRules("not-a-pair; Path=/", rules, "response_cookie_value"); c || out != "not-a-pair; Path=/" {
		t.Fatalf("set-cookie without = must be unchanged: %q changed=%v", out, c)
	}
	if out, c := applySetCookieRules("pref=keep; Max-Age=3600", rules, "response_cookie_value"); c || out != "pref=keep; Max-Age=3600" {
		t.Fatalf("set-cookie no-match must stay raw: %q changed=%v", out, c)
	}
}

func TestMatchReplaceCookieRulesProxyAndRepeater(t *testing.T) {
	var lastCookie string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastCookie = r.Header.Get("Cookie")
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Add("Set-Cookie", "sid=old; Path=/; HttpOnly")
		w.Header().Add("Set-Cookie", "pref=old; Max-Age=3600")
		w.Header().Set("X-Other", "theme=old")
		fmt.Fprintf(w, "cookie=%s", r.Header.Get("Cookie"))
	}))
	defer origin.Close()
	rules := []MatchReplaceRule{
		{Enabled: true, Kind: "request_cookie_name", Mode: "literal", Pattern: "theme", Replacement: "mode"},
		{Enabled: true, Kind: "request_cookie_value", Mode: "literal", Pattern: "old", Replacement: "new"},
		{Enabled: true, Kind: "response_cookie_name", Mode: "regex", Pattern: `^sid$`, Replacement: "sessionid"},
		{Enabled: true, Kind: "response_cookie_value", Mode: "literal", Pattern: "old", Replacement: "fresh"},
		{Enabled: true, Kind: "response_cookie_name", Mode: "regex", Pattern: `^pref$`, Replacement: "pref2"},
	}
	settings := defaultSettings()
	settings.MatchReplace = rules
	eng, _, _ := testEngine(t, settings)
	u, _ := url.Parse(origin.URL)
	req := RepeaterRequest{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "GET", Path: "/cookies", Headers: []Header{{Name: "Cookie", Value: "session=old; theme=dark; keep=a=b"}, {Name: "X-Keep", Value: "theme=old"}}}
	flow := eng.sendRepeaterFlow(req, "repeater", true)
	if flow.Error != "" {
		t.Fatalf("send error: %s", flow.Error)
	}
	if lastCookie != "session=new; mode=dark; keep=a=b" {
		t.Fatalf("origin cookie header = %q", lastCookie)
	}
	if flow.Request.Headers[0].Value != "session=new; mode=dark; keep=a=b" {
		t.Fatalf("flow request cookie not updated: %q", flow.Request.Headers[0].Value)
	}
	if flow.Request.Headers[1].Value != "theme=old" {
		t.Fatalf("non-cookie header must not be touched: %q", flow.Request.Headers[1].Value)
	}
	if !strings.Contains(flow.Response.BodyText, "cookie=session=new; mode=dark; keep=a=b") {
		t.Fatalf("response echo should show rewritten cookie: %q", flow.Response.BodyText)
	}
	setCookies := []string{}
	for _, h := range flow.Response.Headers {
		if strings.EqualFold(h.Name, "Set-Cookie") {
			setCookies = append(setCookies, h.Value)
		}
	}
	if len(setCookies) != 2 || setCookies[0] != "sessionid=fresh; Path=/; HttpOnly" || setCookies[1] != "pref2=fresh; Max-Age=3600" {
		t.Fatalf("response Set-Cookie rewrite wrong: %v", setCookies)
	}
	if headerValue(flow.Response.Headers, "X-Other") != "theme=old" {
		t.Fatalf("non-Set-Cookie response header touched: %q", headerValue(flow.Response.Headers, "X-Other"))
	}

	// Direct flow + in-scope-only check.
	direct := Flow{InScope: false, Request: messageFromBytes([]Header{{Name: "Cookie", Value: "session=old; theme=dark"}}, nil), Response: messageFromBytes([]Header{{Name: "Set-Cookie", Value: "sid=old; Path=/; Secure"}}, nil), HasResponse: true}
	applyRequestMatchReplace(&direct, rules, false)
	applyResponseMatchReplace(&direct, rules, false)
	if direct.Request.Headers[0].Value != "session=new; mode=dark" || direct.Response.Headers[0].Value != "sessionid=fresh; Path=/; Secure" {
		t.Fatalf("direct cookie rewrite wrong: %q / %q", direct.Request.Headers[0].Value, direct.Response.Headers[0].Value)
	}
	skip := Flow{InScope: false, Request: messageFromBytes([]Header{{Name: "Cookie", Value: "session=old; theme=dark"}}, nil), Response: messageFromBytes([]Header{{Name: "Set-Cookie", Value: "sid=old; Path=/"}}, nil), HasResponse: true}
	if applyRequestMatchReplace(&skip, rules, true) || applyResponseMatchReplace(&skip, rules, true) || skip.Request.Headers[0].Value != "session=old; theme=dark" || skip.Response.Headers[0].Value != "sid=old; Path=/" {
		t.Fatalf("in-scope-only should skip cookie rules: %q / %q", skip.Request.Headers[0].Value, skip.Response.Headers[0].Value)
	}
}
