package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestIntruderRunPersistenceAndHistory(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "payload=%s", r.URL.Path)
	}))
	defer origin.Close()
	u, _ := url.Parse(origin.URL)
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}
	attack := IntruderAttack{
		Request: IntruderRequest{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "GET", Path: "/item/~x~", Headers: []Header{}},
		Options: IntruderOptions{AttackType: "sniper", Concurrency: 1, MaxRequests: 10, PayloadSets: []PayloadSet{{Type: "list", Values: []string{"a", "b"}}}},
	}
	res := app.runIntruderWithKey(attack, "")
	if res.Error != "" || len(res.Results) != 3 || res.RunID == 0 { // R79 P49: baseline + 2 payloads
		t.Fatalf("run result wrong: runID=%d err=%q results=%d", res.RunID, res.Error, len(res.Results))
	}
	runs, err := app.GetIntruderRuns(10)
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 1 || runs[0].ID != res.RunID || runs[0].AttackType != "sniper" || runs[0].Status != "finished" || runs[0].Completed != 3 || runs[0].TotalRequests != 3 || runs[0].Results != nil {
		t.Fatalf("run summary wrong: %+v", runs)
	}
	if !strings.Contains(runs[0].Target, "GET "+u.Hostname()+"/item/~x~") {
		t.Fatalf("run target wrong: %q", runs[0].Target)
	}
	got, err := app.GetIntruderRun(res.RunID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Results) != 3 || !got.Results[0].Baseline {
		t.Fatalf("persisted baseline wrong: %+v", got.Results)
	}
	gp := got.Results[1:]
	if gp[0].Status != 200 || len(gp[0].Payloads) != 1 || gp[0].Payloads[0] != "a" || gp[1].Payloads[0] != "b" {
		t.Fatalf("persisted results wrong: %+v", got.Results)
	}
	if !strings.Contains(gp[0].BodyPreview, "payload=/item/a") || !strings.Contains(gp[1].BodyPreview, "payload=/item/b") {
		t.Fatalf("body previews not persisted: %+v", got.Results)
	}
	// A second run appears newest-first.
	attack.Options.PayloadSets[0].Values = []string{"c"}
	res2 := app.runIntruderWithKey(attack, "")
	runs, _ = app.GetIntruderRuns(10)
	if len(runs) != 2 || runs[0].ID != res2.RunID || runs[1].ID != res.RunID {
		t.Fatalf("run ordering wrong: %+v", runs)
	}
	if _, err := app.GetIntruderRun(999999); err == nil {
		t.Fatal("missing run should error")
	}
	// SaveIntruderRun trims history to newest 50; stopped status persists and results round-trip.
	for i := 0; i < 55; i++ {
		r := IntruderRun{AttackType: "battering_ram", Target: fmt.Sprintf("GET host/%d", i), Status: "stopped", TotalRequests: 5, Completed: i + 1, Stopped: true, Paused: true, Results: []IntruderResult{{Index: 0, Payloads: []string{"z"}, Status: 500, Error: "boom"}}}
		if err := store.SaveIntruderRun(&r); err != nil {
			t.Fatal(err)
		}
	}
	runs, _ = app.GetIntruderRuns(200)
	if len(runs) != 50 {
		t.Fatalf("expected history trimmed to 50, got %d", len(runs))
	}
	latest, _ := app.GetIntruderRun(runs[0].ID)
	if latest.Status != "stopped" || !latest.Stopped || !latest.Paused || len(latest.Results) != 1 || latest.Results[0].Error != "boom" || latest.Results[0].Status != 500 {
		t.Fatalf("stopped run round-trip wrong: %+v", latest)
	}
	if old, _ := app.GetIntruderRun(res.RunID); old.ID != 0 {
		t.Fatalf("old trimmed run should be gone, got %+v", old)
	}
}

func TestSavedAttackExportImport(t *testing.T) {
	cfg := IntruderAttackConfig{
		ID: 7, Name: "Login brute", UpdatedAt: 123,
		Request: IntruderRequest{Scheme: "http", Host: "127.0.0.1", Port: 8081, Method: "post", Path: "/login", Headers: []Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}}, BodyText: "user=~u~&pass=~p~"},
		Options: IntruderOptions{AttackType: "pitchfork", Concurrency: 0, MaxRequests: 0, PayloadSets: []PayloadSet{{Type: "list", Values: []string{"alice", "bob"}}, {Type: "numbers", From: 1, To: 3, Step: 1}}, GrepMatch: []string{"Welcome"}},
	}
	raw, err := buildSavedAttackExport(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var env map[string]any
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	if env["format"] != savedAttackFormat || int(env["version"].(float64)) != 1 || env["attack"] == nil {
		t.Fatalf("export envelope wrong: %v", env)
	}
	if strings.Contains(string(raw), `"id": 7`) {
		t.Fatalf("export should drop database identity: %s", raw)
	}
	got, err := parseSavedAttackImport(raw)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != 0 || got.UpdatedAt != 0 || got.Name != "Login brute" || got.Request.Host != "127.0.0.1" || got.Request.Port != 8081 || got.Request.Method != "POST" || got.Request.Path != "/login" || got.Request.BodyText != cfg.Request.BodyText {
		t.Fatalf("imported request wrong: %+v", got)
	}
	if got.Options.AttackType != "pitchfork" || len(got.Options.PayloadSets) != 2 || got.Options.PayloadSets[0].Values[1] != "bob" || got.Options.PayloadSets[1].To != 3 || got.Options.Concurrency != 8 || got.Options.MaxRequests != 0 /* R79 P68: 0 = unlimited, kept as written */ || len(got.Options.GrepMatch) != 1 {
		t.Fatalf("imported options wrong: %+v", got.Options)
	}
	// Raw {request,options} object is accepted too.
	rawObj, _ := json.Marshal(map[string]any{"request": cfg.Request, "options": cfg.Options})
	if got, err := parseSavedAttackImport(rawObj); err != nil || got.Request.Host != "127.0.0.1" {
		t.Fatalf("raw object import failed: %+v err=%v", got, err)
	}
	// Invalid files are rejected with useful errors.
	bad := [][2]string{
		{`not json`, "invalid attack JSON"},
		{`{"format":"other","version":1,"attack":{}}`, "unsupported attack file format"},
		{`{"format":"dkproxy-intruder-attack","version":99,"attack":{}}`, "unsupported attack file version"},
		{`{"attack":{"options":{"attackType":"sniper"}}}`, "no request host"},
		{`{"attack":{"request":{"host":"h","path":"/x"},"options":{"attackType":"weird"}}}`, "unknown attack type"},
		{`{"attack":{"request":{"host":"h","path":"/x"},"options":{"attackType":"sniper"}}}`, "no payload sets"},
		{`{"attack":{"request":{"host":"h","path":"/x"},"options":{"attackType":"sniper","payloadSets":[{"type":"list","values":["a"]}]}}}`, "no payload positions"},
		{`{"attack":{"request":{"host":"h","path":"/~x~"},"options":{"attackType":"sniper","payloadSets":[{"type":"nope"}]}}}`, "unsupported type"},
	}
	for _, tc := range bad {
		if _, err := parseSavedAttackImport([]byte(tc[0])); err == nil || !strings.Contains(err.Error(), tc[1]) {
			t.Errorf("input %s: want error containing %q, got %v", tc[0], tc[1], err)
		}
	}
	// Unique names against existing saved attacks.
	existing := []IntruderAttackConfig{{Name: "Login brute"}, {Name: "Login brute (imported)"}}
	if got := uniqueAttackName(existing, "Login brute"); got != "Login brute (imported 2)" {
		t.Fatalf("uniqueAttackName dup wrong: %q", got)
	}
	if got := uniqueAttackName(existing, "New attack"); got != "New attack" {
		t.Fatalf("uniqueAttackName new wrong: %q", got)
	}
	if got := safeAttackFilename("Login brute / v2!?"); got != "Login-brute-v2.json" {
		t.Fatalf("safeAttackFilename wrong: %q", got)
	}
	if got := safeAttackFilename("   "); got != "attack.json" {
		t.Fatalf("safeAttackFilename empty wrong: %q", got)
	}
}
