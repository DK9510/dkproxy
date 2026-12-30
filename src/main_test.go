package main

import (
	"os"
	"testing"
)

// R79 P51 — the shared settings now live in <config dir>/dkproxy/settings.json, so a test that calls
// App.SaveSettings would otherwise rewrite the developer's real global settings (and the project
// registry next to it). TestMain points the config directory at a throwaway folder for the whole
// test binary; a test that needs its own directory still overrides APPDATA with t.Setenv.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "dkproxy-test-config-")
	if err == nil {
		_ = os.Setenv("APPDATA", dir)
		_ = os.Setenv("XDG_CONFIG_HOME", dir)
	}
	code := m.Run()
	if err == nil {
		_ = os.RemoveAll(dir)
	}
	os.Exit(code)
}
