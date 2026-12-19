package main

import (
	"strconv"
	"strings"
	"testing"
)

// TestComparerReportContent: the exported report carries the mode, the counts and each diff line
// with its marker (+ added, - removed, space unchanged).
func TestComparerReportContent(t *testing.T) {
	left := "host: a.example\nuser: alice\nrole: viewer"
	right := "host: a.example\nuser: bob\nrole: admin\nextra: 1"
	rep := buildComparerReport(left, right, "lines")
	for _, want := range []string{
		"dkproxy — Comparer diff report",
		"Mode: lines",
		"Left length:",
		"Changes:",
		"- user: alice",
		"+ user: bob",
		"+ extra: 1",
		"  host: a.example",
	} {
		if !strings.Contains(rep, want) {
			t.Errorf("report missing %q\n---\n%s", want, rep)
		}
	}
	if !strings.Contains(rep, "--- diff ---") {
		t.Errorf("report has no diff section marker")
	}
}

// TestComparerReportCountsMatchDiff: the header numbers come from the same comparison that drew
// the lines, so they cannot drift.
func TestComparerReportCountsMatchDiffline(t *testing.T) {
	rep := buildComparerReport("a\nb", "a\nc", "lines")
	res := CompareText("a\nb", "a\nc", "lines")
	if !strings.Contains(rep, "+"+strconv.Itoa(res.Added)+" added") {
		t.Errorf("added count %d not reflected in report:\n%s", res.Added, rep)
	}
	if res.Added == 0 || res.Removed == 0 {
		t.Fatalf("fixture should produce both an add and a remove, got +%d -%d", res.Added, res.Removed)
	}
	pluses := strings.Count(rep, "\n+ ")
	spaces := 0
	for _, ln := range strings.Split(rep, "\n") {
		if strings.HasPrefix(ln, " ") && !strings.HasPrefix(ln, "Mode") && !strings.HasPrefix(ln, "Generated") && !strings.HasPrefix(ln, "Left") && !strings.HasPrefix(ln, "Changes") && !strings.HasPrefix(ln, "Note") {
			spaces++
		}
	}
	if pluses < 1 {
		t.Errorf("no '+' lines in the report:\n%s", rep)
	}
	if spaces < 1 {
		t.Errorf("no unchanged lines in the report:\n%s", rep)
	}
}

// TestComparerExportEmptyRejected: exporting two empty sides is refused before the dialog.
func TestComparerExportEmptyRejected(t *testing.T) {
	a := agentTestApp(t)
	if _, err := a.ExportComparerDiff("", "   ", "lines"); err == nil {
		t.Errorf("an empty comparison should be refused")
	}
}
