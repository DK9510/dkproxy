package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

// R79 P33 — what the Proxy does with traffic outside the target scope:
//   log    : forward it to the upstream and record it (the default),
//   ignore : forward it, do not record it (Burp's "stop sending out-of-scope items to history"),
//   block  : answer 403 locally, never forward it, and still record it.
func TestScopeOOSPolicyBlockAndIgnore(t *testing.T) {
	hits := 0
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "ok")
	}))
	defer origin.Close()
	host, port := pmTestOriginPort(t, origin.URL)

	outOfScope := func(policy string) Settings {
		s := defaultSettings()
		s.ScopeAdvanced = true
		s.ScopeIncludeRules = []ScopeRule{{Enabled: true, Host: `^only-in-scope\.test$`}}
		s.ScopeOOSPolicy = policy
		return s
	}
	req := func(path string) *proxyRequest {
		return &proxyRequest{Scheme: "http", Host: host, Port: port, Method: "GET", Path: path,
			Headers: []Header{{Name: "Host", Value: fmt.Sprintf("%s:%d", host, port)}}}
	}

	// --- log: forwarded and recorded ------------------------------------------------
	eng, store, _ := testEngine(t, outOfScope("log"))
	hits = 0
	flow, status, _, _, _, _ := eng.forward(req("/logged"))
	if status != 200 || hits != 1 {
		t.Fatalf("log policy: want a forwarded 200 (hits=1), got status=%d hits=%d err=%q", status, hits, flow.Error)
	}
	if flow.InScope {
		t.Fatal("log policy: the flow is out of scope and must be marked so")
	}
	if _, total, _ := store.ListFlows(10, 0, ""); total != 1 {
		t.Fatalf("log policy: the out-of-scope flow should be recorded, total=%d", total)
	}

	// --- ignore: forwarded, never recorded ------------------------------------------
	eng2, store2, _ := testEngine(t, outOfScope("ignore"))
	hits = 0
	flow2, status2, _, _, _, _ := eng2.forward(req("/ignored"))
	if status2 != 200 || hits != 1 {
		t.Fatalf("ignore policy: traffic must still reach the upstream, got status=%d hits=%d err=%q", status2, hits, flow2.Error)
	}
	if _, total, _ := store2.ListFlows(10, 0, ""); total != 0 {
		t.Fatalf("ignore policy: the out-of-scope flow must not be recorded, total=%d", total)
	}

	// --- block: 403 locally, never forwarded, recorded ------------------------------
	eng3, store3, _ := testEngine(t, outOfScope("block"))
	hits = 0
	flow3, status3, _, body3, _, _ := eng3.forward(req("/blocked"))
	if status3 != 403 {
		t.Fatalf("block policy: want 403, got %d", status3)
	}
	if hits != 0 {
		t.Fatalf("block policy: the upstream must never see the request, hits=%d", hits)
	}
	if flow3.Error != "blocked: out of scope" {
		t.Fatalf("block policy: flow error = %q", flow3.Error)
	}
	if !contains(string(body3), "out of scope") {
		t.Fatalf("block policy: body should explain the block, got %q", string(body3))
	}
	if _, total, _ := store3.ListFlows(10, 0, ""); total != 1 {
		t.Fatalf("block policy: the blocked flow should be recorded, total=%d", total)
	}

	// --- an in-scope request is unaffected by every policy --------------------------
	for _, policy := range []string{"log", "ignore", "block"} {
		s := outOfScope(policy)
		s.ScopeIncludeRules = []ScopeRule{{Enabled: true, Host: `.*`}}
		eng4, store4, _ := testEngine(t, s)
		hits = 0
		f, st, _, _, _, _ := eng4.forward(req("/in"))
		if st != 200 || hits != 1 || !f.InScope {
			t.Fatalf("policy %s: in-scope request should pass through untouched (status=%d hits=%d inScope=%v)", policy, st, hits, f.InScope)
		}
		if _, total, _ := store4.ListFlows(10, 0, ""); total != 1 {
			t.Fatalf("policy %s: an in-scope flow is always recorded, total=%d", policy, total)
		}
	}
}

// R79 P33 — saving a scope rewrites the stored in_scope flag of the flows that are already in the
// project, so "Show only in-scope items" (and the Logger's scope filter, and the scanner stops)
// agree with the scope that is on screen instead of the one that was in force at capture time.
func TestSaveSettingsRecomputesFlowScope(t *testing.T) {
	store := testStore(t)
	eng, _, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}

	// Two captured flows, both recorded while nothing limited the scope (so both are "in scope").
	for i, h := range []string{"in-scope.test", "out-of-scope.test"} {
		f := Flow{Source: "proxy", StartedAt: int64(1700000000 + i), Scheme: "http", Host: h, Port: 80, Method: "GET", Path: "/a", URL: "http://" + h + "/a", InScope: true}
		if err := store.InsertFlow(&f); err != nil {
			t.Fatalf("InsertFlow: %v", err)
		}
	}

	s := app.GetSettings()
	s.ScopeAdvanced = true
	s.ScopeIncludeRules = []ScopeRule{{Enabled: true, Host: `^in-scope\.test$`}}
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	flows, total, err := store.ListFlows(10, 0, "")
	if err != nil || total != 2 {
		t.Fatalf("ListFlows: total=%d err=%v", total, err)
	}
	for _, f := range flows {
		want := f.Host == "in-scope.test"
		if f.InScope != want {
			t.Errorf("%s: in_scope = %v, want %v after the scope save", f.URL, f.InScope, want)
		}
	}

	// Widening the scope again flips them back, and the policy field round-trips through the store.
	s.ScopeIncludeRules = []ScopeRule{{Enabled: true, Host: `.*`}}
	s.ScopeOOSPolicy = "ignore"
	got, err := app.SaveSettings(s)
	if err != nil {
		t.Fatalf("SaveSettings (wide): %v", err)
	}
	if got.ScopeOOSPolicy != "ignore" {
		t.Fatalf("scopeOOSPolicy did not round-trip: %q", got.ScopeOOSPolicy)
	}
	flows, _, _ = store.ListFlows(10, 0, "")
	for _, f := range flows {
		if !f.InScope {
			t.Errorf("%s: should be in scope again after widening, got in_scope=false", f.URL)
		}
	}

	// An empty/unknown policy from an older project keeps the historical behaviour.
	s.ScopeOOSPolicy = ""
	if got, err = app.SaveSettings(s); err != nil || got.ScopeOOSPolicy != "log" {
		t.Fatalf("empty policy should normalize to log, got %q (err=%v)", got.ScopeOOSPolicy, err)
	}
	s.ScopeOOSPolicy = "nonsense"
	if got, err = app.SaveSettings(s); err != nil || got.ScopeOOSPolicy != "log" {
		t.Fatalf("unknown policy should normalize to log, got %q (err=%v)", got.ScopeOOSPolicy, err)
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
