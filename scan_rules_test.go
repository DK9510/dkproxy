package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func policyTestFlow() Flow {
	body := `<html><head><title>Index of /backup</title></head><body>
Traceback (most recent call last): boom
sourceMappingURL=app.js.map
AKIAIOSFODNN7EXAMPLE
</body></html>`
	return Flow{
		Source: "proxy", Scheme: "https", Host: "vuln.test", Port: 443, Method: "GET", Path: "/login", Status: 200, HasResponse: true,
		Mime: "text/html", URL: "https://vuln.test/login",
		Response: messageFromBytes([]Header{
			{Name: "Content-Type", Value: "text/html; charset=utf-8"},
			{Name: "Server", Value: "TestServer/1.2.3"},
			{Name: "Set-Cookie", Value: "sid=abc123; Path=/"},
			{Name: "X-Powered-By", Value: "Express"},
		}, []byte(body)),
	}
}

func policyIssueCheckIDs(t *testing.T, store *Store) map[string]int {
	t.Helper()
	issues, _, err := store.ListIssues(IssueFilter{})
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]int{}
	for _, is := range issues {
		out[is.CheckID]++
	}
	return out
}

func TestScanRulePolicyDefaultsAndValidation(t *testing.T) {
	a := agentTestApp(t)
	pol := a.GetScanRulePolicy()
	if pol.Error != "" || pol.PassiveTotal != scanCatalogPassiveCount() || pol.ActiveTotal != len(scanCatalogActiveIDs()) || pol.PassiveEnabled != scanCatalogPassiveCount() || pol.ActiveEnabled != len(scanCatalogActiveIDs()) {
		t.Fatalf("initial policy wrong: %+v", pol)
	}
	for _, r := range append(pol.Passive, pol.Active...) {
		if !r.Enabled || r.Threshold != "DEFAULT" || r.Strength != "DEFAULT" || r.Title == "" || r.Severity == "" {
			t.Fatalf("rule defaults wrong: %+v", r)
		}
	}
	if len(pol.Thresholds) != 5 || len(pol.Strengths) != 5 {
		t.Fatalf("choices wrong: %v %v", pol.Thresholds, pol.Strengths)
	}
	// Invalid inputs produce errors and leave the policy untouched.
	if p := a.SetScanRuleEnabled("nope", false); p.Error == "" || !strings.Contains(p.Error, "unknown check") {
		t.Fatalf("unknown check should error: %q", p.Error)
	}
	if p := a.SetScanRuleThreshold("sec-csp", "BOGUS"); p.Error == "" {
		t.Fatalf("bad threshold should error")
	}
	if p := a.SetScanRuleStrength("http-trace", "BOGUS"); p.Error == "" {
		t.Fatalf("bad strength should error")
	}
	if p := a.SetScanRulesEnabled("weird", false); p.Error == "" {
		t.Fatalf("bad kind should error")
	}
	// Single rule changes persist.
	pol = a.SetScanRuleEnabled("sec-csp", false)
	if pol.Error != "" || pol.PassiveEnabled != scanCatalogPassiveCount()-1 {
		t.Fatalf("disable sec-csp wrong: %+v", pol)
	}
	pol = a.SetScanRuleThreshold("sec-hsts", "HIGH")
	if pol.Error != "" {
		t.Fatalf("threshold error: %q", pol.Error)
	}
	pol = a.SetScanRuleStrength("http-trace", "HIGH")
	if pol.Error != "" {
		t.Fatalf("strength error: %q", pol.Error)
	}
	r, _ := pol.ruleLookup("sec-hsts")
	if r.Threshold != "HIGH" || !r.Enabled {
		t.Fatalf("sec-hsts threshold not saved: %+v", r)
	}
	if r, _ := pol.ruleLookup("sec-csp"); r.Enabled {
		t.Fatalf("sec-csp should still be disabled")
	}
	if r, _ := pol.ruleLookup("http-trace"); r.Strength != "HIGH" || r.Threshold != "DEFAULT" || !r.Enabled {
		t.Fatalf("http-trace strength wrong: %+v", r)
	}
	// Reload (new App over the same store) sees the same overrides.
	a2 := &App{store: a.store, engine: a.engine, ca: a.ca}
	pol2 := a2.GetScanRulePolicy()
	if r, _ := pol2.ruleLookup("http-trace"); r.Strength != "HIGH" {
		t.Fatalf("policy not persisted: %+v", r)
	}
	// Bulk disable active, then enable all passive only; counts follow.
	pol = a2.SetScanRulesEnabled("active", false)
	if pol.ActiveEnabled != 0 || pol.PassiveEnabled != scanCatalogPassiveCount()-1 {
		t.Fatalf("bulk disable active wrong: %d/%d", pol.ActiveEnabled, pol.PassiveEnabled)
	}
	pol = a2.SetScanRulesEnabled("", true)
	if pol.ActiveEnabled != len(scanCatalogActiveIDs()) || pol.PassiveEnabled != scanCatalogPassiveCount() {
		t.Fatalf("bulk enable all wrong: %d/%d", pol.ActiveEnabled, pol.PassiveEnabled)
	}
	// Bulk threshold and strength.
	pol = a2.SetScanRulesThreshold("active", "MEDIUM")
	if pol.Error != "" {
		t.Fatalf("bulk threshold error: %q", pol.Error)
	}
	for _, r := range pol.Active {
		if r.Threshold != "MEDIUM" {
			t.Fatalf("active threshold not set: %+v", r)
		}
	}
	pol = a2.SetScanRulesStrength("active", "INSANE")
	if pol.Error != "" {
		t.Fatalf("bulk strength error: %q", pol.Error)
	}
	factor := pol.activeStrengthFactor([]string{"http-trace", "cors-origin-reflection"})
	if factor != 4 {
		t.Fatalf("INSANE strength factor = %v, want 4", factor)
	}
	// Reset active → defaults; passive unaffected.
	pol = a2.SetScanRulesThreshold("passive", "HIGH")
	pol = a2.ResetScanRulePolicy("active")
	if pol.Error != "" {
		t.Fatalf("reset error: %q", pol.Error)
	}
	for _, r := range pol.Active {
		if !r.Enabled || r.Threshold != "DEFAULT" || r.Strength != "DEFAULT" {
			t.Fatalf("active rule not reset: %+v", r)
		}
	}
	for _, r := range pol.Passive {
		if r.Threshold != "HIGH" {
			t.Fatalf("passive threshold should stay HIGH: %+v", r)
		}
	}
	// All reset.
	pol = a2.ResetScanRulePolicy("")
	for _, r := range append(pol.Passive, pol.Active...) {
		if !r.Enabled || r.Threshold != "DEFAULT" || r.Strength != "DEFAULT" {
			t.Fatalf("rule not reset: %+v", r)
		}
	}
	// No project.
	if p := (&App{}).GetScanRulePolicy(); p.Error != "no project is open" {
		t.Fatalf("no-project error wrong: %q", p.Error)
	}
}

func TestScanRulePolicyEnforcedPassive(t *testing.T) {
	// Baseline: all passive rules on → sec-csp and the info issues are reported.
	a := agentTestApp(t)
	f := policyTestFlow()
	if err := a.store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	out, err := a.RunPassiveScan()
	if err != nil {
		t.Fatal(err)
	}
	if out.NewIssues < 8 {
		t.Fatalf("baseline passive scan too small: %d", out.NewIssues)
	}
	ids := policyIssueCheckIDs(t, a.store)
	if ids["sec-csp"] == 0 || ids["info-server-banner"] == 0 || ids["info-stack-trace"] == 0 {
		t.Fatalf("baseline missing expected issues: %v", ids)
	}

	// Rule disabled → it never reports.
	a = agentTestApp(t)
	f = policyTestFlow()
	_ = a.store.InsertFlow(&f)
	if p := a.SetScanRuleEnabled("sec-csp", false); p.Error != "" {
		t.Fatal(p.Error)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	ids = policyIssueCheckIDs(t, a.store)
	if ids["sec-csp"] != 0 {
		t.Fatalf("disabled sec-csp still reported: %v", ids)
	}
	if ids["info-stack-trace"] == 0 {
		t.Fatalf("other passive rules should still run: %v", ids)
	}

	// Threshold HIGH → only high-severity findings (the secret exposure fixture).
	a = agentTestApp(t)
	f = policyTestFlow()
	_ = a.store.InsertFlow(&f)
	if p := a.SetScanRulesThreshold("passive", "HIGH"); p.Error != "" {
		t.Fatal(p.Error)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ := a.store.ListIssues(IssueFilter{})
	if len(issues) == 0 {
		t.Fatalf("HIGH threshold should still report high findings")
	}
	for _, is := range issues {
		if is.Severity != "high" && is.Severity != "critical" {
			t.Fatalf("HIGH threshold let through %s (%s)", is.CheckID, is.Severity)
		}
	}
	if ids = policyIssueCheckIDs(t, a.store); ids["sec-csp"] != 0 || ids["info-stack-trace"] != 0 || ids["info-server-banner"] != 0 {
		t.Fatalf("HIGH threshold leaked low/info issues: %v", ids)
	}

	// Threshold LOW keeps low+ but drops info; OFF drops that rule entirely.
	a = agentTestApp(t)
	f = policyTestFlow()
	_ = a.store.InsertFlow(&f)
	if p := a.SetScanRulesThreshold("passive", "LOW"); p.Error != "" {
		t.Fatal(p.Error)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	ids = policyIssueCheckIDs(t, a.store)
	if ids["sec-csp"] == 0 || ids["info-stack-trace"] == 0 {
		t.Fatalf("LOW should keep low+ findings: %v", ids)
	}
	if ids["info-server-banner"] != 0 {
		t.Fatalf("LOW should drop info findings: %v", ids)
	}

	a = agentTestApp(t)
	f = policyTestFlow()
	_ = a.store.InsertFlow(&f)
	if p := a.SetScanRuleThreshold("sec-csp", "OFF"); p.Error != "" {
		t.Fatal(p.Error)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	ids = policyIssueCheckIDs(t, a.store)
	if ids["sec-csp"] != 0 || ids["sec-hsts"] == 0 {
		t.Fatalf("threshold OFF should skip only that rule: %v", ids)
	}
	pol := a.GetScanRulePolicy()
	if pol.PassiveEnabled != scanCatalogPassiveCount() {
		t.Fatalf("OFF threshold should not change the enabled count: %d", pol.PassiveEnabled)
	}
	if r, _ := pol.ruleLookup("sec-csp"); r.allowsSeverity("low") {
		t.Fatalf("OFF rule should not allow low severity")
	}
}

func TestScanRulePolicyEnforcedActive(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if o := r.Header.Get("Origin"); o != "" {
			w.Header().Set("Access-Control-Allow-Origin", o)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		if r.Method == http.MethodOptions {
			w.Header().Set("Allow", "GET, POST, TRACE")
			w.WriteHeader(200)
			return
		}
		if r.Method == http.MethodTrace {
			fmt.Fprint(w, "TRACE /search HTTP/1.1\n")
			return
		}
		if strings.Contains(r.URL.Query().Get("q"), "'") {
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, "SQLSTATE[HY000]: You have an error in your SQL syntax near test")
			return
		}
		fmt.Fprint(w, "<html><body>ok</body></html>")
	}))
	defer origin.Close()
	u, _ := url.Parse(origin.URL)
	target := ActiveTarget{Scheme: "http", Host: u.Hostname(), Port: 80, Method: "GET", Path: "/search?q=test"}
	if p := u.Port(); p != "" {
		fmt.Sscanf(p, "%d", &target.Port)
	}

	// Baseline: both selected rules run and report.
	a := agentTestApp(t)
	out, err := a.RunActiveScan(target, []string{"cors-origin-reflection", "http-trace"}, 80)
	if err != nil {
		t.Fatal(err)
	}
	ids := policyIssueCheckIDs(t, a.store)
	if ids["cors-origin-reflection"] == 0 || ids["http-trace"] == 0 || out.RequestsSent == 0 {
		t.Fatalf("baseline active scan wrong: %v sent=%d", ids, out.RequestsSent)
	}

	// All active rules disabled → graceful finished run, no probes, no issues.
	a = agentTestApp(t)
	if p := a.SetScanRulesEnabled("active", false); p.Error != "" {
		t.Fatal(p.Error)
	}
	out, err = a.RunActiveScan(target, []string{"cors-origin-reflection", "http-trace"}, 80)
	if err != nil {
		t.Fatalf("all-disabled run should finish gracefully, got %v", err)
	}
	if out.RequestsSent != 0 || out.NewIssues != 0 || out.Run.Status != "finished" {
		t.Fatalf("all-disabled active run should not send probes: %+v", out)
	}
	if ids = policyIssueCheckIDs(t, a.store); len(ids) != 0 {
		t.Fatalf("all-disabled run created issues: %v", ids)
	}

	// Only http-trace enabled → CORS is not probed even though the caller selected it.
	a = agentTestApp(t)
	a.SetScanRulesEnabled("active", false)
	if p := a.SetScanRuleEnabled("http-trace", true); p.Error != "" {
		t.Fatal(p.Error)
	}
	out, err = a.RunActiveScan(target, []string{"cors-origin-reflection", "http-trace"}, 80)
	if err != nil {
		t.Fatal(err)
	}
	ids = policyIssueCheckIDs(t, a.store)
	if ids["cors-origin-reflection"] != 0 || ids["http-trace"] == 0 {
		t.Fatalf("policy did not narrow active selection: %v", ids)
	}
	if out.RequestsSent == 0 {
		t.Fatalf("http-trace should have sent a probe")
	}

	// Empty selection means "all enabled active rules" → only http-trace runs.
	a = agentTestApp(t)
	a.SetScanRulesEnabled("active", false)
	a.SetScanRuleEnabled("http-trace", true)
	if _, err := a.RunActiveScan(target, nil, 80); err != nil {
		t.Fatal(err)
	}
	ids = policyIssueCheckIDs(t, a.store)
	if ids["cors-origin-reflection"] != 0 || ids["http-trace"] == 0 {
		t.Fatalf("empty selection should mean enabled rules only: %v", ids)
	}

	// Threshold HIGH on a medium rule → probes still run but the finding is suppressed.
	a = agentTestApp(t)
	a.SetScanRulesEnabled("active", false)
	a.SetScanRuleEnabled("http-trace", true)
	if p := a.SetScanRuleThreshold("http-trace", "HIGH"); p.Error != "" {
		t.Fatal(p.Error)
	}
	out, err = a.RunActiveScan(target, []string{"http-trace"}, 80)
	if err != nil {
		t.Fatal(err)
	}
	if out.RequestsSent == 0 || out.NewIssues != 0 {
		t.Fatalf("HIGH threshold should send probes but suppress medium http-trace: %+v", out)
	}
	// Strength is saved and factored (HIGH → 2x budget).
	a.SetScanRuleEnabled("http-trace", true)
	pol := a.SetScanRuleStrength("http-trace", "HIGH")
	if f := pol.activeStrengthFactor([]string{"http-trace"}); f != 2 {
		t.Fatalf("strength factor = %v, want 2", f)
	}
	if r, _ := pol.ruleLookup("http-trace"); r.Strength != "HIGH" || r.Threshold != "HIGH" {
		t.Fatalf("strength/threshold not both persisted: %+v", r)
	}
}
