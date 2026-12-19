package main

import (
	"strings"
	"testing"
)

// R75 (P1-9): Comparer shelf items carry a persisted source so the UI can filter Requests,
// Responses, Files and Other. Legacy rows with an empty source are classified from their old
// name prefix; the two-argument AddComparerItem contract stays compatible and files under Other.
func TestComparerShelfSourceClassification(t *testing.T) {
	a := agentTestApp(t)

	req, err := a.AddComparerShelfItem("flow #1 GET /api · request", "GET /api HTTP/1.1\nHost: x\n\n", "request")
	if err != nil {
		t.Fatal(err)
	}
	resp, err := a.AddComparerShelfItem("flow #1 GET /api · response body", `{"ok":true}`, "responses")
	if err != nil {
		t.Fatal(err)
	}
	file, err := a.AddComparerShelfItem("File: sample.txt", "line one\n", "FILES")
	if err != nil {
		t.Fatal(err)
	}
	legacy, err := a.AddComparerItem("A: raw paste", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	if req.Source != "request" || resp.Source != "response" || file.Source != "file" || legacy.Source != "other" {
		t.Fatalf("source aliases/legacy classification wrong: req=%q resp=%q file=%q legacy=%q", req.Source, resp.Source, file.Source, legacy.Source)
	}
	if _, err = a.AddComparerShelfItem("bad", "text", "cookies"); err == nil || !strings.Contains(err.Error(), "unsupported") {
		t.Fatalf("unknown source should be refused: %v", err)
	}

	// Rows written by older builds have source ''. They must still be classified sensibly.
	legacyRows := []struct{ name, text string }{
		{"File: old.txt", "file body"},
		{"flow #3 GET /x · response headers", "HTTP/1.1 204 No Content"},
		{"flow #4 POST /y · request body", "a=1"},
		{"Pasted text", "hello"},
	}
	for _, row := range legacyRows {
		if _, err := a.store.db.Exec(`INSERT INTO comparer_items(name,text,created_at) VALUES(?,?,1)`, row.name, row.text); err != nil {
			t.Fatal(err)
		}
	}
	items, err := a.GetComparerItems()
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 8 {
		t.Fatalf("expected 8 shelf items, got %d", len(items))
	}
	want := []string{"request", "response", "file", "other", "file", "response", "request", "other"}
	for i, w := range want {
		if items[i].Source != w {
			t.Fatalf("item %d (%q) source = %q, want %q", i, items[i].Name, items[i].Source, w)
		}
	}
	if items[0].Text != "GET /api HTTP/1.1\nHost: x\n\n" || items[1].Text != `{"ok":true}` {
		t.Fatalf("shelf text changed during classification: %+v", items[:2])
	}

	// The source survives a fresh App bound to the same store (reload/project reopen).
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	again, err := a2.GetComparerItems()
	if err != nil || len(again) != len(items) {
		t.Fatalf("reopen list failed: n=%d err=%v", len(again), err)
	}
	for i := range want {
		if again[i].Source != want[i] {
			t.Fatalf("reopened item %d source = %q, want %q", i, again[i].Source, want[i])
		}
	}
}

// R75 (P1-9): the Comparer sync-scroll preference is part of the persisted draft and resets to
// false for a fresh project.
func TestComparerDraftSyncScrollPersistence(t *testing.T) {
	a := agentTestApp(t)
	fresh, err := a.GetComparerDraft()
	if err != nil || fresh.SyncScroll {
		t.Fatalf("fresh draft should default syncScroll=false: %+v err=%v", fresh, err)
	}
	saved, err := a.SaveComparerDraft(ComparerDraft{Left: "a", Right: "b", Mode: "lines", SyncScroll: true})
	if err != nil || !saved.SyncScroll {
		t.Fatalf("save syncScroll failed: %+v err=%v", saved, err)
	}
	got, err := a.GetComparerDraft()
	if err != nil || !got.SyncScroll || got.Left != "a" || got.Right != "b" {
		t.Fatalf("syncScroll not persisted: %+v err=%v", got, err)
	}
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	got2, _ := a2.GetComparerDraft()
	if !got2.SyncScroll {
		t.Fatalf("syncScroll lost on reopen: %+v", got2)
	}
	// Saving without the flag turns it back off (checkbox unchecked).
	if _, err = a2.SaveComparerDraft(ComparerDraft{Left: "a", Right: "b", Mode: "lines"}); err != nil {
		t.Fatal(err)
	}
	got3, _ := a.GetComparerDraft()
	if got3.SyncScroll {
		t.Fatalf("syncScroll should be false after saving unchecked: %+v", got3)
	}
	if err = a.ClearComparerDraft(); err != nil {
		t.Fatal(err)
	}
	got4, _ := a.GetComparerDraft()
	if got4.SyncScroll {
		t.Fatalf("cleared draft should not keep syncScroll: %+v", got4)
	}
}
