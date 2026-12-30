package main

import (
	"testing"
)

// newHistoryStore opens a throwaway project store for the Repeater history tests.
func newHistoryStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

// TestRepeaterHistoryRoundTrip pins that a send's request snapshot and response flow come back
// intact and oldest-first, which is what the Repeater back/forward history reads.
func TestRepeaterHistoryRoundTrip(t *testing.T) {
	s := newHistoryStore(t)
	tab := &RepeaterTab{Title: "t", Request: RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: 8080, Method: "GET", Path: "/a", Headers: []Header{}}, Group: "g1"}
	if err := s.SaveRepeaterTab(tab); err != nil {
		t.Fatalf("SaveRepeaterTab: %v", err)
	}
	for i, path := range []string{"/a", "/b", "/c"} {
		e := RepeaterHistoryEntry{
			TabID:   tab.ID,
			URL:     "http://127.0.0.1:8080" + path,
			Request: RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: 8080, Method: "GET", Path: path, Headers: []Header{{Name: "Host", Value: "127.0.0.1:8080"}}},
			Flow:    Flow{Status: 200 + i, Path: path, HasResponse: true, Response: Message{BodyText: "body" + path}},
			At:      int64(1000 + i),
		}
		if err := s.AddRepeaterHistory(&e); err != nil {
			t.Fatalf("AddRepeaterHistory: %v", err)
		}
		if e.ID == 0 {
			t.Fatal("id was not assigned")
		}
	}
	got, err := s.ListRepeaterHistory(tab.ID)
	if err != nil {
		t.Fatalf("ListRepeaterHistory: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("want 3 entries, got %d", len(got))
	}
	if got[0].Request.Path != "/a" || got[2].Request.Path != "/c" {
		t.Fatalf("entries are not oldest-first: %q .. %q", got[0].Request.Path, got[2].Request.Path)
	}
	if got[1].URL != "http://127.0.0.1:8080/b" || got[1].Flow.Status != 201 || got[1].Flow.Response.BodyText != "body/b" {
		t.Fatalf("entry did not round-trip: %+v", got[1])
	}
	if got[0].Request.Headers[0].Value != "127.0.0.1:8080" {
		t.Fatalf("request headers did not round-trip: %+v", got[0].Request.Headers)
	}
}

// TestRepeaterHistoryIsPerTabAndPrunes pins the two things that keep the list honest: another tab
// never sees this tab's sends, and a long session is capped instead of growing the project DB.
func TestRepeaterHistoryIsPerTabAndPrunes(t *testing.T) {
	s := newHistoryStore(t)
	a := &RepeaterTab{Title: "a", Request: RepeaterRequest{Headers: []Header{}}}
	b := &RepeaterTab{Title: "b", Request: RepeaterRequest{Headers: []Header{}}}
	if err := s.SaveRepeaterTab(a); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveRepeaterTab(b); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < repeaterHistoryCap+5; i++ {
		e := RepeaterHistoryEntry{TabID: a.ID, Request: RepeaterRequest{Path: "/x", Headers: []Header{}}}
		if err := s.AddRepeaterHistory(&e); err != nil {
			t.Fatal(err)
		}
	}
	other := RepeaterHistoryEntry{TabID: b.ID, URL: "http://other/", Request: RepeaterRequest{Headers: []Header{}}}
	if err := s.AddRepeaterHistory(&other); err != nil {
		t.Fatal(err)
	}
	gotA, _ := s.ListRepeaterHistory(a.ID)
	if len(gotA) != repeaterHistoryCap {
		t.Fatalf("tab a: want %d entries after prune, got %d", repeaterHistoryCap, len(gotA))
	}
	gotB, _ := s.ListRepeaterHistory(b.ID)
	if len(gotB) != 1 || gotB[0].URL != "http://other/" {
		t.Fatalf("tab b: want its own single entry, got %+v", gotB)
	}
}

// TestRepeaterHistoryClearAndTabDelete pins that clearing a tab keeps other tabs' history and
// that deleting a tab takes its history with it (no orphan rows left to leak into another tab).
func TestRepeaterHistoryClearAndTabDelete(t *testing.T) {
	s := newHistoryStore(t)
	a := &RepeaterTab{Title: "a", Request: RepeaterRequest{Headers: []Header{}}}
	b := &RepeaterTab{Title: "b", Request: RepeaterRequest{Headers: []Header{}}}
	if err := s.SaveRepeaterTab(a); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveRepeaterTab(b); err != nil {
		t.Fatal(err)
	}
	for _, tab := range []*RepeaterTab{a, b} {
		for i := 0; i < 2; i++ {
			e := RepeaterHistoryEntry{TabID: tab.ID, Request: RepeaterRequest{Headers: []Header{}}}
			if err := s.AddRepeaterHistory(&e); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := s.ClearRepeaterHistory(a.ID); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.ListRepeaterHistory(a.ID); len(got) != 0 {
		t.Fatalf("tab a: want 0 after clear, got %d", len(got))
	}
	if got, _ := s.ListRepeaterHistory(b.ID); len(got) != 2 {
		t.Fatalf("tab b: clear of tab a must not touch it, got %d", len(got))
	}
	if err := s.DeleteRepeaterTab(b.ID); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.ListRepeaterHistory(b.ID); len(got) != 0 {
		t.Fatalf("deleting a tab must drop its history, got %d rows", len(got))
	}
}
