package main

import (
	"strings"
	"testing"
)

func listHas(xs []string, want string) bool {
	for _, x := range xs {
		if x == want {
			return true
		}
	}
	return false
}

func listCount(xs []string, want string) int {
	n := 0
	for _, x := range xs {
		if x == want {
			n++
		}
	}
	return n
}

func TestOrganizerCollectionsPersist(t *testing.T) {
	a := agentTestApp(t)
	cols, err := a.GetOrganizerCollections()
	if err != nil {
		t.Fatal(err)
	}
	if len(cols) != 1 || cols[0] != "Inbox" {
		t.Fatalf("fresh collections should be just Inbox, got %v", cols)
	}

	// Creating a collection persists it even while it is empty.
	cols, err = a.CreateOrganizerCollection("  Follow-up  ")
	if err != nil {
		t.Fatal(err)
	}
	if !listHas(cols, "Follow-up") || !listHas(cols, "Inbox") {
		t.Fatalf("created collection missing: %v", cols)
	}
	// Duplicate names do not add a second entry.
	cols, err = a.CreateOrganizerCollection("Follow-up")
	if err != nil {
		t.Fatal(err)
	}
	if listCount(cols, "Follow-up") != 1 {
		t.Fatalf("duplicate collection entry: %v", cols)
	}
	// Validation.
	if _, err = a.CreateOrganizerCollection("   "); err == nil || !strings.Contains(err.Error(), "name is required") {
		t.Fatalf("blank collection name should error: %v", err)
	}
	if _, err = a.CreateOrganizerCollection("All items"); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("reserved collection name should error: %v", err)
	}
	if _, err = a.CreateOrganizerCollection("__all__"); err == nil {
		t.Fatalf("reserved __all__ name should error")
	}

	// A fresh App on the same store still sees the empty collection (simulates reload).
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	cols2, err := a2.GetOrganizerCollections()
	if err != nil {
		t.Fatal(err)
	}
	if !listHas(cols2, "Follow-up") {
		t.Fatalf("empty collection did not persist: %v", cols2)
	}

	// Collections used by items are still listed too, even if not created explicitly.
	flow := policyTestFlow()
	item := OrganizerItem{Collection: "Engagement", Status: "New", Note: "n", Flow: flow}
	saved, err := a2.SaveOrganizerItem(item)
	if err != nil {
		t.Fatal(err)
	}
	if saved.ID == 0 || saved.Collection != "Engagement" {
		t.Fatalf("organizer item save wrong: %+v", saved)
	}
	cols2, err = a2.GetOrganizerCollections()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Inbox", "Follow-up", "Engagement"} {
		if !listHas(cols2, want) {
			t.Fatalf("collections missing %q: %v", want, cols2)
		}
	}
	// No duplicates when a created collection is also used by an item.
	if _, err = a2.CreateOrganizerCollection("Engagement"); err != nil {
		t.Fatal(err)
	}
	cols2, _ = a2.GetOrganizerCollections()
	if listCount(cols2, "Engagement") != 1 {
		t.Fatalf("collection duplicated between table and items: %v", cols2)
	}

	// No project open.
	empty := &App{}
	if _, err := empty.CreateOrganizerCollection("X"); err == nil {
		t.Fatalf("no-project collection create should error")
	}
	if _, err := empty.GetOrganizerCollections(); err == nil {
		t.Fatalf("no-project collections list should error")
	}
}
