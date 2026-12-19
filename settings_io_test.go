package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestSettingsExportImportRoundTrip covers R53 Settings → Project → Save / load settings:
// ExportSettings writes a versioned JSON wrapper; ImportSettings applies it again (validated +
// normalised); ResetSettings restores the built-in defaults.
func TestSettingsExportImportRoundTrip(t *testing.T) {
	app := agentTestApp(t)
	defer app.store.Close()

	cur, err := app.currentSettings()
	if err != nil {
		t.Fatalf("currentSettings: %v", err)
	}
	cur.ScopeInclude = []string{"https://*.io.test/*"}
	cur.ScopeExclude = []string{"https://*.io.test/logout*"}
	cur.ConnectTimeoutSec = 42
	cur.ResponseTimeoutSec = 77
	cur.EditorFontSize = 14
	cur.EditorWrapText = "nowrap"
	cur.RepeaterFollowRedirects = true
	cur.RepeaterRedirectMode = "always"
	cur.UpstreamProxyRules = []UpstreamProxyRule{{Enabled: true, DestinationHost: "*.x.test", ProxyHost: "127.0.0.1", ProxyPort: 3128, Username: "u", Password: "secret", Description: "test proxy"}}
	cur.DNSOverrides = []DNSOverride{{Hostname: "pinned.test", IP: "127.0.0.1"}}
	cur.TLSMinVersion = "1.3"
	cur.HTTPDefaultProtocol = "http2"
	if _, err := app.SaveSettings(cur); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}

	path := filepath.Join(t.TempDir(), "dkproxy-settings.json")
	if _, err := app.ExportSettings(path); err != nil {
		t.Fatalf("ExportSettings: %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read export: %v", err)
	}
	var wrapper settingsFile
	if err := json.Unmarshal(raw, &wrapper); err != nil {
		t.Fatalf("export is not valid JSON: %v", err)
	}
	if wrapper.App != "dkproxy" || wrapper.Version != settingsFileVersion || wrapper.SavedAt == "" {
		t.Fatalf("wrapper header wrong: %+v", wrapper)
	}
	if len(wrapper.Settings.ScopeInclude) != 1 || wrapper.Settings.ScopeInclude[0] != "https://*.io.test/*" || wrapper.Settings.EditorFontSize != 14 || wrapper.Settings.EditorWrapText != "nowrap" {
		t.Fatalf("exported settings wrong: %+v", wrapper.Settings)
	}
	if len(wrapper.Settings.UpstreamProxyRules) != 1 || wrapper.Settings.UpstreamProxyRules[0].ProxyPort != 3128 {
		t.Fatalf("exported proxy rules wrong: %+v", wrapper.Settings.UpstreamProxyRules)
	}

	// restore defaults → everything back to the built-in values
	reset, err := app.ResetSettings()
	if err != nil {
		t.Fatalf("ResetSettings: %v", err)
	}
	def := defaultSettings()
	if reset.ProxyPort != def.ProxyPort || len(reset.ScopeInclude) != 0 || reset.EditorFontSize != 11.5 || reset.EditorWrapText != "wrap" || reset.ConnectTimeoutSec != 120 || reset.TLSMinVersion != "1.2" || reset.HTTPDefaultProtocol != "auto" || len(reset.UpstreamProxyRules) != 0 || len(reset.DNSOverrides) != 0 || reset.RepeaterFollowRedirects || reset.RepeaterRedirectMode != "never" {
		t.Fatalf("reset did not restore defaults: %+v", reset)
	}
	now, _ := app.currentSettings()
	if now.EditorFontSize != 11.5 || len(now.ScopeInclude) != 0 || now.ConnectTimeoutSec != 120 {
		t.Fatalf("engine settings not reset: %+v", now)
	}

	// import the saved file → previous settings are back (and persisted)
	loaded, err := app.ImportSettings(path)
	if err != nil {
		t.Fatalf("ImportSettings: %v", err)
	}
	if len(loaded.ScopeInclude) != 1 || loaded.ScopeInclude[0] != "https://*.io.test/*" || loaded.ConnectTimeoutSec != 42 || loaded.ResponseTimeoutSec != 77 || loaded.EditorFontSize != 14 || loaded.EditorWrapText != "nowrap" || !loaded.RepeaterFollowRedirects || loaded.RepeaterRedirectMode != "always" {
		t.Fatalf("imported settings wrong: %+v", loaded)
	}
	if loaded.TLSMinVersion != "1.3" || loaded.HTTPDefaultProtocol != "http2" {
		t.Fatalf("imported network settings wrong: %+v", loaded)
	}
	if len(loaded.UpstreamProxyRules) != 1 || loaded.UpstreamProxyRules[0].Username != "u" || loaded.UpstreamProxyRules[0].Password != "secret" {
		t.Fatalf("imported proxy rule wrong: %+v", loaded.UpstreamProxyRules)
	}
	if len(loaded.DNSOverrides) != 1 || loaded.DNSOverrides[0].IP != "127.0.0.1" {
		t.Fatalf("imported DNS override wrong: %+v", loaded.DNSOverrides)
	}
	live, _ := app.currentSettings()
	if live.EditorFontSize != 14 || len(live.ScopeInclude) != 1 || live.ConnectTimeoutSec != 42 {
		t.Fatalf("engine settings not updated by import: %+v", live)
	}
	// persisted to the project store (new app instance over the same store sees it)
	app2 := &App{store: app.store, engine: app.engine, ca: app.ca}
	again, _ := app2.currentSettings()
	if again.EditorFontSize != 14 || len(again.ScopeInclude) != 1 {
		t.Fatalf("imported settings not persisted in store: %+v", again)
	}
}

// TestImportSettingsValidation covers malformed / foreign / empty files and normalisation of
// out-of-range values on import.
func TestImportSettingsValidation(t *testing.T) {
	app := agentTestApp(t)
	defer app.store.Close()
	before, _ := app.currentSettings()
	dir := t.TempDir()

	write := func(name, content string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
		return p
	}
	for _, tc := range []struct{ name, content, wantErr string }{
		{"bad.json", "{not json", "invalid settings JSON"},
		{"empty.json", "   ", "empty"},
		{"object.json", "{}", "no recognised dkproxy settings"},
		{"foreign.json", `{"app":"othertool","version":1,"settings":{"proxyPort":1234}}`, "not a dkproxy settings file"},
	} {
		_, err := app.ImportSettings(write(tc.name, tc.content))
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Fatalf("%s: error = %v, want contains %q", tc.name, err, tc.wantErr)
		}
	}
	if _, err := app.ImportSettings(filepath.Join(dir, "missing.json")); err == nil {
		t.Fatalf("missing file should error")
	}
	afterBad, _ := app.currentSettings()
	if afterBad.EditorFontSize != before.EditorFontSize || len(afterBad.ScopeInclude) != len(before.ScopeInclude) {
		t.Fatalf("failed imports changed settings: %+v", afterBad)
	}

	// bare Settings object (no wrapper) with out-of-range / invalid values → normalised on import
	bare := write("bare.json", `{"proxyHost":"127.0.0.1","proxyPort":8080,"editorFontSize":99,"editorWrapText":"weird","tlsMinVersion":"1.0","httpDefaultProtocol":"quic","intruderConcurrency":999,"scopeInclude":["https://x.test/*"],"upstreamProxyRules":[{"enabled":true,"destinationHost":"*","proxyHost":"127.0.0.1","proxyPort":3129},{"enabled":true,"destinationHost":"bad","proxyHost":"","proxyPort":1}],"dnsOverrides":[{"hostname":"a.test","ip":"127.0.0.1"},{"hostname":"b.test","ip":"nope"}],"connectTimeoutSec":5}`)
	got, err := app.ImportSettings(bare)
	if err != nil {
		t.Fatalf("bare import: %v", err)
	}
	if got.EditorFontSize != 11.5 || got.EditorWrapText != "wrap" || got.TLSMinVersion != "1.2" || got.HTTPDefaultProtocol != "auto" || got.IntruderConcurrency != 64 {
		t.Fatalf("import did not normalise values: %+v", got)
	}
	if len(got.UpstreamProxyRules) != 1 || len(got.DNSOverrides) != 1 || got.ConnectTimeoutSec != 5 || len(got.ScopeInclude) != 1 {
		t.Fatalf("import cleaning wrong: %+v", got)
	}
}
