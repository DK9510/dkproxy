package main

import (
	"strings"
	"testing"
)

func ccTestFlow(path string, status int, mime, body string, resp []Header, req []Header) Flow {
	url := "http://custom.test" + path
	f := Flow{Source: "proxy", StartedAt: nowMs(), Scheme: "http", Host: "custom.test", Port: 80, Method: "GET", Path: path, Status: status, Mime: mime, URL: url, HasResponse: true}
	f.Request = messageFromBytes(req, nil)
	if f.Request.Headers == nil {
		f.Request.Headers = []Header{}
	}
	f.Response = messageFromBytes(append([]Header{{Name: "Content-Type", Value: mime}}, resp...), []byte(body))
	return f
}

func customIssueIDs(issues []Issue) map[string]Issue {
	out := map[string]Issue{}
	for _, is := range issues {
		if strings.HasPrefix(is.CheckID, "custom-") {
			out[is.Title] = is
		}
	}
	return out
}

func TestParseCustomCheckValidation(t *testing.T) {
	// Empty body / invalid JSON
	if _, err := ParseCustomCheck("n", ""); err == nil || !strings.Contains(err.Error(), "empty") {
		t.Fatalf("empty body should error: %v", err)
	}
	if _, err := ParseCustomCheck("n", "{not json"); err == nil || !strings.Contains(err.Error(), "invalid JSON") {
		t.Fatalf("bad JSON should error: %v", err)
	}
	// Unknown field rejected
	if _, err := ParseCustomCheck("n", `{"title":"x","bogus":1,"match":{"status":[200]}}`); err == nil || !strings.Contains(err.Error(), "unknown field") {
		t.Fatalf("unknown field should error: %v", err)
	}
	// No match conditions
	if _, err := ParseCustomCheck("n", `{"title":"x"}`); err == nil || !strings.Contains(err.Error(), "no match conditions") {
		t.Fatalf("no conditions should error: %v", err)
	}
	// Bad severity/confidence/regex
	if _, err := ParseCustomCheck("n", `{"title":"x","severity":"urgent","match":{"status":[200]}}`); err == nil || !strings.Contains(err.Error(), "invalid severity") {
		t.Fatalf("bad severity should error: %v", err)
	}
	if _, err := ParseCustomCheck("n", `{"title":"x","confidence":"maybe","match":{"status":[200]}}`); err == nil || !strings.Contains(err.Error(), "invalid confidence") {
		t.Fatalf("bad confidence should error: %v", err)
	}
	if _, err := ParseCustomCheck("n", `{"title":"x","match":{"bodyRegex":"("}}`); err == nil || !strings.Contains(err.Error(), "invalid bodyRegex") {
		t.Fatalf("bad regex should error: %v", err)
	}
	// Defaults: title from name, severity info, confidence tentative, description/remediation filled.
	spec, err := ParseCustomCheck("My rule", `{"match":{"status":[200]}}`)
	if err != nil {
		t.Fatal(err)
	}
	if spec.Title != "My rule" || spec.Severity != "info" || spec.Confidence != "tentative" || spec.Description == "" || spec.Remediation == "" {
		t.Fatalf("defaults wrong: %+v", spec)
	}
	// All four bundled Store check rules must parse.
	for _, s := range extensionStoreCatalog() {
		if s.Kind != "check" {
			continue
		}
		if s.Language != "json" {
			t.Fatalf("store check %s should use json language, got %q", s.ID, s.Language)
		}
		if _, err := ParseCustomCheck(s.Name, s.Body); err != nil {
			t.Fatalf("store check %s is not a valid rule: %v", s.ID, err)
		}
	}
}

func TestCustomCheckMatching(t *testing.T) {
	spec := func(body string) CustomCheckSpec {
		s, err := ParseCustomCheck("rule", body)
		if err != nil {
			t.Fatalf("parse %s: %v", body, err)
		}
		return s
	}
	flow := ccTestFlow("/api/items?id=1", 200, "application/json",
		`{"ok":true,"token":"secret-token","alg":"none"}`,
		[]Header{{Name: "X-Flag", Value: "Yes"}, {Name: "Access-Control-Allow-Origin", Value: "*"}},
		[]Header{{Name: "Authorization", Value: "Bearer abc"}, {Name: "X-Client", Value: "smoke"}})

	// positive cases
	for _, b := range []string{
		`{"match":{"status":[200,201]}}`,
		`{"match":{"method":["get"]}}`,
		`{"match":{"urlContains":"/api/"}}`,
		`{"match":{"requestHeaderPresent":"authorization"}}`,
		`{"match":{"requestHeaderMissing":"x-not-there"}}`,
		`{"match":{"responseHeaderPresent":"x-flag"}}`,
		`{"match":{"responseHeaderMissing":"x-missing"}}`,
		`{"match":{"responseHeaderContains":{"access-control-allow-origin":"*"}}}`,
		`{"match":{"responseHeaderEquals":{"x-flag":"yes"}}}`,
		`{"match":{"contentTypeContains":"application/json"}}`,
		`{"match":{"bodyContains":"SECRET-TOKEN"}}`,
		`{"match":{"bodyNotContains":"forbidden"}}`,
		`{"match":{"bodyRegex":"\"alg\"\\s*:\\s*\"none\""}}`,
		`{"match":{"status":[200],"requestHeaderPresent":"authorization","bodyContains":"secret-token","responseHeaderMissing":"content-security-policy"}}`,
	} {
		if !spec(b).Matches(&flow) {
			t.Errorf("rule should match: %s", b)
		}
	}
	// negative cases
	for _, b := range []string{
		`{"match":{"status":[404]}}`,
		`{"match":{"method":["POST"]}}`,
		`{"match":{"urlContains":"/admin"}}`,
		`{"match":{"requestHeaderMissing":"authorization"}}`,
		`{"match":{"requestHeaderPresent":"x-not-there"}}`,
		`{"match":{"responseHeaderPresent":"x-missing"}}`,
		`{"match":{"responseHeaderMissing":"x-flag"}}`,
		`{"match":{"responseHeaderContains":{"access-control-allow-origin":"https://ok"}}}`,
		`{"match":{"responseHeaderEquals":{"x-flag":"no"}}}`,
		`{"match":{"contentTypeContains":"text/html"}}`,
		`{"match":{"bodyContains":"not-present"}}`,
		`{"match":{"bodyNotContains":"ok"}}`,
		`{"match":{"bodyRegex":"^nope"}}`,
		`{"match":{"status":[200],"bodyContains":"forbidden"}}`,
	} {
		if spec(b).Matches(&flow) {
			t.Errorf("rule should NOT match: %s", b)
		}
	}
	// Flow without a response never matches.
	noResp := flow
	noResp.HasResponse = false
	if spec(`{"match":{"status":[200]}}`).Matches(&noResp) {
		t.Fatalf("flow without response should not match")
	}
}

func TestCustomChecksRunInPassiveScan(t *testing.T) {
	// --- CORS wildcard check from the Store, end to end ---
	a := agentTestApp(t)
	f := ccTestFlow("/api/data", 200, "application/json", `{"ok":true}`,
		[]Header{{Name: "Access-Control-Allow-Origin", Value: "*"}, {Name: "Access-Control-Allow-Credentials", Value: "true"}}, nil)
	if err := a.store.InsertFlow(&f); err != nil {
		t.Fatal(err)
	}
	st := a.InstallExtensionTemplate("check-cors-wildcard")
	if st.Error != "" || len(st.Items) != 1 {
		t.Fatalf("install failed: %q", st.Error)
	}
	ext := st.Items[0]
	if ext.Language != "json" || !ext.Enabled {
		t.Fatalf("installed check state wrong: %+v", ext)
	}
	out, err := a.RunPassiveScan()
	if err != nil {
		t.Fatal(err)
	}
	if out.NewIssues < 1 {
		t.Fatalf("passive scan should include the custom finding, got %d", out.NewIssues)
	}
	issues, _, _ := a.store.ListIssues(IssueFilter{})
	customs := customIssueIDs(issues)
	is, ok := customs["CORS wildcard allows credentials"]
	if !ok {
		t.Fatalf("custom CORS finding missing: %v", issueIDs(issues))
	}
	wantID := "custom-" + itoa(ext.ID)
	if is.CheckID != wantID || is.Severity != "medium" || is.Confidence != "certain" || is.Kind != "passive" || is.Family != "custom" {
		t.Fatalf("custom issue fields wrong: %+v (want id %s)", is, wantID)
	}
	if is.FlowID != f.ID || is.URL != f.URL || is.Host != "custom.test" || is.Evidence == "" || is.Description == "" || is.Remediation == "" {
		t.Fatalf("custom issue context missing: %+v", is)
	}
	// Dedupe on the second run.
	out2, err := a.RunPassiveScan()
	if err != nil {
		t.Fatal(err)
	}
	if out2.NewIssues != 0 {
		t.Fatalf("second passive scan should dedupe custom issue, new=%d", out2.NewIssues)
	}

	// --- disabling the extension stops the custom check ---
	a = agentTestApp(t)
	f = ccTestFlow("/api/data", 200, "application/json", `{"ok":true}`,
		[]Header{{Name: "Access-Control-Allow-Origin", Value: "*"}, {Name: "Access-Control-Allow-Credentials", Value: "true"}}, nil)
	_ = a.store.InsertFlow(&f)
	st = a.InstallExtensionTemplate("check-cors-wildcard")
	if st.Error != "" {
		t.Fatal(st.Error)
	}
	a.SetExtensionEnabled(st.Items[0].ID, false)
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("disabled custom check should not run: %v", customIssueIDs(issues))
	}

	// --- autoEnable=false: installed check is disabled and does not run ---
	a = agentTestApp(t)
	f = ccTestFlow("/api/data", 200, "application/json", `{"ok":true}`,
		[]Header{{Name: "Access-Control-Allow-Origin", Value: "*"}, {Name: "Access-Control-Allow-Credentials", Value: "true"}}, nil)
	_ = a.store.InsertFlow(&f)
	if st = a.SaveExtensionSettings("javascript", false); st.Error != "" {
		t.Fatal(st.Error)
	}
	st = a.InstallExtensionTemplate("check-cors-wildcard")
	if st.Error != "" || len(st.Items) != 1 || st.Items[0].Enabled {
		t.Fatalf("install with autoEnable=false should be disabled: %q %+v", st.Error, st.Items)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("disabled-by-default custom check should not run")
	}
	a.SetExtensionEnabled(st.Items[0].ID, true)
	out, err = a.RunPassiveScan()
	if err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 1 {
		t.Fatalf("enabled custom check should run on next scan (new=%d): %v", out.NewIssues, customIssueIDs(issues))
	}

	// --- all four bundled checks fire on suitable flows; built-in checks still run too ---
	a = agentTestApp(t)
	html := ccTestFlow("/page", 200, "text/html", `<html><body>hello</body></html>`, nil, nil)
	cors := ccTestFlow("/api/cors", 200, "application/json", `{"ok":true}`,
		[]Header{{Name: "Access-Control-Allow-Origin", Value: "*"}, {Name: "Access-Control-Allow-Credentials", Value: "true"}, {Name: "Cache-Control", Value: "no-store"}}, nil)
	jwt := ccTestFlow("/api/whoami", 200, "application/json", `{"token":{"alg": "none", "typ": "JWT"}}`, []Header{{Name: "Cache-Control", Value: "no-store"}}, nil)
	jsonNoCache := ccTestFlow("/api/profile", 200, "application/json", `{"name":"x"}`, nil, nil)
	for i := range []*Flow{&html, &cors, &jwt, &jsonNoCache} {
		_ = i
	}
	for _, fl := range []*Flow{&html, &cors, &jwt, &jsonNoCache} {
		if err := a.store.InsertFlow(fl); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"check-missing-nosniff", "check-cors-wildcard", "check-jwt-none", "check-cache-control"} {
		if s := a.InstallExtensionTemplate(id); s.Error != "" {
			t.Fatalf("install %s: %s", id, s.Error)
		}
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	customs = customIssueIDs(issues)
	for _, title := range []string{
		"Missing X-Content-Type-Options: nosniff",
		"CORS wildcard allows credentials",
		"JWT with alg=none appears in a response",
		"JSON response lacks Cache-Control protection",
	} {
		if _, ok := customs[title]; !ok {
			t.Fatalf("custom check did not fire: %q (have %v)", title, issueIDs(issues))
		}
	}
	if len(customs) != 4 {
		t.Fatalf("expected exactly 4 custom findings, got %d: %v", len(customs), customs)
	}
	// Built-in checks still ran alongside custom ones (HTML page lacks CSP/HSTS etc.).
	ids := issueIDs(issues)
	if ids["sec-csp"] == 0 || ids["sec-x-content-type-options"] == 0 {
		t.Fatalf("built-in passive checks missing: %v", ids)
	}
	// Cache-control custom rule must not fire on the CORS/JWT flows that send no-store.
	for title, is := range customs {
		if title == "JSON response lacks Cache-Control protection" && is.URL == "/api/cors" {
			t.Fatalf("cache-control rule matched a no-store response")
		}
	}

	// --- invalid rule stored directly in the DB is skipped, scan still completes ---
	a = agentTestApp(t)
	f = ccTestFlow("/page", 200, "text/html", `<html><body>hello</body></html>`, nil, nil)
	_ = a.store.InsertFlow(&f)
	bad := ExtensionItem{Name: "Broken rule", Kind: "check", Language: "json", Description: "bad", Body: "{definitely not json"}
	if err := a.store.InsertExtension(&bad); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatalf("scan should survive a broken custom rule: %v", err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("broken rule should not produce issues")
	}
	if issueIDs(issues)["sec-csp"] == 0 {
		t.Fatalf("built-in checks should still run with a broken custom rule present")
	}

	// --- SaveExtension validates JSON rules; JS check outlines stay storable ---
	a = agentTestApp(t)
	if st = a.SaveExtension(ExtensionItem{Name: "Bad JSON check", Kind: "check", Language: "json", Body: "{nope"}); st.Error == "" || !strings.Contains(st.Error, "custom check rule") {
		t.Fatalf("invalid JSON check should be rejected on save: %q", st.Error)
	}
	if len(st.Items) != 0 {
		t.Fatalf("invalid custom check should not be saved")
	}
	if st = a.SaveExtension(ExtensionItem{Name: "No conditions", Kind: "check", Language: "json", Body: `{"title":"x"}`}); st.Error == "" {
		t.Fatalf("rule without match conditions should be rejected")
	}
	if st = a.SaveExtension(ExtensionItem{Name: "Valid JSON check", Kind: "check", Language: "json", Body: `{"title":"X-Flag header exposed","severity":"low","match":{"responseHeaderPresent":"x-flag"}}`}); st.Error != "" || len(st.Items) != 1 {
		t.Fatalf("valid JSON check should save: %q", st.Error)
	}
	// A JavaScript check outline (not executable) still saves with the default language.
	if st = a.SaveExtension(ExtensionItem{Name: "JS outline", Kind: "check", Language: "javascript", Body: "// outline only"}); st.Error != "" || len(st.Items) != 2 {
		t.Fatalf("JS check outline should save: %q", st.Error)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("no flows yet → no custom issues expected")
	}
	// After a matching flow is captured, the saved JSON rule fires; the JS outline does not.
	f = ccTestFlow("/api/flag", 200, "text/plain", "flag", []Header{{Name: "X-Flag", Value: "1"}}, nil)
	_ = a.store.InsertFlow(&f)
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	customs = customIssueIDs(issues)
	if len(customs) != 1 {
		t.Fatalf("saved JSON rule should fire exactly once, got %v", customs)
	}
	if _, ok := customs["X-Flag header exposed"]; !ok {
		t.Fatalf("saved JSON rule finding missing: %v", customs)
	}
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [24]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}

func TestCustomRulesInScanRulePolicy(t *testing.T) {
	corsFlow := func() Flow {
		return ccTestFlow("/api/data", 200, "application/json", `{"ok":true}`,
			[]Header{{Name: "Access-Control-Allow-Origin", Value: "*"}, {Name: "Access-Control-Allow-Credentials", Value: "true"}}, nil)
	}
	// Fresh app with the CORS check installed → it is a row in the passive policy.
	a := agentTestApp(t)
	st := a.InstallExtensionTemplate("check-cors-wildcard")
	if st.Error != "" {
		t.Fatal(st.Error)
	}
	extID := st.Items[0].ID
	ruleID := "custom-" + itoa(extID)
	pol := a.GetScanRulePolicy()
	if pol.PassiveTotal != scanCatalogPassiveCount()+1 || pol.PassiveEnabled != scanCatalogPassiveCount()+1 {
		t.Fatalf("expected 14 built-in + 1 custom passive rule, got %d/%d", pol.PassiveEnabled, pol.PassiveTotal)
	}
	r, ok := pol.ruleLookup(ruleID)
	if !ok {
		t.Fatalf("custom rule %s missing from passive policy", ruleID)
	}
	if r.Title != "CORS wildcard allows credentials" || r.Severity != "medium" || r.Kind != "passive" || r.Family != "custom" || !r.Enabled || r.Threshold != "DEFAULT" {
		t.Fatalf("custom policy row wrong: %+v", r)
	}
	if pol.ActiveTotal != len(scanCatalogActiveIDs()) {
		t.Fatalf("custom check must not appear in active policy: %d", pol.ActiveTotal)
	}

	// Threshold on the custom row is enforced like any passive rule.
	f := corsFlow()
	_ = a.store.InsertFlow(&f)
	pol = a.SetScanRuleThreshold(ruleID, "HIGH")
	if pol.Error != "" {
		t.Fatalf("set custom threshold: %s", pol.Error)
	}
	if rr, _ := pol.ruleLookup(ruleID); rr.Threshold != "HIGH" || !rr.Enabled {
		t.Fatalf("custom threshold not stored: %+v", rr)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ := a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("HIGH threshold should suppress the medium custom finding: %v", customIssueIDs(issues))
	}
	a.SetScanRuleThreshold(ruleID, "DEFAULT")
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if _, ok := customIssueIDs(issues)["CORS wildcard allows credentials"]; !ok {
		t.Fatalf("custom finding should appear after threshold is back to DEFAULT: %v", customIssueIDs(issues))
	}

	// Disabling the custom row in the policy also disables the extension entry.
	a = agentTestApp(t)
	st = a.InstallExtensionTemplate("check-cors-wildcard")
	extID = st.Items[0].ID
	ruleID = "custom-" + itoa(extID)
	f = corsFlow()
	_ = a.store.InsertFlow(&f)
	pol = a.SetScanRuleEnabled(ruleID, false)
	if pol.Error != "" || pol.PassiveEnabled != scanCatalogPassiveCount() {
		t.Fatalf("policy disable wrong: %q enabled=%d", pol.Error, pol.PassiveEnabled)
	}
	if rr, _ := pol.ruleLookup(ruleID); rr.Enabled {
		t.Fatalf("custom rule should be disabled in policy")
	}
	es := a.GetExtensionsState()
	if es.Items[0].Enabled {
		t.Fatalf("disabling the policy row should also switch the extension entry off")
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("disabled custom rule should not run: %v", customIssueIDs(issues))
	}
	// Re-enable through the policy → extension enabled again → next scan reports.
	pol = a.SetScanRuleEnabled(ruleID, true)
	if pol.Error != "" || pol.PassiveEnabled != scanCatalogPassiveCount()+1 {
		t.Fatalf("policy re-enable wrong: %q enabled=%d", pol.Error, pol.PassiveEnabled)
	}
	if es = a.GetExtensionsState(); !es.Items[0].Enabled {
		t.Fatalf("re-enabling the policy row should enable the extension entry")
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 1 {
		t.Fatalf("re-enabled custom rule should report: %v", customIssueIDs(issues))
	}

	// Disabling through Extensions is reflected in the policy row.
	a = agentTestApp(t)
	st = a.InstallExtensionTemplate("check-cors-wildcard")
	extID = st.Items[0].ID
	ruleID = "custom-" + itoa(extID)
	f = corsFlow()
	_ = a.store.InsertFlow(&f)
	a.SetExtensionEnabled(extID, false)
	pol = a.GetScanRulePolicy()
	if rr, _ := pol.ruleLookup(ruleID); rr.Enabled {
		t.Fatalf("extension disable should reflect in policy row: %+v", rr)
	}
	if rr, _ := pol.ruleLookup(ruleID); rr.Threshold != "DEFAULT" {
		t.Fatalf("extension disable must keep the threshold: %+v", rr)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("extension disabled → custom rule must not run: %v", customIssueIDs(issues))
	}
	a.SetExtensionEnabled(extID, true)
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 1 {
		t.Fatalf("extension re-enabled → custom rule should report: %v", customIssueIDs(issues))
	}

	// Bulk passive policy buttons cover custom rules and sync the extension toggle.
	a = agentTestApp(t)
	st = a.InstallExtensionTemplate("check-cors-wildcard")
	extID = st.Items[0].ID
	ruleID = "custom-" + itoa(extID)
	f = corsFlow()
	_ = a.store.InsertFlow(&f)
	pol = a.SetScanRulesEnabled("passive", false)
	if pol.Error != "" || pol.PassiveEnabled != 0 || len(pol.Passive) != scanCatalogPassiveCount()+1 {
		t.Fatalf("bulk disable passive wrong: %q %d/%d", pol.Error, pol.PassiveEnabled, len(pol.Passive))
	}
	if es = a.GetExtensionsState(); es.Items[0].Enabled {
		t.Fatalf("bulk disable passive should disable the custom extension")
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(issues) != 0 {
		t.Fatalf("all passive rules disabled → no issues expected, got %d", len(issues))
	}
	pol = a.SetScanRulesEnabled("passive", true)
	if pol.Error != "" || pol.PassiveEnabled != scanCatalogPassiveCount()+1 {
		t.Fatalf("bulk enable passive wrong: %q %d", pol.Error, pol.PassiveEnabled)
	}
	if es = a.GetExtensionsState(); !es.Items[0].Enabled {
		t.Fatalf("bulk enable passive should enable the custom extension")
	}
	// Bulk threshold HIGH suppresses the medium custom finding too.
	pol = a.SetScanRulesThreshold("passive", "HIGH")
	if pol.Error != "" {
		t.Fatal(pol.Error)
	}
	if rr, _ := pol.ruleLookup(ruleID); rr.Threshold != "HIGH" {
		t.Fatalf("bulk passive threshold should cover custom rows: %+v", rr)
	}
	if _, err := a.RunPassiveScan(); err != nil {
		t.Fatal(err)
	}
	issues, _, _ = a.store.ListIssues(IssueFilter{})
	if len(customIssueIDs(issues)) != 0 {
		t.Fatalf("bulk HIGH threshold should suppress the medium custom finding: %v", customIssueIDs(issues))
	}
	// After deleting the extension the custom row leaves the policy.
	es = a.DeleteExtension(extID)
	if es.Error != "" {
		t.Fatal(es.Error)
	}
	pol = a.GetScanRulePolicy()
	if pol.PassiveTotal != scanCatalogPassiveCount() {
		t.Fatalf("deleting the extension should remove its policy row: total=%d", pol.PassiveTotal)
	}
	if _, ok := pol.ruleLookup(ruleID); ok {
		t.Fatalf("deleted custom rule still in policy")
	}
	// R78 C1: a JavaScript check is executable now, so it joins the passive policy like a JSON one
	// (this assertion used to pin the opposite — a "// outline" script that never ran).
	if st = a.SaveExtension(ExtensionItem{Name: "JS check", Kind: "check", Language: "javascript", Body: "if (response.status === 200) { report(\"js\", \"low\", \"\"); }"}); st.Error != "" {
		t.Fatal(st.Error)
	}
	if pol = a.GetScanRulePolicy(); pol.PassiveTotal != scanCatalogPassiveCount()+1 {
		t.Fatalf("a JavaScript check should join the passive policy: total=%d", pol.PassiveTotal)
	}
	var jsRow ScanRule
	var jsFound bool
	for _, r := range pol.Passive {
		if r.Title == "JS check" {
			jsRow, jsFound = r, true
		}
	}
	if !jsFound {
		t.Fatalf("JavaScript check missing from the passive rule table")
	}
	if !jsRow.Enabled {
		t.Errorf("enabled JavaScript check listed as disabled")
	}
	// A JavaScript check that does not compile is refused at save time, so it can never reach the
	// policy as a row that silently does nothing.
	if st = a.SaveExtension(ExtensionItem{Name: "JS broken", Kind: "check", Language: "javascript", Body: "if ("}); st.Error == "" {
		t.Fatalf("a JavaScript check with a syntax error must be refused at save")
	}
}
