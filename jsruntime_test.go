package main

// Tests for the sandboxed JavaScript extension runtime (R78 C1 / P1-15).

import (
	"strings"
	"testing"
	"time"
)

func jsTestFlow() Flow {
	return Flow{
		ID: 42, Scheme: "https", Host: "shop.example.test", Port: 443, Method: "GET",
		Path: "/api/orders?id=7", URL: "https://shop.example.test/api/orders?id=7",
		Status: 200, Mime: "application/json", HasResponse: true,
		Request: Message{
			Headers:  []Header{{Name: "Authorization", Value: "Bearer t0ken"}, {Name: "Accept", Value: "*/*"}},
			BodyText: "",
		},
		Response: Message{
			Headers:  []Header{{Name: "Content-Type", Value: "application/json"}, {Name: "Set-Cookie", Value: "sid=abc"}},
			BodyText: `{"order":{"secret":"AKIA1234","user":"alice"}}`,
		},
	}
}

func TestJSCheckReportsOnMatch(t *testing.T) {
	script := `
if (response.status === 200 && response.body.indexOf("AKIA") !== -1) {
  report("Key leaked in order payload", "high", "response body contains an access key");
  log("scanned", request.url);
}
`
	res := runJSCheckBody("key-leak", script, jsTestFlow(), JSCaps{})
	if !res.OK {
		t.Fatalf("expected clean run, got errors %v", res.Errors)
	}
	if len(res.Reports) != 1 {
		t.Fatalf("expected 1 report, got %d (%v)", len(res.Reports), res.Reports)
	}
	r := res.Reports[0]
	if r.Title != "Key leaked in order payload" || r.Severity != "high" {
		t.Errorf("unexpected report %+v", r)
	}
	if !strings.Contains(r.Detail, "access key") {
		t.Errorf("detail lost: %q", r.Detail)
	}
	if len(res.Output) != 1 || !strings.Contains(res.Output[0], "/api/orders?id=7") {
		t.Errorf("output not captured: %v", res.Output)
	}
}

func TestJSCheckUnknownSeverityFallsBackToInfo(t *testing.T) {
	res := runJSCheckBody("sev", `report("x", "catastrophic", "");`, jsTestFlow(), JSCaps{})
	if len(res.Reports) != 1 || res.Reports[0].Severity != "info" {
		t.Fatalf("expected info fallback, got %+v", res.Reports)
	}
}

func TestJSCheckThrowIsRecordedAndDoesNotEscape(t *testing.T) {
	res := runJSCheckBody("boom", `throw new Error("kaboom from script");`, jsTestFlow(), JSCaps{})
	if res.OK || len(res.Errors) == 0 {
		t.Fatalf("expected an error, got OK=%v errors=%v", res.OK, res.Errors)
	}
	if !strings.Contains(strings.Join(res.Errors, " "), "kaboom from script") {
		t.Errorf("thrown message lost: %v", res.Errors)
	}
}

func TestJSCheckInfiniteLoopIsKilledAtTheWallClockCap(t *testing.T) {
	start := time.Now()
	res := runJSCheckBody("loop", `while (true) {}`, jsTestFlow(), JSCaps{TimeoutMs: 200})
	elapsed := time.Since(start)
	if !res.TimedOut {
		t.Fatalf("expected TimedOut, got %+v", res)
	}
	if res.OK {
		t.Errorf("a timed-out script must not report OK")
	}
	if len(res.Errors) == 0 || !strings.Contains(res.Errors[0], "time limit") {
		t.Errorf("expected a time limit error, got %v", res.Errors)
	}
	if elapsed > 3*time.Second {
		t.Errorf("cap not honoured: took %v", elapsed)
	}
}

func TestJSCheckHeapCapStopsRunawayAllocation(t *testing.T) {
	// String self-concatenation is not a good probe: goja refuses to build a string past its own
	// maximum length (RangeError) before the watchdog ever fires. A loop that keeps fresh
	// allocations alive in an array is what the heap cap is for.
	res := runJSCheckBody("hog", `var a = []; while (true) { a.push("x".repeat(200000)); }`,
		jsTestFlow(), JSCaps{TimeoutMs: 8000, MaxHeap: 32 << 20})
	if !res.HeapCapped && !res.TimedOut {
		t.Fatalf("expected the heap cap (or timeout) to stop the script, got %+v", res)
	}
	if res.OK {
		t.Errorf("a capped script must not report OK")
	}
}

func TestJSCheckOutputIsCappedAndLinesTruncated(t *testing.T) {
	res := runJSCheckBody("spam", `
for (var i = 0; i < 500; i++) { log("line " + i); }
log("x".repeat(9000));
`, jsTestFlow(), JSCaps{MaxOutput: 5})
	if len(res.Output) != 5 {
		t.Fatalf("expected 5 output lines, got %d", len(res.Output))
	}
	long := runJSCheckBody("longline", `log("y".repeat(9000));`, jsTestFlow(), JSCaps{})
	if len(long.Output) != 1 {
		t.Fatalf("expected 1 line, got %d", len(long.Output))
	}
	if len(long.Output[0]) > jsMaxLineLen+8 {
		t.Errorf("long line not truncated: %d chars", len(long.Output[0]))
	}
}

func TestJSCheckReportsAreCapped(t *testing.T) {
	res := runJSCheckBody("flood", `for (var i = 0; i < 400; i++) { report("r" + i, "low", ""); }`,
		jsTestFlow(), JSCaps{MaxReports: 3})
	if len(res.Reports) != 3 {
		t.Fatalf("expected 3 reports, got %d", len(res.Reports))
	}
}

func TestJSCheckExposesRequestAndResponse(t *testing.T) {
	res := runJSCheckBody("api", `
log("method", request.method);
log("host", request.host);
log("auth", request.headers["authorization"]);
log("status", response.status);
log("ct", response.headers["content-type"]);
log("truncated", String(request.bodyTruncated), String(response.bodyTruncated));
log("hasResponse", String(response.hasResponse));
`, jsTestFlow(), JSCaps{})
	if !res.OK {
		t.Fatalf("script failed: %v", res.Errors)
	}
	joined := strings.Join(res.Output, "|")
	for _, want := range []string{"method GET", "host shop.example.test", "auth Bearer t0ken",
		"status 200", "ct application/json", "truncated false false", "hasResponse true"} {
		if !strings.Contains(joined, want) {
			t.Errorf("missing %q in output %q", want, joined)
		}
	}
}

func TestJSCheckBodyIsTruncatedForLargeMessages(t *testing.T) {
	big := strings.Repeat("A", 4096)
	f := jsTestFlow()
	f.Response.BodyText = big
	res := runJSCheckBody("cut", `
log(String(response.body.length), String(response.bodyTruncated));
`, f, JSCaps{MaxBody: 100})
	if !res.OK || len(res.Output) != 1 {
		t.Fatalf("run failed: %v %v", res.Errors, res.Output)
	}
	if res.Output[0] != "100 true" {
		t.Errorf("expected '100 true', got %q", res.Output[0])
	}
}

func TestValidateJSExtensionRejectsSyntaxErrors(t *testing.T) {
	if err := validateJSExtension("ok", `report("fine", "info", "");`); err != nil {
		t.Fatalf("valid script rejected: %v", err)
	}
	if err := validateJSExtension("bad", `if (response.status == 200 { report("x"); }`); err == nil {
		t.Fatalf("syntax error accepted")
	}
	if err := validateJSExtension("empty", "   "); err == nil {
		t.Fatalf("empty body accepted")
	}
}

func TestValidateExtensionRuleDispatchesByLanguage(t *testing.T) {
	if err := validateExtensionRule("check", "javascript", "js", `report("x","low","")`); err != nil {
		t.Errorf("javascript check rejected: %v", err)
	}
	if err := validateExtensionRule("check", "javascript", "js", `function (`); err == nil {
		t.Errorf("broken javascript check accepted")
	}
	// A JSON rule must still go down the JSON path, not the JS one.
	if err := validateExtensionRule("check", "json", "r", `{"title":"t","match":{"status":[200]}}`); err != nil {
		t.Errorf("valid json check rejected: %v", err)
	}
	if err := validateExtensionRule("check", "json", "r", `{not json`); err == nil {
		t.Errorf("broken json check accepted")
	}
}

func TestJSExtensionIssuesAndRunLog(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	ext := ExtensionItem{
		Name: "js-key-leak", Kind: "check", Language: "javascript", Enabled: true,
		Body: `if (response.body.indexOf("AKIA") !== -1) { report("Key leaked in order payload", "high", "AKIA in body"); log("hit", response.status); } else { log("miss"); }`,
	}
	if err := store.InsertExtension(&ext); err != nil {
		t.Fatalf("insert extension: %v", err)
	}
	if ext.ID == 0 {
		t.Fatalf("extension id not assigned")
	}

	issues := customPassiveIssues(store, []ExtensionItem{ext}, jsTestFlow())
	if len(issues) != 1 {
		t.Fatalf("expected 1 issue, got %d: %+v", len(issues), issues)
	}
	got := issues[0]
	if got.CheckID != "custom-"+itoa(ext.ID) || got.Family != "custom" || got.Severity != "high" {
		t.Errorf("issue shape wrong: %+v", got)
	}
	if !strings.Contains(got.Evidence, "AKIA in body") {
		t.Errorf("evidence lost: %q", got.Evidence)
	}

	runs, err := store.ListExtensionRuns(10)
	if err != nil {
		t.Fatalf("list runs: %v", err)
	}
	if len(runs) != 1 {
		t.Fatalf("expected 1 recorded run, got %d", len(runs))
	}
	if !runs[0].OK || runs[0].Name != "js-key-leak" {
		t.Errorf("run not recorded correctly: %+v", runs[0])
	}
	if len(runs[0].Output) != 1 || !strings.Contains(runs[0].Output[0], "hit 200") {
		t.Errorf("run output lost: %v", runs[0].Output)
	}
	if len(runs[0].Reports) != 1 || !strings.Contains(runs[0].Reports[0], "high") {
		t.Errorf("run reports lost: %v", runs[0].Reports)
	}

	// A throwing script records an error and produces no issue, and the pipeline carries on.
	bad := ExtensionItem{
		Name: "js-throws", Kind: "check", Language: "javascript", Enabled: true,
		Body: `throw new Error("script exploded");`,
	}
	if err := store.InsertExtension(&bad); err != nil {
		t.Fatalf("insert bad extension: %v", err)
	}
	badIssues := customPassiveIssues(store, []ExtensionItem{bad}, jsTestFlow())
	if len(badIssues) != 0 {
		t.Fatalf("a throwing script must not produce issues, got %+v", badIssues)
	}
	runs, _ = store.ListExtensionRuns(10)
	if len(runs) != 2 {
		t.Fatalf("expected 2 runs, got %d", len(runs))
	}
	newest := sortRunsNewestFirst(runs)[0]
	if newest.OK || len(newest.Errors) == 0 || !strings.Contains(strings.Join(newest.Errors, " "), "script exploded") {
		t.Errorf("throwing run not recorded: %+v", newest)
	}

	// A disabled check never runs at all.
	disabled := ext
	disabled.Enabled = false
	disabled.ID = 0
	disabled.Name = "js-disabled"
	if err := store.InsertExtension(&disabled); err != nil {
		t.Fatalf("insert disabled: %v", err)
	}
	if got := customPassiveIssues(store, []ExtensionItem{disabled}, jsTestFlow()); len(got) != 0 {
		t.Errorf("disabled JS check produced issues: %+v", got)
	}
	runs, _ = store.ListExtensionRuns(10)
	if len(runs) != 2 {
		t.Errorf("disabled check should not have recorded a run: %d runs", len(runs))
	}

	if err := store.ClearExtensionRuns(); err != nil {
		t.Fatalf("clear: %v", err)
	}
	runs, _ = store.ListExtensionRuns(10)
	if len(runs) != 0 {
		t.Errorf("clear left %d runs", len(runs))
	}
}

func TestJSRunLogIsPruned(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()
	for i := 0; i < jsMaxRunsKept+25; i++ {
		if err := store.InsertExtensionRun(&ExtensionRun{Name: "r", CreatedAt: nowMs() + int64(i)}); err != nil {
			t.Fatalf("insert: %v", err)
		}
	}
	runs, err := store.ListExtensionRuns(jsMaxRunsKept + 100)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(runs) != jsMaxRunsKept {
		t.Fatalf("expected the log pruned to %d, got %d", jsMaxRunsKept, len(runs))
	}
	if runs[0].CreatedAt < runs[len(runs)-1].CreatedAt {
		t.Errorf("runs not newest-first: %d then %d", runs[0].CreatedAt, runs[len(runs)-1].CreatedAt)
	}
}

func TestJSExtensionJoinsTheScanRulePolicy(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()
	ext := ExtensionItem{
		Name: "js-policy", Kind: "check", Language: "javascript", Enabled: true,
		Body: `report("policy probe", "medium", "");`,
	}
	if err := store.InsertExtension(&ext); err != nil {
		t.Fatalf("insert: %v", err)
	}
	pol := store.scanRulePolicy()
	rule, ok := pol.ruleLookup("custom-" + itoa(ext.ID))
	if !ok {
		t.Fatalf("javascript check missing from the scan rule policy")
	}
	if !rule.Enabled {
		t.Errorf("rule should follow ext.Enabled (true)")
	}
	if !pol.allowsIssue("custom-"+itoa(ext.ID), "medium") {
		t.Errorf("policy refused an issue the enabled check produced")
	}
}
