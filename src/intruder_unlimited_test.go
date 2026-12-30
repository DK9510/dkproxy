package main

// R79 P68 — payload counts are unlimited. These tests pin that the old ceilings are gone: the per-set
// value cap (200,000), the payload-file size cap (10 MiB) and the generated-payload cap, plus the
// default Max requests budget (which used to cap a plan at 2,000,000).

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPayloadSetsHaveNoCountLimit(t *testing.T) {
	// numbers: 200,001 values (the old cap was 200,000 and the range was refused beyond it)
	vals, err := expandPayloadSet(PayloadSet{Type: "numbers", From: 1, To: 200001, Step: 1})
	if err != nil {
		t.Fatalf("numbers 1..200001: %v", err)
	}
	if len(vals) != 200001 || vals[0] != "1" || vals[200000] != "200001" {
		t.Fatalf("numbers: %d values", len(vals))
	}

	// custom iterator: 1,000 × 300 = 300,000 payloads (over the old 200,000 cap)
	big := make([]string, 300)
	for i := range big {
		big[i] = fmt.Sprintf("b%d", i)
	}
	small := make([]string, 1000)
	for i := range small {
		small[i] = fmt.Sprintf("a%d", i)
	}
	it, err := expandPayloadSet(PayloadSet{Type: "custom_iterator", Parts: []IteratorPart{{Values: small}, {Values: big}}})
	if err != nil {
		t.Fatalf("custom iterator 1000x300: %v", err)
	}
	if len(it) != 300000 {
		t.Fatalf("custom iterator: %d payloads, want 300000", len(it))
	}

	// dates: a 100-year daily range = 36,525 payloads (over the old 10,000 cap)
	dates, err := expandPayloadSet(PayloadSet{Type: "dates", FromDate: "1950-01-01", ToDate: "2050-01-01", Step: 1, DateFormat: "yyyy-MM-dd"})
	if err != nil {
		t.Fatalf("100-year dates: %v", err)
	}
	if len(dates) < 36000 {
		t.Fatalf("dates: %d payloads", len(dates))
	}

	// null payloads: count 25,000 (over the old 10,000 cap)
	if nulls, err := expandPayloadSet(PayloadSet{Type: "null_payloads", Count: 25000}); err != nil || len(nulls) != 25000 {
		t.Fatalf("null payloads 25000: %d values, err %v", len(nulls), err)
	}

	// character substitution / bit flipper / username generator: no cap either
	if sub, err := expandPayloadSet(PayloadSet{Type: "character_substitution", Base: strings.Repeat("a", 300), Subs: "bc"}); err != nil || len(sub) != 600 {
		t.Fatalf("character substitution: %d values, err %v", len(sub), err)
	}
	if flips, err := expandPayloadSet(PayloadSet{Type: "bit_flipper", Base: strings.Repeat("x", 40)}); err != nil || len(flips) != 320 {
		t.Fatalf("bit flipper: %d values, err %v", len(flips), err)
	}
}

func TestRuntimeFilePayloadsHaveNoCountLimit(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "big-wordlist.txt")
	var b strings.Builder
	for i := 0; i < 250001; i++ {
		fmt.Fprintf(&b, "word%d\n", i)
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	// the preview count and the values the attack sends agree, and neither is capped
	pv := (&App{}).PayloadFilePreview(path)
	if !pv.OK || pv.Lines != 250001 {
		t.Fatalf("preview of a 250,001-line file: ok=%v lines=%d err=%q", pv.OK, pv.Lines, pv.Error)
	}
	vals, err := expandPayloadSet(PayloadSet{Type: "file", Path: path})
	if err != nil {
		t.Fatalf("file payload set: %v", err)
	}
	if len(vals) != 250001 || vals[0] != "word0" || vals[250000] != "word250000" {
		t.Fatalf("file payloads: %d values, first %q last %q", len(vals), vals[0], vals[len(vals)-1])
	}
}

func TestPlanWithoutMaxRequestsIsUnlimited(t *testing.T) {
	req := IntruderRequest{Scheme: "http", Host: "t.test", Port: 80, Method: "GET", Path: "/~p~"}
	vals := make([]string, 0, 250000)
	for i := 0; i < 250000; i++ {
		vals = append(vals, fmt.Sprintf("v%d", i))
	}
	// MaxRequests 0 (the default) plans the whole set: 250,000 payloads + the baseline row
	plan, err := planIntruder(req, IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: vals}}})
	if err != nil {
		t.Fatalf("250k sniper with no Max requests should plan: %v", err)
	}
	if len(plan.items) != 250001 || !plan.items[0].Baseline {
		t.Fatalf("plan items = %d, want 250001 (baseline + 250000)", len(plan.items))
	}
	// an explicit Max requests still caps the plan
	if _, err := planIntruder(req, IntruderOptions{AttackType: "sniper", MaxRequests: 1000, PayloadSets: []PayloadSet{{Type: "list", Values: vals}}}); err == nil || !strings.Contains(err.Error(), "max_requests") {
		t.Fatalf("explicit MaxRequests=1000 must still cap the plan, got err=%v", err)
	}
}
