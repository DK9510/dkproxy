package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// TestInterceptRulesEval covers R66 conditional interception rule evaluation in isolation:
// match types, relationship (matches / does not match), case-insensitive regex + literal fallback,
// ordered AND/OR combination, disabled rules and the empty-rules default.
func TestInterceptRulesEval(t *testing.T) {
	flow := Flow{
		Scheme: "https", Host: "api.example.test", Port: 443, Method: "POST", Path: "/admin/login.php?x=1",
		URL: "https://api.example.test/admin/login.php?x=1", Status: 404, Mime: "application/json",
		InScope: true, Edited: true, Intercepted: true,
		Request:  messageFromBytes([]Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}, {Name: "X-Token", Value: "abc123"}, {Name: "Cookie", Value: "sid=1"}}, []byte("a=1")),
		Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "application/json; charset=utf-8"}, {Name: "X-Powered-By", Value: "Test"}}, []byte(`{}`)),
	}
	ok := func(rule InterceptRule, dir string) bool {
		return interceptRuleMatches(rule, &flow, dir)
	}
	yes := func(label string, r InterceptRule, dir string) {
		t.Helper()
		if !ok(r, dir) {
			t.Fatalf("%s: expected match for %+v", label, r)
		}
	}
	no := func(label string, r InterceptRule, dir string) {
		t.Helper()
		if ok(r, dir) {
			t.Fatalf("%s: expected NO match for %+v", label, r)
		}
	}
	// URL regex (case-insensitive) + literal fallback.
	yes("url regex", InterceptRule{MatchType: "url", Relationship: "matches", Condition: `/ADMIN/login\.php`}, "request")
	no("url regex miss", InterceptRule{MatchType: "url", Relationship: "matches", Condition: `^/admin`}, "request")
	yes("url literal", InterceptRule{MatchType: "url", Relationship: "matches", Condition: "API.EXAMPLE.TEST/admin"}, "request")
	// Host, path, method, extension, status.
	yes("host", InterceptRule{MatchType: "host", Relationship: "matches", Condition: `^api\.example\.test$`}, "request")
	no("host miss", InterceptRule{MatchType: "host", Relationship: "matches", Condition: `other\.test`}, "request")
	yes("path", InterceptRule{MatchType: "path", Relationship: "matches", Condition: `/login\.php`}, "request")
	yes("method", InterceptRule{MatchType: "method", Relationship: "matches", Condition: `^post$`}, "request")
	no("method miss", InterceptRule{MatchType: "method", Relationship: "matches", Condition: `^GET$`}, "request")
	yes("extension", InterceptRule{MatchType: "file_extension", Relationship: "matches", Condition: `^PHP$`}, "request")
	no("extension miss", InterceptRule{MatchType: "file_extension", Relationship: "matches", Condition: `^js$`}, "request")
	yes("status", InterceptRule{MatchType: "status", Relationship: "matches", Condition: `404`}, "response")
	no("status miss", InterceptRule{MatchType: "status", Relationship: "matches", Condition: `^2\d\d$`}, "response")
	// Content-Type: response direction uses the response header; request direction the request header.
	yes("response content-type", InterceptRule{MatchType: "content_type", Relationship: "matches", Condition: `application/json`}, "response")
	no("response content-type miss", InterceptRule{MatchType: "content_type", Relationship: "matches", Condition: `text/html`}, "response")
	yes("request content-type", InterceptRule{MatchType: "content_type", Relationship: "matches", Condition: `x-www-form-urlencoded`}, "request")
	// Header: response vs request.
	yes("response header", InterceptRule{MatchType: "header", Relationship: "matches", Condition: `^X-Powered-By:\s*Test$`}, "response")
	no("response header miss", InterceptRule{MatchType: "header", Relationship: "matches", Condition: `X-Token`}, "response")
	yes("request header", InterceptRule{MatchType: "header", Relationship: "matches", Condition: `^X-Token:\s*ABC123`}, "request")
	// Boolean states.
	yes("in_scope", InterceptRule{MatchType: "in_scope", Relationship: "matches"}, "request")
	yes("was_modified", InterceptRule{MatchType: "was_modified", Relationship: "matches"}, "request")
	yes("was_intercepted", InterceptRule{MatchType: "was_intercepted", Relationship: "matches"}, "response")
	// does_not_match negates the underlying match.
	yes("does_not_match", InterceptRule{MatchType: "method", Relationship: "does_not_match", Condition: `GET`}, "request")
	no("does_not_match negation", InterceptRule{MatchType: "method", Relationship: "does_not_match", Condition: `POST`}, "request")

	// Ordered AND/OR expression evaluation.
	andRules := []InterceptRule{
		{Enabled: true, MatchType: "host", Relationship: "matches", Condition: `example\.test`},
		{Enabled: true, Operator: "and", MatchType: "method", Relationship: "matches", Condition: `POST`},
	}
	if !interceptRulesAllow(&flow, andRules, "request") {
		t.Fatalf("AND: host + POST should match")
	}
	andMiss := []InterceptRule{andRules[0], {Enabled: true, Operator: "and", MatchType: "method", Relationship: "matches", Condition: `GET`}}
	if interceptRulesAllow(&flow, andMiss, "request") {
		t.Fatalf("AND: host + GET should not match")
	}
	orRules := []InterceptRule{
		{Enabled: true, MatchType: "host", Relationship: "matches", Condition: `nope\.test`},
		{Enabled: true, Operator: "or", MatchType: "method", Relationship: "matches", Condition: `POST`},
	}
	if !interceptRulesAllow(&flow, orRules, "request") {
		t.Fatalf("OR: host miss OR POST should match")
	}
	orMiss := []InterceptRule{orRules[0], {Enabled: true, Operator: "or", MatchType: "method", Relationship: "matches", Condition: `GET`}}
	if interceptRulesAllow(&flow, orMiss, "request") {
		t.Fatalf("OR: both miss should not match")
	}
	// Disabled rules are skipped; no enabled rules => allow (old behaviour).
	disabled := []InterceptRule{{Enabled: false, MatchType: "host", Relationship: "matches", Condition: `never\.test`}}
	if !interceptRulesAllow(&flow, disabled, "request") {
		t.Fatalf("disabled rule should be skipped and default to allow")
	}
	if !interceptRulesAllow(&flow, nil, "request") || !interceptRulesAllow(&flow, []InterceptRule{}, "response") {
		t.Fatalf("empty rule list should allow interception")
	}
	// Disabled rule in the middle does not break combination: host(match) AND [disabled] OR method(match).
	mixed := []InterceptRule{
		{Enabled: true, MatchType: "host", Relationship: "matches", Condition: `example\.test`},
		{Enabled: false, Operator: "and", MatchType: "method", Relationship: "matches", Condition: `GET`},
		{Enabled: true, Operator: "or", MatchType: "method", Relationship: "matches", Condition: `GET`},
	}
	if !interceptRulesAllow(&flow, mixed, "request") {
		t.Fatalf("disabled middle rule should be skipped: host match OR GET => true")
	}

	// normalizeInterceptRules: unknown types dropped, defaults applied.
	n := normalizeInterceptRules([]InterceptRule{
		{MatchType: "url", Condition: " x "},
		{MatchType: "bogus"},
		{Operator: "OR", MatchType: "host", Relationship: "does not match", Condition: "y"},
	})
	if len(n) != 2 {
		t.Fatalf("normalize should drop unknown match type, got %d: %+v", len(n), n)
	}
	if n[0].Operator != "and" || n[0].Relationship != "matches" || n[0].Condition != "x" {
		t.Fatalf("normalize defaults wrong: %+v", n[0])
	}
	if n[1].Operator != "or" || n[1].Relationship != "does_not_match" {
		t.Fatalf("normalize operator/relationship wrong: %+v", n[1])
	}
}

// TestInterceptRulesThroughProxy covers R66 end-to-end: with request interception on plus a
// URL rule only the matching request is held; with response interception on plus a status rule
// only the matching response is held; non-matching traffic flows straight through.
func TestInterceptRulesThroughProxy(t *testing.T) {
	eng, _, _ := testEngine(t, defaultSettings())
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/holder", "/holdme":
			fmt.Fprint(w, "origin path="+r.URL.Path)
		case "/notfound":
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, "missing")
		default:
			fmt.Fprint(w, "ok path="+r.URL.Path)
		}
	}))
	defer origin.Close()
	client := proxyClient(t, eng.Addr(), nil)

	// --- requests: rule URL matches /holdme only ---
	s := eng.Settings()
	s.InterceptRequests = true
	s.InterceptInScopeOnly = false
	s.InterceptRequestRules = []InterceptRule{{Enabled: true, MatchType: "url", Relationship: "matches", Condition: `/holdme$`}}
	eng.UpdateSettings(s)

	// non-matching request passes without being held
	resp, err := client.Get(origin.URL + "/pass")
	if err != nil {
		t.Fatalf("non-matching request failed: %v", err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(b), "ok path=/pass") {
		t.Fatalf("non-matching request should pass through unheld: %d %q", resp.StatusCode, b)
	}
	if list := eng.PendingIntercepts(); len(list) != 0 {
		t.Fatalf("non-matching request should not be held: %+v", list)
	}

	// matching request is held; resume it
	done := make(chan string, 1)
	go func() {
		r, err := client.Get(origin.URL + "/holdme")
		if err != nil {
			done <- "ERR " + err.Error()
			return
		}
		bb, _ := io.ReadAll(r.Body)
		r.Body.Close()
		done <- string(bb)
	}()
	p := waitIntercept(t, eng)
	if p.Direction != "request" || !strings.HasSuffix(p.Flow.Path, "/holdme") {
		t.Fatalf("matching request should be held: %+v", p)
	}
	if err := eng.ResolveIntercept(p.ID, "resume", p.Flow); err != nil {
		t.Fatalf("resume held request: %v", err)
	}
	if got := <-done; !strings.Contains(got, "origin path=/holdme") {
		t.Fatalf("resumed request response wrong: %q", got)
	}

	// --- responses: rule status 404 matches /notfound only ---
	s = eng.Settings()
	s.InterceptRequests = false
	s.InterceptRequestRules = nil
	s.InterceptResponses = true
	s.InterceptResponseRules = []InterceptRule{{Enabled: true, MatchType: "status", Relationship: "matches", Condition: `^404$`}}
	eng.UpdateSettings(s)

	// 200 response passes unheld
	resp, err = client.Get(origin.URL + "/ok")
	if err != nil {
		t.Fatalf("200 request failed: %v", err)
	}
	io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || len(eng.PendingIntercepts()) != 0 {
		t.Fatalf("200 response should pass unheld (status=%d pending=%d)", resp.StatusCode, len(eng.PendingIntercepts()))
	}

	// 404 response is held with Direction response; resume → client gets 404
	done2 := make(chan int, 1)
	go func() {
		r, err := client.Get(origin.URL + "/notfound")
		if err != nil {
			done2 <- -1
			return
		}
		io.Copy(io.Discard, r.Body)
		r.Body.Close()
		done2 <- r.StatusCode
	}()
	p2 := waitIntercept(t, eng)
	if p2.Direction != "response" || p2.Flow.Status != 404 {
		t.Fatalf("404 response should be held as a response: %+v", p2)
	}
	edited := p2.Flow
	edited.Response = messageFromBytes(edited.Response.Headers, []byte("edited by intercept"))
	if err := eng.ResolveIntercept(p2.ID, "resume", edited); err != nil {
		t.Fatalf("resume held response: %v", err)
	}
	if st := <-done2; st != 404 {
		t.Fatalf("resumed response status should be 404, got %d", st)
	}

	// --- was_intercepted response rule: request held first sets Intercepted, then the response rule matches ---
	s = eng.Settings()
	s.InterceptRequests = true
	s.InterceptRequestRules = []InterceptRule{{Enabled: true, MatchType: "method", Relationship: "matches", Condition: `POST`}}
	s.InterceptResponses = true
	s.InterceptResponseRules = []InterceptRule{{Enabled: true, MatchType: "was_intercepted", Relationship: "matches"}}
	eng.UpdateSettings(s)
	done3 := make(chan string, 1)
	go func() {
		r, err := client.Post(origin.URL+"/holder", "text/plain", strings.NewReader("x"))
		if err != nil {
			done3 <- "ERR " + err.Error()
			return
		}
		bb, _ := io.ReadAll(r.Body)
		r.Body.Close()
		done3 <- string(bb)
	}()
	pr := waitIntercept(t, eng)
	if pr.Direction != "request" {
		t.Fatalf("expected request held first: %+v", pr)
	}
	if err := eng.ResolveIntercept(pr.ID, "resume", pr.Flow); err != nil {
		t.Fatalf("resume request: %v", err)
	}
	// Wait for the resumed request to leave the pending list before waiting for the response hold.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(eng.PendingIntercepts()) == 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	pr2 := waitIntercept(t, eng)
	if pr2.Direction != "response" {
		t.Fatalf("expected response held after request was intercepted: %+v", pr2)
	}
	if err := eng.ResolveIntercept(pr2.ID, "resume", pr2.Flow); err != nil {
		t.Fatalf("resume response: %v", err)
	}
	if got := <-done3; !strings.Contains(got, "origin path=/holder") {
		t.Fatalf("expected final response body: %q", got)
	}
}
