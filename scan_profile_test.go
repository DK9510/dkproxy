package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestScanProfilesAndResolve(t *testing.T) {
	profiles := buildScanProfiles()
	wantKeys := []string{"lightweight", "fast", "balanced", "deep", "custom"}
	if len(profiles) != len(wantKeys) {
		t.Fatalf("expected %d profiles, got %d", len(wantKeys), len(profiles))
	}
	byKey := map[string]ScanProfile{}
	for i, p := range profiles {
		if p.Key != wantKeys[i] {
			t.Fatalf("profile %d key = %q, want %q", i, p.Key, wantKeys[i])
		}
		byKey[p.Key] = p
		if p.PassiveCount != scanCatalogPassiveCount() || !p.Passive {
			t.Fatalf("profile %s passive setup wrong: %+v", p.Key, p)
		}
		if !p.IsCustom && p.TotalChecks != p.PassiveCount+p.ActiveCount {
			t.Fatalf("profile %s total checks wrong: %+v", p.Key, p)
		}
	}
	if byKey["lightweight"].ActiveCount != 0 || byKey["lightweight"].NeedsTarget || byKey["lightweight"].MaxRequests != 0 {
		t.Fatalf("lightweight profile wrong: %+v", byKey["lightweight"])
	}
	if byKey["fast"].ActiveCount != 4 || !byKey["fast"].NeedsTarget || byKey["fast"].MaxRequests != 40 {
		t.Fatalf("fast profile wrong: %+v", byKey["fast"])
	}
	if byKey["balanced"].ActiveCount != 8 || byKey["balanced"].MaxRequests != 80 || !byKey["balanced"].NeedsTarget {
		t.Fatalf("balanced profile wrong: %+v", byKey["balanced"])
	}
	if byKey["deep"].ActiveCount != len(scanCatalogActiveIDs()) || byKey["deep"].MaxRequests != 160 || !byKey["deep"].NeedsTarget {
		t.Fatalf("deep profile wrong: %+v", byKey["deep"])
	}
	if byKey["custom"].ActiveCount != 0 || byKey["custom"].NeedsTarget || !byKey["custom"].IsCustom || byKey["custom"].MaxRequests != 80 {
		t.Fatalf("custom profile wrong: %+v", byKey["custom"])
	}
	activeAll := scanCatalogActiveIDs()
	if len(activeAll) != len(checkByID)-scanCatalogPassiveCount() {
		t.Fatalf("active catalog = %d, want %d", len(activeAll), len(checkByID)-scanCatalogPassiveCount())
	}
	activeSet := map[string]bool{}
	for _, id := range activeAll {
		activeSet[id] = true
	}
	fastSet := map[string]bool{}
	for _, id := range byKey["fast"].ActiveChecks {
		if !activeSet[id] {
			t.Fatalf("fast uses non-active/unknown check %q", id)
		}
		fastSet[id] = true
	}
	balSet := map[string]bool{}
	for _, id := range byKey["balanced"].ActiveChecks {
		if !activeSet[id] {
			t.Fatalf("balanced uses non-active/unknown check %q", id)
		}
		balSet[id] = true
	}
	for id := range fastSet {
		if !balSet[id] {
			t.Fatalf("fast check %q is not in balanced set", id)
		}
	}
	for id := range activeSet {
		found := false
		for _, d := range byKey["deep"].ActiveChecks {
			if d == id {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("deep profile missing active check %q", id)
		}
	}

	// resolve: presets
	plan, err := resolveScanProfile(" Lightweight ", nil, 0)
	if err != nil || plan.Key != "lightweight" || !plan.Passive || len(plan.ActiveChecks) != 0 || plan.NeedsTarget {
		t.Fatalf("resolve lightweight wrong: %+v err=%v", plan, err)
	}
	plan, err = resolveScanProfile("fast", nil, 0)
	if err != nil || plan.NeedsTarget != true || len(plan.ActiveChecks) != 4 || plan.MaxRequests != 40 {
		t.Fatalf("resolve fast wrong: %+v err=%v", plan, err)
	}
	plan, _ = resolveScanProfile("fast", nil, 25)
	if plan.MaxRequests != 25 {
		t.Fatalf("maxRequests override not applied: %+v", plan)
	}
	plan, _ = resolveScanProfile("deep", nil, 9999)
	if plan.MaxRequests != 200 {
		t.Fatalf("maxRequests upper clamp wrong: %+v", plan)
	}
	plan, _ = resolveScanProfile("balanced", nil, 0)
	if plan.MaxRequests != 80 || len(plan.ActiveChecks) != 8 {
		t.Fatalf("resolve balanced wrong: %+v", plan)
	}
	// custom filters to known active IDs, dedupes, keeps order; empty → passive only.
	plan, err = resolveScanProfile("custom", []string{"http-trace", "bogus", "sec-csp", "http-trace", "exposed-git"}, 0)
	if err != nil || plan.Key != "custom" || !plan.NeedsTarget || plan.MaxRequests != 80 {
		t.Fatalf("resolve custom wrong: %+v err=%v", plan, err)
	}
	if strings.Join(plan.ActiveChecks, ",") != "http-trace,exposed-git" {
		t.Fatalf("custom active filtering wrong: %v", plan.ActiveChecks)
	}
	plan, err = resolveScanProfile("custom", nil, 12)
	if err != nil || plan.NeedsTarget || len(plan.ActiveChecks) != 0 || plan.MaxRequests != 12 || !plan.Passive {
		t.Fatalf("resolve custom empty wrong: %+v err=%v", plan, err)
	}
	if _, err := resolveScanProfile("turbo", nil, 0); err == nil || !strings.Contains(err.Error(), "unknown scan profile") {
		t.Fatalf("unknown profile should error: %v", err)
	}

	// Binding shape.
	eng, store, ca := testEngine(t, defaultSettings())
	a := &App{store: store, engine: eng, ca: ca}
	res := a.GetScanProfiles()
	if len(res.Profiles) != 5 || len(res.ActiveChecks) != len(scanCatalogActiveIDs()) || res.PassiveCount != scanCatalogPassiveCount() {
		t.Fatalf("GetScanProfiles shape wrong: %d profiles, %d active, %d passive", len(res.Profiles), len(res.ActiveChecks), res.PassiveCount)
	}
	if res.ActiveChecks[0].Kind != "active" {
		t.Fatalf("GetScanProfiles active catalogue wrong: %+v", res.ActiveChecks[0])
	}
}

func waitProfileFlows(t *testing.T, store *Store, want int) {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		if _, total, _ := store.ListFlows(10, 0, ""); total >= want {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	_, total, _ := store.ListFlows(10, 0, "")
	t.Fatalf("timed out waiting for %d captured flows, got %d", want, total)
}

func TestRunScanProfilePassiveOnlyAndValidation(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, "<html><body>hello profile</body></html>")
	}))
	defer origin.Close()
	eng, store, ca := testEngine(t, defaultSettings())
	a := &App{store: store, engine: eng, ca: ca}
	resp, err := proxyClient(t, eng.Addr(), nil).Get(origin.URL + "/page")
	if err != nil {
		t.Fatalf("proxy capture failed: %v", err)
	}
	resp.Body.Close()
	waitProfileFlows(t, store, 1)

	out, err := a.RunScanProfile("lightweight", ActiveTarget{}, nil, 0, "")
	if err != nil {
		t.Fatalf("lightweight scan error: %v", err)
	}
	if out.Profile != "lightweight" || out.ActiveNewIssues != 0 || out.RequestsSent != 0 || out.Error != "" || out.Canceled {
		t.Fatalf("lightweight outcome wrong: %+v", out)
	}
	if out.PassiveNewIssues != out.NewIssues || out.NewIssues <= 0 || out.FlowsScanned != 1 {
		t.Fatalf("lightweight passive breakdown wrong: %+v", out)
	}
	if out.Run.Kind != "passive" || out.Run.ID == 0 || out.Run.Status != "finished" {
		t.Fatalf("lightweight run wrong: %+v", out.Run)
	}

	// Active profiles require a valid target; unknown profiles error.
	if _, err := a.RunScanProfile("fast", ActiveTarget{}, nil, 0, ""); err == nil || !strings.Contains(err.Error(), "http(s) target URL") {
		t.Fatalf("missing target error wrong: %v", err)
	}
	u, _ := url.Parse(origin.URL)
	if _, err := a.RunScanProfile("fast", ActiveTarget{Scheme: "ftp", Host: u.Hostname(), Port: originPort(origin.URL)}, nil, 0, ""); err == nil || !strings.Contains(err.Error(), "http(s) target URL") {
		t.Fatalf("bad scheme target error wrong: %v", err)
	}
	if _, err := a.RunScanProfile("nope", ActiveTarget{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL)}, nil, 0, ""); err == nil || !strings.Contains(err.Error(), "unknown scan profile") {
		t.Fatalf("unknown profile error wrong: %v", err)
	}
	// Custom with no active checks needs no target and runs passive only.
	out, err = a.RunScanProfile("custom", ActiveTarget{}, nil, 0, "")
	if err != nil || out.Profile != "custom" || out.ActiveNewIssues != 0 || out.RequestsSent != 0 || out.Run.Kind != "passive" {
		t.Fatalf("custom passive-only wrong: %+v err=%v", out, err)
	}
}

func TestRunScanProfileActiveCombined(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if o := r.Header.Get("Origin"); o != "" {
			w.Header().Set("Access-Control-Allow-Origin", o)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		if r.Method == "OPTIONS" {
			w.WriteHeader(204)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, "<html><body>hello fast</body></html>")
	}))
	defer origin.Close()
	eng, store, ca := testEngine(t, defaultSettings())
	a := &App{store: store, engine: eng, ca: ca}
	resp, err := proxyClient(t, eng.Addr(), nil).Get(origin.URL + "/page")
	if err != nil {
		t.Fatalf("proxy capture failed: %v", err)
	}
	resp.Body.Close()
	waitProfileFlows(t, store, 1)
	u, _ := url.Parse(origin.URL)
	target := ActiveTarget{Scheme: "http", Host: u.Hostname(), Port: originPort(origin.URL), Method: "GET", Path: "/page"}

	out, err := a.RunScanProfile("fast", target, nil, 0, "wizard-fast-test")
	if err != nil {
		t.Fatalf("fast scan error: %v", err)
	}
	if out.Profile != "fast" || out.Error != "" || out.Canceled {
		t.Fatalf("fast outcome wrong: %+v", out)
	}
	if out.PassiveNewIssues <= 0 {
		t.Fatalf("expected passive issues on the captured flow: %+v", out)
	}
	if out.ActiveNewIssues <= 0 || out.RequestsSent <= 0 {
		t.Fatalf("expected active issues/probes from CORS reflection: %+v", out)
	}
	if out.NewIssues != out.PassiveNewIssues+out.ActiveNewIssues {
		t.Fatalf("combined new issues wrong: %d != %d + %d", out.NewIssues, out.PassiveNewIssues, out.ActiveNewIssues)
	}
	if out.Run.Kind != "active" || out.Run.ID == 0 || out.Run.Status != "finished" || out.Run.RequestsSent <= 0 {
		t.Fatalf("active run wrong: %+v", out.Run)
	}
	if out.FlowsScanned != 1 || out.TotalIssues < out.NewIssues {
		t.Fatalf("combined totals wrong: scanned=%d total=%d new=%d", out.FlowsScanned, out.TotalIssues, out.NewIssues)
	}

	// Custom active subset: only http-trace is sent; invalid/passive IDs are filtered out.
	out2, err := a.RunScanProfile("custom", target, []string{"http-trace", "bogus", "sec-csp"}, 5, "wizard-custom-test")
	if err != nil {
		t.Fatalf("custom scan error: %v", err)
	}
	if out2.Profile != "custom" || out2.Error != "" || out2.Canceled || out2.Run.Kind != "active" {
		t.Fatalf("custom outcome wrong: %+v", out2)
	}
	if out2.RequestsSent < 1 || out2.RequestsSent > 5 {
		t.Fatalf("custom maxRequests bound wrong: sent=%d", out2.RequestsSent)
	}
	if out2.NewIssues != out2.PassiveNewIssues+out2.ActiveNewIssues {
		t.Fatalf("custom combined new issues wrong: %+v", out2)
	}

	// Deep runs all active checks (more probes than fast with the same cap).
	out3, err := a.RunScanProfile("deep", target, nil, 200, "wizard-deep-test")
	if err != nil {
		t.Fatalf("deep scan error: %v", err)
	}
	if out3.Profile != "deep" || out3.Error != "" || out3.Run.Kind != "active" || out3.RequestsSent <= 0 {
		t.Fatalf("deep outcome wrong: %+v", out3)
	}
}
