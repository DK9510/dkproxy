package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const savedAttackFormat = "dkproxy-intruder-attack"
const savedAttackVersion = 1

type savedAttackFile struct {
	Format     string               `json:"format"`
	Version    int                  `json:"version"`
	ExportedAt int64                `json:"exportedAt"`
	App        string               `json:"app"`
	Attack     IntruderAttackConfig `json:"attack"`
}

var knownSavedAttackTypes = map[string]bool{
	"list": true, "file": true, "numbers": true, "case_modification": true, "character_frobber": true,
	"character_blocks": true, "dates": true, "brute_forcer": true, "null_payloads": true,
}

// buildSavedAttackExport serializes one saved attack as a versioned dkproxy JSON document.
func buildSavedAttackExport(cfg IntruderAttackConfig) ([]byte, error) {
	name := strings.TrimSpace(cfg.Name)
	if name == "" {
		name = "Untitled attack"
	}
	cfg.Name = name
	cfg.ID = 0
	cfg.UpdatedAt = 0
	file := savedAttackFile{Format: savedAttackFormat, Version: savedAttackVersion, ExportedAt: time.Now().UnixMilli(), App: "dkproxy-desktop/" + appVersion, Attack: cfg}
	return json.MarshalIndent(file, "", "  ")
}

// parseSavedAttackImport validates an exported attack file (or a raw attack object with
// request/options), resets identity fields and returns a new importable config.
func parseSavedAttackImport(data []byte) (IntruderAttackConfig, error) {
	var file savedAttackFile
	if err := json.Unmarshal(data, &file); err != nil {
		return IntruderAttackConfig{}, fmt.Errorf("invalid attack JSON: %w", err)
	}
	if file.Format != "" && file.Format != savedAttackFormat {
		return IntruderAttackConfig{}, fmt.Errorf("unsupported attack file format %q", file.Format)
	}
	if file.Version != 0 && file.Version != savedAttackVersion {
		return IntruderAttackConfig{}, fmt.Errorf("unsupported attack file version %d", file.Version)
	}
	cfg := file.Attack
	if cfg.Request.Host == "" && cfg.Options.AttackType == "" {
		// Allow a raw {request,options} attack object as well.
		var raw IntruderAttackConfig
		if err := json.Unmarshal(data, &raw); err == nil && (raw.Request.Host != "" || raw.Options.AttackType != "") {
			cfg = raw
		}
	}
	cfg.ID = 0
	cfg.UpdatedAt = 0
	cfg.Name = strings.TrimSpace(cfg.Name)
	if cfg.Name == "" {
		cfg.Name = "Imported attack"
	}
	if len(cfg.Name) > 120 {
		cfg.Name = cfg.Name[:120]
	}
	cfg.Request.Method = strings.ToUpper(strings.TrimSpace(cfg.Request.Method))
	if cfg.Request.Method == "" {
		cfg.Request.Method = "GET"
	}
	cfg.Request.Scheme = normalizeScheme(cfg.Request.Scheme)
	if proto, perr := normalizeHTTPProtocol(cfg.Request.Protocol); perr != nil {
		return IntruderAttackConfig{}, perr
	} else {
		cfg.Request.Protocol = proto
	}
	cfg.Request.Host = strings.TrimSpace(cfg.Request.Host)
	if cfg.Request.Host == "" {
		return IntruderAttackConfig{}, errors.New("attack has no request host")
	}
	if cfg.Request.Port == 0 {
		cfg.Request.Port = defaultPort(cfg.Request.Scheme)
	}
	if cfg.Request.Port < 0 || cfg.Request.Port > 65535 {
		return IntruderAttackConfig{}, fmt.Errorf("attack has invalid port %d", cfg.Request.Port)
	}
	if strings.TrimSpace(cfg.Request.Path) == "" {
		cfg.Request.Path = "/"
	}
	cfg.Options.AttackType = strings.ToLower(strings.TrimSpace(cfg.Options.AttackType))
	if cfg.Options.AttackType == "" {
		cfg.Options.AttackType = "sniper"
	}
	switch cfg.Options.AttackType {
	case "sniper", "battering_ram", "pitchfork", "cluster_bomb":
	default:
		return IntruderAttackConfig{}, fmt.Errorf("unknown attack type %q", cfg.Options.AttackType)
	}
	if len(cfg.Options.PayloadSets) == 0 {
		return IntruderAttackConfig{}, errors.New("attack has no payload sets")
	}
	for i, s := range cfg.Options.PayloadSets {
		t := strings.ToLower(strings.TrimSpace(s.Type))
		if t == "" {
			t = "list"
		}
		if !knownSavedAttackTypes[t] {
			return IntruderAttackConfig{}, fmt.Errorf("payload set %d has unsupported type %q", i+1, s.Type)
		}
		cfg.Options.PayloadSets[i].Type = t
	}
	if len(positionsOf(cfg.Request)) == 0 {
		return IntruderAttackConfig{}, errors.New("attack has no payload positions — mark them with ~…~ in path, headers or body")
	}
	if cfg.Options.Concurrency <= 0 {
		cfg.Options.Concurrency = 8
	}
	if cfg.Options.Concurrency > 64 {
		cfg.Options.Concurrency = 64
	}
	// R79 P68 — Max requests is an optional budget: 0 means unlimited and an imported value is kept
	// exactly as written (no clamp to 2,000,000 any more).
	if cfg.Options.MaxRequests < 0 {
		cfg.Options.MaxRequests = 0
	}
	if cfg.Options.ResourcePoolID < 0 {
		cfg.Options.ResourcePoolID = 0
	}
	return cfg, nil
}

// uniqueAttackName returns name or "name (imported)", "name (imported 2)"… against existing.
func uniqueAttackName(existing []IntruderAttackConfig, name string) string {
	taken := map[string]bool{}
	for _, c := range existing {
		taken[strings.ToLower(strings.TrimSpace(c.Name))] = true
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Imported attack"
	}
	if !taken[strings.ToLower(name)] {
		return name
	}
	for i := 1; i < 1000; i++ {
		candidate := fmt.Sprintf("%s (imported %d)", name, i)
		if i == 1 {
			candidate = fmt.Sprintf("%s (imported)", name)
		}
		if !taken[strings.ToLower(candidate)] {
			return candidate
		}
	}
	return name + " (imported copy)"
}

// safeAttackFilename turns an attack name into a safe .json filename.
func safeAttackFilename(name string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.TrimSpace(name) {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '_', r == '-':
			b.WriteRune(r)
			lastDash = false
		default:
			if !lastDash {
				b.WriteByte('-')
				lastDash = true
			}
		}
	}
	s := strings.Trim(b.String(), "-")
	if s == "" {
		s = "attack"
	}
	if len(s) > 60 {
		s = s[:60]
	}
	return s + ".json"
}

// ExportIntruderAttack writes one saved attack as JSON using a native save dialog; returns path.
func (a *App) ExportIntruderAttack(id int64) (string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return "", err
	}
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	attacks, err := store.ListIntruderAttacks()
	if err != nil {
		return "", err
	}
	var found *IntruderAttackConfig
	for i := range attacks {
		if attacks[i].ID == id {
			found = &attacks[i]
			break
		}
	}
	if found == nil {
		return "", fmt.Errorf("saved attack #%d not found", id)
	}
	content, err := buildSavedAttackExport(*found)
	if err != nil {
		return "", err
	}
	path, derr := a.pickDialog(fileDialog{
		Title:      "Export dkproxy Intruder attack",
		Filename:   safeAttackFilename(found.Name),
		FilterName: "dkproxy Intruder attack (JSON)",
		Pattern:    "*.json",
		Save:       true,
	})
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

// ImportIntruderAttack reads an exported/raw attack JSON via a native open dialog, validates
// it, assigns a unique name and saves it to the project. Returns the saved config.
func (a *App) ImportIntruderAttack() (IntruderAttackConfig, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return IntruderAttackConfig{}, err
	}
	if a.wailsApp == nil {
		return IntruderAttackConfig{}, errors.New("native dialog not ready")
	}
	path, derr := a.pickDialog(fileDialog{
		Title:      "Import dkproxy Intruder attack",
		FilterName: "dkproxy Intruder attack (JSON)",
		Pattern:    "*.json",
	})
	if derr != nil {
		return IntruderAttackConfig{}, derr
	}
	if strings.TrimSpace(path) == "" {
		return IntruderAttackConfig{}, errors.New("cancelled")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return IntruderAttackConfig{}, err
	}
	cfg, err := parseSavedAttackImport(data)
	if err != nil {
		return IntruderAttackConfig{}, err
	}
	if strings.ToLower(filepath.Ext(path)) != ".json" {
		// still accept valid JSON regardless of extension
		_ = filepath.Base(path)
	}
	existing, err := store.ListIntruderAttacks()
	if err != nil {
		return IntruderAttackConfig{}, err
	}
	cfg.Name = uniqueAttackName(existing, cfg.Name)
	if err := store.SaveIntruderAttack(&cfg); err != nil {
		return IntruderAttackConfig{}, err
	}
	return cfg, nil
}
