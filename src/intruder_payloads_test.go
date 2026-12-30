package main

// R78 B3 (P1-13) tests: directory payload lists, the new generators and results options.

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

func writePayloadFile(t *testing.T, dir, name, body string) string {
	t.Helper()
	full := filepath.Join(dir, name)
	if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
		t.Fatalf("write %s: %v", full, err)
	}
	return full
}

func TestDirectoryPayloadList(t *testing.T) {
	dir := t.TempDir()
	writePayloadFile(t, dir, "users.txt", "alice\nbob\n\ncarol\r\n")
	writePayloadFile(t, dir, "empty.txt", "")
	if err := os.Mkdir(filepath.Join(dir, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	writePayloadFile(t, filepath.Join(dir, "sub"), "deep.txt", "x\ny\n")

	// Reading one file out of the directory.
	vals, err := expandPayloadSet(PayloadSet{Type: "directory_file", Dir: dir, File: "users.txt"})
	if err != nil {
		t.Fatalf("directory_file: %v", err)
	}
	if len(vals) != 3 || vals[0] != "alice" || vals[1] != "bob" || vals[2] != "carol" {
		t.Fatalf("directory_file values wrong: %#v", vals)
	}

	// Traversal attempts are refused, not resolved.
	for _, bad := range []string{"../users.txt", "sub/deep.txt", `sub\deep.txt`, "..", ".", ""} {
		if _, err := expandPayloadSet(PayloadSet{Type: "directory_file", Dir: dir, File: bad}); err == nil {
			t.Errorf("file %q must be refused", bad)
		}
	}

	// Missing directory / file, and a directory given as the file.
	if _, err := expandPayloadSet(PayloadSet{Type: "directory_file", Dir: filepath.Join(dir, "nope"), File: "users.txt"}); err == nil {
		t.Error("missing directory must be refused")
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "directory_file", Dir: dir, File: "missing.txt"}); err == nil {
		t.Error("missing file must be refused")
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "directory_file", Dir: dir, File: "sub"}); err == nil {
		t.Error("a directory as the payload file must be refused")
	}
	// R79 P68 — no payload-count limit: a file with 250,000 lines is read in full.
	many := filepath.Join(dir, "many.txt")
	var mb strings.Builder
	for i := 0; i < 250000; i++ {
		fmt.Fprintf(&mb, "v%d\n", i)
	}
	if err := os.WriteFile(many, []byte(mb.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	manyVals, merr := expandPayloadSet(PayloadSet{Type: "directory_file", Dir: dir, File: "many.txt"})
	if merr != nil {
		t.Fatalf("a 250,000-line payload file must be read in full, got %v", merr)
	}
	if len(manyVals) != 250000 || manyVals[0] != "v0" || manyVals[249999] != "v249999" {
		t.Fatalf("250k payload file: %d values, first %q last %q", len(manyVals), manyVals[0], manyVals[len(manyVals)-1])
	}
	// R79 P68 — no file-size limit: a file over the old 10 MiB cap is read in full as well.
	big := filepath.Join(dir, "big.txt")
	longLine := strings.Repeat("A", 55000)
	if err := os.WriteFile(big, []byte(strings.Repeat(longLine+"\n", 200)), 0o644); err != nil { // ~11 MB
		t.Fatal(err)
	}
	bigVals, berr := expandPayloadSet(PayloadSet{Type: "directory_file", Dir: dir, File: "big.txt"})
	if berr != nil {
		t.Fatalf("a payload file over 10 MiB must be read in full, got %v", berr)
	}
	if len(bigVals) != 200 || len(bigVals[0]) != 55000 {
		t.Fatalf("big payload file: %d values, first line %d chars", len(bigVals), len(bigVals[0]))
	}

	// ListPayloadDirectory offers the usable files only (no dirs), sorted by name — the big files too.
	app := &App{}
	list, err := app.ListPayloadDirectory(dir)
	if err != nil {
		t.Fatalf("ListPayloadDirectory: %v", err)
	}
	names := make([]string, 0, len(list))
	for _, f := range list {
		names = append(names, f.Name)
	}
	joined := strings.Join(names, ",")
	if !strings.Contains(joined, "users.txt") || !strings.Contains(joined, "empty.txt") {
		t.Errorf("directory listing missing files: %s", joined)
	}
	// R79 P68: big files are offered (the old size skip is gone) and no file-count error is raised.
	if !strings.Contains(joined, "big.txt") || !strings.Contains(joined, "many.txt") {
		t.Errorf("R79 P68: large payload files must be offered: %s", joined)
	}
	if strings.Contains(joined, "sub") {
		t.Errorf("directories must not be offered: %s", joined)
	}
	// R79 P68: big.txt / many.txt are offered now, so the sorted order starts with big.txt.
	if !sort.StringsAreSorted(names) || names[0] != "big.txt" || names[len(names)-1] != "users.txt" {
		t.Errorf("listing is not sorted by name: %v", names)
	}
	if _, err := app.ListPayloadDirectory(filepath.Join(dir, "nope")); err == nil {
		t.Error("ListPayloadDirectory on a missing dir must fail")
	}
	notDir := writePayloadFile(t, t.TempDir(), "f.txt", "x")
	if _, err := app.ListPayloadDirectory(notDir); err == nil {
		t.Error("ListPayloadDirectory on a file must fail")
	}
}

func TestNewPayloadGenerators(t *testing.T) {
	// custom_iterator: cartesian product with a template, last part varying fastest.
	vals, err := expandPayloadSet(PayloadSet{Type: "custom_iterator", Template: "u{0}-{1}",
		Parts: []IteratorPart{{Values: []string{"a", "b"}}, {From: 1, To: 2}}})
	if err != nil {
		t.Fatalf("custom_iterator: %v", err)
	}
	want := []string{"ua-1", "ua-2", "ub-1", "ub-2"}
	if strings.Join(vals, ",") != strings.Join(want, ",") {
		t.Fatalf("custom_iterator = %v, want %v", vals, want)
	}
	// default template concatenates
	vals, err = expandPayloadSet(PayloadSet{Type: "custom_iterator",
		Parts: []IteratorPart{{Values: []string{"x"}}, {Values: []string{"y"}}}})
	if err != nil || len(vals) != 1 || vals[0] != "xy" {
		t.Fatalf("custom_iterator default template: %v %v", vals, err)
	}
	// zero-padded ranges and validation errors
	vals, err = expandPayloadSet(PayloadSet{Type: "custom_iterator", Parts: []IteratorPart{{From: 8, To: 10, Pad: 2}}})
	if err != nil || strings.Join(vals, ",") != "08,09,10" {
		t.Fatalf("padded range: %v %v", vals, err)
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "custom_iterator"}); err == nil {
		t.Error("custom_iterator with no parts must fail")
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "custom_iterator", Parts: []IteratorPart{{From: 5, To: 1}}}); err == nil {
		t.Error("custom_iterator with from > to must fail")
	}

	// character_substitution: one payload per (position, substitution)
	vals, err = expandPayloadSet(PayloadSet{Type: "character_substitution", Base: "ab", Subs: "XY"})
	if err != nil {
		t.Fatalf("character_substitution: %v", err)
	}
	if strings.Join(vals, ",") != "Xb,Yb,aX,aY" {
		t.Fatalf("character_substitution = %v", vals)
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "character_substitution", Base: "ab"}); err == nil {
		t.Error("character_substitution without subs must fail")
	}

	// username_generator: 5 forms per "first last", times the numeric suffix range
	vals, err = expandPayloadSet(PayloadSet{Type: "username_generator", Names: []string{"John Doe"}})
	if err != nil {
		t.Fatalf("username_generator: %v", err)
	}
	if len(vals) != 5 {
		t.Fatalf("username_generator count = %d, want 5: %v", len(vals), vals)
	}
	for i, exp := range []string{"john.doe", "jdoe", "j.doe", "john_doe", "johndoe"} {
		if vals[i] != exp {
			t.Errorf("username_generator[%d] = %q, want %q", i, vals[i], exp)
		}
	}
	vals, err = expandPayloadSet(PayloadSet{Type: "username_generator", Names: []string{"jane.doe"}, NumericSuffix: 3})
	if err != nil || len(vals) != 15 {
		t.Fatalf("username_generator with suffix: %d values, err=%v", len(vals), err)
	}
	if vals[1] != "jane.doe1" || vals[2] != "jane.doe2" {
		t.Errorf("numeric suffix wrong: %v", vals[:4])
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "username_generator"}); err == nil {
		t.Error("username_generator with no names must fail")
	}

	// bit_flipper: 8 payloads per byte, each flipping exactly one bit
	vals, err = expandPayloadSet(PayloadSet{Type: "bit_flipper", Base: "A"})
	if err != nil {
		t.Fatalf("bit_flipper: %v", err)
	}
	if len(vals) != 8 {
		t.Fatalf("bit_flipper count = %d, want 8", len(vals))
	}
	for i, v := range vals {
		if len(v) != 1 || v[0] == 'A' {
			t.Errorf("bit_flipper[%d] = %q, want a single different byte", i, v)
		}
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "bit_flipper"}); err == nil {
		t.Error("bit_flipper without a base must fail")
	}

	// illegal_unicode: a fixed deterministic set
	a, err := expandPayloadSet(PayloadSet{Type: "illegal_unicode"})
	if err != nil {
		t.Fatalf("illegal_unicode: %v", err)
	}
	b, _ := expandPayloadSet(PayloadSet{Type: "illegal_unicode"})
	if len(a) != len(illegalUnicodePayloads) || len(a) != len(b) {
		t.Fatalf("illegal_unicode count = %d / %d, want %d", len(a), len(b), len(illegalUnicodePayloads))
	}
	for i := range a {
		if a[i] != b[i] {
			t.Fatalf("illegal_unicode is not deterministic at %d", i)
		}
	}
	// Count selects a prefix.
	c, _ := expandPayloadSet(PayloadSet{Type: "illegal_unicode", Count: 3})
	if len(c) != 3 {
		t.Errorf("illegal_unicode count prefix = %d, want 3", len(c))
	}

	// recursive_grep: seeds only at plan time; pattern is validated
	vals, err = expandPayloadSet(PayloadSet{Type: "recursive_grep", Seed: []string{"s1", "s2"}, Pattern: "next=(\\w+)"})
	if err != nil || strings.Join(vals, ",") != "s1,s2" {
		t.Fatalf("recursive_grep seeds: %v %v", vals, err)
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "recursive_grep", Seed: []string{"s"}, Pattern: "("}); err == nil {
		t.Error("recursive_grep with an invalid pattern must fail")
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "recursive_grep", Pattern: "x"}); err == nil {
		t.Error("recursive_grep with no seeds must fail")
	}
	if _, err := expandPayloadSet(PayloadSet{Type: "recursive_grep", Seed: []string{"s"}}); err == nil {
		t.Error("recursive_grep with no pattern must fail")
	}
}

func TestRecursiveGrepRounds(t *testing.T) {
	var seen []string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.URL.Path, "/chain/")
		seen = append(seen, token)
		if token == "seed1" || token == "seed2" {
			fmt.Fprintf(w, "body next=%s-1 end", token)
		} else {
			fmt.Fprint(w, "leaf, no more links")
		}
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	req := IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: originPort(origin.URL), Method: "GET", Path: "/chain/~p~"}

	resp := eng.RunIntruder(IntruderAttack{Request: req, Options: IntruderOptions{
		AttackType:  "sniper",
		Concurrency: 1,
		MaxRequests: 100,
		PayloadSets: []PayloadSet{{Type: "recursive_grep", Seed: []string{"seed1", "seed2"}, Pattern: `next=([\w-]+)`, MaxDepth: 2}},
	}})
	if resp.Error != "" {
		t.Fatalf("recursive grep run failed: %s", resp.Error)
	}
	// Round 1 sends the 2 seeds; each response reveals one new token, round 2 sends those 2.
	// R79 P49: round 1 is baseline + 2 seeds, round 2 the 2 extracted (no second baseline).
	if resp.TotalRequests != 5 || len(resp.Results) != 5 {
		t.Fatalf("expected baseline + 2 seeds + 2 extracted = 5 requests, got total=%d results=%d (%v)", resp.TotalRequests, len(resp.Results), seen)
	}
	joined := strings.Join(seen, ",")
	for _, want := range []string{"seed1", "seed2", "seed1-1", "seed2-1"} {
		if !strings.Contains(joined, want) {
			t.Errorf("extracted payload %q was never sent: %s", want, joined)
		}
	}
	// Round 2 results keep a continuous index sequence.
	for i, r := range resp.Results {
		if r.Index != i {
			t.Errorf("result index %d out of order: %d", i, r.Index)
		}
	}
	if len(resp.RecursivePayloads) != 0 {
		t.Errorf("internal recursive payload list must be cleared before returning")
	}
}

func TestFollowRedirectMetadata(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/redir/") {
			http.Redirect(w, r, "/final/"+strings.TrimPrefix(r.URL.Path, "/redir/"), http.StatusFound)
			return
		}
		fmt.Fprint(w, "landed")
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	port := originPort(origin.URL)
	req := IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", Path: "/redir/~p~"}
	based := IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a"}}}}

	// Following redirects records where the response came from.
	opts := based
	opts.FollowRedirects = true
	resp := eng.RunIntruder(IntruderAttack{Request: req, Options: opts})
	if resp.Error != "" || len(resp.Results) != 2 {
		t.Fatalf("redirect run failed: %+v", resp)
	}
	r0 := payloadResults(resp)[0]
	if !r0.Redirected || !strings.HasSuffix(r0.FinalURL, "/final/a") {
		t.Errorf("redirect metadata missing: redirected=%v finalUrl=%q", r0.Redirected, r0.FinalURL)
	}

	// Without FollowRedirects the 302 is the result and nothing claims to be redirected.
	opts2 := based
	resp2 := eng.RunIntruder(IntruderAttack{Request: req, Options: opts2})
	if len(resp2.Results) != 2 {
		t.Fatalf("non-follow run: %+v", resp2)
	}
	if r2 := payloadResults(resp2)[0]; r2.Redirected || r2.FinalURL != "" {
		t.Errorf("non-follow run must not set redirect metadata: %+v", r2)
	}
	if r2 := payloadResults(resp2)[0]; r2.Status != 302 {
		t.Errorf("expected the 302 itself without follow, got %d", r2.Status)
	}
}

func TestIntruderResultOptions(t *testing.T) {
	results := []IntruderResult{
		{Index: 0, Status: 200, BodyLen: 10, DurationMs: 300},
		{Index: 1, Status: 500, BodyLen: 5, DurationMs: 100},
		{Index: 2, Status: 404, BodyLen: 50, DurationMs: 200},
	}
	byLen := SortIntruderResults(results, "length")
	if byLen[0].Index != 1 || byLen[2].Index != 2 {
		t.Errorf("length order wrong: %+v", byLen)
	}
	byDur := SortIntruderResults(results, "duration")
	if byDur[0].Index != 1 || byDur[2].Index != 0 {
		t.Errorf("duration order wrong: %+v", byDur)
	}
	byStatus := SortIntruderResults(results, "status")
	if byStatus[0].Status != 200 || byStatus[1].Status != 404 {
		t.Errorf("status order wrong: %+v", byStatus)
	}
	// "plan"/"" keeps the given order, and the input slice is not mutated.
	plan := SortIntruderResults(results, "")
	if plan[0].Index != 0 || plan[2].Index != 2 {
		t.Errorf("plan order wrong: %+v", plan)
	}
	if results[0].Index != 0 || results[1].Index != 1 {
		t.Error("SortIntruderResults mutated its input")
	}

	// The options round-trip inside a saved attack.
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}
	cfg, err := app.SaveIntruderAttack(IntruderAttackConfig{
		Name:    "with options",
		Request: IntruderRequest{Scheme: "http", Host: "example.test", Port: 80, Method: "GET", Path: "/~p~"},
		Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a"}}},
			ResultOrder: "length", ResultColumns: []string{"status", "length", "duration"},
			ResultColumnOrder: []string{"num", "payloads", "status", "grepExtract", "timeOfDay", "responseReceived"},
			ResultViewFilter:  &IntruderViewFilter{Search: "404", Regex: true, CaseSensitive: true, Negative: false, Status2: false, Status3: true, Status4: true, Status5: true, OnlyNotes: true}},
	})
	if err != nil {
		t.Fatalf("SaveIntruderAttack: %v", err)
	}
	all, err := app.GetIntruderAttacks()
	if err != nil {
		t.Fatalf("GetIntruderAttacks: %v", err)
	}
	var got IntruderAttackConfig
	found := false
	for _, c := range all {
		if c.ID == cfg.ID {
			got, found = c, true
			break
		}
	}
	if !found {
		t.Fatalf("saved attack %d not listed", cfg.ID)
	}
	if got.Options.ResultOrder != "length" {
		t.Errorf("resultOrder did not round-trip: %q", got.Options.ResultOrder)
	}
	if strings.Join(got.Options.ResultColumns, ",") != "status,length,duration" {
		t.Errorf("resultColumns did not round-trip: %v", got.Options.ResultColumns)
	}
	// R79 P31 — the dragged column order and the view filter round-trip as well.
	if strings.Join(got.Options.ResultColumnOrder, ",") != "num,payloads,status,grepExtract,timeOfDay,responseReceived" {
		t.Errorf("resultColumnOrder did not round-trip: %v", got.Options.ResultColumnOrder)
	}
	vf := got.Options.ResultViewFilter
	if vf == nil {
		t.Fatal("resultViewFilter did not round-trip: nil")
	}
	if vf.Search != "404" || !vf.Regex || !vf.CaseSensitive || vf.Negative || vf.Status2 || !vf.Status3 || !vf.Status4 || !vf.Status5 || !vf.OnlyNotes {
		t.Errorf("resultViewFilter did not round-trip: %+v", *vf)
	}
}
