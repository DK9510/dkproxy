package main

// R79 P23 — the Go half of Target → Scope's advanced rule editor: seeding the rule table from the
// legacy glob lists, and "Load …" reading rules from a text file.

import (
	"fmt"
	"net/url"
	"os"
	"strings"
)

type ScopeGlobSeedResult struct {
	Include []ScopeRule `json:"include"`
	Exclude []ScopeRule `json:"exclude"`
}

// ScopeGlobSeeds converts the legacy full-URL glob lists (scopeInclude / scopeExclude) into
// component rules so ticking "Use advanced scope control" keeps the scope the project already had.
func (a *App) ScopeGlobSeeds() ScopeGlobSeedResult {
	res := ScopeGlobSeedResult{Include: []ScopeRule{}, Exclude: []ScopeRule{}}
	s := a.GetSettings()
	add := func(glob string, dst *[]ScopeRule) {
		r := scopeGlobToRule(glob)
		if r.Host != "" || r.Port != "" || r.File != "" || r.Protocol != "" {
			*dst = append(*dst, r)
		}
	}
	for _, g := range s.ScopeInclude {
		add(g, &res.Include)
	}
	for _, g := range s.ScopeExclude {
		add(g, &res.Exclude)
	}
	return res
}

// NativeDialogs reports whether OS file dialogs exist in this build: true for the shipped
// Chromium-host exe, false for the server harness and tests, where the frontend asks for a path.
func (a *App) NativeDialogs() bool {
	if a.wailsApp == nil {
		return false
	}
	return chromiumHost && !serverModeActive
}

// PickScopeRulesFile shows the native open dialog and returns the chosen file (desktop build).
func (a *App) PickScopeRulesFile() (string, error) {
	if a.wailsApp == nil {
		return "", errDialogNotReady
	}
	return a.pickDialog(fileDialog{Title: "Load scope rules", FilterName: "Scope rules (*.txt, *.*)", Pattern: "*.*"})
}

type ScopeRulesFileResult struct {
	Path  string      `json:"path"`
	Rules []ScopeRule `json:"rules"`
}

// LoadScopeRules reads scope rules from a text file: one rule per line, either a full URL
// ("https://example.com/api/") or tab-separated "protocol<TAB>host<TAB>port<TAB>file". Blank lines
// and lines starting with '#' are ignored. Every rule is enabled.
func (a *App) LoadScopeRules(path string) (ScopeRulesFileResult, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return ScopeRulesFileResult{}, fmt.Errorf("file path is required")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return ScopeRulesFileResult{}, err
	}
	rules := []ScopeRule{}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimRight(line, "\r")
		trim := strings.TrimSpace(line)
		if trim == "" || strings.HasPrefix(trim, "#") {
			continue
		}
		if strings.Contains(trim, "://") {
			u, uerr := url.Parse(trim)
			if uerr != nil || u.Host == "" {
				continue
			}
			r := ScopeRule{Enabled: true, Protocol: strings.ToLower(u.Scheme), Host: globToRegex(u.Hostname())}
			if p := u.Port(); p != "" {
				r.Port = p
			}
			file := u.EscapedPath()
			if file == "" || file == "/" {
				file = ""
			}
			if u.RawQuery != "" {
				file += "?" + u.RawQuery
			}
			if file != "" {
				r.File = globToRegex(file)
			}
			rules = append(rules, r)
			continue
		}
		parts := strings.Split(line, "\t")
		r := ScopeRule{Enabled: true}
		if len(parts) > 0 {
			r.Protocol = strings.ToLower(strings.TrimSpace(parts[0]))
			if r.Protocol == "any" || r.Protocol == "*" {
				r.Protocol = ""
			}
		}
		if len(parts) > 1 {
			r.Host = strings.TrimSpace(parts[1])
		}
		if len(parts) > 2 {
			r.Port = strings.TrimSpace(parts[2])
		}
		if len(parts) > 3 {
			r.File = strings.TrimSpace(parts[3])
		}
		if r.Protocol != "" && r.Protocol != "http" && r.Protocol != "https" {
			continue
		}
		if scopeRuleValid(r) != "" {
			continue
		}
		rules = append(rules, r)
	}
	return ScopeRulesFileResult{Path: path, Rules: rules}, nil
}
