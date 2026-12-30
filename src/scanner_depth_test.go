package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestActiveScanCanceledRunAndDelete(t *testing.T) {
	var hits atomic.Int32
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		select {
		case <-r.Context().Done():
			return
		case <-time.After(180 * time.Millisecond):
		}
		w.Header().Set("Content-Type", "text/html")
		if r.Header.Get("Origin") != "" {
			w.Header().Set("Access-Control-Allow-Origin", r.Header.Get("Origin"))
		}
		fmt.Fprint(w, "<html><body>slow</body></html>")
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	u, _ := url.Parse(origin.URL)
	target := ActiveTarget{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "GET", Path: "/slow?q=test"}
	selected := []string{"cors-origin-reflection", "cors-null-origin", "http-trace", "http-methods"}
	ctx, cancel := context.WithCancel(context.Background())
	type result struct {
		out ScanOutcome
		err error
	}
	done := make(chan result, 1)
	go func() {
		out, err := scanActiveCtx(ctx, eng, target, selected, 200)
		done <- result{out, err}
	}()
	deadline := time.Now().Add(3 * time.Second)
	for hits.Load() < 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if hits.Load() < 1 {
		t.Fatal("slow active probe never reached origin")
	}
	cancel()
	var res result
	select {
	case res = <-done:
	case <-time.After(4 * time.Second):
		t.Fatal("canceled active scan did not return promptly")
	}
	if res.err != nil {
		t.Fatalf("canceled scan returned error: %v", res.err)
	}
	out := res.out
	if !out.Canceled || out.Run.Status != "canceled" || out.Run.Kind != "active" {
		t.Fatalf("canceled outcome wrong: %+v run=%+v", out, out.Run)
	}
	if out.RequestsSent >= len(selected) {
		t.Fatalf("expected fewer sent requests than selected checks (%d), got %d", len(selected), out.RequestsSent)
	}
	if out.NewIssues != 0 || out.TotalIssues != 0 {
		t.Fatalf("canceled run should not find issues on empty responses: new=%d total=%d", out.NewIssues, out.TotalIssues)
	}
	if got := hits.Load(); got < 1 || got > 2 {
		t.Fatalf("origin should have received 1-2 requests before cancel, got %d", got)
	}
	before := hits.Load()
	time.Sleep(350 * time.Millisecond)
	if after := hits.Load(); after != before {
		t.Fatalf("probes continued after cancel: %d -> %d", before, after)
	}
	runs, _ := store.ListScanRuns(10)
	if len(runs) != 1 || runs[0].Status != "canceled" || runs[0].ID != out.Run.ID {
		t.Fatalf("canceled run not persisted correctly: %+v", runs)
	}
	tasks, _ := store.ListTasks(20)
	found := false
	for _, tk := range tasks {
		if tk.Kind == "scan" && tk.Status == "canceled" && strings.Contains(tk.Detail, "canceled") {
			found = true
		}
	}
	if !found {
		t.Fatalf("canceled Dashboard task missing: %+v", tasks)
	}
	// Deleting the run keeps any issues (none here) and removes the history row.
	if err := store.DeleteScanRun(out.Run.ID); err != nil {
		t.Fatal(err)
	}
	if runs, _ := store.ListScanRuns(10); len(runs) != 0 {
		t.Fatalf("scan run not deleted: %+v", runs)
	}
	if n, _ := store.CountIssues(); n != 0 {
		t.Fatalf("issue count changed by run deletion: %d", n)
	}
	if err := store.DeleteScanRun(999999); err != nil {
		t.Fatalf("deleting a missing run should be a no-op, got %v", err)
	}
}

func TestScanSubsetAndFilteredReports(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "OPTIONS" {
			w.Header().Set("Allow", "GET, POST, TRACE")
			w.WriteHeader(200)
			return
		}
		if r.Method == "TRACE" {
			fmt.Fprint(w, "TRACE /search HTTP/1.1")
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			w.Header().Set("Access-Control-Allow-Origin", o)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, "<html><body>ok</body></html>")
	}))
	defer origin.Close()
	eng, store, _ := testEngine(t, defaultSettings())
	u, _ := url.Parse(origin.URL)
	target := ActiveTarget{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "GET", Path: "/search?q=test&next=home"}
	out, err := scanActive(eng, target, []string{"cors-origin-reflection", "http-trace"}, 200)
	if err != nil {
		t.Fatal(err)
	}
	if out.Canceled || out.Run.Status != "finished" || out.NewIssues != 2 || out.RequestsSent != 2 || out.Run.RequestsSent != 2 {
		t.Fatalf("subset scan outcome wrong: %+v run=%+v", out, out.Run)
	}
	issues, total, _ := store.ListIssues(IssueFilter{})
	if total != 2 || len(issues) != 2 {
		t.Fatalf("expected 2 subset issues, got total=%d len=%d", total, len(issues))
	}
	seen := map[string]bool{}
	for _, i := range issues {
		seen[i.CheckID] = true
	}
	if !seen["cors-origin-reflection"] || !seen["http-trace"] || len(seen) != 2 {
		t.Fatalf("subset produced wrong checks: %v", seen)
	}

	// Filtered CSV/HTML reports only include matching issues.
	csvCORS, ext, err := buildIssuesReportFiltered(store, "csv", IssueFilter{CheckID: "cors-origin-reflection"})
	if err != nil || ext != "csv" {
		t.Fatalf("filtered CSV error: %v ext=%s", err, ext)
	}
	if !strings.Contains(csvCORS, "cors-origin-reflection") || strings.Contains(csvCORS, "http-trace") || strings.Count(strings.TrimSpace(csvCORS), "\n") != 1 {
		t.Fatalf("filtered CSV wrong:\n%s", csvCORS)
	}
	htmlCORS, ext, err := buildIssuesReportFiltered(store, "html", IssueFilter{CheckID: "cors-origin-reflection"})
	if err != nil || ext != "html" {
		t.Fatalf("filtered HTML error: %v ext=%s", err, ext)
	}
	if !strings.Contains(htmlCORS, "CORS origin reflection") || strings.Contains(htmlCORS, "HTTP TRACE method enabled") {
		t.Fatalf("filtered HTML contains wrong issues")
	}
	if !strings.Contains(htmlCORS, "1 issue(s) matched") || !strings.Contains(htmlCORS, "check=cors-origin-reflection") {
		t.Fatalf("filtered HTML header missing filter description: %s", clip(htmlCORS, 0, 400))
	}
	// Severity + query filters.
	htmlHigh, _, _ := buildIssuesReportFiltered(store, "html", IssueFilter{Severity: "high"})
	if strings.Contains(htmlHigh, "CORS origin reflection") || strings.Contains(htmlHigh, "HTTP TRACE method enabled") {
		t.Fatalf("high-only report should be empty for these low/info issues")
	}
	htmlSearch, _, _ := buildIssuesReportFiltered(store, "html", IssueFilter{Query: "TRACE"})
	if !strings.Contains(htmlSearch, "HTTP TRACE method enabled") || strings.Contains(htmlSearch, "CORS origin reflection") {
		t.Fatalf("search-filtered report wrong")
	}
	// Unfiltered report still includes both (compat).
	allHTML, _, _ := buildIssuesReport(store, "html")
	if !strings.Contains(allHTML, "CORS origin reflection") || !strings.Contains(allHTML, "HTTP TRACE method enabled") {
		t.Fatalf("unfiltered report missing issues")
	}
	// Runs table now has the active run; delete keeps issues.
	runs, _ := store.ListScanRuns(10)
	if len(runs) != 1 || runs[0].Status != "finished" || runs[0].RequestsSent != 2 {
		t.Fatalf("runs wrong: %+v", runs)
	}
	if err := store.DeleteScanRun(runs[0].ID); err != nil {
		t.Fatal(err)
	}
	if n, _ := store.CountIssues(); n != 2 {
		t.Fatalf("deleting a run must keep issues, got %d", n)
	}
}
