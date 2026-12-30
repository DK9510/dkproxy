package main

import (
	"strings"
	"testing"
)

func TestLocatorSavedSearches(t *testing.T) {
	a := agentTestApp(t)
	if list, err := a.GetLocatorSaved(); err != nil || len(list) != 0 {
		t.Fatalf("fresh project should have no saved searches: %+v err=%v", list, err)
	}

	p1 := LocatorRequest{Type: "text", Text: "error", MatchCase: true, RequestHeaders: true, RequestBody: true, ResponseHeaders: true, ResponseBody: true, Limit: 50}
	s1, err := a.SaveLocatorSaved("  Error pages  ", p1)
	if err != nil {
		t.Fatal(err)
	}
	if s1.ID <= 0 || s1.Name != "Error pages" || s1.CreatedAt <= 0 || s1.Params.Text != "error" || !s1.Params.MatchCase || s1.Params.Limit != 50 {
		t.Fatalf("saved search 1 wrong: %+v", s1)
	}
	p2 := LocatorRequest{Type: "text", Text: "tok_[0-9a-f]+", Regex: true, RequestHeaders: true, ResponseBody: true, Limit: 100}
	s2, err := a.SaveLocatorSaved("Tokens", p2)
	if err != nil {
		t.Fatal(err)
	}
	list, err := a.GetLocatorSaved()
	if err != nil || len(list) != 2 {
		t.Fatalf("expected 2 saved searches, got %+v err=%v", list, err)
	}
	// Sorted by name (case-insensitive): Error pages, Tokens.
	if list[0].Name != "Error pages" || list[1].Name != "Tokens" || list[1].ID != s2.ID || !list[1].Params.Regex {
		t.Fatalf("saved list order/fields wrong: %+v", list)
	}

	// Saving the same name in a different case updates the existing row in place.
	p3 := LocatorRequest{Type: "text", Text: "error page", Invert: true, RequestBody: true, Limit: 9999}
	s3, err := a.SaveLocatorSaved("error PAGES", p3)
	if err != nil {
		t.Fatal(err)
	}
	if s3.ID != s1.ID || s3.CreatedAt != s1.CreatedAt || s3.Name != "error PAGES" || s3.Params.Text != "error page" || !s3.Params.Invert || s3.Params.Limit != 500 {
		t.Fatalf("case-insensitive upsert wrong: %+v (orig %+v)", s3, s1)
	}
	list, _ = a.GetLocatorSaved()
	if len(list) != 2 || list[0].ID != s1.ID || list[0].Name != "error PAGES" {
		t.Fatalf("upsert changed the count or id: %+v", list)
	}

	// Non-text searches do not need a pattern; limit 0 defaults to 200.
	s4, err := a.SaveLocatorSaved("café 🔍 parameters", LocatorRequest{Type: "parameters", RequestHeaders: true, RequestBody: true, Limit: 0})
	if err != nil {
		t.Fatalf("unicode / non-text save failed: %v", err)
	}
	if s4.Params.Limit != 200 || s4.Name != "café 🔍 parameters" {
		t.Fatalf("unicode name / default limit wrong: %+v", s4)
	}
	list, _ = a.GetLocatorSaved()
	if len(list) != 3 || list[0].Name != "café 🔍 parameters" || list[1].Name != "error PAGES" || list[2].Name != "Tokens" {
		t.Fatalf("unicode saved search not listed in order: %+v", list)
	}

	// Validation.
	if _, err := a.SaveLocatorSaved("   ", p1); err == nil || !strings.Contains(err.Error(), "name is required") {
		t.Fatalf("blank name should error: %v", err)
	}
	if _, err := a.SaveLocatorSaved(strings.Repeat("x", 81), p1); err == nil || !strings.Contains(err.Error(), "too long") {
		t.Fatalf("81-char name should error: %v", err)
	}
	if _, err := a.SaveLocatorSaved("bad type", LocatorRequest{Type: "frobnicate", Text: "x"}); err == nil || !strings.Contains(err.Error(), "unsupported") {
		t.Fatalf("bad type should error: %v", err)
	}
	if _, err := a.SaveLocatorSaved("empty text", LocatorRequest{Type: "text", Text: "   "}); err == nil || !strings.Contains(err.Error(), "pattern") {
		t.Fatalf("empty text search should error: %v", err)
	}
	if _, err := a.SaveLocatorSaved("empty text", LocatorRequest{Type: "text", Text: "  "}); err == nil {
		t.Fatalf("empty text search should error")
	}
	// Refused saves must not have changed the stored list.
	if got, _ := a.GetLocatorSaved(); len(got) != 3 {
		t.Fatalf("refused saves changed the list: %+v", got)
	}

	// Delete.
	if err := a.DeleteLocatorSaved(0); err == nil || !strings.Contains(err.Error(), "choose") {
		t.Fatalf("delete with id 0 should error: %v", err)
	}
	if err := a.DeleteLocatorSaved(s2.ID); err != nil {
		t.Fatal(err)
	}
	if err := a.DeleteLocatorSaved(999999); err != nil {
		t.Fatalf("deleting an unknown id should be harmless: %v", err)
	}
	list, _ = a.GetLocatorSaved()
	if len(list) != 2 {
		t.Fatalf("after delete expected 2 saved searches, got %+v", list)
	}
	for _, it := range list {
		if it.ID == s2.ID {
			t.Fatalf("deleted saved search still listed: %+v", it)
		}
	}
}
