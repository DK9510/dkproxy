package main

import (
	"testing"
)

func saveOrgItem(t *testing.T, a *App, host, path, note string) OrganizerItem {
	t.Helper()
	it, err := a.SaveOrganizerItem(OrganizerItem{FlowID: 0, Collection: "Inbox", Status: "New", Note: note,
		Flow: Flow{Method: "GET", Host: host, Path: path, URL: "http://" + host + path, Source: "proxy", Status: 200}})
	if err != nil {
		t.Fatalf("save organizer item: %v", err)
	}
	return it
}

// TestOrganizerBulkMove: MoveOrganizerItems moves exactly the chosen items into one collection,
// leaves the others alone, and the target collection shows up in the collection list.
func TestOrganizerBulkMove(t *testing.T) {
	a := agentTestApp(t)
	i1 := saveOrgItem(t, a, "a.example", "/one", "first")
	i2 := saveOrgItem(t, a, "a.example", "/two", "second")
	i3 := saveOrgItem(t, a, "a.example", "/three", "third")

	moved, err := a.MoveOrganizerItems([]int64{i1.ID, i2.ID}, "Findings")
	if err != nil {
		t.Fatalf("move: %v", err)
	}
	if moved != 2 {
		t.Fatalf("moved %d items, want 2", moved)
	}
	findings, err := a.GetOrganizerItems("Findings", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(findings) != 2 {
		t.Fatalf("Findings holds %d items, want 2", len(findings))
	}
	for _, it := range findings {
		if it.Collection != "Findings" {
			t.Errorf("item %d still says collection %q", it.ID, it.Collection)
		}
	}
	inbox, err := a.GetOrganizerItems("Inbox", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(inbox) != 1 || inbox[0].ID != i3.ID {
		t.Fatalf("Inbox should hold only the untouched item, got %+v", inbox)
	}
	cols, err := a.GetOrganizerCollections()
	if err != nil {
		t.Fatal(err)
	}
	if !listHas(cols, "Findings") {
		t.Errorf("Findings missing from the collection list: %v", cols)
	}

	// moving the same ids again into the same collection moves nothing new
	if moved, err := a.MoveOrganizerItems([]int64{i1.ID}, "Findings"); err != nil || moved != 1 {
		t.Errorf("re-move: moved=%d err=%v (the row still updates, so 1 is right)", moved, err)
	}
}

// TestOrganizerBulkMoveRejects keeps the binding honest on bad input.
func TestOrganizerBulkMoveRejects(t *testing.T) {
	a := agentTestApp(t)
	i1 := saveOrgItem(t, a, "a.example", "/one", "first")
	if _, err := a.MoveOrganizerItems(nil, "Findings"); err == nil {
		t.Errorf("no ids should be refused")
	}
	if _, err := a.MoveOrganizerItems([]int64{i1.ID}, "   "); err == nil {
		t.Errorf("a blank collection should be refused")
	}
	if _, err := a.MoveOrganizerItems([]int64{i1.ID}, "All items"); err == nil {
		t.Errorf("the reserved All items name should be refused")
	}
	// an unknown id changes nothing and is not an error
	if moved, err := a.MoveOrganizerItems([]int64{999999}, "Findings"); err != nil || moved != 0 {
		t.Errorf("unknown id: moved=%d err=%v, want 0,nil", moved, err)
	}
}
