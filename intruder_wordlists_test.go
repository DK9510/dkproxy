package main

import (
	"strings"
	"testing"
	"unicode/utf8"
)

// R79 P29 — Burp Suite's built-in Intruder payload lists ("Add from list...").
func TestIntruderWordlistsRegistry(t *testing.T) {
	app := &App{}
	lists := app.IntruderWordlists()
	if len(lists) != len(intruderWordlistTable) {
		t.Fatalf("IntruderWordlists() returned %d lists, table has %d", len(lists), len(intruderWordlistTable))
	}
	seen := map[string]bool{}
	samples := 0
	for _, l := range lists {
		if l.ID == "" || l.Name == "" || l.File == "" {
			t.Fatalf("incomplete list entry: %+v", l)
		}
		if seen[l.ID] {
			t.Fatalf("duplicate list id %q", l.ID)
		}
		seen[l.ID] = true
		if l.Count == 0 {
			t.Fatalf("list %q (%s) is empty", l.Name, l.File)
		}
		if l.Group == "sample" {
			samples++
		} else if l.Group != "more" {
			t.Fatalf("list %q has unexpected group %q", l.Name, l.Group)
		}
	}
	if samples != intruderWordlistSampleCount {
		t.Fatalf("expected %d sample lists (Burp's dropdown), got %d", intruderWordlistSampleCount, samples)
	}
	// Burp's dropdown order must be preserved: the first entries are the sample lists.
	wantFirst := []string{"Fuzzing - quick", "Fuzzing - full", "Usernames", "Passwords", "Short words"}
	for i, want := range wantFirst {
		if lists[i].Name != want {
			t.Fatalf("list %d is %q, want %q", i, lists[i].Name, want)
		}
	}
	for _, want := range []string{"a-z", "A-Z", "0-9", "Directories - short", "Directories - long", "Filenames - short", "Filenames - long", "Extensions - short", "Extensions - long"} {
		found := false
		for _, l := range lists[:intruderWordlistSampleCount] {
			if l.Name == want {
				found = true
			}
		}
		if !found {
			t.Fatalf("Burp dropdown list %q is missing from the sample group", want)
		}
	}
}

func TestIntruderWordlistValues(t *testing.T) {
	app := &App{}
	total := 0
	for _, l := range app.IntruderWordlists() {
		vals, err := app.IntruderWordlistValues(l.ID)
		if err != nil {
			t.Fatalf("IntruderWordlistValues(%q): %v", l.ID, err)
		}
		if len(vals) != l.Count {
			t.Fatalf("list %q: values %d, advertised count %d", l.Name, len(vals), l.Count)
		}
		total += len(vals)
		if len(vals) == 0 {
			t.Fatalf("list %q has no values", l.Name)
		}
		for _, v := range vals {
			// A payload that is not valid UTF-8 cannot survive the JSON trip to the UI: catch it here.
			if !utf8.ValidString(v) {
				t.Fatalf("list %q holds a payload that is not valid UTF-8: %q", l.Name, v)
			}
		}
	}
	if total < 50000 {
		t.Fatalf("only %d payloads across all lists — the embedded files look truncated", total)
	}
}

func TestIntruderWordlistKnownContents(t *testing.T) {
	app := &App{}
	lower, err := app.IntruderWordlistValues("a-z")
	if err != nil {
		t.Fatal(err)
	}
	if len(lower) != 26 || lower[0] != "a" || lower[25] != "z" {
		t.Fatalf("a-z list wrong: %d items, first %q last %q", len(lower), lower[0], lower[len(lower)-1])
	}
	upper, err := app.IntruderWordlistValues("a-z-uppercase")
	if err != nil {
		t.Fatal(err)
	}
	if len(upper) != 26 || upper[0] != "A" || upper[25] != "Z" {
		t.Fatalf("A-Z list wrong: %d items, first %q last %q", len(upper), upper[0], upper[len(upper)-1])
	}
	digits, err := app.IntruderWordlistValues("0-9")
	if err != nil {
		t.Fatal(err)
	}
	if len(digits) != 10 || digits[0] != "0" || digits[9] != "9" {
		t.Fatalf("0-9 list wrong: %v", digits)
	}
	dirs, err := app.IntruderWordlistValues("directories-short")
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(dirs, "\n")
	for _, want := range []string{"admin", "backup"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("Directories - short is missing %q", want)
		}
	}
	quick, err := app.IntruderWordlistValues("fuzzing-quick")
	if err != nil {
		t.Fatal(err)
	}
	if len(quick) != 39 {
		t.Fatalf("Fuzzing - quick should hold Burp's 39 payloads, got %d", len(quick))
	}
	// Burp's SQL injection list has two deliberately invalid-UTF-8 payloads (overlong encodings);
	// they are dropped so the list can reach the UI, which is why the count is 164 and not 166.
	sqli, err := app.IntruderWordlistValues("fuzzing-sql-injection")
	if err != nil {
		t.Fatal(err)
	}
	if len(sqli) != 164 {
		t.Fatalf("Fuzzing - SQL injection should hold 164 UTF-8-safe payloads, got %d", len(sqli))
	}
	if _, err := app.IntruderWordlistValues("no-such-list"); err == nil || !strings.Contains(err.Error(), "unknown payload list") {
		t.Fatalf("expected an unknown-list error, got %v", err)
	}
	if _, err := app.IntruderWordlistValues(""); err == nil {
		t.Fatal("empty id should be rejected")
	}
}

func TestIntruderWordlistSplit(t *testing.T) {
	cases := []struct {
		raw  string
		want int
	}{
		{"a\nb\nc", 3},
		{"a\nb\nc\n", 3},
		{"a\n\nb", 3}, // a blank payload in the middle stays
		{"single", 1},
		{"", 0},
		{"\n", 0},
		{"a\r\nb", 2},
	}
	for _, tc := range cases {
		if got := len(intruderWordlistSplit(tc.raw)); got != tc.want {
			t.Fatalf("intruderWordlistSplit(%q) = %d values, want %d", tc.raw, got, tc.want)
		}
	}
}
