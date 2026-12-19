package main

import (
	"fmt"
	"strings"
	"testing"
)

// TestDecoderHistoryRecordsAndPrunes: applied decodes are stored newest-first and the table is
// capped at decoderHistoryMax so it cannot grow without bound.
func TestDecoderHistoryRecordsAndPrunes(t *testing.T) {
	eng, store, _ := testEngine(t, defaultSettings())
	_ = eng
	for i := 0; i < decoderHistoryMax+7; i++ {
		if err := store.InsertDecoderHistory(&DecoderHistoryEntry{Op: "base64_decode", Input: fmt.Sprintf("in-%d", i), Output: fmt.Sprintf("out-%d", i)}); err != nil {
			t.Fatalf("insert %d: %v", i, err)
		}
	}
	list, err := store.ListDecoderHistory(0)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != decoderHistoryMax {
		t.Fatalf("kept %d entries, want the cap of %d", len(list), decoderHistoryMax)
	}
	if list[0].Input != fmt.Sprintf("in-%d", decoderHistoryMax+6) {
		t.Errorf("newest entry first expected, got %q", list[0].Input)
	}
	if list[0].ID <= list[len(list)-1].ID {
		t.Errorf("list is not newest-first: first id %d, last id %d", list[0].ID, list[len(list)-1].ID)
	}
	if err := store.ClearDecoderHistory(); err != nil {
		t.Fatal(err)
	}
	if list, _ := store.ListDecoderHistory(10); len(list) != 0 {
		t.Errorf("history should be empty after clear, got %d", len(list))
	}
}

// TestDecoderHistoryRecordsErrors: a failed decode is recorded with its error, not dropped.
func TestDecoderHistoryRecordsErrors(t *testing.T) {
	_, store, _ := testEngine(t, defaultSettings())
	if err := store.InsertDecoderHistory(&DecoderHistoryEntry{Op: "hex_decode", Input: "zz", Error: "invalid hex"}); err != nil {
		t.Fatal(err)
	}
	list, err := store.ListDecoderHistory(5)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || !strings.Contains(list[0].Error, "invalid hex") {
		t.Fatalf("error entry not recorded: %+v", list)
	}
}

// TestDecoderHistorySurvivesReopen: the history is in the project database, so it is still there
// when the store is reopened.
func TestDecoderHistorySurvivesReopen(t *testing.T) {
	dir := t.TempDir()
	st, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.InsertDecoderHistory(&DecoderHistoryEntry{Op: "url_decode", Input: "a%20b", Output: "a b"}); err != nil {
		t.Fatal(err)
	}
	st.Close()
	st2, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	list, err := st2.ListDecoderHistory(10)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Output != "a b" {
		t.Fatalf("history did not survive reopen: %+v", list)
	}
}
