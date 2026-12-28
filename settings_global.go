package main

// R79 P51 — global settings with per-project overrides (Burp's "Override options for this project
// only").
//
// Burp's model, which this implements: everything in Settings is a USER setting shared by every
// project — new, temporary or existing — except the target scope, which is always per project. A
// project can opt out of the shared value one section at a time: with the section's "Override
// options for this project only" box ticked, that section's values live in the project's own
// database and edits to it stay there instead of changing the global value for every other project.
//
// Storage:
//
//	global   <config dir>/dkproxy/settings.json      one Settings JSON for the whole install
//	project  <project>/dkproxy.db  settings          the scope fields + the overridden sections' fields
//	                               settingsSections  JSON array of the overridden section ids
//
// The effective settings the engine runs with are the global settings with each overridden
// section replaced by the project's copy. App.GetSettings() returns exactly that, and
// App.SaveSettings() splits an edited payload back the same way: overridden sections → the project
// row, everything else → the global file.
//
// Older projects stored the whole Settings JSON in their own database. On open, a project without a
// settingsSections row is migrated: its scope fields stay with the project, the other fields seed
// the global file the first time it is created, and the project inherits the global values after
// that (their per-project copy is dropped, which is the whole point of the change).

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
)

// settingsStoreKeySettings / settingsStoreKeySections are the two keys the project database uses
// for its side of the split.
const (
	settingsStoreKeySettings = "settings"
	settingsStoreKeySections = "settingsSections"
)

// SettingsSectionInfo is one override unit as the UI sees it: an id, a label, the settings page(s)
// that render its values, and whether this project currently overrides it.
type SettingsSectionInfo struct {
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Pages      []string `json:"pages"`
	Overridden bool     `json:"overridden"`
}

// settingsSectionDef is one override unit on the Go side: which Settings struct fields it owns.
type settingsSectionDef struct {
	ID     string
	Label  string
	Pages  []string
	Fields []string
}

// settingsScopeFields are always per project — the scope is the one thing a project owns even
// without ticking an override box (Burp: "Target → Scope" is a project setting).
var settingsScopeFields = []string{
	"ScopeInclude", "ScopeExclude", "ScopeAdvanced", "ScopeIncludeRules", "ScopeExcludeRules", "ScopeOOSPolicy",
}

// settingsGlobalOnlyFields are Settings fields that belong to no section: they are per-install
// values with no settings page to place an override box on (Match and Replace rules live in the
// proxy sub-tab, Param Miner's attack config in its own dialog). They are always global.
var settingsGlobalOnlyFields = []string{
	"MatchReplace", "MatchReplaceInScopeOnly", "MatchReplaceWSInScopeOnly", "ParamMiner",
}

// settingsSectionDefs is the section table. Field names are Settings struct field names and are
// applied through reflection, so a renamed or added field fails settings_global_test.go's partition
// test (every Settings field must be in exactly one of: the scope list, a section, or the
// global-only list) instead of silently leaking between global and project storage.
var settingsSectionDefs = []settingsSectionDef{
	{ID: "proxy", Label: "Proxy listener, interception and response modification", Pages: []string{"proxy", "proxy-mobile"},
		Fields: []string{
			"ProxyHost", "ProxyPort", "ProxyRedirectHost", "ProxyRedirectPort", "ProxyForceTLS", "ProxyInvisible",
			"ProxyListenerCertMode", "ProxyListenerCertHostname", "ProxyListenerCertFile", "ProxyListenerKeyFile",
			"ProxyListenerTLSCustom", "ProxyListenerProtocols", "ProxyListenerHTTP2",
			"InterceptRequests", "InterceptResponses", "InterceptInScopeOnly",
			"InterceptWSClientToServer", "InterceptWSServerToClient", "InterceptRequestRules", "InterceptResponseRules",
			"TlsPassThroughRules", "TlsPassThroughAutoOnFail",
			"RespModUnhideFields", "RespModHighlightFields", "RespModEnableFields", "RespModRemoveMaxLength",
			"RespModRemoveJSValidation", "RespModRemoveJS", "RespModRemoveObject", "RespModHTTPS2HTTP", "RespModUnsecureCookies",
		}},
	{ID: "repeater-tools", Label: "Repeater", Pages: []string{"repeater-tools"},
		Fields: []string{
			"RepeaterFollowRedirects", "RepeaterRedirectMode", "RepeaterUseCookieJar", "RepeaterUpdateContentLength",
			"RepeaterUnpackCompressed", "RepeaterProcessCookiesInRedirects", "RepeaterNormalizeLineEndings",
			"RepeaterHTTP1ConnectionReuse", "RepeaterHTTP2ConnectionReuse",
		}},
	{ID: "intruder-tools", Label: "Intruder", Pages: []string{"intruder-tools"},
		Fields: []string{"IntruderConcurrency", "IntruderFollowRedirects"}},
	{ID: "conn-timeouts", Label: "Timeouts", Pages: []string{"network-connections"},
		Fields: []string{"ConnectTimeoutSec", "ResponseTimeoutSec"}},
	{ID: "conn-upstream", Label: "Upstream proxy servers", Pages: []string{"network-connections"},
		Fields: []string{"UpstreamProxyRules"}},
	{ID: "conn-socks", Label: "SOCKS proxy", Pages: []string{"network-connections"},
		Fields: []string{"SocksProxyEnabled", "SocksProxyHost", "SocksProxyPort", "SocksProxyUseForDNS", "SocksProxyUsername", "SocksProxyPassword"}},
	{ID: "network-dns", Label: "DNS", Pages: []string{"network-dns"},
		Fields: []string{"DNSOverrides", "DNSCustomServers", "DNSServers"}},
	{ID: "network-tls", Label: "TLS", Pages: []string{"network-tls"},
		Fields: []string{"VerifyUpstream", "TLSMinVersion", "TLSFingerprint", "ClientTlsCerts"}},
	{ID: "network-http", Label: "HTTP", Pages: []string{"network-http"},
		Fields: []string{"HTTPDefaultProtocol"}},
	{ID: "tools-comparer", Label: "Comparer", Pages: []string{"tools-comparer"},
		Fields: []string{"ComparerSyncScrollDefault"}},
	{ID: "tools-sequencer", Label: "Sequencer", Pages: []string{"tools-sequencer"},
		Fields: []string{"SequencerCaptureThreads", "SequencerCaptureThrottleMs"}},
	{ID: "display", Label: "Display", Pages: []string{"display"},
		Fields: []string{"UIFontSize", "TableZebra"}},
	{ID: "message-editor", Label: "Message editor", Pages: []string{"message-editor"},
		Fields: []string{"EditorFontSize", "EditorFontFamily", "EditorFontSmoothing", "EditorWrapText", "EditorHighlight", "EditorSearchCase"}},
	{ID: "performance", Label: "Performance and streaming", Pages: []string{"performance"},
		Fields: []string{"ShowMemoryMeter", "StreamingRules", "StreamingTimeoutMs"}},
	{ID: "project-logging", Label: "Logging", Pages: []string{"project-logging"},
		Fields: []string{"LoggingEnabled", "LoggerMaxFlows", "LoggerHiddenColumns", "LoggerPresets", "HistoryHiddenColumns"}},
	{ID: "project-backup", Label: "Automatic backup", Pages: []string{"project-backup"},
		Fields: []string{"AutoBackupMinutes", "AutoBackupInScopeOnly", "AutoBackupShowProgress", "AutoBackupDeleteOnExit"}},
}

// settingsSectionByID returns the section definition for an override id.
func settingsSectionByID(id string) (settingsSectionDef, bool) {
	for _, d := range settingsSectionDefs {
		if d.ID == id {
			return d, true
		}
	}
	return settingsSectionDef{}, false
}

// settingsFieldIndex maps a Settings struct field name to its index, so sections are applied by
// name (not hand-written per-field copies that drift when a field is added).
var settingsFieldIndex = func() map[string]int {
	m := map[string]int{}
	t := reflect.TypeOf(Settings{})
	for i := 0; i < t.NumField(); i++ {
		m[t.Field(i).Name] = i
	}
	return m
}()

// settingsAllFieldNames lists every Settings struct field name.
func settingsAllFieldNames() []string {
	t := reflect.TypeOf(Settings{})
	out := make([]string, 0, t.NumField())
	for i := 0; i < t.NumField(); i++ {
		out = append(out, t.Field(i).Name)
	}
	return out
}

// copySettingsFields copies the named fields from src into dst (unknown names are ignored).
func copySettingsFields(dst *Settings, src Settings, fields []string) {
	if dst == nil {
		return
	}
	dv, sv := reflect.ValueOf(dst).Elem(), reflect.ValueOf(src)
	for _, f := range fields {
		i, ok := settingsFieldIndex[f]
		if !ok {
			continue
		}
		dv.Field(i).Set(sv.Field(i))
	}
}

// settingsFieldsOfSections returns the set of field names owned by any of the given sections.
func settingsFieldsOfSections(ids []string) map[string]bool {
	out := map[string]bool{}
	for _, id := range ids {
		def, ok := settingsSectionByID(id)
		if !ok {
			continue
		}
		for _, f := range def.Fields {
			out[f] = true
		}
	}
	return out
}

// normalizeSectionIDs drops unknown / duplicate ids and keeps the canonical section order.
func normalizeSectionIDs(ids []string) []string {
	want := map[string]bool{}
	for _, id := range ids {
		if _, ok := settingsSectionByID(strings.TrimSpace(id)); ok {
			want[strings.TrimSpace(id)] = true
		}
	}
	out := []string{}
	for _, d := range settingsSectionDefs {
		if want[d.ID] {
			out = append(out, d.ID)
		}
	}
	return out
}

// mergeSettings returns the effective settings: the global values with the project's own scope
// fields (the scope is always per project) and each overridden section taken from the project's
// copy.
func mergeSettings(global, project Settings, overridden []string) Settings {
	out := global
	copySettingsFields(&out, project, settingsScopeFields)
	for _, id := range normalizeSectionIDs(overridden) {
		def, _ := settingsSectionByID(id)
		copySettingsFields(&out, project, def.Fields)
	}
	return out
}

// splitSettingsWrite applies an edited effective Settings back onto its two homes: the scope fields
// and every overridden section go to the project row, everything else to the global settings. The
// third return value is the effective settings after the split (what the engine should run with).
func splitSettingsWrite(prevGlobal Settings, overridden []string, edited Settings) (global, projectRow, effective Settings) {
	ids := normalizeSectionIDs(overridden)
	inSections := settingsFieldsOfSections(ids)
	isScope := map[string]bool{}
	for _, f := range settingsScopeFields {
		isScope[f] = true
	}
	global = prevGlobal
	copySettingsFields(&projectRow, edited, settingsScopeFields)
	for _, id := range ids {
		def, _ := settingsSectionByID(id)
		copySettingsFields(&projectRow, edited, def.Fields)
	}
	for _, f := range settingsAllFieldNames() {
		if isScope[f] || inSections[f] {
			continue
		}
		copySettingsFields(&global, edited, []string{f})
	}
	effective = mergeSettings(global, projectRow, ids)
	return global, projectRow, effective
}

// ---- the global settings file ----

// globalSettingsFile is the user-level settings file. Tests point it at a temp dir.
var globalSettingsFile string

// globalSettingsPath is <config dir>/dkproxy/settings.json (next to projects.json).
func globalSettingsPath() string {
	if globalSettingsFile != "" {
		return globalSettingsFile
	}
	return filepath.Join(filepath.Dir(registryPath()), "settings.json")
}

// loadGlobalSettings reads the shared settings. ok is false when the file does not exist yet or
// cannot be parsed (the caller then starts from defaultSettings()).
func loadGlobalSettings() (Settings, bool) {
	b, err := os.ReadFile(globalSettingsPath())
	if err != nil {
		return defaultSettings(), false
	}
	var s Settings
	if json.Unmarshal(b, &s) != nil {
		return defaultSettings(), false
	}
	return normalizeSettings(s), true
}

// saveGlobalSettings writes the shared settings file (0600, config dir created on demand).
func saveGlobalSettings(s Settings) error {
	p := globalSettingsPath()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p, append(b, '\n'), 0o600)
}

// ---- the project's side ----

// settingsSectionOverrides reads the ids of the sections this project overrides.
func settingsSectionOverrides(store *Store) []string {
	if store == nil {
		return nil
	}
	raw, ok, err := store.GetSetting(settingsStoreKeySections)
	if err != nil || !ok {
		return nil
	}
	var ids []string
	if json.Unmarshal([]byte(raw), &ids) != nil {
		return nil
	}
	return normalizeSectionIDs(ids)
}

// projectSettingsRow reads the project's own settings row (scope fields + overridden sections).
func projectSettingsRow(store *Store) Settings {
	if store == nil {
		return Settings{}
	}
	raw, ok, err := store.GetSetting(settingsStoreKeySettings)
	if err != nil || !ok {
		return Settings{}
	}
	var s Settings
	if json.Unmarshal([]byte(raw), &s) != nil {
		return Settings{}
	}
	return s
}

// settingsFieldJSONTag maps a Settings struct field name to its JSON key.
var settingsFieldJSONTag = func() map[string]string {
	m := map[string]string{}
	t := reflect.TypeOf(Settings{})
	for i := 0; i < t.NumField(); i++ {
		tag := strings.Split(t.Field(i).Tag.Get("json"), ",")[0]
		if tag != "" && tag != "-" {
			m[t.Field(i).Name] = tag
		}
	}
	return m
}()

// writeProjectSettings stores the project's settings row and its override list. The row carries
// only the fields the project owns — the scope and the overridden sections — so it can never hold
// a stale copy of a global value (which would be read back if the section is overridden later,
// before the user edits it).
func writeProjectSettings(store *Store, projectRow Settings, overridden []string) error {
	ids := normalizeSectionIDs(overridden)
	if ids == nil {
		ids = []string{}
	}
	owned := settingsFieldsOfSections(ids)
	for _, f := range settingsScopeFields {
		owned[f] = true
	}
	full, err := json.Marshal(projectRow)
	if err != nil {
		return err
	}
	var all map[string]json.RawMessage
	if err := json.Unmarshal(full, &all); err != nil {
		return err
	}
	row := map[string]json.RawMessage{}
	for _, f := range settingsAllFieldNames() {
		tag := settingsFieldJSONTag[f]
		if !owned[f] || tag == "" {
			continue
		}
		if raw, ok := all[tag]; ok {
			row[tag] = raw
		}
	}
	rowJSON, err := json.Marshal(row)
	if err != nil {
		return err
	}
	if err := store.SetSetting(settingsStoreKeySettings, string(rowJSON)); err != nil {
		return err
	}
	return store.SetSetting(settingsStoreKeySections, mustJSON(ids))
}

// migrateLegacyProjectSettings converts a project whose database still holds one full Settings row
// (everything was per project before R79 P51). The scope stays with the project; the other fields
// seed the global settings file the first time it is created, and are then dropped from the project
// (it inherits the global values from now on). It reports whether a migration ran.
func migrateLegacyProjectSettings(store *Store) bool {
	if store == nil {
		return false
	}
	if _, ok, err := store.GetSetting(settingsStoreKeySections); err == nil && ok {
		return false // already migrated
	}
	raw, ok, err := store.GetSetting(settingsStoreKeySettings)
	if err != nil || !ok {
		_ = store.SetSetting(settingsStoreKeySections, "[]")
		return false
	}
	var legacy Settings
	if json.Unmarshal([]byte(raw), &legacy) != nil {
		_ = store.SetSetting(settingsStoreKeySections, "[]")
		return false
	}
	if !strings.Contains(raw, `"loggingEnabled"`) {
		legacy.LoggingEnabled = true
	}
	legacy = normalizeSettings(legacy)
	if _, have := loadGlobalSettings(); !have {
		// First migration on this install: the project's own values become the shared defaults, so
		// an existing user's configuration survives the change instead of reverting to defaults.
		global, projectRow, _ := splitSettingsWrite(defaultSettings(), nil, legacy)
		_ = saveGlobalSettings(global)
		_ = writeProjectSettings(store, projectRow, nil)
		return true
	}
	_, projectRow, _ := splitSettingsWrite(legacy, nil, legacy)
	_ = writeProjectSettings(store, projectRow, nil)
	return true
}

// settingsSectionsInfo is the section table annotated with whether this project overrides each
// section — what App.GetSettingsSections hands the UI to draw the checkboxes.
func settingsSectionsInfo(overridden []string) []SettingsSectionInfo {
	set := map[string]bool{}
	for _, id := range normalizeSectionIDs(overridden) {
		set[id] = true
	}
	out := make([]SettingsSectionInfo, 0, len(settingsSectionDefs))
	for _, d := range settingsSectionDefs {
		out = append(out, SettingsSectionInfo{
			ID: d.ID, Label: d.Label, Pages: append([]string{}, d.Pages...), Overridden: set[d.ID],
		})
	}
	return out
}
