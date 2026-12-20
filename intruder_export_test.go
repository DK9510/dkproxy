package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// R79 P21 — the attack window's Save menu: a run's results table exported as CSV or JSON.
func TestExportIntruderRun(t *testing.T) {
	a := agentTestApp(t)
	store := a.store
	run := &IntruderRun{AttackType: "sniper", Target: "GET t.test/~x~", Status: "finished", TotalRequests: 3, Completed: 3, StartedAt: 1000, FinishedAt: 2000,
		Results: []IntruderResult{
			{Index: 0, Payloads: []string{"alpha"}, Status: 200, ResponseReceivedMs: 12, ResponseCompletedMs: 14, BodyLen: 512, Comment: `note, with "quotes"`},
			{Index: 1, Payloads: []string{"be,ta"}, Status: 404, ResponseReceivedMs: 9, ResponseCompletedMs: 10, BodyLen: 20},
			{Index: 2, Payloads: []string{"gamma"}, Status: 0, Error: "dial tcp: refused", TimedOut: true, BodyLen: 0},
		},
		PayloadSets: []IntruderRunSets{{Type: "list", Values: []string{"alpha", "be,ta", "gamma"}}}}
	if err := store.SaveIntruderRun(run); err != nil {
		t.Fatal(err)
	}

	// CSV through the App binding: no native dialog in tests -> written to <project>/exports/
	csvPath, err := a.ExportIntruderRun(run.ID, "csv")
	if err != nil {
		t.Fatalf("csv export: %v", err)
	}
	if !strings.HasSuffix(csvPath, "dkproxy-intruder-run-"+itoa64(run.ID)+".csv") || !strings.Contains(csvPath, "exports") {
		t.Fatalf("csv path wrong: %s", csvPath)
	}
	raw, rerr := os.ReadFile(csvPath)
	if rerr != nil {
		t.Fatal(rerr)
	}
	text := string(raw)
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	if len(lines) != 4 {
		t.Fatalf("expected a header + 3 rows, got %d lines:\n%s", len(lines), text)
	}
	header := lines[0]
	for _, want := range []string{"Request #", "Payload", "Status code", "Response received (ms)", "Timeout", "Error", "Length", "Comment", "Grep match"} {
		if !strings.Contains(header, want) {
			t.Fatalf("csv header missing %q: %s", want, header)
		}
	}
	if !strings.HasPrefix(lines[1], "1,alpha,200,") || !strings.Contains(lines[1], "512") {
		t.Fatalf("row 1 wrong: %s", lines[1])
	}
	// a comma inside a payload and quotes inside the comment must survive CSV quoting
	if !strings.Contains(lines[2], `"be,ta"`) {
		t.Fatalf("payload with a comma should be quoted: %s", lines[2])
	}
	if !strings.Contains(lines[1], `"note, with ""quotes"""`) {
		t.Fatalf("comment quoting wrong: %s", lines[1])
	}
	if !strings.Contains(lines[3], "dial tcp: refused") || !strings.Contains(lines[3], ",Yes,") {
		t.Fatalf("error/timeout row wrong: %s", lines[3])
	}

	// JSON export round-trips the stored run
	jsonPath, err := a.ExportIntruderRun(run.ID, "json")
	if err != nil {
		t.Fatalf("json export: %v", err)
	}
	rawJSON, rerr := os.ReadFile(jsonPath)
	if rerr != nil {
		t.Fatal(rerr)
	}
	var back IntruderRun
	if uerr := json.Unmarshal(rawJSON, &back); uerr != nil {
		t.Fatalf("json export is not valid JSON: %v", uerr)
	}
	if back.ID != run.ID || len(back.Results) != 3 || back.Results[1].Payloads[0] != "be,ta" {
		t.Fatalf("json round trip wrong: %+v", back)
	}

	// unknown format and missing run are real errors, not empty files
	if _, err := a.ExportIntruderRun(run.ID, "pdf"); err == nil {
		t.Fatal("unknown format should error")
	}
	if _, err := a.ExportIntruderRun(999999, "csv"); err == nil {
		t.Fatal("missing run should error")
	}
}

func itoa64(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
