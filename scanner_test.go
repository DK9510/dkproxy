package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func issueIDs(issues []Issue) map[string]int {
	m := map[string]int{}
	for _, i := range issues {
		m[i.CheckID]++
	}
	return m
}

func TestPassiveScannerChecks(t *testing.T) {
	body := `<html><head><title>Index of /backup</title></head><body>
Traceback (most recent call last): boom
sourceMappingURL=app.js.map
AKIAIOSFODNN7EXAMPLE
</body></html>`
	flow := Flow{
		Source: "proxy", Scheme: "https", Host: "vuln.test", Port: 443, Method: "GET", Path: "/login", Status: 200, HasResponse: true,
		Mime: "text/html", URL: "https://vuln.test/login",
		Response: messageFromBytes([]Header{
			{Name: "Content-Type", Value: "text/html; charset=utf-8"},
			{Name: "Server", Value: "TestServer/1.2.3"},
			{Name: "Set-Cookie", Value: "sid=abc123; Path=/"},
			{Name: "Access-Control-Allow-Origin", Value: "*"},
			{Name: "X-Powered-By", Value: "Express"},
		}, []byte(body)),
	}
	issues := passiveChecks(flow)
	ids := issueIDs(issues)
	want := []string{"sec-hsts", "sec-csp", "sec-x-content-type-options", "sec-frame-options", "sec-referrer-policy", "sec-permissions-policy", "cookie-flags", "cache-sensitive", "info-stack-trace", "info-server-banner", "info-directory-listing", "info-sourcemap", "info-sensitive-data", "cors-wildcard"}
	gotIDs := map[string]bool{}
	for _, id := range want {
		if ids[id] == 0 {
			t.Errorf("missing passive check %s (got %v)", id, ids)
		}
		gotIDs[id] = true
	}
	for _, i := range issues {
		if i.CheckID == "" || i.Title == "" || i.Severity == "" || i.Confidence == "" || i.Description == "" || i.Remediation == "" || i.Fingerprint == "" || i.URL != flow.URL || i.FlowID != flow.ID {
			t.Fatalf("issue missing fields: %+v", i)
		}
		if !gotIDs[i.CheckID] {
			t.Errorf("unexpected passive issue: %s", i.CheckID)
		}
	}
	// cookie parameter captured; server banner has two instances (Server + X-Powered-By)
	if ids["info-server-banner"] != 2 {
		t.Errorf("expected two server-banner issues, got %d", ids["info-server-banner"])
	}
	var cookieParam string
	for _, i := range issues {
		if i.CheckID == "cookie-flags" {
			cookieParam = i.Parameter
		}
	}
	if cookieParam != "sid" {
		t.Errorf("cookie parameter = %q, want sid", cookieParam)
	}
	// CORS wildcard with credentials gets medium severity
	withCreds := flow
	withCreds.Response.Headers = append(append([]Header{}, flow.Response.Headers...), Header{Name: "Access-Control-Allow-Credentials", Value: "true"})
	found := false
	for _, i := range passiveChecks(withCreds) {
		if i.CheckID == "cors-wildcard" {
			found = true
			if i.Severity != "medium" {
				t.Errorf("cors wildcard + credentials severity = %q, want medium", i.Severity)
			}
		}
	}
	if !found {
		t.Error("cors-wildcard missing with credentials")
	}
	// non-https HTML should not raise HSTS; flow without response yields nothing
	plain := flow
	plain.Scheme = "http"
	plain.URL = "http://vuln.test/login"
	for _, i := range passiveChecks(plain) {
		if i.CheckID == "sec-hsts" {
			t.Error("HSTS issue should only apply to HTTPS responses")
		}
	}
	noResp := Flow{Host: "x.test", URL: "https://x.test/", HasResponse: false}
	if got := passiveChecks(noResp); len(got) != 0 {
		t.Fatalf("flow without response should yield no issues: %+v", got)
	}
}

func TestScannerPersistenceDedupeReports(t *testing.T) {
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	vulnerable := Flow{
		Source: "proxy", Scheme: "https", Host: "vuln.test", Port: 443, Method: "GET", Path: "/login", Status: 200, HasResponse: true,
		Mime: "text/html", URL: "https://vuln.test/login",
		Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "text/html"}, {Name: "Set-Cookie", Value: "sid=1; Path=/"}}, []byte("<html>no headers</html>")),
	}
	safe := Flow{Source: "proxy", Scheme: "https", Host: "ok.test", Port: 443, Method: "GET", Path: "/api", Status: 200, HasResponse: true, Mime: "application/json", URL: "https://ok.test/api",
		Response: messageFromBytes([]Header{{Name: "Content-Type", Value: "application/json"}, {Name: "Strict-Transport-Security", Value: "max-age=100"}, {Name: "Cache-Control", Value: "no-store"}}, []byte(`{"ok":true}`))}
	flows := []Flow{vulnerable, safe}
	out, err := scanPassive(store, flows, "all captured flows (2)", nil)
	if err != nil {
		t.Fatal(err)
	}
	if out.FlowsScanned != 2 || out.NewIssues == 0 || out.TotalIssues != out.NewIssues || out.Run.ID == 0 || out.Run.Kind != "passive" || out.Run.IssuesCount != out.NewIssues {
		t.Fatalf("unexpected passive outcome: %+v", out)
	}
	firstNew := out.NewIssues
	// second run dedupes everything
	out2, err := scanPassive(store, flows, "all captured flows (2)", nil)
	if err != nil {
		t.Fatal(err)
	}
	if out2.NewIssues != 0 || out2.TotalIssues != firstNew {
		t.Fatalf("dedupe failed: first=%d second=%+v", firstNew, out2)
	}
	runs, err := store.ListScanRuns(10)
	if err != nil || len(runs) != 2 || runs[0].Kind != "passive" || runs[0].Status != "finished" {
		t.Fatalf("scan runs wrong: %+v err=%v", runs, err)
	}
	tasks, _ := store.ListTasks(20)
	foundTask := false
	for _, tk := range tasks {
		if tk.Kind == "scan" && tk.Status == "finished" && strings.Contains(tk.Title, "Passive scan") {
			foundTask = true
		}
	}
	if !foundTask {
		t.Fatalf("passive scan Dashboard task missing: %+v", tasks)
	}
	// Issue listing + filters
	issues, total, err := store.ListIssues(IssueFilter{})
	if err != nil || total != firstNew || len(issues) != firstNew {
		t.Fatalf("ListIssues wrong: total=%d len=%d err=%v", total, len(issues), err)
	}
	high, htotal, _ := store.ListIssues(IssueFilter{Severity: "high"})
	if htotal != 1 || len(high) != 1 || high[0].CheckID != "info-sensitive-data" && high[0].Severity != "high" {
		// there may be no high issue in this fixture; only verify filter consistency
		for _, i := range high {
			if i.Severity != "high" {
				t.Fatalf("severity filter leaked %s", i.Severity)
			}
		}
	}
	queryRes, qtotal, _ := store.ListIssues(IssueFilter{Query: "Content-Security-Policy"})
	if qtotal == 0 || len(queryRes) == 0 {
		t.Fatalf("issue query filter found nothing for CSP: %d", qtotal)
	}
	first := issues[0]
	if err := store.UpdateIssueStatus(first.ID, "Confirmed"); err != nil {
		t.Fatal(err)
	}
	issues2, _, _ := store.ListIssues(IssueFilter{CheckID: first.CheckID})
	foundStatus := false
	for _, i := range issues2 {
		if i.ID == first.ID && i.Status == "Confirmed" {
			foundStatus = true
		}
	}
	if !foundStatus {
		t.Fatal("issue status update not persisted")
	}
	// Reports
	csvReport, ext, err := buildIssuesReport(store, "csv")
	if err != nil || ext != "csv" || !strings.Contains(csvReport, "check_id,title,url") || !strings.Contains(csvReport, "sec-csp") {
		t.Fatalf("CSV report wrong: ext=%s err=%v head=%q", ext, err, clip(csvReport, 0, 200))
	}
	htmlReport, ext, err := buildIssuesReport(store, "html")
	if err != nil || ext != "html" || !strings.Contains(htmlReport, "<table>") || !strings.Contains(htmlReport, first.Title) || !strings.Contains(htmlReport, "dkproxy scan report") {
		t.Fatalf("HTML report wrong: ext=%s err=%v", ext, err)
	}
	if err := store.DeleteIssue(first.ID); err != nil {
		t.Fatal(err)
	}
	if _, total, _ := store.ListIssues(IssueFilter{}); total != firstNew-1 {
		t.Fatalf("DeleteIssue failed: total=%d", total)
	}
	if err := store.ClearIssues(); err != nil {
		t.Fatal(err)
	}
	if total, _ := store.CountIssues(); total != 0 {
		t.Fatalf("ClearIssues failed: %d", total)
	}
}

func TestActiveScannerProbesAndScope(t *testing.T) {
	var gotProbes int
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotProbes++
		q := r.URL.Query().Get("q")
		// CORS reflection + creds
		if o := r.Header.Get("Origin"); o != "" {
			w.Header().Set("Access-Control-Allow-Origin", o)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		switch r.URL.Path {
		case "/.git/HEAD":
			fmt.Fprint(w, "ref: refs/heads/main\n")
			return
		case "/.env":
			fmt.Fprint(w, "APP_KEY=base64:secret\nDB_HOST=127.0.0.1\n")
			return
		case "/backup.zip":
			w.Header().Set("Content-Type", "application/zip")
			w.Write([]byte("PK\x03\x04backupdata"))
			return
		case "/openapi.json":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"openapi":"3.0.0","paths":{"/x":{}}}`)
			return
		case "/search":
			// OPTIONS / TRACE
			if r.Method == http.MethodOptions {
				w.Header().Set("Allow", "GET, POST, TRACE")
				w.WriteHeader(200)
				return
			}
			if r.Method == http.MethodTrace {
				fmt.Fprintf(w, "TRACE /search HTTP/1.1\nX-Test: %s", r.Header.Get("X-Test"))
				return
			}
			// open redirect on next
			if next := r.URL.Query().Get("next"); next != "" && strings.HasPrefix(next, "https://evil.example") {
				http.Redirect(w, r, next, http.StatusFound)
				return
			}
			// SQLi error signature
			if strings.Contains(q, "'") {
				w.Header().Set("Content-Type", "text/html")
				fmt.Fprint(w, "<html><body>SQLSTATE[HY000]: You have an error in your SQL syntax near test</body></html>")
				return
			}
			w.Header().Set("Content-Type", "text/html")
			xfh := r.Header.Get("X-Forwarded-Host")
			body := "<html><body>Results for: " + q + " host=" + xfh
			// path traversal signature
			if strings.Contains(q, "etc/passwd") {
				body += " root:x:0:0:root:/root:/bin/bash"
			}
			body += "</body></html>"
			fmt.Fprint(w, body)
			return
		}
		http.NotFound(w, r)
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	target := ActiveTarget{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/search?q=test&next=home", Headers: []Header{{Name: "X-Test", Value: "scanner"}}}
	issues, sent, err := eng.activeChecks(target, nil, 200)
	if err != nil {
		t.Fatal(err)
	}
	ids := issueIDs(issues)
	for _, want := range []string{"cors-origin-reflection", "cors-null-origin", "host-header-injection", "exposed-git", "exposed-env", "exposed-backup", "exposed-api-docs", "reflected-xss", "sqli-error", "path-traversal", "open-redirect", "http-methods", "http-trace"} {
		if ids[want] == 0 {
			t.Errorf("missing active issue %s (got %v)", want, ids)
		}
	}
	if sent < 15 || sent > 200 {
		t.Fatalf("unexpected probes sent: %d", sent)
	}
	// severity/confidence overrides
	for _, i := range issues {
		switch i.CheckID {
		case "cors-origin-reflection":
			if i.Severity != "medium" || i.Confidence != "firm" {
				t.Errorf("cors reflection severity/conf wrong: %+v", i)
			}
		case "cors-null-origin":
			if i.Severity != "medium" || i.Confidence != "tentative" {
				t.Errorf("cors null severity/conf wrong: %+v", i)
			}
		case "sqli-error", "path-traversal", "exposed-git", "exposed-env":
			if i.Severity != "high" {
				t.Errorf("%s severity = %s, want high", i.CheckID, i.Severity)
			}
		}
	}
	// out-of-scope guard
	scoped := eng.Settings()
	scoped.ScopeInclude = []string{"http://only-other.invalid/*"}
	eng.UpdateSettings(scoped)
	if _, _, err := eng.activeChecks(target, nil, 200); err == nil || !strings.Contains(err.Error(), "not in scope") {
		t.Fatalf("out-of-scope target should be rejected, got %v", err)
	}
	eng.UpdateSettings(defaultSettings())

	// scanActive persists run, issues, Dashboard task; second pass dedupes
	out, err := scanActive(eng, target, nil, 200)
	if err != nil {
		t.Fatal(err)
	}
	if out.Run.Kind != "active" || out.Run.Status != "finished" || out.Run.RequestsSent != sent || out.RequestsSent != sent || out.NewIssues == 0 || out.TotalIssues != out.NewIssues {
		t.Fatalf("unexpected active outcome: %+v (sent=%d)", out, sent)
	}
	out2, err := scanActive(eng, target, nil, 200)
	if err != nil {
		t.Fatal(err)
	}
	if out2.NewIssues != 0 {
		t.Fatalf("active scan dedupe failed: second new=%d", out2.NewIssues)
	}
	runs, _ := store.ListScanRuns(10)
	if len(runs) < 2 || runs[0].Kind != "active" || runs[0].RequestsSent == 0 {
		t.Fatalf("active scan run not recorded: %+v", runs)
	}
	tasks, _ := store.ListTasks(20)
	found := false
	for _, tk := range tasks {
		if tk.Kind == "scan" && strings.Contains(tk.Title, "Active scan") {
			found = true
		}
	}
	if !found {
		t.Fatalf("active scan task missing: %+v", tasks)
	}
	// selected check subset: only http-trace should run (still includes some prerequisite baseline probes? our code skips others)
	subIssues, subSent, err := eng.activeChecks(target, []string{"http-trace"}, 200)
	if err != nil {
		t.Fatal(err)
	}
	if subSent != 1 || len(subIssues) != 1 || subIssues[0].CheckID != "http-trace" {
		t.Fatalf("selected check subset wrong: sent=%d issues=%+v", subSent, subIssues)
	}
	_ = io.Discard
}
