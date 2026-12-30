package main

import (
	"errors"
	"fmt"
	"strings"
)

// Scan profiles / New scan wizard (Open Suite parity P6). A profile maps a friendly tier onto
// our own Go checks: passive checks always run over captured flows; active probe sets grow from
// Lightweight (none) to Deep (all 14 active checks). Custom lets the caller pick active checks.
// The scanner's own per-check selection and the individual Scanner tab controls still exist.

type ScanProfile struct {
	Key          string   `json:"key"`
	Label        string   `json:"label"`
	Badge        string   `json:"badge"`
	Description  string   `json:"description"`
	Passive      bool     `json:"passive"`
	ActiveChecks []string `json:"activeChecks"`
	ActiveCount  int      `json:"activeCount"`
	PassiveCount int      `json:"passiveCount"`
	TotalChecks  int      `json:"totalChecks"`
	MaxRequests  int      `json:"maxRequests"`
	NeedsTarget  bool     `json:"needsTarget"`
	IsCustom     bool     `json:"isCustom"`
}

type ScanProfilesResult struct {
	Profiles     []ScanProfile `json:"profiles"`
	ActiveChecks []CheckDef    `json:"activeChecks"`
	PassiveCount int           `json:"passiveCount"`
}

// scanProfilePlan is the resolved execution plan for one profile/custom selection.
type scanProfilePlan struct {
	Key          string
	Label        string
	Passive      bool
	ActiveChecks []string
	MaxRequests  int
	NeedsTarget  bool
}

func scanCatalogActiveIDs() []string {
	out := []string{}
	for _, c := range checkCatalog {
		if c.Kind == "active" {
			out = append(out, c.ID)
		}
	}
	return out
}

func scanCatalogPassiveCount() int {
	n := 0
	for _, c := range checkCatalog {
		if c.Kind == "passive" {
			n++
		}
	}
	return n
}

func scanActiveCatalog() []CheckDef {
	out := []CheckDef{}
	for _, c := range checkCatalog {
		if c.Kind == "active" {
			out = append(out, c)
		}
	}
	return out
}

// buildScanProfiles returns the five wizard profiles in display order. Active subsets:
//
//	Lightweight: none (passive only)
//	Fast:        four quick probes — CORS origin reflection, open redirect, HTTP methods, TRACE
//	Balanced:    eight probes — Fast + null-origin CORS, .git, .env, reflected XSS
//	Deep:        all fourteen active checks
//	Custom:      caller-picked active checks (passive checks always run)
func buildScanProfiles() []ScanProfile {
	all := scanCatalogActiveIDs()
	quick := []string{"cors-origin-reflection", "open-redirect", "http-methods", "http-trace"}
	medium := append(append([]string{}, quick...), "cors-null-origin", "exposed-git", "exposed-env", "reflected-xss")
	pc := scanCatalogPassiveCount()
	mk := func(key, label, badge, desc string, active []string, maxReq int, needsTarget bool, custom bool) ScanProfile {
		ids := append([]string{}, active...)
		ac := len(ids)
		return ScanProfile{Key: key, Label: label, Badge: badge, Description: desc, Passive: true, ActiveChecks: ids, ActiveCount: ac, PassiveCount: pc, TotalChecks: pc + ac, MaxRequests: maxReq, NeedsTarget: needsTarget, IsCustom: custom}
	}
	return []ScanProfile{
		mk("lightweight", "Lightweight", "Fastest", "Passive checks only over captured traffic — no requests are sent to the target. Best for a quick first pass while browsing.", nil, 0, false, false),
		mk("fast", "Fast", "Quick", "Passive checks plus four quick active probes: CORS origin reflection, open redirect, risky HTTP methods and TRACE.", quick, 40, true, false),
		mk("balanced", "Balanced", "Recommended", "Passive checks plus eight active probes: the Fast set plus null-origin CORS, exposed .git/.env and reflected XSS.", medium, 80, true, false),
		mk("deep", "Deep", "Most thorough", fmt.Sprintf("All passive checks and all active probes (%d) — injection, traversal, header, redirect, CORS, exposed-file and JWT checks. Sends the most requests.", len(all)), all, 160, true, false),
		mk("custom", "Custom", "Pick checks", "Passive checks plus any active checks you choose below. Leave all active boxes unchecked for a passive-only run.", nil, 80, false, true),
	}
}

// resolveScanProfile converts a profile key (and optional custom active-check IDs and maxRequests
// override) to an execution plan. Unknown keys and invalid targets are rejected by the caller.
func resolveScanProfile(key string, custom []string, maxRequests int) (scanProfilePlan, error) {
	key = strings.ToLower(strings.TrimSpace(key))
	profiles := buildScanProfiles()
	var found *ScanProfile
	for i := range profiles {
		if profiles[i].Key == key {
			found = &profiles[i]
			break
		}
	}
	if found == nil {
		return scanProfilePlan{}, fmt.Errorf("unknown scan profile %q (use lightweight, fast, balanced, deep or custom)", key)
	}
	plan := scanProfilePlan{Key: found.Key, Label: found.Label, Passive: found.Passive, MaxRequests: found.MaxRequests}
	if found.IsCustom {
		valid := map[string]bool{}
		for _, id := range scanCatalogActiveIDs() {
			valid[id] = true
		}
		seen := map[string]bool{}
		for _, id := range custom {
			id = strings.TrimSpace(id)
			if valid[id] && !seen[id] {
				seen[id] = true
				plan.ActiveChecks = append(plan.ActiveChecks, id)
			}
		}
		plan.NeedsTarget = len(plan.ActiveChecks) > 0
	} else {
		plan.ActiveChecks = append([]string{}, found.ActiveChecks...)
		plan.NeedsTarget = found.NeedsTarget
	}
	if maxRequests > 0 {
		plan.MaxRequests = maxRequests
	}
	if plan.MaxRequests < 1 {
		plan.MaxRequests = 1
	}
	if plan.MaxRequests > 200 {
		plan.MaxRequests = 200
	}
	return plan, nil
}

func validateActiveTarget(target ActiveTarget) error {
	if target.Scheme != "http" && target.Scheme != "https" {
		return errors.New("a valid http(s) target URL is required for this profile's active checks")
	}
	if strings.TrimSpace(target.Host) == "" {
		return errors.New("a target host is required for this profile's active checks")
	}
	if target.Port < 0 || target.Port > 65535 {
		return fmt.Errorf("invalid target port %d", target.Port)
	}
	return nil
}

// GetScanProfiles returns the wizard profiles and the active-check catalogue for Custom.
func (a *App) GetScanProfiles() ScanProfilesResult {
	return ScanProfilesResult{Profiles: buildScanProfiles(), ActiveChecks: scanActiveCatalog(), PassiveCount: scanCatalogPassiveCount()}
}

// RunScanProfile runs the passive pass (captured flows) and, when the resolved plan has active
// checks, the active probe pass against target. Active execution is cancelable by runKey (see
// CancelActiveScan). The returned ScanOutcome combines both passes: NewIssues is the sum,
// PassiveNewIssues/ActiveNewIssues break it down, FlowsScanned comes from the passive pass and
// RequestsSent/TotalIssues/Canceled/Run come from the active pass (or passive when passive-only).
func (a *App) RunScanProfile(profile string, target ActiveTarget, customChecks []string, maxRequests int, runKey string) (ScanOutcome, error) {
	plan, err := resolveScanProfile(profile, customChecks, maxRequests)
	if err != nil {
		return ScanOutcome{}, err
	}
	if plan.NeedsTarget {
		if verr := validateActiveTarget(target); verr != nil {
			return ScanOutcome{}, verr
		}
	}
	if target.Method == "" {
		target.Method = "GET"
	}
	if target.Path == "" {
		target.Path = "/"
	}
	var passiveOut ScanOutcome
	if plan.Passive {
		passiveOut, err = a.RunPassiveScan()
		if err != nil {
			return ScanOutcome{}, err
		}
	}
	if len(plan.ActiveChecks) == 0 || !plan.NeedsTarget {
		out := passiveOut
		out.Profile = plan.Key
		out.PassiveNewIssues = passiveOut.NewIssues
		out.ActiveNewIssues = 0
		return out, nil
	}
	activeOut, aerr := a.RunActiveScanWithKey(target, plan.ActiveChecks, plan.MaxRequests, runKey)
	if aerr != nil {
		// The passive pass may already have recorded issues; report the error without hiding that.
		passiveOut.Profile = plan.Key
		passiveOut.PassiveNewIssues = passiveOut.NewIssues
		passiveOut.ActiveNewIssues = 0
		passiveOut.Error = aerr.Error()
		return passiveOut, nil
	}
	out := activeOut
	out.Profile = plan.Key
	out.PassiveNewIssues = passiveOut.NewIssues
	out.ActiveNewIssues = activeOut.NewIssues
	out.NewIssues = passiveOut.NewIssues + activeOut.NewIssues
	out.FlowsScanned = passiveOut.FlowsScanned
	// TotalIssues is the newest overall count (active scan returns the post-run total).
	if out.TotalIssues == 0 && passiveOut.TotalIssues > 0 {
		out.TotalIssues = passiveOut.TotalIssues
	}
	if out.Error == "" {
		out.Error = passiveOut.Error
	}
	return out, nil
}
