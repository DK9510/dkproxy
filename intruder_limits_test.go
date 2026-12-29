package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

// R79 P20 raised the default Intruder request cap to 2,000,000; R79 P68 removes it — Max requests is
// 0 by default and 0 means unlimited, so the payload sets alone size the plan. An explicit value still
// caps it, and a saved attack keeps whatever Max requests it carries (no clamp).
func TestIntruderDefaultMaxRequestsIsUnlimited(t *testing.T) {
	req := IntruderRequest{Scheme: "http", Host: "t.test", Port: 80, Method: "GET", Path: "/~p~"}
	// 15,000 payload values with no explicit limit: the old default cap (10,000 in planIntruder)
	// rejected this; the new one must plan every row.
	vals := make([]string, 0, 15000)
	for i := 0; i < 15000; i++ {
		vals = append(vals, fmt.Sprintf("v%d", i))
	}
	plan, err := planIntruder(req, IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: vals}}})
	if err != nil {
		t.Fatalf("15k sniper with the default cap should plan: %v", err)
	}
	// R79 P49: the plan starts with the baseline item, so a 15k payload set plans 15001 items.
	if len(plan.items) != 15001 || !plan.items[0].Baseline {
		t.Fatalf("expected 15001 plan items (baseline + 15000), got %d", len(plan.items))
	}
	// An explicit MaxRequests still wins and still reports the limit in the error.
	if _, err := planIntruder(req, IntruderOptions{AttackType: "sniper", MaxRequests: 100, PayloadSets: []PayloadSet{{Type: "list", Values: vals}}}); err == nil || !strings.Contains(err.Error(), "max_requests (100)") {
		t.Fatalf("explicit MaxRequests=100 must still cap the plan, got err=%v", err)
	}
	// The saved-attack importer leaves Max requests at 0 (unlimited) when it is absent and keeps a
	// large value exactly as written (R79 P68: no clamp to 2,000,000 any more).
	cfg := IntruderAttackConfig{Name: "big", Request: req, Options: IntruderOptions{AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a"}}}}}
	raw, merr := json.Marshal(cfg)
	if merr != nil {
		t.Fatal(merr)
	}
	norm, derr := parseSavedAttackImport(raw)
	if derr != nil {
		t.Fatalf("import: %v", derr)
	}
	if norm.Options.MaxRequests != 0 {
		t.Fatalf("imported MaxRequests = %d, want 0 (unlimited)", norm.Options.MaxRequests)
	}
	cfg.Options.MaxRequests = 9999999
	raw, _ = json.Marshal(cfg)
	norm2, derr := parseSavedAttackImport(raw)
	if derr != nil {
		t.Fatalf("import big: %v", derr)
	}
	if norm2.Options.MaxRequests != 9999999 {
		t.Fatalf("imported MaxRequests = %d, want 9999999 kept as written", norm2.Options.MaxRequests)
	}
}

// R79 P20 — live progress: the run state reports plan size, finished count and percentage.
func TestIntruderRunStatusProgress(t *testing.T) {
	st := newIntruderRunState()
	if got := st.snapshot(); got.Total != 0 || got.Completed != 0 || got.Percent != 0 || !got.Running {
		t.Fatalf("fresh run state wrong: %+v", got)
	}
	st.setTotal(8)
	st.setLiveResult(0, IntruderResult{Index: 0, Status: 200})
	st.setLiveResult(1, IntruderResult{Index: 1, Status: 404})
	if got := st.snapshot(); got.Total != 8 || got.Completed != 2 || got.Percent != 25 {
		t.Fatalf("after 2 of 8: %+v", got)
	}
	st.addDone(6) // rows skipped after Stop
	if got := st.snapshot(); got.Completed != 8 || got.Percent != 100 {
		t.Fatalf("after all done: %+v", got)
	}
	st.addDone(4) // never exceeds 100%
	if got := st.snapshot(); got.Percent != 100 {
		t.Fatalf("percent must cap at 100, got %+v", got)
	}
	// An unknown run key reports nothing running and no progress.
	_, store, _ := testEngine(t, defaultSettings())
	_ = store
	p := &ProxyEngine{}
	if got := p.IntruderRunStatus("nope"); got.Running || got.Total != 0 || got.Completed != 0 {
		t.Fatalf("unknown run key: %+v", got)
	}
}

// R79 P20 — Logger Clear log: prune the capture (keep the newest N or everything) and compact.
func TestClearLoggerPrunesAndCompacts(t *testing.T) {
	_, store, _ := testEngine(t, defaultSettings())
	for i := 0; i < 40; i++ {
		f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "log.test", Port: 80, Method: "GET",
			Path: fmt.Sprintf("/p%d", i), Status: 200, URL: fmt.Sprintf("http://log.test/p%d", i), Mime: "text/html"}
		body := strings.Repeat("x", 4000)
		f.Request = messageFromBytes([]Header{{Name: "Host", Value: "log.test"}}, nil)
		f.Response = messageFromBytes([]Header{{Name: "Content-Type", Value: "text/html"}}, []byte(body))
		f.HasResponse = true
		if err := store.InsertFlow(&f); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 5; i++ {
		if err := store.InsertWSMessage(&WSMessage{URL: "ws://log.test/ws", Host: "log.test", Port: 80, Direction: "to_server", Opcode: "text", PayloadText: "ws", Length: 2, StartedAt: nowMs()}); err != nil {
			t.Fatal(err)
		}
	}

	// keep the newest 10 of 40
	n, err := store.PruneFlows(10)
	if err != nil {
		t.Fatal(err)
	}
	if n != 30 {
		t.Fatalf("PruneFlows(10) deleted %d, want 30", n)
	}
	flows, ws := store.CountLoggerRows()
	if flows != 10 || ws != 5 {
		t.Fatalf("counts after prune: flows=%d ws=%d, want 10/5", flows, ws)
	}
	// the newest rows survive (p30..p39), the oldest are gone
	kept, _, err := store.ListFlows(50, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, f := range kept {
		seen[f.Path] = true
	}
	if !seen["/p39"] || !seen["/p30"] || seen["/p0"] {
		t.Fatalf("wrong rows kept: p39=%v p30=%v p0=%v", seen["/p39"], seen["/p30"], seen["/p0"])
	}

	// keep <= 0 clears the table (and the WS table for kind ws)
	if n, err = store.PruneFlows(0); err != nil || n != 10 {
		t.Fatalf("PruneFlows(0) = %d, %v; want 10, nil", n, err)
	}
	if n, err = store.PruneWSMessages(0); err != nil || n != 5 {
		t.Fatalf("PruneWSMessages(0) = %d, %v; want 5, nil", n, err)
	}
	flows, ws = store.CountLoggerRows()
	if flows != 0 || ws != 0 {
		t.Fatalf("tables not empty: flows=%d ws=%d", flows, ws)
	}
	before, after, cerr := store.Compact()
	if cerr != nil {
		t.Fatalf("Compact: %v", cerr)
	}
	if before <= 0 || after <= 0 || after > before {
		t.Fatalf("Compact sizes wrong: before=%d after=%d", before, after)
	}
}
