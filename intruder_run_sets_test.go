package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

// R79 P15 — a run carries the payload sets it actually used: expanded, processed, and with any
// "Skip if matches regex" payloads dropped — so a result table never shows another run's payloads.
func TestIntruderRunPayloadSetsFollowTheRun(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "ok %s", r.URL.Path)
	}))
	defer origin.Close()
	eng, _, _ := testEngine(t, defaultSettings())
	port := originPort(origin.URL)
	req := IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: port, Method: "GET", Path: "/p/~x~"}

	// plain list set
	resp := eng.RunIntruder(IntruderAttack{Request: req, Options: IntruderOptions{
		AttackType: "sniper", PayloadSets: []PayloadSet{{Type: "list", Values: []string{"alpha", "beta"}}}, MaxRequests: 50,
	}})
	if resp.Error != "" {
		t.Fatal(resp.Error)
	}
	if len(resp.PayloadSets) != 1 || resp.PayloadSets[0].Type != "list" || len(resp.PayloadSets[0].Values) != 2 ||
		resp.PayloadSets[0].Values[0] != "alpha" || resp.PayloadSets[0].Values[1] != "beta" {
		t.Fatalf("run payload sets wrong: %+v", resp.PayloadSets)
	}

	// processing rewrites the stored values, and a skip rule removes the dropped payload
	resp = eng.RunIntruder(IntruderAttack{Request: req, Options: IntruderOptions{
		AttackType:  "sniper",
		PayloadSets: []PayloadSet{{Type: "list", Values: []string{"keep", "skipme", "UPPER"}}},
		Processing: []ProcessingRule{
			{Kind: "skip_regex", Find: "^skip"},
			{Kind: "add_prefix", Value: "p_"},
			{Kind: "modify_case", Mode: "lower"},
		},
		MaxRequests: 50,
	}})
	if resp.Error != "" {
		t.Fatal(resp.Error)
	}
	got := resp.PayloadSets[0].Values
	if len(got) != 2 || got[0] != "p_keep" || got[1] != "p_upper" {
		t.Fatalf("processed run payload sets wrong: %v", got)
	}
	if resp.PayloadSets[0].Type != "list" {
		t.Fatalf("set type wrong: %+v", resp.PayloadSets[0])
	}
}

// Two runs with different payload sets each keep their own when read back from the store — the
// newer run must not rewrite the older one (the bug the user hit: past results showed the latest sets).
func TestIntruderRunPayloadSetsPersistPerRun(t *testing.T) {
	st, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	first := IntruderRun{AttackType: "sniper", Target: "GET host/first", Status: "finished", TotalRequests: 2, Completed: 2,
		PayloadSets: []IntruderRunSets{{Type: "list", Values: []string{"one", "two"}}}}
	if err := st.SaveIntruderRun(&first); err != nil {
		t.Fatal(err)
	}
	second := IntruderRun{AttackType: "pitchfork", Target: "GET host/second", Status: "finished", TotalRequests: 1, Completed: 1,
		PayloadSets: []IntruderRunSets{{Type: "list", Values: []string{"users"}}, {Type: "numbers", Values: []string{"2024"}}}}
	if err := st.SaveIntruderRun(&second); err != nil {
		t.Fatal(err)
	}
	g1, err := st.GetIntruderRun(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(g1.PayloadSets) != 1 || g1.PayloadSets[0].Values[0] != "one" || g1.PayloadSets[0].Values[1] != "two" {
		t.Fatalf("older run lost its own payload sets: %+v", g1.PayloadSets)
	}
	g2, err := st.GetIntruderRun(second.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(g2.PayloadSets) != 2 || g2.PayloadSets[0].Values[0] != "users" || g2.PayloadSets[1].Type != "numbers" || g2.PayloadSets[1].Values[0] != "2024" {
		t.Fatalf("newer run payload sets wrong: %+v", g2.PayloadSets)
	}
	// the run list stays light (sets omitted)
	list, err := st.ListIntruderRuns(10)
	if err != nil || len(list) != 2 {
		t.Fatalf("ListIntruderRuns: %v (%v)", list, err)
	}
	for _, r := range list {
		if len(r.PayloadSets) != 0 {
			t.Fatalf("ListIntruderRuns should omit payload sets: %+v", r)
		}
	}
	// a run saved with no sets reads back as an empty list, not nil
	plain := IntruderRun{AttackType: "sniper", Status: "finished"}
	if err := st.SaveIntruderRun(&plain); err != nil {
		t.Fatal(err)
	}
	gp, err := st.GetIntruderRun(plain.ID)
	if err != nil || gp.PayloadSets == nil || len(gp.PayloadSets) != 0 {
		t.Fatalf("a run without sets should read back empty: %+v (err=%v)", gp.PayloadSets, err)
	}
}

// A project database created before the column existed gains payloadsets_json on next open.
func TestIntruderRunPayloadSetsMigratesOldDB(t *testing.T) {
	dir := t.TempDir()
	st, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`ALTER TABLE intruder_runs DROP COLUMN payloadsets_json`); err != nil {
		st.Close()
		t.Skipf("sqlite cannot drop the column here: %v", err)
	}
	// a pre-P15 row, written with the old 11-column shape
	if _, err := st.db.Exec(`INSERT INTO intruder_runs (attack_type,target,status,total_requests,completed,stopped,paused,error,results_json,started_at,finished_at) VALUES ('sniper','GET host/old','finished',1,1,0,0,'','[]',1,2)`); err != nil {
		st.Close()
		t.Fatal(err)
	}
	var oldID int64
	if err := st.db.QueryRow(`SELECT id FROM intruder_runs ORDER BY id DESC LIMIT 1`).Scan(&oldID); err != nil {
		st.Close()
		t.Fatal(err)
	}
	st.Close()
	st2, err := OpenStore(dir)
	if err != nil {
		t.Fatalf("reopening an older database failed: %v", err)
	}
	defer st2.Close()
	// the pre-column row still reads (empty sets) …
	g, err := st2.GetIntruderRun(oldID)
	if err != nil || len(g.PayloadSets) != 0 {
		t.Fatalf("old run did not read after migration: %+v (err=%v)", g.PayloadSets, err)
	}
	// … and a new run stores its sets
	run := IntruderRun{AttackType: "sniper", Status: "finished", PayloadSets: []IntruderRunSets{{Type: "list", Values: []string{"migrated"}}}}
	if err := st2.SaveIntruderRun(&run); err != nil {
		t.Fatal(err)
	}
	g2, err := st2.GetIntruderRun(run.ID)
	if err != nil || len(g2.PayloadSets) != 1 || g2.PayloadSets[0].Values[0] != "migrated" {
		t.Fatalf("sets not stored after migration: %+v (err=%v)", g2.PayloadSets, err)
	}
}

// R79 P19 — runs stored before payload sets were kept with the run (payloadsets_json = "[]") get
// their payload list rebuilt from the payloads recorded on the result rows, so opening an old
// result table never shows the payloads of whatever attack ran most recently.
func TestGetIntruderRunRebuildsLegacyPayloadSets(t *testing.T) {
	_, store, _ := testEngine(t, defaultSettings())

	// (a) legacy sniper run: one payload per row, order and duplicates preserved
	legacy := &IntruderRun{AttackType: "sniper", Target: "GET t.test/~x~", Status: "finished", TotalRequests: 3, Completed: 3,
		StartedAt: 1000, FinishedAt: 2000,
		Results:     []IntruderResult{{Index: 0, Payloads: []string{"a"}, Status: 200}, {Index: 1, Payloads: []string{"b"}, Status: 200}, {Index: 2, Payloads: []string{"a"}, Status: 200}},
		PayloadSets: []IntruderRunSets{}}
	if err := store.SaveIntruderRun(legacy); err != nil {
		t.Fatal(err)
	}
	got, err := store.GetIntruderRun(legacy.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !got.PayloadSetsDerived || len(got.PayloadSets) != 1 || got.PayloadSets[0].Type != "list" {
		t.Fatalf("legacy run should report derived sets: derived=%v sets=%+v", got.PayloadSetsDerived, got.PayloadSets)
	}
	if got.PayloadSets[0].Values == nil || len(got.PayloadSets[0].Values) != 3 || got.PayloadSets[0].Values[0] != "a" || got.PayloadSets[0].Values[1] != "b" || got.PayloadSets[0].Values[2] != "a" {
		t.Fatalf("sniper rebuild should keep every row payload in order: %+v", got.PayloadSets[0].Values)
	}

	// (b) legacy two-position run: each column becomes its own set, de-duplicated in first-use order
	two := &IntruderRun{AttackType: "cluster_bomb", Target: "GET t.test/~x~~y~", Status: "finished", TotalRequests: 4, Completed: 4,
		StartedAt: 1000, FinishedAt: 2000,
		Results:     []IntruderResult{{Index: 0, Payloads: []string{"x", "1"}}, {Index: 1, Payloads: []string{"x", "2"}}, {Index: 2, Payloads: []string{"y", "1"}}, {Index: 3, Payloads: []string{"y", "2"}}},
		PayloadSets: []IntruderRunSets{}}
	if err := store.SaveIntruderRun(two); err != nil {
		t.Fatal(err)
	}
	got2, err := store.GetIntruderRun(two.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !got2.PayloadSetsDerived || len(got2.PayloadSets) != 2 {
		t.Fatalf("two-position legacy run should rebuild 2 sets: %+v", got2.PayloadSets)
	}
	if len(got2.PayloadSets[0].Values) != 2 || got2.PayloadSets[0].Values[0] != "x" || got2.PayloadSets[0].Values[1] != "y" {
		t.Fatalf("set 1 rebuild wrong: %+v", got2.PayloadSets[0].Values)
	}
	if len(got2.PayloadSets[1].Values) != 2 || got2.PayloadSets[1].Values[0] != "1" || got2.PayloadSets[1].Values[1] != "2" {
		t.Fatalf("set 2 rebuild wrong: %+v", got2.PayloadSets[1].Values)
	}

	// (c) a run that HAS payload sets is never touched and not flagged derived
	kept := &IntruderRun{AttackType: "sniper", Target: "GET t.test/~x~", Status: "finished", TotalRequests: 2, Completed: 2,
		StartedAt: 1000, FinishedAt: 2000,
		Results:     []IntruderResult{{Index: 0, Payloads: []string{"one"}}, {Index: 1, Payloads: []string{"two"}}},
		PayloadSets: []IntruderRunSets{{Type: "list", Values: []string{"one", "two"}}}}
	if err := store.SaveIntruderRun(kept); err != nil {
		t.Fatal(err)
	}
	got3, _ := store.GetIntruderRun(kept.ID)
	if got3.PayloadSetsDerived || len(got3.PayloadSets) != 1 || got3.PayloadSets[0].Values[0] != "one" || got3.PayloadSets[0].Values[1] != "two" {
		t.Fatalf("stored sets must win: derived=%v sets=%+v", got3.PayloadSetsDerived, got3.PayloadSets)
	}

	// (d) a run with no payloads recorded anywhere stays empty (no invented sets)
	empty := &IntruderRun{AttackType: "sniper", Target: "GET t.test/~x~", Status: "error", TotalRequests: 0, Error: "boom", StartedAt: 1000, FinishedAt: 2000,
		Results: []IntruderResult{}, PayloadSets: []IntruderRunSets{}}
	if err := store.SaveIntruderRun(empty); err != nil {
		t.Fatal(err)
	}
	got4, _ := store.GetIntruderRun(empty.ID)
	if got4.PayloadSetsDerived || len(got4.PayloadSets) != 0 {
		t.Fatalf("error run should have no derived sets: %+v", got4.PayloadSets)
	}
}
