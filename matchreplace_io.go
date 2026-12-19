package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"
)

const matchReplaceFormat = "dkproxy-match-replace"
const matchReplaceVersion = 1

var matchReplaceKinds = map[string]bool{
	"request_first_line": true, "request_header": true, "request_body": true,
	"request_parameter_name": true, "request_parameter_value": true,
	"request_multipart_name": true, "request_multipart_value": true,
	"response_parameter_name": true, "response_parameter_value": true,
	"request_cookie_name": true, "request_cookie_value": true,
	"request_json_name": true, "request_json_value": true,
	"response_first_line": true, "response_header": true, "response_body": true,
	"response_cookie_name": true, "response_cookie_value": true,
	"response_json_name": true, "response_json_value": true,
	"ws_to_server": true, "ws_to_client": true,
	"ws_to_server_parameter_name": true, "ws_to_server_parameter_value": true,
	"ws_to_client_parameter_name": true, "ws_to_client_parameter_value": true,
	"ws_to_server_json_name": true, "ws_to_server_json_value": true,
	"ws_to_client_json_name": true, "ws_to_client_json_value": true,
}

type matchReplaceFile struct {
	Format      string             `json:"format"`
	Version     int                `json:"version"`
	ExportedAt  int64              `json:"exportedAt"`
	App         string             `json:"app"`
	InScopeOnly *bool              `json:"inScopeOnly,omitempty"`
	Rules       []MatchReplaceRule `json:"rules"`
}

// MatchReplaceImportResult is returned to the UI after importing rules: Rules is the merged
// list (existing + newly imported), already saved to project settings.
type MatchReplaceImportResult struct {
	Rules       []MatchReplaceRule `json:"rules"`
	InScopeOnly bool               `json:"inScopeOnly"`
	Imported    int                `json:"imported"`
	Skipped     int                `json:"skipped"`
	Total       int                `json:"total"`
}

// validateRegex returns "" for a valid/empty pattern or the Go RE2 compile error text.
func validateRegex(pattern string) string {
	if pattern == "" {
		return ""
	}
	if _, err := regexp.Compile(pattern); err != nil {
		return err.Error()
	}
	return ""
}

// validateMatchReplaceRule returns "" when the rule is structurally valid and (for regex mode)
// compiles. Literal rules accept any non-empty pattern.
func validateMatchReplaceRule(r MatchReplaceRule) string {
	if !matchReplaceKinds[strings.TrimSpace(r.Kind)] {
		return fmt.Sprintf("unknown rule kind %q", r.Kind)
	}
	mode := strings.ToLower(strings.TrimSpace(r.Mode))
	if mode == "" {
		mode = "literal"
	}
	if mode != "regex" && mode != "literal" {
		return fmt.Sprintf("unknown match type %q", r.Mode)
	}
	if strings.TrimSpace(r.Pattern) == "" {
		return "pattern is empty"
	}
	if mode == "regex" {
		if err := validateRegex(r.Pattern); err != "" {
			return "invalid regex: " + err
		}
	}
	return ""
}

// ValidateRegex returns the Go RE2 compile error for a pattern, or "" when valid.
func (a *App) ValidateRegex(pattern string) string { return validateRegex(pattern) }

// ValidateMatchReplaceRules returns one message per rule ("" when valid): unknown kind/mode,
// empty pattern or invalid regex.
func (a *App) ValidateMatchReplaceRules(rules []MatchReplaceRule) []string {
	out := make([]string, len(rules))
	for i, r := range rules {
		out[i] = validateMatchReplaceRule(r)
	}
	return out
}

// buildMatchReplaceExport serializes non-empty rules + the in-scope flag as a versioned file.
func buildMatchReplaceExport(rules []MatchReplaceRule, inScopeOnly bool) ([]byte, error) {
	out := make([]MatchReplaceRule, 0, len(rules))
	for _, r := range rules {
		if strings.TrimSpace(r.Pattern) == "" {
			continue
		}
		r.ID = ""
		r.Kind = strings.TrimSpace(r.Kind)
		r.Mode = strings.ToLower(strings.TrimSpace(r.Mode))
		if r.Mode == "" {
			r.Mode = "literal"
		}
		out = append(out, r)
	}
	file := matchReplaceFile{Format: matchReplaceFormat, Version: matchReplaceVersion, ExportedAt: time.Now().UnixMilli(), App: "dkproxy-desktop/" + appVersion, InScopeOnly: &inScopeOnly, Rules: out}
	return json.MarshalIndent(file, "", "  ")
}

func matchReplaceRuleKey(r MatchReplaceRule) string {
	mode := strings.ToLower(strings.TrimSpace(r.Mode))
	if mode == "" {
		mode = "literal"
	}
	return strings.Join([]string{strings.TrimSpace(r.Kind), mode, r.Pattern, r.Replacement, r.Comment, fmt.Sprintf("%t", r.Enabled)}, "\x00")
}

// parseMatchReplaceImport validates an exported rules file (or a bare {"rules":[…]} object or
// bare array), merges it with existing (exact duplicates skipped), assigns fresh IDs and
// returns the merged list plus counts and the file's in-scope flag (existing kept when absent).
func parseMatchReplaceImport(data []byte, existing []MatchReplaceRule, existingInScopeOnly bool) (MatchReplaceImportResult, error) {
	var file matchReplaceFile
	if err := json.Unmarshal(data, &file); err != nil {
		var arr []MatchReplaceRule
		if err2 := json.Unmarshal(data, &arr); err2 != nil {
			return MatchReplaceImportResult{}, fmt.Errorf("invalid Match & Replace rules JSON: %w", err)
		}
		file.Rules = arr
	}
	if file.Format != "" && file.Format != matchReplaceFormat {
		return MatchReplaceImportResult{}, fmt.Errorf("unsupported rules file format %q", file.Format)
	}
	if file.Version != 0 && file.Version != matchReplaceVersion {
		return MatchReplaceImportResult{}, fmt.Errorf("unsupported rules file version %d", file.Version)
	}
	if len(file.Rules) == 0 {
		return MatchReplaceImportResult{}, errors.New("rules file contains no rules")
	}
	res := MatchReplaceImportResult{Rules: append([]MatchReplaceRule{}, existing...), InScopeOnly: existingInScopeOnly}
	if file.InScopeOnly != nil {
		res.InScopeOnly = *file.InScopeOnly
	}
	seen := map[string]bool{}
	for _, r := range existing {
		seen[matchReplaceRuleKey(r)] = true
	}
	for i, r := range file.Rules {
		r.ID = ""
		r.Kind = strings.TrimSpace(r.Kind)
		r.Mode = strings.ToLower(strings.TrimSpace(r.Mode))
		if r.Mode == "" {
			r.Mode = "literal"
		}
		if msg := validateMatchReplaceRule(r); msg != "" {
			return MatchReplaceImportResult{}, fmt.Errorf("rule %d: %s", i+1, msg)
		}
		key := matchReplaceRuleKey(r)
		if seen[key] {
			res.Skipped++
			continue
		}
		seen[key] = true
		r.ID = fmt.Sprintf("mr-import-%d-%d", time.Now().UnixNano(), i+1)
		res.Rules = append(res.Rules, r)
		res.Imported++
	}
	res.Total = len(res.Rules)
	return res, nil
}

// ExportMatchReplaceRules writes all non-empty rules + in-scope flag to JSON via a native save
// dialog. Returns the chosen path.
func (a *App) ExportMatchReplaceRules() (string, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return "", err
	}
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	settings := engine.Settings()
	content, err := buildMatchReplaceExport(settings.MatchReplace, settings.MatchReplaceInScopeOnly)
	if err != nil {
		return "", err
	}
	path, derr := a.wailsApp.Dialog.SaveFile().
		SetMessage("Export dkproxy Match & Replace rules").
		SetFilename("dkproxy-match-replace.json").
		AddFilter("dkproxy Match & Replace rules (JSON)", "*.json").
		PromptForSingleSelection()
	if derr != nil {
		return "", derr
	}
	if path == "" {
		return "", errors.New("cancelled")
	}
	if err := os.WriteFile(path, content, 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// ImportMatchReplaceRules reads a rules JSON file via a native open dialog, validates it,
// merges new rules into the current list (duplicates skipped) and saves settings.
func (a *App) ImportMatchReplaceRules() (MatchReplaceImportResult, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return MatchReplaceImportResult{}, err
	}
	if a.wailsApp == nil {
		return MatchReplaceImportResult{}, errors.New("native dialog not ready")
	}
	path, derr := a.wailsApp.Dialog.OpenFile().
		SetTitle("Import dkproxy Match & Replace rules").
		AddFilter("dkproxy Match & Replace rules (JSON)", "*.json").
		PromptForSingleSelection()
	if derr != nil {
		return MatchReplaceImportResult{}, derr
	}
	if strings.TrimSpace(path) == "" {
		return MatchReplaceImportResult{}, errors.New("cancelled")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return MatchReplaceImportResult{}, err
	}
	cur := engine.Settings()
	res, err := parseMatchReplaceImport(data, cur.MatchReplace, cur.MatchReplaceInScopeOnly)
	if err != nil {
		return MatchReplaceImportResult{}, err
	}
	next := cur
	next.MatchReplace = res.Rules
	next.MatchReplaceInScopeOnly = res.InScopeOnly
	if _, err := a.SaveSettings(next); err != nil {
		return MatchReplaceImportResult{}, err
	}
	return res, nil
}
