package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// R79 P24 — Param Miner: the embedded port of burpsuite/param-miner. The fixture origin only
// changes its response when one of three specific names is present, so the engine has to find
// exactly those and report nothing else.
func TestParamMinerFindsHiddenNames(t *testing.T) {
	hasCookie := func(r *http.Request, name string) bool {
		for _, c := range r.Cookies() {
			if c.Name == name {
				return true
			}
		}
		return false
	}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Query().Get("debug") != "":
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "debug mode enabled: verbose trace output for development (longer body)")
		case r.Header.Get("X-Forwarded-Host") != "":
			w.WriteHeader(http.StatusMovedPermanently)
			fmt.Fprint(w, "moved")
		case hasCookie(r, "admin"):
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "admin session recognised")
		default:
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "base")
		}
	}))
	defer origin.Close()
	u, _ := url.Parse(origin.URL)
	port := 0
	fmt.Sscanf(u.Port(), "%d", &port)

	a := agentTestApp(t)
	store := a.store
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: u.Hostname(), Port: port, Method: "GET", Path: "/it", Status: 200, URL: origin.URL + "/it"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: u.Host}, {Name: "Cookie", Value: "sess=abc"}}, nil)
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("base"))
	f.HasResponse = true
	f.InScope = true
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}

	res, err := a.ParamMineFlow(f.ID, "")
	if err != nil {
		t.Fatalf("ParamMineFlow: %v", err)
	}
	if res.Error != "" {
		t.Fatalf("engine error: %s", res.Error)
	}
	if res.BaselineStatus != 200 || res.BaselineLength != 4 {
		t.Fatalf("baseline wrong: %d %d B", res.BaselineStatus, res.BaselineLength)
	}
	if len(res.Kinds) != 4 {
		t.Fatalf("default run should test all four kinds (params, bodyparams, cookies, headers), got %v", res.Kinds)
	}
	if res.Tested < 100 {
		t.Fatalf("expected the wordlists to be probed, tested=%d", res.Tested)
	}
	got := map[string]ParamMineHit{}
	for _, h := range res.Hits {
		got[h.Kind+":"+h.Name] = h
	}
	for _, want := range []string{"param:debug", "header:X-Forwarded-Host", "cookie:admin"} {
		h, ok := got[want]
		if !ok {
			t.Fatalf("Param Miner missed %s; hits=%v", want, keysOf(got))
		}
		if !h.Confirmed {
			t.Fatalf("%s should be confirmed by the re-test: %+v", want, h)
		}
		if h.ProbeFlowID == 0 {
			t.Fatalf("%s should keep its probe flow: %+v", want, h)
		}
		if h.Evidence == "" {
			t.Fatalf("%s has no evidence", want)
		}
	}
	for _, false_positive := range []string{"param:zzzznotaparam", "cookie:zzzz", "header:X-Zzzz"} {
		if _, bad := got[false_positive]; bad {
			t.Fatalf("reported a non-existent name: %s", false_positive)
		}
	}
	if len(res.Hits) != 3 {
		t.Fatalf("fixture only has 3 hidden names, engine reported %d: %v", len(res.Hits), keysOf(got))
	}
	if res.Issues != 3 {
		t.Fatalf("expected 3 new issues, got %d", res.Issues)
	}

	// the confirmed probe flow is a real stored flow with the candidate attached
	pf, err := store.GetFlow(got["param:debug"].ProbeFlowID)
	if err != nil {
		t.Fatalf("probe flow missing: %v", err)
	}
	if !strings.Contains(pf.Path, "debug=dk") || pf.Source != "param-miner" {
		t.Fatalf("probe flow wrong: source=%s path=%s", pf.Source, pf.Path)
	}

	// every probe is logged like Repeater/Intruder traffic: source "param-miner" + a note
	logged, loggedTotal, lerr := store.ListFlowsBySource("param-miner", 2000, 0, "")
	if lerr != nil {
		t.Fatal(lerr)
	}
	if loggedTotal < res.Tested {
		t.Fatalf("every probe must be logged: tested=%d logged=%d", res.Tested, loggedTotal)
	}
	noted := 0
	for _, lf := range logged {
		if strings.HasPrefix(lf.Note, "Param Miner probe — ") || strings.HasPrefix(lf.Note, "Param Miner HIT — ") {
			noted++
		}
	}
	if noted < res.Tested {
		t.Fatalf("probe flows must carry a Param Miner note: noted=%d of %d", noted, res.Tested)
	}
	hitNote := ""
	for _, lf := range logged {
		if lf.ID == got["param:debug"].ProbeFlowID {
			hitNote = lf.Note
		}
	}
	if !strings.Contains(hitNote, "Param Miner HIT — param debug") {
		t.Fatalf("a confirmed hit must be annotated in the Logger: %q", hitNote)
	}

	// issues landed in Target → Issues with the parameter named
	issues, total, err := store.ListIssues(IssueFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if total < 3 {
		t.Fatalf("expected the issues in the store, total=%d", total)
	}
	found := map[string]string{}
	for _, is := range issues {
		if is.Kind == "param-miner" {
			found[is.CheckID+"|"+is.Parameter] = is.Title
		}
	}
	for _, want := range []string{"param-miner-param|debug", "param-miner-cookie|admin", "param-miner-header|X-Forwarded-Host"} {
		if _, ok := found[want]; !ok {
			t.Fatalf("issue %s missing; have %v", want, found)
		}
	}

	// a second run must not duplicate the issues (fingerprint dedupe)
	again, err := a.ParamMineFlow(f.ID, "params")
	if err != nil {
		t.Fatal(err)
	}
	if again.Issues != 0 {
		t.Fatalf("re-running should not add issues, got %d", again.Issues)
	}
	if len(again.Hits) != 1 || again.Hits[0].Name != "debug" {
		t.Fatalf("params-only run should find just debug: %+v", again.Hits)
	}
	if len(again.Kinds) != 1 || again.Kinds[0] != "params" {
		t.Fatalf("kinds filter wrong: %v", again.Kinds)
	}
}

func keysOf(m map[string]ParamMineHit) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestParamMinerRequestBuilding(t *testing.T) {
	base := RepeaterRequest{Scheme: "http", Host: "a.test", Port: 80, Method: "GET", Path: "/x", Headers: []Header{{Name: "Host", Value: "a.test"}, {Name: "Cookie", Value: "a=1"}}}

	q := paramMinerProbeRequest(base, "params", "debug", "n1")
	if q.Path != "/x?debug=n1" {
		t.Fatalf("query probe wrong: %s", q.Path)
	}
	if len(base.Headers) != 2 || base.Path != "/x" {
		t.Fatalf("baseline request was mutated: %+v", base)
	}
	q2 := paramMinerProbeRequest(RepeaterRequest{Path: "/x?a=1"}, "params", "debug", "n2")
	if q2.Path != "/x?a=1&debug=n2" {
		t.Fatalf("query probe with existing query wrong: %s", q2.Path)
	}
	c := paramMinerProbeRequest(base, "cookies", "admin", "n3")
	if c.Headers[1].Value != "a=1; admin=n3" {
		t.Fatalf("cookie probe should append to the existing Cookie header: %+v", c.Headers)
	}
	c2 := paramMinerProbeRequest(RepeaterRequest{Headers: []Header{{Name: "Host", Value: "a.test"}}}, "cookies", "admin", "n4")
	if len(c2.Headers) != 2 || c2.Headers[1].Name != "Cookie" || c2.Headers[1].Value != "admin=n4" {
		t.Fatalf("cookie probe should add a Cookie header: %+v", c2.Headers)
	}
	h := paramMinerProbeRequest(base, "headers", "X-Forwarded-Host", "n5")
	if len(h.Headers) != 3 || h.Headers[2].Name != "X-Forwarded-Host" || h.Headers[2].Value != "n5" {
		t.Fatalf("header probe wrong: %+v", h.Headers)
	}
	h2 := paramMinerProbeRequest(RepeaterRequest{Headers: []Header{{Name: "host", Value: "a.test"}}}, "headers", "Host", "n6")
	if len(h2.Headers) != 1 || h2.Headers[0].Value != "n6" {
		t.Fatalf("existing header should be replaced, not duplicated: %+v", h2.Headers)
	}
	if got := paramMinerEscape("a b[]"); got != "a%20b%5B%5D" {
		t.Fatalf("name escaping wrong: %s", got)
	}

	if paramMineDiffers(paramMineProbe{status: 200, length: 10, hash: "h1"}, paramMineProbe{status: 200, length: 10, hash: "h1"}) {
		t.Fatal("identical probes must not differ")
	}
	if !paramMineDiffers(paramMineProbe{status: 200, length: 10, hash: "h1"}, paramMineProbe{status: 302, length: 10, hash: "h1"}) {
		t.Fatal("status change must differ")
	}
	if !paramMineDiffers(paramMineProbe{status: 200, length: 10, hash: "h1"}, paramMineProbe{status: 200, length: 11, hash: "h1"}) {
		t.Fatal("length change must differ")
	}
	if !paramMineDiffers(paramMineProbe{status: 200, length: 10, hash: "h1"}, paramMineProbe{status: 200, length: 10, hash: "h2"}) {
		t.Fatal("body change must differ")
	}
}

func TestParamMinerKindsCandidatesAndHarvest(t *testing.T) {
	if got := paramMinerKinds(""); len(got) != 4 || got[0] != "params" || got[1] != "bodyparams" {
		t.Fatalf("default kinds wrong: %v", got)
	}
	if got := paramMinerKinds("cookies, params, PARAMETER, nope"); len(got) != 2 || got[0] != "cookies" || got[1] != "params" {
		t.Fatalf("kinds normalisation wrong: %v", got)
	}
	if paramMinerKindWord("cookies") != "cookie" || paramMinerKindWord("headers") != "header" || paramMinerKindWord("params") != "param" {
		t.Fatal("kind word wrong")
	}

	names := paramMinerCandidates("params", []string{"debug", "myParam", "myparam", "myParam", "[]"})
	seen := map[string]int{}
	for _, n := range names {
		seen[strings.ToLower(n)]++
	}
	if seen["myparam"] != 1 {
		t.Fatalf("harvested names must be deduplicated case-insensitively: %v", seen["myparam"])
	}
	if seen["debug"] != 1 {
		t.Fatalf("embedded + harvested overlap must deduplicate: %v", seen["debug"])
	}
	if strings.Contains(strings.Join(names, ","), "[]") {
		// a 2-char harvested name is legal; what matters is that nothing empty slipped in
	} else {
		t.Fatalf("harvested short name should be kept: %v", names)
	}
	if len(paramMinerCandidates("headers", nil)) < 40 || len(paramMinerCandidates("cookies", nil)) < 30 {
		t.Fatal("embedded wordlists are too small")
	}
	if !strings.Contains(strings.Join(paramMinerCandidates("headers", nil), ","), "X-Forwarded-Host") {
		t.Fatal("header wordlist is missing X-Forwarded-Host")
	}

	// harvest from the project's traffic: params from the URL, cookie names, header names
	a := agentTestApp(t)
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "h.test", Port: 80, Method: "GET", Path: "/p?myParam=1&flag", Status: 200, URL: "http://h.test/p?myParam=1&flag"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: "h.test"}, {Name: "Cookie", Value: "sess=1; myCookie=2"}, {Name: "X-Weird-Header", Value: "v"}}, nil)
	f.Response = messageFromBytes([]Header{}, []byte("ok"))
	f.HasResponse = true
	if err := a.store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	h := paramMinerHarvest(a.store)
	join := func(k string) string { return strings.Join(h[k], ",") }
	if !strings.Contains(join("params"), "myParam") || !strings.Contains(join("params"), "flag") {
		t.Fatalf("harvested params wrong: %v", h["params"])
	}
	if !strings.Contains(join("cookies"), "myCookie") || !strings.Contains(join("cookies"), "sess") {
		t.Fatalf("harvested cookies wrong: %v", h["cookies"])
	}
	if !strings.Contains(join("headers"), "X-Weird-Header") {
		t.Fatalf("harvested headers wrong: %v", h["headers"])
	}
}

// R79 P24b — body params: a form send that only reacts when a hidden body parameter is present,
// plus every probe persisted with source "param-miner" and a note (Logger rows).
func TestParamMinerBodyParams(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.PostFormValue("action") != "" {
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "action honoured: bulk operation queued for the account (longer body)")
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "form base")
	}))
	defer origin.Close()
	u, _ := url.Parse(origin.URL)
	port := 0
	fmt.Sscanf(u.Port(), "%d", &port)

	a := agentTestApp(t)
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: u.Hostname(), Port: port, Method: "POST", Path: "/submit", Status: 200, URL: origin.URL + "/submit"}
	f.Request = messageFromBytes([]Header{{Name: "Host", Value: u.Host}, {Name: "Content-Type", Value: "application/x-www-form-urlencoded"}}, []byte("keep=1"))
	f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/plain"}}, []byte("form base"))
	f.HasResponse = true
	if err := a.store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}

	res, err := a.ParamMineFlow(f.ID, "bodyparams")
	if err != nil {
		t.Fatal(err)
	}
	if res.Error != "" {
		t.Fatalf("engine error: %s", res.Error)
	}
	if len(res.Kinds) != 1 || res.Kinds[0] != "bodyparams" {
		t.Fatalf("kinds wrong: %v", res.Kinds)
	}
	if res.Tested < 100 {
		t.Fatalf("body params should probe the wordlist, tested=%d", res.Tested)
	}
	if len(res.Hits) != 1 || res.Hits[0].Name != "action" || res.Hits[0].Kind != "body param" || !res.Hits[0].Confirmed {
		t.Fatalf("expected the hidden body param `action` only: %+v", res.Hits)
	}
	if !strings.Contains(res.Hits[0].Evidence, "Body parameter action") {
		t.Fatalf("evidence should say body parameter: %s", res.Hits[0].Evidence)
	}
	// the persisted probe carries the body param and form content type
	pf, err := a.store.GetFlow(res.Hits[0].ProbeFlowID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(pf.Request.BodyText, "action=dk") || strings.Contains(pf.Request.BodyText, "keep=1&") == false {
		t.Fatalf("probe body should be the original form body plus the candidate: %q", pf.Request.BodyText)
	}
	if pf.Method != "POST" {
		t.Fatalf("probe must stay POST: %s", pf.Method)
	}

	// a JSON body must be left alone (no body-param probes at all)
	js := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: u.Hostname(), Port: port, Method: "POST", Path: "/api", Status: 200, URL: origin.URL + "/api"}
	js.Request = messageFromBytes([]Header{{Name: "Host", Value: u.Host}, {Name: "Content-Type", Value: "application/json"}}, []byte(`{"a":1}`))
	js.Response = messageFromBytes([]Header{}, []byte("form base"))
	js.HasResponse = true
	if err := a.store.InsertFlow(&js); err != nil {
		t.Fatal(err)
	}
	jr, err := a.ParamMineFlow(js.ID, "bodyparams")
	if err != nil {
		t.Fatal(err)
	}
	if jr.Tested != 0 || len(jr.Hits) != 0 {
		t.Fatalf("a JSON body must not be probed with body params: tested=%d hits=%d", jr.Tested, len(jr.Hits))
	}
}

// R79 P24b — the Repeater entry point: guess from a live request (no stored flow), everything-kind.
func TestParamMinerRequestEntry(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("trace") != "" {
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "trace output enabled — verbose diagnostic response body")
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "live")
	}))
	defer origin.Close()
	u, _ := url.Parse(origin.URL)
	port := 0
	fmt.Sscanf(u.Port(), "%d", &port)

	a := agentTestApp(t)
	req := RepeaterRequest{Scheme: "http", Host: u.Hostname(), Port: port, Method: "GET", Path: "/live?x=1", Headers: []Header{{Name: "Host", Value: u.Host}}}
	res, err := a.ParamMineRequest(req, "everything")
	if err != nil {
		t.Fatal(err)
	}
	if res.Error != "" {
		t.Fatalf("engine error: %s", res.Error)
	}
	if res.FlowID != 0 {
		t.Fatalf("a request-based run has no source flow: %d", res.FlowID)
	}
	if res.URL != fmt.Sprintf("http://%s:%d/live?x=1", u.Hostname(), port) {
		t.Fatalf("url wrong: %s", res.URL)
	}
	if len(res.Kinds) != 4 {
		t.Fatalf("everything should mean all four kinds: %v", res.Kinds)
	}
	if len(res.Hits) == 0 {
		t.Fatal("expected the hidden query param `trace`")
	}
	found := false
	for _, h := range res.Hits {
		if h.Kind == "param" && h.Name == "trace" && h.Confirmed {
			found = true
		}
	}
	if !found {
		t.Fatalf("`trace` not reported: %+v", res.Hits)
	}
	// issues carry the request's URL (no flow id) and an unknown host is refused
	issues, _, err := a.store.ListIssues(IssueFilter{})
	if err != nil {
		t.Fatal(err)
	}
	hitIssue := false
	for _, is := range issues {
		if is.Kind == "param-miner" && is.Parameter == "trace" && strings.Contains(is.URL, "/live?x=1") {
			hitIssue = true
		}
	}
	if !hitIssue {
		t.Fatalf("request-based hit should be an issue: %+v", issues)
	}
	if _, err := a.ParamMineRequest(RepeaterRequest{}, "params"); err == nil {
		t.Fatal("a request with no host must be refused")
	}
	// params-only via the Repeater entry point
	p, err := a.ParamMineRequest(req, "params")
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Kinds) != 1 || len(p.Hits) != 1 || p.Hits[0].Name != "trace" {
		t.Fatalf("params-only Repeater run wrong: %+v", p.Hits)
	}
}

func TestParamMinerKindsEverything(t *testing.T) {
	got := paramMinerKinds("everything")
	if len(got) != 4 {
		t.Fatalf("everything should expand to all four kinds: %v", got)
	}
	if paramMinerKinds("body")[0] != "bodyparams" || paramMinerKinds("BODY_PARAMS")[0] != "bodyparams" {
		t.Fatalf("body param aliases wrong: %v / %v", paramMinerKinds("body"), paramMinerKinds("BODY_PARAMS"))
	}
	if got := paramMinerKinds(""); len(got) != 4 {
		t.Fatalf("default should be everything: %v", got)
	}
	if !strings.Contains(strings.Join(paramMinerCandidates("bodyparams", nil), ","), "action") {
		t.Fatal("body params should share the parameter wordlist")
	}
}
