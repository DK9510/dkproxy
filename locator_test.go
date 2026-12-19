package main

import (
	"strings"
	"testing"
)

func locatorTestFlow(id int64, method, path, reqBody string, reqHeaders []Header, respBody string, respHeaders []Header, inScope bool) Flow {
	f := Flow{ID: id, Source: "proxy", StartedAt: 1700000000000 + id, Scheme: "http", Host: "example.test", Port: 80, Method: method, Path: path, Status: 200, URL: "http://example.test" + path, InScope: inScope}
	f.Request = messageFromBytes(reqHeaders, []byte(reqBody))
	if respBody != "" || len(respHeaders) > 0 {
		f.HasResponse = true
		f.Response = messageFromBytes(respHeaders, []byte(respBody))
	}
	return f
}

func locatorHitIDs(res LocatorResult) []int64 {
	out := make([]int64, len(res.Hits))
	for i, h := range res.Hits {
		out[i] = h.FlowID
	}
	return out
}

func TestLocatorTextSearch(t *testing.T) {
	htmlBody := `<html><!-- debug marker --><a href="/admin">Admin</a><script>var t="x"; // line note` + "\n" + `</script></body></html>`
	f1 := locatorTestFlow(3, "GET", "/api/login?user=alice", "password=SuperSecret", []Header{{Name: "X-Token", Value: "SECRET123"}, {Name: "Content-Type", Value: "application/x-www-form-urlencoded"}}, htmlBody, []Header{{Name: "Content-Type", Value: "text/html"}}, true)
	f2 := locatorTestFlow(2, "GET", "/public", "", nil, "hello world", []Header{{Name: "Content-Type", Value: "text/plain"}}, false)
	f3 := locatorTestFlow(1, "POST", "/form", "token=abc", []Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}}, "ok", []Header{{Name: "Content-Type", Value: "text/plain"}}, true)
	flows := []Flow{f1, f2, f3}

	// Case-insensitive literal search in request headers.
	res := searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "secret123", RequestHeaders: true})
	if res.Error != "" || res.Count != 1 || res.Hits[0].FlowID != 3 || res.Hits[0].Count != 1 || !strings.Contains(res.Hits[0].Preview, "SECRET123") {
		t.Fatalf("header literal search wrong: %+v", res)
	}
	// Case-sensitive misses lowercase text.
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "secret123", MatchCase: true, RequestHeaders: true})
	if res.Error != "" || res.Count != 0 {
		t.Fatalf("match-case should miss: %+v", res)
	}
	// Regex with match-case.
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: `SECRET\d+`, Regex: true, MatchCase: true, RequestHeaders: true})
	if res.Error != "" || res.Count != 1 || res.Hits[0].FlowID != 3 {
		t.Fatalf("regex search wrong: %+v", res)
	}
	// Request body only.
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "supersecret", RequestBody: true})
	if res.Error != "" || res.Count != 1 || res.Hits[0].FlowID != 3 || !strings.Contains(res.Hits[0].Preview, "SuperSecret") {
		t.Fatalf("request body search wrong: %+v", res)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "supersecret", ResponseBody: true})
	if res.Error != "" || res.Count != 0 {
		t.Fatalf("response body should not contain request secret: %+v", res)
	}
	// Response body across scope, then scope-only.
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "hello", ResponseBody: true})
	if res.Error != "" || res.Count != 1 || res.Hits[0].FlowID != 2 {
		t.Fatalf("response body search wrong: %+v", res)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "hello", ResponseBody: true, ScopeOnly: true})
	if res.Error != "" || res.Count != 0 {
		t.Fatalf("scope-only should exclude out-of-scope flow: %+v", res)
	}
	// Invert: flows whose response body does NOT contain "hello" (f3 and f1).
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "hello", Invert: true, ResponseBody: true})
	if res.Error != "" || res.Count != 2 || len(res.Hits) != 2 {
		t.Fatalf("invert hit count wrong: %+v", res)
	}
	for _, h := range res.Hits {
		if h.FlowID == 2 || h.Count != 0 || h.Preview != "(no match)" {
			t.Fatalf("invert hit wrong: %+v", h)
		}
	}
	// Multiple parts: "debug" only in response body; "token" in request body; "SECRET" in headers.
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "token", RequestHeaders: true, RequestBody: true, ResponseHeaders: true, ResponseBody: true})
	if res.Error != "" || res.Count == 0 {
		t.Fatalf("multi-part search should hit: %+v", res)
	}
	// Validation errors.
	if r := searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: ""}); !strings.Contains(r.Error, "Enter text") {
		t.Fatalf("empty text error wrong: %q", r.Error)
	}
	if r := searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "x"}); !strings.Contains(r.Error, "Select at least one part") {
		t.Fatalf("missing parts error wrong: %q", r.Error)
	}
	if r := searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "[", Regex: true, RequestHeaders: true}); !strings.Contains(r.Error, "Invalid regular expression") {
		t.Fatalf("invalid regex error wrong: %q", r.Error)
	}
	if r := searchLocatorFlows(flows, LocatorRequest{Type: "bogus"}); !strings.Contains(r.Error, "unknown Locator search type") {
		t.Fatalf("unknown type error wrong: %q", r.Error)
	}
	// Limit + truncation + scanned count; scope-only scanned counts only in-scope flows.
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "e", RequestHeaders: true, RequestBody: true, ResponseHeaders: true, ResponseBody: true, Limit: 1})
	if res.Count != 1 || !res.Truncated || len(res.Hits) != 1 {
		t.Fatalf("limit/truncate wrong: count=%d truncated=%v", res.Count, res.Truncated)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "text", Text: "e", RequestHeaders: true, ScopeOnly: true})
	if res.Scanned != 2 || res.FlowsLoaded != 3 {
		t.Fatalf("scanned counts wrong: scanned=%d loaded=%d", res.Scanned, res.FlowsLoaded)
	}
}

func TestLocatorExtractionModes(t *testing.T) {
	reqBody := `{"username":"bob","nested":{"token":"xyz","n":7},"arr":[{"k":"v"}]}`
	respBody := `<html><!-- debug marker --><script src="/app.js"></script><script>var token="abc"; // line note` + "\n" + `</script><a href="/admin">Admin</a><form action="https://evil.example/collect"></form><style>body{background:url('/bg.png')}</style></html>`
	f1 := locatorTestFlow(2, "POST", "/api/login?user=alice&role=admin", reqBody, []Header{{Name: "Content-Type", Value: "application/json"}, {Name: "Cookie", Value: "session=abc; theme=dark"}}, respBody, []Header{{Name: "Content-Type", Value: "text/html"}}, true)
	f2 := locatorTestFlow(1, "GET", "/other?q=1", "", nil, "", nil, true)
	flows := []Flow{f1, f2}

	// ---- comments ----
	res := searchLocatorFlows(flows, LocatorRequest{Type: "comments"})
	if res.Error != "" || res.Count != 1 || res.Hits[0].FlowID != 2 || res.Hits[0].Count != 2 {
		t.Fatalf("comments search wrong: %+v", res)
	}
	if !strings.Contains(res.Hits[0].Preview, "HTML comment: debug marker") {
		t.Fatalf("comments preview wrong: %q", res.Hits[0].Preview)
	}
	joined := strings.Join(res.Hits[0].Matches, " | ")
	if !strings.Contains(joined, "debug marker") || !strings.Contains(joined, "line note") {
		t.Fatalf("comments matches wrong: %q", joined)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "comments", Text: "debug"})
	if res.Count != 1 || res.Hits[0].Count != 1 || !strings.Contains(res.Hits[0].Preview, "debug marker") {
		t.Fatalf("comments text filter wrong: %+v", res)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "comments", Text: `line\s+note`, Regex: true})
	if res.Count != 1 || res.Hits[0].Count != 1 {
		t.Fatalf("comments regex filter wrong: %+v", res)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "comments", Text: "Debug", MatchCase: true})
	if res.Count != 0 {
		t.Fatalf("comments match-case should miss: %+v", res)
	}

	// ---- scripts ----
	res = searchLocatorFlows(flows, LocatorRequest{Type: "scripts"})
	if res.Error != "" || res.Count != 1 || res.Hits[0].Count != 2 {
		t.Fatalf("scripts search wrong: %+v", res)
	}
	if !strings.Contains(res.Hits[0].Preview, "External script: /app.js") {
		t.Fatalf("scripts preview wrong: %q", res.Hits[0].Preview)
	}
	joined = strings.Join(res.Hits[0].Matches, " | ")
	if !strings.Contains(joined, "/app.js") || !strings.Contains(joined, `var token="abc"`) {
		t.Fatalf("scripts matches wrong: %q", joined)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "scripts", Text: "app.js"})
	if res.Count != 1 || res.Hits[0].Count != 1 || res.Hits[0].Kind != "External script" {
		t.Fatalf("scripts external filter wrong: %+v", res)
	}
	res = searchLocatorFlows(flows, LocatorRequest{Type: "scripts", Text: "token"})
	if res.Count != 1 || res.Hits[0].Count != 1 || res.Hits[0].Kind != "Inline script" {
		t.Fatalf("scripts inline filter wrong: %+v", res)
	}

	// ---- references ----
	res = searchLocatorFlows(flows, LocatorRequest{Type: "references"})
	if res.Error != "" || res.Count != 1 || res.Hits[0].Count != 4 {
		t.Fatalf("references search wrong: %+v", res)
	}
	joined = strings.Join(res.Hits[0].Matches, " | ")
	for _, want := range []string{"/app.js", "/admin", "https://evil.example/collect", "/bg.png"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("references missing %q: %q", want, joined)
		}
	}
	for _, tc := range []struct {
		text string
		want string
	}{
		{"admin", "/admin"}, {"evil", "https://evil.example/collect"}, {"bg.png", "/bg.png"}, {"app.js", "/app.js"},
	} {
		res = searchLocatorFlows(flows, LocatorRequest{Type: "references", Text: tc.text})
		if res.Count != 1 || res.Hits[0].Count != 1 || !strings.Contains(strings.Join(res.Hits[0].Matches, " "), tc.want) {
			t.Fatalf("references filter %q wrong: %+v", tc.text, res)
		}
	}

	// ---- parameters ----
	res = searchLocatorFlows(flows, LocatorRequest{Type: "parameters"})
	if res.Error != "" || res.Count != 2 {
		t.Fatalf("parameters search should hit both flows: %+v", res)
	}
	var f1Hit *LocatorHit
	for i := range res.Hits {
		if res.Hits[i].FlowID == 2 {
			f1Hit = &res.Hits[i]
		}
	}
	if f1Hit == nil || f1Hit.Count != 10 {
		t.Fatalf("parameter count wrong (want 10): %+v", f1Hit)
	}
	joined = strings.Join(f1Hit.Matches, " | ")
	for _, want := range []string{"user=alice", "role=admin", "session=abc", "theme=dark", "username=bob", "token=xyz", "n=7", "k=v"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("parameters missing %q: %q", want, joined)
		}
	}
	for _, tc := range []struct {
		req  LocatorRequest
		want int
	}{
		{LocatorRequest{Type: "parameters", Text: "token"}, 1},
		{LocatorRequest{Type: "parameters", Text: "ROLE"}, 1},
		{LocatorRequest{Type: "parameters", Text: `^role=`, Regex: true}, 1},
		{LocatorRequest{Type: "parameters", Text: "session"}, 1},
		{LocatorRequest{Type: "parameters", Text: "q=1"}, 1},
		{LocatorRequest{Type: "parameters", Text: "nothinghere"}, 0},
		{LocatorRequest{Type: "parameters", Text: "[", Regex: true}, 0},
	} {
		r := searchLocatorFlows(flows, tc.req)
		if tc.req.Text == "[" {
			if !strings.Contains(r.Error, "Invalid regular expression") {
				t.Fatalf("parameters bad regex should error: %+v", r)
			}
			continue
		}
		if r.Error != "" || r.Count != tc.want {
			t.Fatalf("parameters filter %+v wrong: %+v", tc.req, r)
		}
	}
	// Scope filter applies to extraction modes too.
	f2.InScope = false
	res = searchLocatorFlows([]Flow{f1, f2}, LocatorRequest{Type: "parameters", ScopeOnly: true})
	if res.Count != 1 || res.Hits[0].FlowID != 2 {
		t.Fatalf("parameters scope-only wrong: %+v", res)
	}
}

func TestSearchLocatorBinding(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	f := locatorTestFlow(0, "GET", "/needle?q=1", "", nil, "<html>UNIQUE_NEEDLE_42</html>", []Header{{Name: "Content-Type", Value: "text/html"}}, true)
	if err := store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	a := &App{store: store, engine: eng, ca: ca}
	res := a.SearchLocator(LocatorRequest{Type: "text", Text: "unique_needle_42", ResponseBody: true})
	if res.Error != "" || res.Count != 1 || res.TotalFlows != 1 || res.FlowsLoaded != 1 || res.Hits[0].FlowID != f.ID {
		t.Fatalf("binding search wrong: %+v", res)
	}
	res = a.SearchLocator(LocatorRequest{Type: "parameters", Text: "q=1"})
	if res.Error != "" || res.Count != 1 {
		t.Fatalf("binding parameters search wrong: %+v", res)
	}
	res = a.SearchLocator(LocatorRequest{Type: "text", Text: "x", RequestHeaders: true})
	if res.Error != "" || res.Count != 0 {
		t.Fatalf("binding no-match should be 0: %+v", res)
	}
	// No project → Error field rather than a panic/rejected binding.
	empty := &App{}
	if r := empty.SearchLocator(LocatorRequest{Type: "text", Text: "x", RequestHeaders: true}); !strings.Contains(r.Error, "no project is open") {
		t.Fatalf("no-project error wrong: %q", r.Error)
	}
}
