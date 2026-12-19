package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// windowState is the persisted desktop window geometry (app-level, not per project).
type windowState struct {
	X         int  `json:"x"`
	Y         int  `json:"y"`
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	Maximised bool `json:"maximised"`
	HasXY     bool `json:"hasXY"`
}

const (
	defaultWindowWidth  = 1440
	defaultWindowHeight = 900
	minWindowWidth      = 620
	minWindowHeight     = 560
)

// windowStatePath returns the app-level window state file (next to projects/ in the app config dir).
func windowStatePath() string {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return ""
	}
	return filepath.Join(dir, "dkproxy", "window-state.json")
}

func sanitizeWindowState(st windowState) windowState {
	if st.Width < minWindowWidth || st.Width > 6000 {
		st.Width = defaultWindowWidth
	}
	if st.Height < minWindowHeight || st.Height > 4000 {
		st.Height = defaultWindowHeight
	}
	// Keep the window on a plausible desktop; absurd coordinates mean a removed monitor.
	if st.X < -20000 || st.X > 20000 || st.Y < -20000 || st.Y > 20000 {
		st.X, st.Y, st.HasXY = 0, 0, false
	}
	return st
}

// loadWindowState reads and validates the persisted state. ok is false when there is no usable
// file (missing, malformed, or invalid dimensions), in which case callers use defaults/centering.
func loadWindowState(path string) (windowState, bool) {
	empty := windowState{Width: defaultWindowWidth, Height: defaultWindowHeight}
	if path == "" {
		return empty, false
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return empty, false
	}
	var st windowState
	if err := json.Unmarshal(b, &st); err != nil {
		return empty, false
	}
	// Reject files that don't actually carry usable dimensions (e.g. "{}").
	if st.Width == 0 || st.Height == 0 {
		return empty, false
	}
	st = sanitizeWindowState(st)
	if st.X == 0 && st.Y == 0 && !st.HasXY {
		// Old/simple state without an explicit position: center rather than pin to 0,0.
		st.X, st.Y = 0, 0
	}
	return st, true
}

// saveWindowState atomically-ish writes the state (temp file + rename). Parent dir is created.
func saveWindowState(path string, st windowState) error {
	if path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
