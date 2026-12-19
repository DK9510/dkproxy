package main

// R53 — Settings → Project → "Save / load settings": export the effective Settings as a JSON
// config file, import a previously saved file (validated + normalised), or restore defaults.
// Mirrors Burp's Settings → Manage global settings → Save / Load / Restore default settings.

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"
)

const settingsFileVersion = 1

// settingsFile is the on-disk wrapper written by export. Import also accepts a bare Settings
// object (without the wrapper) for hand-written or earlier files.
type settingsFile struct {
	App      string   `json:"app"`
	Version  int      `json:"version"`
	SavedAt  string   `json:"savedAt,omitempty"`
	Settings Settings `json:"settings"`
}

func (a *App) currentSettings() (Settings, error) {
	_, engine, _, err := a.refs()
	if err != nil {
		return Settings{}, err
	}
	return normalizeSettings(engine.Settings()), nil
}

// exportSettingsFile writes the current settings to path (JSON, 0600 — upstream proxy passwords
// are stored in plain text inside it, like the project database).
func (a *App) exportSettingsFile(path string) (Settings, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return Settings{}, errors.New("settings file path is empty")
	}
	s, err := a.currentSettings()
	if err != nil {
		return Settings{}, err
	}
	payload := settingsFile{
		App:      "dkproxy",
		Version:  settingsFileVersion,
		SavedAt:  time.Now().UTC().Format(time.RFC3339),
		Settings: s,
	}
	b, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return Settings{}, err
	}
	if err := os.WriteFile(path, append(b, '\n'), 0o600); err != nil {
		return Settings{}, err
	}
	return s, nil
}

// importSettingsFile reads a settings JSON file (wrapper or bare Settings), validates/normalises
// it and applies it through SaveSettings (persists, updates the engine, restarts the listener if
// host/port changed).
func (a *App) importSettingsFile(path string) (Settings, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return Settings{}, errors.New("settings file path is empty")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return Settings{}, err
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return Settings{}, errors.New("settings file is empty")
	}
	var wrapper settingsFile
	var s Settings
	if err := json.Unmarshal(raw, &wrapper); err == nil && (wrapper.Settings.ProxyHost != "" || wrapper.Settings.ProxyPort != 0 || wrapper.Settings.ConnectTimeoutSec != 0 || wrapper.Settings.TLSMinVersion != "" || wrapper.Settings.HTTPDefaultProtocol != "" || wrapper.App != "") {
		if wrapper.App != "" && wrapper.App != "dkproxy" {
			return Settings{}, errors.New("not a dkproxy settings file (app=" + wrapper.App + ")")
		}
		s = wrapper.Settings
	} else {
		if err := json.Unmarshal(raw, &s); err != nil {
			return Settings{}, errors.New("invalid settings JSON: " + err.Error())
		}
	}
	// Reject an empty/foreign object rather than silently replacing everything with defaults.
	if s.ProxyHost == "" && s.ProxyPort == 0 && s.ConnectTimeoutSec == 0 && s.TLSMinVersion == "" && s.HTTPDefaultProtocol == "" && len(s.ScopeInclude) == 0 && len(s.ScopeExclude) == 0 && len(s.UpstreamProxyRules) == 0 && len(s.DNSOverrides) == 0 && s.EditorFontSize == 0 && s.EditorWrapText == "" {
		return Settings{}, errors.New("settings file has no recognised dkproxy settings")
	}
	saved, err := a.SaveSettings(s)
	if err != nil {
		return Settings{}, err
	}
	return saved, nil
}

// ExportSettings writes the current settings to an explicit path and returns them.
func (a *App) ExportSettings(path string) (Settings, error) { return a.exportSettingsFile(path) }

// ImportSettings loads and applies settings from an explicit path (validated + normalised).
func (a *App) ImportSettings(path string) (Settings, error) { return a.importSettingsFile(path) }

// ResetSettings restores the built-in default settings and persists them.
func (a *App) ResetSettings() (Settings, error) {
	if _, _, _, err := a.refs(); err != nil {
		return Settings{}, err
	}
	return a.SaveSettings(defaultSettings())
}

// SaveSettingsDialog prompts for a JSON path with the native save dialog, then exports settings.
func (a *App) SaveSettingsDialog() (string, error) {
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	path, err := a.wailsApp.Dialog.SaveFile().
		SetMessage("Save dkproxy settings").
		SetFilename("dkproxy-settings.json").
		AddFilter("JSON", "*.json").
		PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(path) == "" {
		return "", errors.New("cancelled")
	}
	if _, err := a.exportSettingsFile(path); err != nil {
		return "", err
	}
	return path, nil
}

// LoadSettingsDialog prompts for a JSON settings file with the native open dialog, then imports
// and applies it (validation errors are returned to the caller without changing settings).
func (a *App) LoadSettingsDialog() (Settings, error) {
	if a.wailsApp == nil {
		return Settings{}, errors.New("native dialog not ready")
	}
	path, err := a.wailsApp.Dialog.OpenFile().
		SetTitle("Load dkproxy settings").
		CanChooseFiles(true).
		CanChooseDirectories(false).
		AddFilter("JSON", "*.json").
		PromptForSingleSelection()
	if err != nil {
		return Settings{}, err
	}
	if strings.TrimSpace(path) == "" {
		return Settings{}, errors.New("cancelled")
	}
	return a.importSettingsFile(path)
}
