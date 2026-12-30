package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

// R79 P30 — Burp's "Define extract grep item": start/end anchors and regex groups, the selection
// suggestion that fills both, and the live base-response fetch the dialog shows.
const grepExtractSamplePage = "HTTP/1.1 404 Not Found\r\nDate: Tue, 22 Dec 2026 04:28:37 GMT\r\nContent-Type: text/html\r\n\r\n" +
	"<!DOCTYPE html>\n<html lang=\"en\">\n\n<head>\n<meta charset=\"utf-8\" />\n<title>Page Not Found</title>\n<meta name=\"description\"\ncontent=\"\" />\n" +
	"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n<link rel=\"manifest\" href=\"manifest.json\" />\n" +
	"<script src=\"build-manifest.js\"></script>\n<script>var manifestId = \"build-20261222-7741\";</script>\n</head></html>"

func TestExtractBetweenAnchors(t *testing.T) {
	text := "aa<start>VALUE1<end>bb<start>VALUE2<end>cc"
	cases := []struct {
		start, end, want string
		ok               bool
	}{
		{"<start>", "<end>", "VALUE1", true},
		{"aa<start>", "<end>", "VALUE1", true},
		{"", "<end>", "aa<start>VALUE1", true},                     // empty start: from the top
		{"<start>", "", "VALUE1<end>bb<start>VALUE2<end>cc", true}, // empty end: to the bottom
		{"missing", "<end>", "", false},
		{"<start>", "missing", "", false},
		{"", "", "aa<start>VALUE1<end>bb<start>VALUE2<end>cc", true},
	}
	for _, tc := range cases {
		got, ok := extractBetween(text, tc.start, tc.end)
		if ok != tc.ok || (ok && got != tc.want) {
			t.Fatalf("extractBetween(%q, %q) = %q, %v; want %q, %v", tc.start, tc.end, got, ok, tc.want, tc.ok)
		}
	}
	// the empty/empty rule is refused by the item matcher: a Grep – Extract item with no definition
	// extracts nothing rather than the whole document.
	if _, ok := extractItemValue(GrepExtractItem{Kind: "start_end"}, "", text); ok {
		t.Fatal("an empty start_end item must not extract the whole document")
	}
}

func TestGrepExtractItemStartEndAndRegex(t *testing.T) {
	grepText, body := splitResponseForGrep(grepExtractSamplePage)
	// start/end around the <title> line, exactly what the dialog's selection suggestion produces
	item := GrepExtractItem{Kind: "start_end", StartAfter: "<meta charset=\"utf-8\" />\n", EndDelimiter: "\n<meta"}
	v, ok := extractItemValue(item, grepText, body)
	if !ok || v != "<title>Page Not Found</title>" {
		t.Fatalf("start_end item extracted %q, %v", v, ok)
	}
	// regex with a capture group
	reItem := GrepExtractItem{Kind: "regex", Regex: `manifestId = "([^"]+)"`}
	v, ok = extractItemValue(reItem, grepText, body)
	if !ok || v != "build-20261222-7741" {
		t.Fatalf("regex item extracted %q, %v", v, ok)
	}
	// case sensitivity: the default is case-insensitive, the flag makes it strict
	insensitive := GrepExtractItem{Kind: "regex", Regex: `MANIFESTID = "([^"]+)"`}
	if v, ok := extractItemValue(insensitive, grepText, body); !ok || v != "build-20261222-7741" {
		t.Fatalf("case-insensitive regex should match: %q, %v", v, ok)
	}
	insensitive.CaseSensitive = true
	if v, ok := extractItemValue(insensitive, grepText, body); ok {
		t.Fatalf("case-sensitive regex should not match, got %q", v)
	}
	// regex without a group returns the whole match
	whole := GrepExtractItem{Kind: "regex", Regex: `build-[0-9-]+`}
	if v, ok := extractItemValue(whole, grepText, body); !ok || v != "build-20261222-7741" {
		t.Fatalf("group-less regex extracted %q, %v", v, ok)
	}
	// "Exclude HTTP headers": a value that exists only in the headers is invisible to the item
	headerOnly := GrepExtractItem{Kind: "regex", Regex: `22 Dec 2026`}
	if _, ok := extractItemValue(headerOnly, grepText, body); !ok {
		t.Fatal("header value should match when headers are in scope")
	}
	headerOnly.ExcludeHeaders = true
	if v, ok := extractItemValue(headerOnly, grepText, body); ok {
		t.Fatalf("ExcludeHeaders should hide header-only values, got %q", v)
	}
}

func TestSuggestGrepExtractFromSelection(t *testing.T) {
	app := &App{}
	response := strings.ReplaceAll(grepExtractSamplePage, "\r\n", "\n")
	sel := "<title>Page Not Found</title>"
	offset := strings.Index(response, sel)
	sug, err := app.SuggestGrepExtract(response, sel, offset)
	if err != nil {
		t.Fatalf("SuggestGrepExtract: %v", err)
	}
	// ">\n" alone is NOT unique in this page (<!DOCTYPE html> also ends that way), so the suggestion
	// must keep extending until the anchor is unique AND the extraction equals the selection.
	if strings.Count(response, sug.StartAfter) != 1 {
		t.Fatalf("start anchor %q is not unique in the response", sug.StartAfter)
	}
	if strings.Count(response, sug.EndDelimiter) != 1 {
		// R79 P56: the END delimiter only has to sit right after the selection — extractBetween takes
		// its first match after the start, so demanding uniqueness there pushed the anchors out to the
		// whole response prefix for a selection near the end.
		if !strings.HasPrefix(response[offset+len(sel):], sug.EndDelimiter) {
			t.Fatalf("end anchor %q is neither unique nor immediately after the selection", sug.EndDelimiter)
		}
	}
	if !strings.HasSuffix(response[:offset], sug.StartAfter) || !strings.HasPrefix(response[offset+len(sel):], sug.EndDelimiter) {
		t.Fatalf("anchors do not hug the selection: start %q end %q", sug.StartAfter, sug.EndDelimiter)
	}
	// boundary-aligned anchors are preferred over a shorter stray character ("padding" like ` />`),
	// which is what makes Burp's own suggestions read `>\n` / `\n<meta`
	if len(sug.StartAfter) > 20 {
		t.Fatalf("start anchor is longer than it needs to be: %q", sug.StartAfter)
	}
	if sug.Extracted != sel {
		t.Fatalf("suggested anchors extract %q, want the selection %q", sug.Extracted, sel)
	}
	if !strings.Contains(sug.Regex, "(?s)") || !strings.Contains(sug.Regex, "(.+?)") {
		t.Fatalf("regex suggestion should wrap the selection in a capture group: %q", sug.Regex)
	}
	re, err := regexp.Compile(sug.Regex)
	if err != nil {
		t.Fatalf("suggested regex does not compile: %v (%q)", err, sug.Regex)
	}
	m := re.FindStringSubmatch(response)
	if len(m) < 2 || m[1] != sel {
		t.Fatalf("suggested regex captures %v, want the selection", m)
	}
	// offset -1 means "search for the text" (a smoke or caller that has no offset)
	noOffset, err := app.SuggestGrepExtract(response, "build-20261222-7741", -1)
	if err != nil {
		t.Fatalf("SuggestGrepExtract without offset: %v", err)
	}
	if noOffset.Extracted != "build-20261222-7741" {
		t.Fatalf("offset-less suggestion extracted %q", noOffset.Extracted)
	}
	// a value inside a script tag: the start anchor must begin at a structural boundary ("<script>"
	// gives ">"), not at a stray character in the middle of a word
	scriptPage := "<head>\n<script>var manifestId = \"build-9-7741\";</script>\n<meta name=\"x\" />\n</head>"
	selScript := `manifestId = "build-9-7741"`
	sugScript, err := app.SuggestGrepExtract(scriptPage, selScript, strings.Index(scriptPage, selScript))
	if err != nil {
		t.Fatalf("script selection: %v", err)
	}
	if sugScript.Extracted != selScript {
		t.Fatalf("script anchors extract %q", sugScript.Extracted)
	}
	if sugScript.StartAfter[0] != '>' && sugScript.StartAfter[0] != '\n' {
		t.Fatalf("script start anchor should begin at a tag/newline boundary: %q", sugScript.StartAfter)
	}
	if sugScript.EndDelimiter[0] != ';' && sugScript.EndDelimiter[0] != '"' && sugScript.EndDelimiter[0] != '\n' {
		t.Fatalf("script end anchor should begin at a boundary character: %q", sugScript.EndDelimiter)
	}
	// the suggestion must also work when the selection is NOT unique in the document: the anchors
	// are extended until the extracted value equals the selection.
	dup := "<p>x</p>\n<i>V</i>\n<p>x</p>\n<i>V</i>\n<p>x</p>\n<i>OTHER</i>\n<p>x</p>"
	selDup := "<i>OTHER</i>"
	offDup := strings.Index(dup, selDup)
	sugDup, err := app.SuggestGrepExtract(dup, selDup, offDup)
	if err != nil {
		t.Fatalf("duplicate-context suggestion: %v", err)
	}
	if sugDup.Extracted != selDup {
		t.Fatalf("duplicate-context anchors extract %q, want %q", sugDup.Extracted, selDup)
	}
	// errors
	if _, err := app.SuggestGrepExtract(response, "", 0); err == nil {
		t.Fatal("an empty selection must be refused")
	}
	if _, err := app.SuggestGrepExtract(response, "not in the response", -1); err == nil {
		t.Fatal("a selection that is not in the response must be refused")
	}
}

func TestPreviewGrepExtractUsesTheEngineMatcher(t *testing.T) {
	app := &App{}
	items := []GrepExtractItem{
		{Kind: "start_end", StartAfter: "<meta charset=\"utf-8\" />\n", EndDelimiter: "\n<meta"},
		{Kind: "regex", Regex: `manifestId = "([^"]+)"`},
		{Kind: "regex", Regex: `nope-([0-9]+)`},
	}
	got, err := app.PreviewGrepExtract(items, grepExtractSamplePage)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"<title>Page Not Found</title>", "build-20261222-7741"}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("preview = %q, want %q", got, want)
	}
	// an invalid pattern is an error, not "no match" — the dialog shows it instead of a blank preview
	if _, err := app.PreviewGrepExtract([]GrepExtractItem{{Kind: "regex", Regex: "([a-z"}}, grepExtractSamplePage); err == nil || !strings.Contains(err.Error(), "invalid regular expression") {
		t.Fatalf("expected an invalid-regex error from the preview, got %v", err)
	}
	// a regex that simply does not match is not an error: the preview is just empty
	if got, err := app.PreviewGrepExtract([]GrepExtractItem{{Kind: "regex", Regex: "no-such-thing"}}, grepExtractSamplePage); err != nil || len(got) != 0 {
		t.Fatalf("a non-matching regex should preview empty, got %q %v", got, err)
	}
}

func TestRunIntruderAppliesGrepExtractItems(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, "<head>\n<title>Page %s</title>\n<meta name=\"x\" content=\"\" />\n<script>var token = \"tok-%s\";</script>\n</head>",
			strings.TrimPrefix(r.URL.Path, "/"), strings.TrimPrefix(r.URL.Path, "/"))
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	port := originPort(origin.URL)
	req := IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", Path: "/~p~", Headers: []Header{}}
	opts := IntruderOptions{
		AttackType: "sniper", Concurrency: 2, MaxRequests: 100, PayloadSets: []PayloadSet{{Type: "list", Values: []string{"alpha", "beta"}}},
		GrepExtractItems: []GrepExtractItem{
			{Kind: "start_end", StartAfter: "<head>\n", EndDelimiter: "\n<meta"},
			{Kind: "regex", Regex: `token = "(tok-[a-z]+)"`},
		},
	}
	resp := eng.RunIntruder(IntruderAttack{Request: req, Options: opts})
	if resp.Error != "" || len(resp.Results) != 3 { // R79 P49: baseline + 2 payloads
		t.Fatalf("attack failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	pr := payloadResults(resp)
	if got := pr[0].GrepExtract; len(got) != 2 || got[0] != "<title>Page alpha</title>" || got[1] != "tok-alpha" {
		t.Fatalf("start_end + regex items extracted %q", got)
	}
	if got := pr[1].GrepExtract; len(got) != 2 || got[0] != "<title>Page beta</title>" || got[1] != "tok-beta" {
		t.Fatalf("second row extracted %q", got)
	}
	// Legacy measurement (pre-P30 saved attacks) still works: registry keeps only anchor items here.
	legacy := opts
	legacy.GrepExtractItems = nil
	legacy.GrepExtractAll = []string{`token = "(tok-[a-z]+)"`}
	resp = eng.RunIntruder(IntruderAttack{Request: req, Options: legacy})
	if resp.Error != "" || len(resp.Results) != 3 {
		t.Fatalf("legacy run failed: err=%q results=%d", resp.Error, len(resp.Results))
	}
	if got := payloadResults(resp)[1].GrepExtract; len(got) != 1 || got[0] != "tok-beta" {
		t.Fatalf("legacy GrepExtractAll extracted %q", got)
	}
	// Items win over the legacy fields when both are present.
	both := opts
	both.GrepExtractAll = []string{`token = "([^"]+)"`}
	resp = eng.RunIntruder(IntruderAttack{Request: req, Options: both})
	if got := payloadResults(resp)[0].GrepExtract; len(got) != 2 || got[1] != "tok-alpha" {
		t.Fatalf("items should win over legacy GrepExtractAll: %q", got)
	}
}

func TestIntruderProbeFetchReturnsTheLiveResponse(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(404)
		w.Write([]byte("<head>\n<title>Page Not Found</title>\n<meta charset=\"utf-8\" />\n</head>"))
	}))
	defer origin.Close()
	app := agentTestApp(t)
	port := originPort(origin.URL)
	res, err := app.IntruderProbeFetch(IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", Path: "/missing/~p~", Headers: []Header{}})
	if err != nil {
		t.Fatalf("IntruderProbeFetch: %v", err)
	}
	if res.Status != 404 || !strings.HasPrefix(res.StatusLine, "HTTP/") || !strings.Contains(res.StatusLine, "404") {
		t.Fatalf("probe status wrong: %d %q", res.Status, res.StatusLine)
	}
	if !strings.Contains(res.Body, "<title>Page Not Found</title>") {
		t.Fatalf("probe body missing the page: %q", res.Body)
	}
	if !strings.HasPrefix(res.Raw, res.StatusLine) || !strings.Contains(res.Raw, "Content-Type: text/html") {
		t.Fatalf("probe raw response should start with the status line and carry headers: %q", res.Raw[:min(len(res.Raw), 120)])
	}
	// the payload marker is replaced with its default text, and the request reaches the origin
	// (a marker in the path would 404 anyway, so assert on the body of a 200 too)
	okOrigin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "path=%s", r.URL.Path)
	}))
	defer okOrigin.Close()
	res2, err := app.IntruderProbeFetch(IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(okOrigin.URL), Method: "GET", Path: "/base/~p~", Headers: []Header{}})
	if err != nil {
		t.Fatalf("probe with marker: %v", err)
	}
	if res2.Status != 200 || !strings.Contains(res2.Body, "path=/base/p") {
		t.Fatalf("marker defaults should be sent verbatim: %d %q", res2.Status, res2.Body)
	}
	// errors: no engine, no host
	if _, err := (&App{}).IntruderProbeFetch(IntruderRequest{Host: "127.0.0.1", Port: 80}); err == nil {
		t.Fatal("a probe without an engine must fail")
	}
	if _, err := app.IntruderProbeFetch(IntruderRequest{Scheme: "http", Port: 80, Method: "GET", Path: "/"}); err == nil {
		t.Fatal("a probe without a host must fail")
	}
}

func TestExtractRulesFromOptions(t *testing.T) {
	// items win, invalid items are dropped, empty items are skipped
	items := extractRulesFromOptions(IntruderOptions{
		GrepExtractItems: []GrepExtractItem{
			{Kind: "start_end", StartAfter: "a", EndDelimiter: "b"},
			{Kind: "start_end"},          // empty -> dropped
			{Kind: "regex", Regex: "  "}, // blank -> dropped
			{Kind: "regex", Regex: "x([0-9]+)"},
			{Kind: "bogus", Regex: "y"},
			{Regex: "z"}, // empty kind = regex
		},
		GrepExtractAll: []string{"ignored"},
	})
	if len(items) != 3 {
		t.Fatalf("expected 3 usable items, got %d: %+v", len(items), items)
	}
	if items[0].Kind != "start_end" || items[1].Kind != "regex" || items[2].Kind != "regex" {
		t.Fatalf("kinds wrong: %+v", items)
	}
	// no items -> legacy strings become regex items, carrying the global case flag
	legacy := extractRulesFromOptions(IntruderOptions{GrepExtractAll: []string{"a", " "}, GrepCaseSensitive: true})
	if len(legacy) != 1 || legacy[0].Kind != "regex" || !legacy[0].CaseSensitive {
		t.Fatalf("legacy conversion wrong: %+v", legacy)
	}
	single := extractRulesFromOptions(IntruderOptions{GrepExtract: "b"})
	if len(single) != 1 || single[0].Regex != "b" {
		t.Fatalf("single legacy string ignored: %+v", single)
	}
	if none := extractRulesFromOptions(IntruderOptions{}); len(none) != 0 {
		t.Fatalf("expected no rules, got %+v", none)
	}
}

// keep io imported for the test file's other users when this file is trimmed
var _ = io.Discard

// TestGrepExtractIgnoresLineEndingsInAnchors covers R79 P56. The "Define extract grep item"
// dialog shows the fetched response in a textarea — which always reads back LF — so the anchors a
// text selection produces are LF-based, while the attack builds its grep text from the response
// headers joined with CRLF. A start anchor (or regex) that spans a line break therefore matched in
// the dialog's preview and extracted nothing during the run, and the results table lost its Grep
// column entirely. Extraction is line-ending independent.
func TestGrepExtractIgnoresLineEndingsInAnchors(t *testing.T) {
	lf := "HTTP/1.1 404 Not Found\nContent-Length: 19\nContent-Type: text/plain; charset=utf-8\n\n404 page not found\n"
	sel := "404 page not found"
	start, end, err := suggestExtractAnchors(lf, strings.Index(lf, sel), len(sel))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(start, "\n") && !strings.Contains(end, "\n") {
		t.Fatalf("expected a line-break anchor for this selection, got start=%q end=%q", start, end)
	}
	// What the runner sees: headers joined with CRLF, then the raw body.
	grepText := "HTTP/1.1 404 Not Found\r\nContent-Length: 19\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n404 page not found\r\n"
	body := "404 page not found\r\n"
	item := GrepExtractItem{Kind: "start_end", StartAfter: start, EndDelimiter: end, Label: "Extract 1"}
	if v, ok := extractItemValue(item, grepText, body); !ok || v != sel {
		t.Fatalf("start/end anchors %q/%q extracted %q (ok=%v) from CRLF text; want %q", start, end, v, ok, sel)
	}
	// The same holds for the regex the dialog derives from those anchors, and for a CRLF anchor
	// saved from an older dialog.
	rx := GrepExtractItem{Kind: "regex", Regex: regexFromAnchors(start, end)}
	if v, ok := extractItemValue(rx, grepText, body); !ok || v != sel {
		t.Fatalf("derived regex %q extracted %q (ok=%v) from CRLF text; want %q", rx.Regex, v, ok, sel)
	}
	crlfItem := GrepExtractItem{Kind: "start_end", StartAfter: "charset=utf-8\r\n\r\n", EndDelimiter: "\r\n"}
	if v, ok := extractItemValue(crlfItem, grepText, body); !ok || v != sel {
		t.Fatalf("CRLF anchors extracted %q (ok=%v); want %q", v, ok, sel)
	}
	// ExcludeHeaders works on the same LF-normalised body.
	bodyOnly := GrepExtractItem{Kind: "start_end", StartAfter: "", EndDelimiter: "\n", ExcludeHeaders: true}
	if v, ok := extractItemValue(bodyOnly, grepText, body); !ok || v != sel {
		t.Fatalf("body-only extraction with LF anchors got %q (ok=%v); want %q", v, ok, sel)
	}
}

// TestSuggestGrepExtractTailSelectionStableAnchors covers the other half of R79 P56: a selection at
// the END of the response (the body of a "404 page not found" reply) used to be anchored with the
// whole response prefix because the trailing newline is not unique — and that prefix carries the
// Date / proxy Connection / Keep-Alive headers, which change on every request. The dialog preview
// (same response) extracted the value, every request of the attack extracted nothing. The anchors
// for a tail selection must be the blank line that opens the body plus the end-of-line delimiter.
func TestSuggestGrepExtractTailSelectionStableAnchors(t *testing.T) {
	app := &App{}
	fetched := "HTTP/1.1 404 Not Found\nConnection: keep-alive\nContent-Length: 19\nContent-Type: text/plain; charset=utf-8\nDate: Sun, 27 Dec 2026 10:33:20 GMT\nKeep-Alive: timeout=5\n\n404 page not found\n"
	sel := "404 page not found"
	sug, err := app.SuggestGrepExtract(fetched, sel, strings.Index(fetched, sel))
	if err != nil {
		t.Fatalf("SuggestGrepExtract: %v", err)
	}
	if sug.Extracted != sel {
		t.Fatalf("suggestion extracted %q, want %q", sug.Extracted, sel)
	}
	for _, volatile := range []string{"Date", "Keep-Alive", "Connection", "GMT"} {
		if strings.Contains(sug.StartAfter, volatile) {
			t.Fatalf("start anchor drags in the volatile header %q: %q", volatile, sug.StartAfter)
		}
	}
	if sug.StartAfter != "\n\n" || sug.EndDelimiter != "\n" {
		t.Fatalf("tail selection anchors = %q / %q, want the blank line and the newline", sug.StartAfter, sug.EndDelimiter)
	}
	// A LATER response (different Date) must still extract: that is what failed in the attack.
	later := strings.ReplaceAll("HTTP/1.1 404 Not Found\nConnection: close\nContent-Length: 19\nContent-Type: text/plain; charset=utf-8\nDate: Sun, 27 Dec 2026 10:34:57 GMT\n\n404 page not found\n", "\n", "\r\n")
	body := "404 page not found\r\n"
	item := GrepExtractItem{Kind: "start_end", StartAfter: sug.StartAfter, EndDelimiter: sug.EndDelimiter}
	if v, ok := extractItemValue(item, later, body); !ok || v != sel {
		t.Fatalf("tail anchors extracted %q (ok=%v) from a later response, want %q", v, ok, sel)
	}
	if v, ok := extractItemValue(GrepExtractItem{Kind: "regex", Regex: sug.Regex}, later, body); !ok || v != sel {
		t.Fatalf("derived regex extracted %q (ok=%v) from a later response, want %q", v, ok, sel)
	}
	// A selection that covers the whole body to the end of the text: empty end delimiter.
	tail := "HTTP/1.1 200 OK\nContent-Length: 5\n\nabcd"
	sugTail, err := app.SuggestGrepExtract(tail, "abcd", strings.Index(tail, "abcd"))
	if err != nil {
		t.Fatalf("tail-of-text selection: %v", err)
	}
	if sugTail.Extracted != "abcd" || sugTail.EndDelimiter != "" {
		t.Fatalf("selection at the very end: anchors %q/%q extracted %q", sugTail.StartAfter, sugTail.EndDelimiter, sugTail.Extracted)
	}
}
