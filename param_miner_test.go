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
	if len(res.Kinds) != 3 {
		t.Fatalf("default run should test all three kinds, got %v", res.Kinds)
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
	if got := paramMinerKinds(""); len(got) != 3 || got[0] != "params" {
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
