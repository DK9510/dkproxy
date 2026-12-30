package main

import (
	"strings"
	"testing"
)

func TestOrganizerCollectionsRenameDelete(t *testing.T) {
	a := agentTestApp(t)
	if _, err := a.CreateOrganizerCollection("Follow-up"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.CreateOrganizerCollection("Engagement"); err != nil {
		t.Fatal(err)
	}
	flow := policyTestFlow()
	it1, err := a.SaveOrganizerItem(OrganizerItem{Collection: "Follow-up", Status: "New", Note: "one", Flow: flow})
	if err != nil {
		t.Fatal(err)
	}
	it2, err := a.SaveOrganizerItem(OrganizerItem{Collection: "Follow-up", Status: "New", Note: "two", Flow: flow})
	if err != nil {
		t.Fatal(err)
	}
	it3, err := a.SaveOrganizerItem(OrganizerItem{Collection: "Engagement", Status: "New", Note: "three", Flow: flow})
	if err != nil {
		t.Fatal(err)
	}
	_ = it1
	_ = it2
	_ = it3

	// ---- validation (nothing changes) ----
	if _, err = a.RenameOrganizerCollection("Follow-up", "   "); err == nil || !strings.Contains(err.Error(), "name is required") {
		t.Fatalf("blank rename should error: %v", err)
	}
	if _, err = a.RenameOrganizerCollection("Follow-up", strings.Repeat("x", 81)); err == nil || !strings.Contains(err.Error(), "too long") {
		t.Fatalf("81-char rename should error: %v", err)
	}
	if _, err = a.RenameOrganizerCollection("Follow-up", "All items"); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("reserved rename should error: %v", err)
	}
	if _, err = a.RenameOrganizerCollection("Follow-up", "__all__"); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("reserved __all__ rename should error: %v", err)
	}
	if _, err = a.RenameOrganizerCollection("Follow-up", "Inbox"); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("rename to Inbox should error: %v", err)
	}
	// Conflict is case-insensitive against existing collections.
	if _, err = a.RenameOrganizerCollection("Follow-up", "ENGAGEMENT"); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("conflicting rename should error: %v", err)
	}
	if _, err = a.RenameOrganizerCollection("Inbox", "Start"); err == nil || !strings.Contains(err.Error(), "cannot be renamed or deleted") {
		t.Fatalf("renaming Inbox should error: %v", err)
	}
	if _, err = a.RenameOrganizerCollection("Missing", "X"); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("renaming missing should error: %v", err)
	}
	if _, err = a.DeleteOrganizerCollection("Inbox"); err == nil || !strings.Contains(err.Error(), "cannot be renamed or deleted") {
		t.Fatalf("deleting Inbox should error: %v", err)
	}
	if _, err = a.DeleteOrganizerCollection("Missing"); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("deleting missing should error: %v", err)
	}
	cols, _ := a.GetOrganizerCollections()
	for _, want := range []string{"Inbox", "Follow-up", "Engagement"} {
		if !listHas(cols, want) {
			t.Fatalf("after refused edits col %q missing: %v", want, cols)
		}
	}

	// ---- rename: items move with the collection ----
	cols, err = a.RenameOrganizerCollection("Follow-up", "Triage")
	if err != nil {
		t.Fatal(err)
	}
	if listHas(cols, "Follow-up") || !listHas(cols, "Triage") || !listHas(cols, "Engagement") || listCount(cols, "Triage") != 1 {
		t.Fatalf("rename list wrong: %v", cols)
	}
	items, err := a.GetOrganizerItems("Triage", "", "")
	if err != nil || len(items) != 2 || items[0].Collection != "Triage" || items[1].Collection != "Triage" {
		t.Fatalf("items should move to Triage: %+v err=%v", items, err)
	}
	old, _ := a.GetOrganizerItems("Follow-up", "", "")
	if len(old) != 0 {
		t.Fatalf("old collection should be empty: %+v", old)
	}
	eng, _ := a.GetOrganizerItems("Engagement", "", "")
	if len(eng) != 1 || eng[0].Note != "three" {
		t.Fatalf("other collection items should be untouched: %+v", eng)
	}

	// Case-only rename keeps the same rows.
	cols, err = a.RenameOrganizerCollection("Triage", "triage")
	if err != nil {
		t.Fatal(err)
	}
	if listHas(cols, "Triage") || !listHas(cols, "triage") {
		t.Fatalf("case-only rename list wrong: %v", cols)
	}
	items, _ = a.GetOrganizerItems("triage", "", "")
	if len(items) != 2 {
		t.Fatalf("case-only rename should keep items: %+v", items)
	}

	// ---- delete: items move to Inbox, the collection disappears ----
	cols, err = a.DeleteOrganizerCollection("triage")
	if err != nil {
		t.Fatal(err)
	}
	if listHas(cols, "triage") || !listHas(cols, "Engagement") || !listHas(cols, "Inbox") {
		t.Fatalf("delete list wrong: %v", cols)
	}
	inbox, _ := a.GetOrganizerItems("Inbox", "", "")
	if len(inbox) != 2 || inbox[0].Collection != "Inbox" || inbox[1].Collection != "Inbox" {
		t.Fatalf("deleted collection items should move to Inbox: %+v", inbox)
	}

	// Deleting a collection that still has an item moves that item too.
	cols, err = a.DeleteOrganizerCollection("Engagement")
	if err != nil {
		t.Fatal(err)
	}
	if len(cols) != 1 || cols[0] != "Inbox" {
		t.Fatalf("only Inbox should remain: %v", cols)
	}
	inbox, _ = a.GetOrganizerItems("Inbox", "", "")
	if len(inbox) != 3 {
		t.Fatalf("Inbox should hold all three items now: %+v", inbox)
	}

	// Persisted: a fresh App on the same store sees the same list/items.
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	cols2, _ := a2.GetOrganizerCollections()
	if len(cols2) != 1 || cols2[0] != "Inbox" {
		t.Fatalf("renamed/deleted state did not persist: %v", cols2)
	}
	inbox2, _ := a2.GetOrganizerItems("Inbox", "", "")
	if len(inbox2) != 3 {
		t.Fatalf("moved items did not persist: %+v", inbox2)
	}
}
