package main

import (
	"path/filepath"
	"testing"
)

// R79 P13 — Burp's "Increase delay in increments of X milliseconds" is a resource-pool column: it must
// round-trip through the store, default to 1000 ms when unset, and be added to an older database that
// predates the column (the migrate() ALTER path the desktop app takes on upgrade).
func TestResourcePoolDelayIncrementRoundTrip(t *testing.T) {
	st, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	p := &ResourcePool{Name: "Polite", MaxConcurrent: 2, DelayMs: 30, RandomDelayMs: 5, DelayIncrementMs: 500, ThrottleCodes: "429,504"}
	if err := st.SaveResourcePool(p); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetResourcePool(p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.DelayIncrementMs != 500 || got.MaxConcurrent != 2 || got.DelayMs != 30 || got.RandomDelayMs != 5 || got.ThrottleCodes != "429,504" {
		t.Fatalf("pool round-trip wrong: %+v", got)
	}
	list, err := st.ListResourcePools()
	if err != nil || len(list) != 1 || list[0].DelayIncrementMs != 500 {
		t.Fatalf("ListResourcePools lost the increment: %+v (err=%v)", list, err)
	}
	// unset increment falls back to the 1000 ms default rather than 0 (0 would mean "no back-off")
	p2 := &ResourcePool{Name: "Default increment", MaxConcurrent: 1}
	if err := st.SaveResourcePool(p2); err != nil {
		t.Fatal(err)
	}
	got2, _ := st.GetResourcePool(p2.ID)
	if got2.DelayIncrementMs != 1000 {
		t.Fatalf("unset delayIncrementMs should default to 1000, got %d", got2.DelayIncrementMs)
	}
	// editing keeps the column
	got.DelayIncrementMs = 250
	if err := st.SaveResourcePool(got); err != nil {
		t.Fatal(err)
	}
	got3, _ := st.GetResourcePool(p.ID)
	if got3.DelayIncrementMs != 250 {
		t.Fatalf("update lost the increment: %+v", got3)
	}
}

// An existing project DB created before the column must gain it through migrate().
func TestResourcePoolDelayIncrementMigratesOldDB(t *testing.T) {
	dir := t.TempDir()
	st, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`ALTER TABLE resource_pools DROP COLUMN delay_increment_ms`); err != nil {
		st.Close()
		t.Skipf("sqlite cannot drop the column here: %v", err)
	}
	st.Close()
	st2, err := OpenStore(dir)
	if err != nil {
		t.Fatalf("reopening an older database failed: %v", err)
	}
	defer st2.Close()
	p := &ResourcePool{Name: "After migration", MaxConcurrent: 3, DelayIncrementMs: 750}
	if err := st2.SaveResourcePool(p); err != nil {
		t.Fatalf("saving after migration failed: %v", err)
	}
	got, err := st2.GetResourcePool(p.ID)
	if err != nil || got.DelayIncrementMs != 750 {
		t.Fatalf("migrated column wrong: %+v (err=%v)", got, err)
	}
	if _, statErr := filepath.Match("*", dir); statErr != nil {
		t.Fatal(statErr)
	}
}
