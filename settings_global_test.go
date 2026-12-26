package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// R79 P51 — global settings with per-project overrides (Burp: "Override options for this project
// only"). Everything in Settings is shared by every project except the target scope; a project can
// override a section and keep its own values for it.

// TestSettingsSectionPartition keeps the section table honest: every Settings field must be owned
// by exactly one place (the always-per-project scope list, one override section, or the documented
// global-only list). A new Settings field that is in none of them would leak between the global and
// project storage the moment a section is overridden.
func TestSettingsSectionPartition(t *testing.T) {
	owner := map[string]string{}
	for _, f := range settingsScopeFields {
		if prev, dup := owner[f]; dup {
			t.Fatalf("field %s listed twice: %s and scope", f, prev)
		}
		owner[f] = "scope"
	}
	for _, f := range settingsGlobalOnlyFields {
		if prev, dup := owner[f]; dup {
			t.Fatalf("field %s listed twice: %s and global-only", f, prev)
		}
		owner[f] = "global-only"
	}
	for _, d := range settingsSectionDefs {
		if len(d.Fields) == 0 {
			t.Fatalf("section %s owns no fields", d.ID)
		}
		for _, f := range d.Fields {
			if prev, dup := owner[f]; dup {
				t.Fatalf("field %s listed twice: %s and section %s", f, prev, d.ID)
			}
			owner[f] = "section " + d.ID
		}
	}
	var missing []string
	for _, f := range settingsAllFieldNames() {
		if _, ok := owner[f]; !ok {
			missing = append(missing, f)
		}
	}
	if len(missing) > 0 {
		t.Fatalf("Settings fields with no owner (add each to settingsScopeFields, a settingsSectionDefs entry, or settingsGlobalOnlyFields): %v", missing)
	}
	var unknown []string
	for f := range owner {
		if _, ok := settingsFieldIndex[f]; !ok {
			unknown = append(unknown, f)
		}
	}
	if len(unknown) > 0 {
		t.Fatalf("section table names fields that are not in Settings: %v", unknown)
	}
	// the scope must never be overridable through the section table
	for _, d := range settingsSectionDefs {
		for _, f := range d.Fields {
			if owner[f] == "scope" {
				t.Fatalf("scope field %s is inside section %s", f, d.ID)
			}
		}
	}
}

// newSettingsApp builds an App on a temp project, the way openProject does (store + engine + ca).
func newSettingsApp(t *testing.T) (*App, *Store) {
	t.Helper()
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}
	migrateLegacyProjectSettings(store)
	if _, ok := loadGlobalSettings(); !ok {
		if err := saveGlobalSettings(defaultSettings()); err != nil {
			t.Fatalf("seed global settings: %v", err)
		}
	}
	return app, store
}

func TestGlobalSettingsAreSharedByEveryProject(t *testing.T) {
	app, store := newSettingsApp(t)
	s := app.GetSettings()
	s.ConnectTimeoutSec = 42
	s.ResponseTimeoutSec = 77
	s.RepeaterUpdateContentLength = boolPtr(false)
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	// the shared file carries them; this project's row must not
	shared, ok := loadGlobalSettings()
	if !ok || shared.ConnectTimeoutSec != 42 || shared.ResponseTimeoutSec != 77 {
		t.Fatalf("global settings file did not take the edit: %+v", shared)
	}
	raw, _, _ := store.GetSetting(settingsStoreKeySettings)
	if strings.Contains(raw, "connectTimeoutSec") || strings.Contains(raw, "upstreamProxyRules") {
		t.Fatalf("global-only fields leaked into the project row: %s", raw)
	}
	if got := app.GetSettings(); got.ConnectTimeoutSec != 42 || got.ResponseTimeoutSec != 77 {
		t.Fatalf("effective settings lost the edit: %+v", got)
	}

	// a brand new project starts from the same shared values
	eng2, store2, ca2 := testEngine(t, defaultSettings())
	_ = eng2
	app2 := &App{store: store2, engine: eng2, ca: ca2}
	migrateLegacyProjectSettings(store2)
	merged := normalizeSettings(mergeSettings(mustLoadGlobal(t), projectSettingsRow(store2), settingsSectionOverrides(store2)))
	if merged.ConnectTimeoutSec != 42 || merged.ResponseTimeoutSec != 77 {
		t.Fatalf("a new project did not inherit the global settings: %+v", merged)
	}
	if merged.RepeaterUpdateContentLength == nil || *merged.RepeaterUpdateContentLength {
		t.Fatalf("the new project did not inherit the global Repeater default: %v", merged.RepeaterUpdateContentLength)
	}
	_ = app2
}

func mustLoadGlobal(t *testing.T) Settings {
	t.Helper()
	s, ok := loadGlobalSettings()
	if !ok {
		t.Fatal("global settings file missing")
	}
	return s
}

func TestProjectOverrideKeepsEditsLocal(t *testing.T) {
	app, store := newSettingsApp(t)

	// tick "Override options for this project only" for the upstream proxy servers section
	sections := app.GetSettingsSections()
	found := false
	for _, sec := range sections {
		if sec.ID == "conn-upstream" {
			found = true
			if sec.Overridden {
				t.Fatal("conn-upstream must start un-overridden")
			}
		}
	}
	if !found {
		t.Fatal("conn-upstream section missing from GetSettingsSections")
	}
	if _, err := app.SetSettingsSectionOverride("conn-upstream", true); err != nil {
		t.Fatalf("override on: %v", err)
	}
	// ticking alone must not change behaviour
	if got := app.GetSettings(); len(got.UpstreamProxyRules) != 0 {
		t.Fatalf("ticking the override changed the effective rules: %+v", got.UpstreamProxyRules)
	}
	// now edit the section: it must stay in this project
	s := app.GetSettings()
	s.UpstreamProxyRules = []UpstreamProxyRule{{ID: 1, Enabled: true, DestinationHost: "*", ProxyHost: "10.10.1.8", ProxyPort: 6005}}
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	if shared := mustLoadGlobal(t); len(shared.UpstreamProxyRules) != 0 {
		t.Fatalf("an overridden section's edit reached the global settings: %+v", shared.UpstreamProxyRules)
	}
	if got := app.GetSettings(); len(got.UpstreamProxyRules) != 1 || got.UpstreamProxyRules[0].ProxyPort != 6005 {
		t.Fatalf("the project lost its own upstream rule: %+v", got.UpstreamProxyRules)
	}
	row := projectSettingsRow(store)
	if len(row.UpstreamProxyRules) != 1 || row.UpstreamProxyRules[0].ProxyPort != 6005 {
		t.Fatalf("project row did not store the overridden section: %+v", row.UpstreamProxyRules)
	}

	// a global edit to another section still goes global
	s = app.GetSettings()
	s.ConnectTimeoutSec = 33
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	if shared := mustLoadGlobal(t); shared.ConnectTimeoutSec != 33 {
		t.Fatalf("a non-overridden section did not reach the global settings: %d", shared.ConnectTimeoutSec)
	}
	if row := projectSettingsRow(store); row.ConnectTimeoutSec != 0 {
		t.Fatalf("a non-overridden section leaked into the project row: %d", row.ConnectTimeoutSec)
	}

	// another project sees the global value (no upstream rule), not this project's override
	eng2, store2, _ := testEngine(t, defaultSettings())
	_ = eng2
	other := normalizeSettings(mergeSettings(mustLoadGlobal(t), projectSettingsRow(store2), settingsSectionOverrides(store2)))
	if len(other.UpstreamProxyRules) != 0 {
		t.Fatalf("another project inherited an overridden section: %+v", other.UpstreamProxyRules)
	}
	if other.ConnectTimeoutSec != 33 {
		t.Fatalf("another project missed the global value: %d", other.ConnectTimeoutSec)
	}

	// unticking drops the project's copy and the global value applies again
	if _, err := app.SetSettingsSectionOverride("conn-upstream", false); err != nil {
		t.Fatalf("override off: %v", err)
	}
	if got := app.GetSettings(); len(got.UpstreamProxyRules) != 0 {
		t.Fatalf("unticking did not revert to the global value: %+v", got.UpstreamProxyRules)
	}
	if raw, _, _ := store.GetSetting(settingsStoreKeySettings); strings.Contains(raw, "upstreamProxyRules") {
		t.Fatalf("unticking left the project's copy behind: %s", raw)
	}
	if _, err := app.SetSettingsSectionOverride("nope", true); err == nil {
		t.Fatal("an unknown section id must be refused")
	}
}

func TestScopeIsAlwaysPerProject(t *testing.T) {
	app, store := newSettingsApp(t)
	s := app.GetSettings()
	s.ScopeInclude = []string{"https://only-here.test/*"}
	s.ConnectTimeoutSec = 55
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	raw, _ := os.ReadFile(globalSettingsPath())
	if strings.Contains(string(raw), "only-here.test") {
		t.Fatalf("the scope reached the global settings file: %s", raw)
	}
	if !strings.Contains(string(raw), `"connectTimeoutSec": 55`) {
		t.Fatalf("the global edit did not reach the shared file: %s", raw)
	}
	row, _, _ := store.GetSetting(settingsStoreKeySettings)
	if !strings.Contains(row, "only-here.test") {
		t.Fatalf("the scope was not stored with the project: %s", row)
	}
	other := normalizeSettings(mergeSettings(mustLoadGlobal(t), Settings{}, nil))
	if len(other.ScopeInclude) != 0 {
		t.Fatalf("another project inherited the scope: %v", other.ScopeInclude)
	}
}

func TestLegacyProjectSettingsMigration(t *testing.T) {
	// A project created before P51: one full Settings JSON in its own database, no shared file yet.
	_ = os.Remove(globalSettingsPath())
	eng, store, ca := testEngine(t, defaultSettings())
	legacy := normalizeSettings(defaultSettings())
	legacy.ScopeInclude = []string{"https://legacy.test/*"}
	legacy.ConnectTimeoutSec = 12
	legacy.UpstreamProxyRules = []UpstreamProxyRule{{ID: 1, Enabled: true, DestinationHost: "*", ProxyHost: "10.0.0.5", ProxyPort: 3128}}
	if err := store.SetSetting(settingsStoreKeySettings, mustJSON(legacy)); err != nil {
		t.Fatal(err)
	}
	app := &App{store: store, engine: eng, ca: ca}

	if !migrateLegacyProjectSettings(store) {
		t.Fatal("legacy project was not migrated")
	}
	if migrateLegacyProjectSettings(store) {
		t.Fatal("migration must be idempotent")
	}
	shared := mustLoadGlobal(t)
	if shared.ConnectTimeoutSec != 12 || len(shared.UpstreamProxyRules) != 1 || shared.UpstreamProxyRules[0].ProxyHost != "10.0.0.5" {
		t.Fatalf("legacy values did not seed the global settings: %+v", shared)
	}
	if len(shared.ScopeInclude) != 0 {
		t.Fatalf("the legacy scope must not become global: %v", shared.ScopeInclude)
	}
	effective := normalizeSettings(mergeSettings(shared, projectSettingsRow(store), settingsSectionOverrides(store)))
	if len(effective.ScopeInclude) != 1 || effective.ScopeInclude[0] != "https://legacy.test/*" {
		t.Fatalf("the migrated project lost its scope: %v", effective.ScopeInclude)
	}
	if effective.ConnectTimeoutSec != 12 {
		t.Fatalf("the migrated project lost the shared value: %d", effective.ConnectTimeoutSec)
	}
	// the project row must now hold the scope only
	raw, _, _ := store.GetSetting(settingsStoreKeySettings)
	var row map[string]any
	if err := json.Unmarshal([]byte(raw), &row); err != nil {
		t.Fatalf("project row is not JSON: %v", err)
	}
	if _, has := row["connectTimeoutSec"]; has {
		t.Fatalf("migrated project row still carries a global field: %s", raw)
	}
	if _, has := row["scopeInclude"]; !has {
		t.Fatalf("migrated project row lost its scope: %s", raw)
	}
	if ids := settingsSectionOverrides(store); len(ids) != 0 {
		t.Fatalf("migrated project should override nothing, got %v", ids)
	}
	_ = app
}

// TestSocksProxySectionRoutesEveryPath — Settings → Network → Connections → SOCKS proxy: one proxy
// for the transport path and the raw dial paths, with "use for DNS lookups" deciding whether the
// hostname or a locally resolved IP goes to the proxy.
func TestSocksProxySectionRoutesEveryPath(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/x" {
			w.Write([]byte("socks section ok"))
			return
		}
		w.WriteHeader(404)
	}))
	defer origin.Close()
	_, portStr, _ := net.SplitHostPort(strings.TrimPrefix(origin.URL, "http://"))
	socks := startFakeSocks(t, false, "", "", map[string]string{"origin.test": "127.0.0.1:" + portStr})

	s := defaultSettings()
	s.SocksProxyEnabled = true
	s.SocksProxyHost = "127.0.0.1"
	s.SocksProxyPort = socks.port()
	s.SocksProxyUseForDNS = boolPtr(true)
	eng, _, _ := testEngine(t, normalizeSettings(s))

	// transport path: proxyForURL points at the SOCKS proxy (socks5h → proxy resolves the hostname)
	req, _ := http.NewRequest("GET", "http://origin.test/x", nil)
	u, err := eng.proxyForURL(req)
	if err != nil || u == nil {
		t.Fatalf("proxyForURL: u=%v err=%v", u, err)
	}
	if u.Scheme != "socks5h" || u.Host != "127.0.0.1:"+strconv.Itoa(socks.port()) {
		t.Fatalf("proxyForURL = %s://%s, want socks5h://127.0.0.1:%d", u.Scheme, u.Host, socks.port())
	}
	// an upstream proxy rule must not take over while the SOCKS section is on
	sWithRule := normalizeSettings(s)
	sWithRule.UpstreamProxyRules = []UpstreamProxyRule{{ID: 1, Enabled: true, DestinationHost: "*", ProxyHost: "127.0.0.1", ProxyPort: 1}}
	eng.UpdateSettings(sWithRule)
	if uRule, _ := eng.proxyForURL(req); uRule == nil || uRule.Scheme != "socks5h" {
		t.Fatalf("an upstream rule took over while the SOCKS section was on: %v", uRule)
	}
	eng.UpdateSettings(normalizeSettings(s))

	status, _, body, _, err := eng.doUpstream("http", "origin.test", 80, "GET", "/x", []Header{{Name: "Host", Value: "origin.test"}}, nil, false, true)
	if err != nil || status != 200 || !strings.Contains(string(body), "socks section ok") {
		t.Fatalf("transport through the SOCKS section failed: status=%d body=%q err=%v", status, string(body), err)
	}
	if seen := socks.seen(); len(seen) == 0 || seen[0] != "origin.test:80" {
		t.Fatalf("SOCKS proxy did not receive the hostname: %v", seen)
	}

	// raw dial path (Repeater verbatim / WS / TLS passthrough)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, err := eng.dialOrigin(ctx, "origin.test", 80, 5*time.Second, 30*time.Second)
	if err != nil {
		t.Fatalf("dialOrigin through the SOCKS section failed: %v", err)
	}
	conn.Close()
	if seen := socks.seen(); len(seen) < 2 || seen[1] != "origin.test:80" {
		t.Fatalf("dialOrigin did not use the SOCKS proxy: %v", seen)
	}

	// "use for DNS lookups" unticked → socks5:// and a locally resolved IP (DNS override here)
	s2 := normalizeSettings(s)
	s2.SocksProxyUseForDNS = boolPtr(false)
	s2.DNSOverrides = []DNSOverride{{Hostname: "origin.test", IP: "127.0.0.1"}}
	eng.UpdateSettings(s2)
	u2, err := eng.proxyForURL(req)
	if err != nil || u2 == nil || u2.Scheme != "socks5" {
		t.Fatalf("proxyForURL without remote DNS = %v (%v), want socks5://", u2, err)
	}
	originPort, _ := strconv.Atoi(portStr)
	conn2, err := eng.dialOrigin(ctx, "origin.test", originPort, 5*time.Second, 30*time.Second)
	if err != nil {
		t.Fatalf("dialOrigin with a local lookup failed: %v", err)
	}
	conn2.Close()
	if seen := socks.seen(); len(seen) < 3 || seen[2] != "127.0.0.1:"+portStr {
		t.Fatalf("dialOrigin should have sent the resolved IP (got %v, want 127.0.0.1:%s)", seen, portStr)
	}

	// switching the section off falls back to the upstream rules / direct dial
	s3 := normalizeSettings(s2)
	s3.SocksProxyEnabled = false
	eng.UpdateSettings(s3)
	u3, err := eng.proxyForURL(req)
	if err != nil || u3 != nil {
		t.Fatalf("with the SOCKS section off and no matching rule, proxyForURL = %v (%v)", u3, err)
	}
}

// TestNormalizeSocksProxySection — the section switches itself off without a usable host:port and
// "use for DNS" defaults to on (Burp's ticked default).
func TestNormalizeSocksProxySection(t *testing.T) {
	s := normalizeSettings(Settings{SocksProxyEnabled: true, SocksProxyHost: "  ", SocksProxyPort: 1080})
	if s.SocksProxyEnabled {
		t.Fatal("a SOCKS section with no host must switch itself off")
	}
	if s.SocksProxyUseForDNS == nil || !*s.SocksProxyUseForDNS {
		t.Fatalf("use-for-DNS should default on, got %v", s.SocksProxyUseForDNS)
	}
	off := normalizeSettings(Settings{SocksProxyEnabled: true, SocksProxyHost: "10.10.1.8", SocksProxyPort: 70000})
	if off.SocksProxyEnabled || off.SocksProxyPort != 0 {
		t.Fatalf("an out-of-range port must be dropped and the section switched off: %+v", off)
	}
	if !socksProxyUsesDNS(normalizeSettings(Settings{SocksProxyHost: "x", SocksProxyPort: 1})) {
		t.Fatal("socksProxyUsesDNS must default to true for a nil pointer")
	}
}
