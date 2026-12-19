package main

import (
	"strings"
	"testing"
)

func TestComparerDraftPersistence(t *testing.T) {
	a := agentTestApp(t)
	d, err := a.GetComparerDraft()
	if err != nil || d.UpdatedAt != 0 || d.Left != "" || d.Right != "" {
		t.Fatalf("fresh project should have no draft: %+v err=%v", d, err)
	}

	// Save: text both sides, mode, masks; unknown mask keys are dropped and all four keys exist.
	saved, err := a.SaveComparerDraft(ComparerDraft{Left: "a\nb", Right: "a\nc", Mode: "semantic", Masks: map[string]bool{"dates": true, "numbers": true, "bogus": true}})
	if err != nil {
		t.Fatal(err)
	}
	if saved.UpdatedAt <= 0 || saved.Mode != "semantic" || saved.Left != "a\nb" || saved.Right != "a\nc" {
		t.Fatalf("saved draft wrong: %+v", saved)
	}
	if len(saved.Masks) != 4 || !saved.Masks["dates"] || !saved.Masks["numbers"] || saved.Masks["uuids"] || saved.Masks["hex"] {
		t.Fatalf("draft masks wrong: %+v", saved.Masks)
	}
	got, err := a.GetComparerDraft()
	if err != nil || got.Left != "a\nb" || got.Right != "a\nc" || got.Mode != "semantic" || got.UpdatedAt != saved.UpdatedAt || !got.Masks["dates"] || !got.Masks["numbers"] || got.Masks["hex"] {
		t.Fatalf("get draft wrong: %+v err=%v", got, err)
	}

	// A fresh App on the same store (simulates reload) still sees the draft.
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	got2, err := a2.GetComparerDraft()
	if err != nil || got2.Left != "a\nb" || got2.Right != "a\nc" || got2.Mode != "semantic" || !got2.Masks["dates"] {
		t.Fatalf("draft did not persist across app instance: %+v err=%v", got2, err)
	}

	// Overwriting updates the single row in place.
	saved2, err := a2.SaveComparerDraft(ComparerDraft{Left: "x", Right: "", Mode: "hex", Masks: map[string]bool{"hex": true}})
	if err != nil || saved2.Mode != "hex" || saved2.Masks["hex"] != true || saved2.Masks["dates"] || saved2.UpdatedAt < saved.UpdatedAt {
		t.Fatalf("overwrite wrong: %+v err=%v", saved2, err)
	}
	got3, _ := a.GetComparerDraft()
	if got3.Left != "x" || got3.Right != "" || got3.Mode != "hex" || !got3.Masks["hex"] || got3.Masks["dates"] {
		t.Fatalf("after overwrite wrong: %+v", got3)
	}

	// Empty mode defaults to lines; masks always come back complete.
	saved3, err := a.SaveComparerDraft(ComparerDraft{Left: "l"})
	if err != nil || saved3.Mode != "lines" || len(saved3.Masks) != 4 || saved3.Masks["dates"] || saved3.Masks["uuids"] || saved3.Masks["hex"] || saved3.Masks["numbers"] {
		t.Fatalf("defaults wrong: %+v err=%v", saved3, err)
	}

	// Validation: unknown mode and oversized text are refused; the stored draft is unchanged.
	if _, err = a.SaveComparerDraft(ComparerDraft{Left: "new", Mode: "frobnicate"}); err == nil || !strings.Contains(err.Error(), "unsupported") {
		t.Fatalf("bad mode should error: %v", err)
	}
	if _, err = a.SaveComparerDraft(ComparerDraft{Left: strings.Repeat("x", comparerDraftMaxText+1)}); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("oversized left should error: %v", err)
	}
	if _, err = a.SaveComparerDraft(ComparerDraft{Right: strings.Repeat("y", comparerDraftMaxText+1), Mode: "lines"}); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("oversized right should error: %v", err)
	}
	got4, _ := a.GetComparerDraft()
	if got4.Left != "l" || got4.Mode != "lines" {
		t.Fatalf("refused save should not change the draft: %+v", got4)
	}

	// Clear removes the draft; clearing again is harmless.
	if err = a.ClearComparerDraft(); err != nil {
		t.Fatal(err)
	}
	got5, err := a.GetComparerDraft()
	if err != nil || got5.UpdatedAt != 0 || got5.Left != "" || got5.Mode != "" {
		t.Fatalf("clear did not remove the draft: %+v err=%v", got5, err)
	}
	if err = a.ClearComparerDraft(); err != nil {
		t.Fatalf("second clear should be harmless: %v", err)
	}
}
