package main

// Scanner rule policy — the Open Suite Scanner's two rule tables ("passive rules" and "active
// policy"), rebuilt for dkproxy's own Go check engine. Every one of the 28 checks has an
// enabled switch, an alert threshold (DEFAULT/OFF/LOW/MEDIUM/HIGH) and an attack strength
// (DEFAULT/LOW/MEDIUM/HIGH/INSANE), stored per project and applied by passive and active scans.
//
// Semantics (ZAP-like):
//   - Enabled=false or Threshold=OFF → the check is skipped (never reported, no probes sent).
//   - Threshold LOW/MEDIUM/HIGH → only findings at or above that severity are reported
//     (rank info < low < medium < high < critical); DEFAULT keeps every finding.
//   - Strength scales the active probe budget: LOW 0.5x, DEFAULT/MEDIUM 1x, HIGH 2x,
//     INSANE 4x (the scan's request cap is never raised above 200).

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

const (
	scanThresholdDefault = "DEFAULT"
	scanThresholdOff     = "OFF"
	scanStrengthDefault  = "DEFAULT"
)

var scanThresholds = []string{"DEFAULT", "OFF", "LOW", "MEDIUM", "HIGH"}
var scanStrengths = []string{"DEFAULT", "LOW", "MEDIUM", "HIGH", "INSANE"}

type ScanRule struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Severity   string `json:"severity"`
	Confidence string `json:"confidence"`
	Kind       string `json:"kind"`
	Family     string `json:"family"`
	Enabled    bool   `json:"enabled"`
	Threshold  string `json:"threshold"`
	Strength   string `json:"strength"`
}

type ScanRulePolicy struct {
	Passive        []ScanRule `json:"passive"`
	Active         []ScanRule `json:"active"`
	PassiveEnabled int        `json:"passiveEnabled"`
	PassiveTotal   int        `json:"passiveTotal"`
	ActiveEnabled  int        `json:"activeEnabled"`
	ActiveTotal    int        `json:"activeTotal"`
	Thresholds     []string   `json:"thresholds"`
	Strengths      []string   `json:"strengths"`
	Error          string     `json:"error"`
	Note           string     `json:"note"`
}

type scanRuleRow struct {
	Enabled   bool
	Threshold string
	Strength  string
}

func scanOneOf(v string, allowed []string) bool {
	for _, a := range allowed {
		if v == a {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------- store

func (s *Store) scanRuleRows() (map[string]scanRuleRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT check_id,enabled,threshold,strength FROM scan_rule_policy`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]scanRuleRow{}
	for rows.Next() {
		var id string
		var en int
		var th, st string
		if err := rows.Scan(&id, &en, &th, &st); err != nil {
			return nil, err
		}
		out[id] = scanRuleRow{Enabled: en != 0, Threshold: th, Strength: st}
	}
	return out, nil
}

func (s *Store) upsertScanRule(id string, r scanRuleRow) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	en := 0
	if r.Enabled {
		en = 1
	}
	_, err := s.db.Exec(`INSERT INTO scan_rule_policy(check_id,enabled,threshold,strength,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(check_id) DO UPDATE SET enabled=excluded.enabled, threshold=excluded.threshold, strength=excluded.strength, updated_at=excluded.updated_at`, id, en, r.Threshold, r.Strength, nowMs())
	return err
}

func (s *Store) deleteScanRulePolicy() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM scan_rule_policy`)
	return err
}

// scanRulePolicy builds the full policy from the catalog plus saved overrides.
func (s *Store) scanRulePolicy() ScanRulePolicy {
	pol := ScanRulePolicy{Thresholds: scanThresholds, Strengths: scanStrengths, Note: "Policy applies to every passive and active scan launched from Scanner, the New scan wizard and Agents (dkproxy_run_passive_scan)."}
	rows, err := s.scanRuleRows()
	if err != nil {
		pol.Error = err.Error()
		return pol
	}
	for _, def := range checkCatalog {
		r := ScanRule{ID: def.ID, Title: def.Title, Severity: def.Severity, Confidence: def.Confidence, Kind: def.Kind, Family: def.Family, Enabled: true, Threshold: scanThresholdDefault, Strength: scanStrengthDefault}
		if row, ok := rows[def.ID]; ok {
			r.Enabled = row.Enabled
			if scanOneOf(row.Threshold, scanThresholds) {
				r.Threshold = row.Threshold
			}
			if scanOneOf(row.Strength, scanStrengths) {
				r.Strength = row.Strength
			}
		}
		if def.Kind == "passive" {
			pol.Passive = append(pol.Passive, r)
			pol.PassiveTotal++
			if r.Enabled {
				pol.PassiveEnabled++
			}
		} else {
			pol.Active = append(pol.Active, r)
			pol.ActiveTotal++
			if r.Enabled {
				pol.ActiveEnabled++
			}
		}
	}
	// Custom checks (Extensions -> Custom scan checks) join the passive rule table as
	// custom-<extension id> rows so they follow the same enable/threshold policy. JSON rules take
	// their title/severity from the rule; JavaScript checks (R78 C1) are listed under the extension
	// name with the default severity, because a script decides severity per report at run time.
	exts, _ := s.ListExtensions()
	for _, ext := range exts {
		if ext.Kind != "check" {
			continue
		}
		title, sev, conf := ext.Name, "info", "firm"
		if isJSLanguage(ext.Language) {
			if strings.TrimSpace(ext.Body) == "" {
				continue
			}
		} else if strings.EqualFold(strings.TrimSpace(ext.Language), "json") {
			spec, perr := ParseCustomCheck(ext.Name, ext.Body)
			if perr != nil {
				continue
			}
			title, sev, conf = spec.Title, spec.Severity, spec.Confidence
		} else {
			continue
		}
		r := ScanRule{ID: fmt.Sprintf("custom-%d", ext.ID), Title: title, Severity: sev, Confidence: conf, Kind: "passive", Family: "custom", Enabled: ext.Enabled, Threshold: scanThresholdDefault, Strength: scanStrengthDefault}
		if row, ok := rows[r.ID]; ok {
			r.Enabled = r.Enabled && row.Enabled
			if scanOneOf(row.Threshold, scanThresholds) {
				r.Threshold = row.Threshold
			}
			if scanOneOf(row.Strength, scanStrengths) {
				r.Strength = row.Strength
			}
		}
		pol.Passive = append(pol.Passive, r)
		pol.PassiveTotal++
		if r.Enabled {
			pol.PassiveEnabled++
		}
	}
	return pol
}

// ---------------------------------------------------------------- policy helpers

func severityRank(s string) int {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "critical":
		return 4
	case "high":
		return 3
	case "medium":
		return 2
	case "low":
		return 1
	default:
		return 0
	}
}

func scanThresholdRank(t string) int {
	switch t {
	case "LOW":
		return 1
	case "MEDIUM":
		return 2
	case "HIGH":
		return 3
	default:
		return -1 // DEFAULT (or OFF, handled by caller)
	}
}

// allowsSeverity reports whether a finding of severity sev should be reported under this rule.
func (r ScanRule) allowsSeverity(sev string) bool {
	if !r.Enabled || r.Threshold == scanThresholdOff {
		return false
	}
	tr := scanThresholdRank(r.Threshold)
	if tr < 0 {
		return true
	}
	return severityRank(sev) >= tr
}

func scanStrengthFactor(s string) float64 {
	switch s {
	case "LOW":
		return 0.5
	case "HIGH":
		return 2
	case "INSANE":
		return 4
	default:
		return 1
	}
}

// ruleLookup finds a rule by id in either table.
func (pol ScanRulePolicy) ruleLookup(id string) (ScanRule, bool) {
	for _, r := range pol.Passive {
		if r.ID == id {
			return r, true
		}
	}
	for _, r := range pol.Active {
		if r.ID == id {
			return r, true
		}
	}
	return ScanRule{}, false
}

// effectivePassive returns the passive rules that may run.
func (pol ScanRulePolicy) effectivePassive() []ScanRule {
	out := make([]ScanRule, 0, len(pol.Passive))
	for _, r := range pol.Passive {
		if r.Enabled && r.Threshold != scanThresholdOff {
			out = append(out, r)
		}
	}
	return out
}

// effectiveActive returns the enabled active check ids to run. selected==nil/empty means "all
// enabled active rules"; otherwise it is the intersection of the caller's selection with the
// enabled policy.
func (pol ScanRulePolicy) effectiveActive(selected []string) []string {
	pick := func(id string) bool {
		if len(selected) == 0 {
			return true
		}
		for _, s := range selected {
			if s == id {
				return true
			}
		}
		return false
	}
	out := []string{}
	for _, r := range pol.Active {
		if r.Enabled && r.Threshold != scanThresholdOff && pick(r.ID) {
			out = append(out, r.ID)
		}
	}
	return out
}

// activeStrengthFactor is the highest strength factor among the rules that will run.
func (pol ScanRulePolicy) activeStrengthFactor(effective []string) float64 {
	f := 1.0
	for _, id := range effective {
		if r, ok := pol.ruleLookup(id); ok {
			if sf := scanStrengthFactor(r.Strength); sf > f {
				f = sf
			}
		}
	}
	return f
}

// allowsIssue applies the policy to one produced issue (used after the checks ran where the
// check id was chosen without consulting the rule table, e.g. passive per-flow checks).
func (pol ScanRulePolicy) allowsIssue(checkID, sev string) bool {
	r, ok := pol.ruleLookup(checkID)
	if !ok {
		return true
	}
	return r.allowsSeverity(sev)
}

func scanRuleKindDefault(kind string) bool {
	return kind == "passive" || kind == "active" || kind == ""
}

// customExtIDFromRuleID maps a "custom-<extension id>" rule id back to the extension id.
func customExtIDFromRuleID(id string) (int64, bool) {
	if !strings.HasPrefix(id, "custom-") {
		return 0, false
	}
	n, err := strconv.ParseInt(strings.TrimPrefix(id, "custom-"), 10, 64)
	if err != nil || n <= 0 {
		return 0, false
	}
	return n, true
}

// ---------------------------------------------------------------- app bindings

func (a *App) GetScanRulePolicy() ScanRulePolicy {
	store := a.agentStore()
	if store == nil {
		return ScanRulePolicy{Error: "no project is open", Thresholds: scanThresholds, Strengths: scanStrengths}
	}
	return store.scanRulePolicy()
}

// SetScanRuleEnabled switches one rule on/off.
func (a *App) SetScanRuleEnabled(checkID string, enabled bool) ScanRulePolicy {
	pol := a.GetScanRulePolicy()
	if pol.Error != "" {
		return pol
	}
	r, ok := pol.ruleLookup(checkID)
	if !ok {
		pol.Error = "unknown check: " + checkID
		return pol
	}
	store := a.agentStore()
	if err := store.upsertScanRule(checkID, scanRuleRow{Enabled: enabled, Threshold: r.Threshold, Strength: r.Strength}); err != nil {
		pol.Error = err.Error()
		return pol
	}
	if extID, ok := customExtIDFromRuleID(checkID); ok {
		_ = store.SetExtensionEnabled(extID, enabled)
	}
	return store.scanRulePolicy()
}

// SetScanRuleThreshold sets the alert threshold for one rule.
func (a *App) SetScanRuleThreshold(checkID string, threshold string) ScanRulePolicy {
	threshold = strings.ToUpper(strings.TrimSpace(threshold))
	pol := a.GetScanRulePolicy()
	if pol.Error != "" {
		return pol
	}
	r, ok := pol.ruleLookup(checkID)
	if !ok {
		pol.Error = "unknown check: " + checkID
		return pol
	}
	if !scanOneOf(threshold, scanThresholds) {
		pol.Error = fmt.Sprintf("invalid threshold %q (use DEFAULT, OFF, LOW, MEDIUM or HIGH)", threshold)
		return pol
	}
	store := a.agentStore()
	if err := store.upsertScanRule(checkID, scanRuleRow{Enabled: r.Enabled, Threshold: threshold, Strength: r.Strength}); err != nil {
		pol.Error = err.Error()
		return pol
	}
	return store.scanRulePolicy()
}

// SetScanRuleStrength sets the attack strength for one active rule (passive rules ignore it).
func (a *App) SetScanRuleStrength(checkID string, strength string) ScanRulePolicy {
	strength = strings.ToUpper(strings.TrimSpace(strength))
	pol := a.GetScanRulePolicy()
	if pol.Error != "" {
		return pol
	}
	r, ok := pol.ruleLookup(checkID)
	if !ok {
		pol.Error = "unknown check: " + checkID
		return pol
	}
	if !scanOneOf(strength, scanStrengths) {
		pol.Error = fmt.Sprintf("invalid strength %q (use DEFAULT, LOW, MEDIUM, HIGH or INSANE)", strength)
		return pol
	}
	store := a.agentStore()
	if err := store.upsertScanRule(checkID, scanRuleRow{Enabled: r.Enabled, Threshold: r.Threshold, Strength: strength}); err != nil {
		pol.Error = err.Error()
		return pol
	}
	return store.scanRulePolicy()
}

// SetScanRulesEnabled enables or disables every rule of a kind ("passive", "active" or "" = both).
func (a *App) SetScanRulesEnabled(kind string, enabled bool) ScanRulePolicy {
	if !scanRuleKindDefault(kind) {
		pol := a.GetScanRulePolicy()
		pol.Error = "invalid kind: " + kind
		return pol
	}
	pol := a.GetScanRulePolicy()
	if pol.Error != "" {
		return pol
	}
	store := a.agentStore()
	for _, r := range append(append([]ScanRule{}, pol.Passive...), pol.Active...) {
		if kind != "" && r.Kind != kind {
			continue
		}
		if err := store.upsertScanRule(r.ID, scanRuleRow{Enabled: enabled, Threshold: r.Threshold, Strength: r.Strength}); err != nil {
			pol.Error = err.Error()
			return store.scanRulePolicy()
		}
		if extID, ok := customExtIDFromRuleID(r.ID); ok {
			_ = store.SetExtensionEnabled(extID, enabled)
		}
	}
	return store.scanRulePolicy()
}

// SetScanRulesThreshold sets the alert threshold for every rule of a kind.
func (a *App) SetScanRulesThreshold(kind string, threshold string) ScanRulePolicy {
	threshold = strings.ToUpper(strings.TrimSpace(threshold))
	if !scanRuleKindDefault(kind) {
		pol := a.GetScanRulePolicy()
		pol.Error = "invalid kind: " + kind
		return pol
	}
	if !scanOneOf(threshold, scanThresholds) {
		pol := a.GetScanRulePolicy()
		pol.Error = fmt.Sprintf("invalid threshold %q", threshold)
		return pol
	}
	pol := a.GetScanRulePolicy()
	if pol.Error != "" {
		return pol
	}
	store := a.agentStore()
	for _, r := range append(append([]ScanRule{}, pol.Passive...), pol.Active...) {
		if kind != "" && r.Kind != kind {
			continue
		}
		if err := store.upsertScanRule(r.ID, scanRuleRow{Enabled: r.Enabled, Threshold: threshold, Strength: r.Strength}); err != nil {
			pol.Error = err.Error()
			return store.scanRulePolicy()
		}
	}
	return store.scanRulePolicy()
}

// SetScanRulesStrength sets the attack strength for every active rule of a kind.
func (a *App) SetScanRulesStrength(kind string, strength string) ScanRulePolicy {
	strength = strings.ToUpper(strings.TrimSpace(strength))
	if !scanRuleKindDefault(kind) {
		pol := a.GetScanRulePolicy()
		pol.Error = "invalid kind: " + kind
		return pol
	}
	if !scanOneOf(strength, scanStrengths) {
		pol := a.GetScanRulePolicy()
		pol.Error = fmt.Sprintf("invalid strength %q", strength)
		return pol
	}
	pol := a.GetScanRulePolicy()
	if pol.Error != "" {
		return pol
	}
	store := a.agentStore()
	for _, r := range pol.Active {
		if kind == "passive" {
			continue
		}
		if err := store.upsertScanRule(r.ID, scanRuleRow{Enabled: r.Enabled, Threshold: r.Threshold, Strength: strength}); err != nil {
			pol.Error = err.Error()
			return store.scanRulePolicy()
		}
	}
	return store.scanRulePolicy()
}

// ResetScanRulePolicy restores every rule to enabled/DEFAULT (Open Suite's Refresh equivalent
// for a catalog that lives in Go rather than an external engine).
func (a *App) ResetScanRulePolicy(kind string) ScanRulePolicy {
	if !scanRuleKindDefault(kind) {
		pol := a.GetScanRulePolicy()
		pol.Error = "invalid kind: " + kind
		return pol
	}
	store := a.agentStore()
	if store == nil {
		return ScanRulePolicy{Error: "no project is open", Thresholds: scanThresholds, Strengths: scanStrengths}
	}
	pol := store.scanRulePolicy()
	if pol.Error != "" {
		return pol
	}
	for _, r := range append(append([]ScanRule{}, pol.Passive...), pol.Active...) {
		if kind != "" && r.Kind != kind {
			continue
		}
		if err := store.upsertScanRule(r.ID, scanRuleRow{Enabled: true, Threshold: scanThresholdDefault, Strength: scanStrengthDefault}); err != nil {
			pol.Error = err.Error()
			return store.scanRulePolicy()
		}
	}
	return store.scanRulePolicy()
}

var errNoActiveRules = errors.New("no active rules are enabled in Scanner → Active policy")
