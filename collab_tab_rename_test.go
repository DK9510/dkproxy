package main

// R79 P72 — Collaborator tabs can be renamed (double-click the tab name in the strip, same as
// Repeater tabs). The name is trimmed, capped at 60 characters, an empty name is refused, the
// payloads on the tab are kept and the new name persists in the project database.

import (
	"strings"
	"testing"
)

func TestRenameCollabTab(t *testing.T) {
	st, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	a := &App{store: st}

	tab := a.CreateCollabTab("")
	if tab.ID == 0 || tab.Name != "1" {
		t.Fatalf("created tab = %+v, want name 1", tab)
	}
	// a payload on the tab must survive the rename
	if gen := a.GenerateCollabTabPayloads(tab.ID, "burpcollab", 2); gen.Error != "" || len(gen.Tab.Payloads) != 2 {
		t.Fatalf("payload generation: %+v", gen)
	}

	// trim + save
	got, err := a.RenameCollabTab(tab.ID, "  Checkout OAST  ")
	if err != nil {
		t.Fatalf("RenameCollabTab: %v", err)
	}
	if got.Name != "Checkout OAST" || got.ID != tab.ID {
		t.Fatalf("renamed tab = %+v, want name %q", got, "Checkout OAST")
	}
	if len(got.Payloads) != 2 {
		t.Fatalf("rename dropped the tab's payloads: %d left", len(got.Payloads))
	}

	// persisted (a fresh read from the database, as after a reopen)
	tabs, err := st.ListCollabTabs()
	if err != nil || len(tabs) != 1 || tabs[0].Name != "Checkout OAST" || len(tabs[0].Payloads) != 2 {
		t.Fatalf("ListCollabTabs after rename = %+v err=%v", tabs, err)
	}

	// empty / whitespace-only names are refused and leave the old name in place
	for _, bad := range []string{"", "   ", "\t\n"} {
		if _, err := a.RenameCollabTab(tab.ID, bad); err == nil || !strings.Contains(err.Error(), "empty") {
			t.Fatalf("RenameCollabTab(%q) should be refused as empty, got %v", bad, err)
		}
	}
	if tabs2, _ := st.ListCollabTabs(); len(tabs2) != 1 || tabs2[0].Name != "Checkout OAST" {
		t.Fatalf("an empty rename changed the name: %+v", tabs2)
	}

	// long names are capped at 60 characters (runes, not bytes)
	long := strings.Repeat("é", 70)
	got, err = a.RenameCollabTab(tab.ID, long)
	if err != nil {
		t.Fatalf("long rename: %v", err)
	}
	if n := len([]rune(got.Name)); n != 60 {
		t.Fatalf("long name kept %d runes, want 60", n)
	}

	// an unknown id is an error, not a silent no-op
	if _, err := a.RenameCollabTab(999999, "x"); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("unknown tab id should error, got %v", err)
	}

	// a numbered tab keeps its number when renamed, and the next auto name still picks the free one
	t2 := a.CreateCollabTab("")
	got, err = a.RenameCollabTab(t2.ID, "Login probe")
	if err != nil || got.Name != "Login probe" {
		t.Fatalf("second rename: %+v err=%v", got, err)
	}
	t3 := a.CreateCollabTab("")
	if t3.Name != "1" {
		t.Fatalf("auto name after renaming tab 1 away = %q, want 1 (the number is free now)", t3.Name)
	}
}
