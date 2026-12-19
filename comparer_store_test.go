package main

import (
	"strings"
	"testing"
)

func TestComparerShelfPersists(t *testing.T) {
	a := agentTestApp(t)
	items, err := a.GetComparerItems()
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 {
		t.Fatalf("fresh comparer shelf should be empty, got %d items", len(items))
	}

	// Add A / Add B style items (text kept verbatim, size = chars, name preview).
	a1, err := a.AddComparerItem(`A: {"user":"alice"}`, `{"user":"alice"}`)
	if err != nil {
		t.Fatal(err)
	}
	if a1.ID <= 0 || a1.Size != len(`{"user":"alice"}`) || a1.CreatedAt <= 0 || a1.Name == "" {
		t.Fatalf("added item fields wrong: %+v", a1)
	}
	b1, err := a.AddComparerItem("File: sample.txt", "line one\nline two\n")
	if err != nil {
		t.Fatal(err)
	}
	// Empty name falls back to "Item".
	c1, err := a.AddComparerItem("   ", "third item")
	if err != nil {
		t.Fatal(err)
	}
	if c1.Name != "Item" {
		t.Fatalf("empty name should fall back to Item, got %q", c1.Name)
	}

	items, err = a.GetComparerItems()
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 {
		t.Fatalf("expected 3 shelf items, got %d", len(items))
	}
	if items[0].ID != a1.ID || items[0].Text != `{"user":"alice"}` || items[0].Size != a1.Size {
		t.Fatalf("item 0 wrong: %+v", items[0])
	}
	if items[1].ID != b1.ID || items[1].Text != "line one\nline two\n" || items[1].Size != 18 {
		t.Fatalf("item 1 wrong: %+v", items[1])
	}
	if items[2].ID != c1.ID || items[2].Name != "Item" {
		t.Fatalf("item 2 wrong: %+v", items[2])
	}

	// Remove one item; order and ids of the rest stay stable.
	if err := a.DeleteComparerItem(b1.ID); err != nil {
		t.Fatal(err)
	}
	items, _ = a.GetComparerItems()
	if len(items) != 2 || items[0].ID != a1.ID || items[1].ID != c1.ID {
		t.Fatalf("after delete wrong list: %+v", items)
	}
	if err := a.DeleteComparerItem(0); err == nil {
		t.Fatalf("delete with id 0 should error")
	}

	// Clear empties the shelf; adding again continues with a fresh id.
	if err := a.ClearComparerItems(); err != nil {
		t.Fatal(err)
	}
	items, _ = a.GetComparerItems()
	if len(items) != 0 {
		t.Fatalf("clear should empty the shelf: %+v", items)
	}
	d1, err := a.AddComparerItem("after clear", "value")
	if err != nil {
		t.Fatal(err)
	}
	if d1.ID <= c1.ID {
		t.Fatalf("autoincrement id should grow after clear: old %d new %d", c1.ID, d1.ID)
	}
}

func TestComparerShelfValidationAndLimit(t *testing.T) {
	a := agentTestApp(t)
	if _, err := a.AddComparerItem("empty", "   \n\t "); err == nil || !strings.Contains(err.Error(), "empty") {
		t.Fatalf("whitespace-only text should be refused: %v", err)
	}
	if _, err := a.AddComparerItem("big", strings.Repeat("x", comparerShelfMaxBytes+1)); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("oversize item should be refused: %v", err)
	}
	// The shelf is capped at 50 items.
	for i := 0; i < comparerShelfMaxItems; i++ {
		if _, err := a.AddComparerItem("item", "value"); err != nil {
			t.Fatalf("add %d failed: %v", i, err)
		}
	}
	if _, err := a.AddComparerItem("one too many", "value"); err == nil || !strings.Contains(err.Error(), "limited to 50") {
		t.Fatalf("51st item should be refused: %v", err)
	}
	n, err := a.store.CountComparerItems()
	if err != nil || n != comparerShelfMaxItems {
		t.Fatalf("count at limit = %d, %v", n, err)
	}
	if err := a.ClearComparerItems(); err != nil {
		t.Fatal(err)
	}
	if _, err := a.AddComparerItem("back", "value"); err != nil {
		t.Fatalf("add after clear failed: %v", err)
	}
}
