package main

// R78 B4 (P1-14) tests: the small Settings pages whose behaviour exists —
// Tools → Comparer (linked scrolling default), Tools → Sequencer (capture defaults) and
// User interface → Performance (memory meter).

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestB4SettingsDefaultsAndClamp(t *testing.T) {
	d := defaultSettings()
	if d.ComparerSyncScrollDefault {
		t.Error("comparerSyncScrollDefault must stay false — that is the documented fresh-draft default")
	}
	if d.SequencerCaptureThreads != 1 {
		t.Errorf("sequencerCaptureThreads should default to 1, got %d", d.SequencerCaptureThreads)
	}
	if d.SequencerCaptureThrottleMs != 0 {
		t.Errorf("sequencerCaptureThrottleMs should default to 0, got %d", d.SequencerCaptureThrottleMs)
	}
	if !d.ShowMemoryMeter {
		t.Error("showMemoryMeter should default to true")
	}
	// normalizeSettings clamps to the range live capture honours.
	z := normalizeSettings(Settings{SequencerCaptureThreads: 0, SequencerCaptureThrottleMs: -5})
	if z.SequencerCaptureThreads != 1 || z.SequencerCaptureThrottleMs != 0 {
		t.Errorf("low clamps wrong: threads=%d throttle=%d", z.SequencerCaptureThreads, z.SequencerCaptureThrottleMs)
	}
	h := normalizeSettings(Settings{SequencerCaptureThreads: 99, SequencerCaptureThrottleMs: 999999})
	if h.SequencerCaptureThreads != 16 || h.SequencerCaptureThrottleMs != 60000 {
		t.Errorf("high clamps wrong: threads=%d throttle=%d", h.SequencerCaptureThreads, h.SequencerCaptureThrottleMs)
	}
}

func TestComparerDraftUsesSyncScrollDefault(t *testing.T) {
	eng, store, ca := testEngine(t, normalizeSettings(defaultSettings()))
	app := &App{store: store, engine: eng, ca: ca}

	// A fresh project has no saved draft: it keeps the historical default (off).
	d, err := app.GetComparerDraft()
	if err != nil {
		t.Fatalf("GetComparerDraft: %v", err)
	}
	if d.SyncScroll {
		t.Error("a fresh draft should start with linked scrolling off, as before")
	}

	// Turning the setting on changes what a fresh draft starts with.
	s := normalizeSettings(eng.Settings())
	s.ComparerSyncScrollDefault = true
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	d, _ = app.GetComparerDraft()
	if !d.SyncScroll {
		t.Error("fresh draft should follow comparerSyncScrollDefault=true")
	}

	// A saved draft keeps its own choice, whatever the default says.
	if _, err := app.SaveComparerDraft(ComparerDraft{Left: "a\nb", Right: "a\nc", Mode: "lines", SyncScroll: false}); err != nil {
		t.Fatalf("SaveComparerDraft: %v", err)
	}
	d, _ = app.GetComparerDraft()
	if d.SyncScroll {
		t.Error("a saved draft must keep its own syncScroll value, not the default")
	}
}

func TestSequencerCaptureUsesSettingsDefaults(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"token":"abcdef0123456789"}`)
	}))
	defer origin.Close()
	eng, store, ca := testEngine(t, normalizeSettings(defaultSettings()))
	app := &App{store: store, engine: eng, ca: ca}

	req := SequencerCaptureRequest{URL: origin.URL + "/token", Method: "GET", TokenRegex: `"token":"([a-f0-9]+)"`, Count: 2}

	// Default throttle is 0: capture finishes quickly.
	start := time.Now()
	res := app.CaptureSequencerTokens(req)
	fast := time.Since(start)
	if res.Error != "" {
		t.Fatalf("capture failed: %s", res.Error)
	}
	if len(res.Tokens) != 2 {
		t.Fatalf("captured %d tokens, want 2", len(res.Tokens))
	}
	if fast > 400*time.Millisecond {
		t.Errorf("capture without a throttle took %v — expected it to be fast", fast)
	}

	// With a throttle default in Settings, a request that does not set one inherits it.
	s := normalizeSettings(eng.Settings())
	s.SequencerCaptureThrottleMs = 120
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	start = time.Now()
	res2 := app.CaptureSequencerTokens(req)
	slow := time.Since(start)
	if res2.Error != "" {
		t.Fatalf("capture with throttle failed: %s", res2.Error)
	}
	if slow-fast < 80*time.Millisecond {
		t.Errorf("throttle default was not applied: %v without vs %v with a 120 ms default", fast, slow)
	}

	// An explicit request throttle still wins over the default.
	req3 := req
	req3.ThrottleMs = 1
	start = time.Now()
	if out := app.CaptureSequencerTokens(req3); out.Error != "" {
		t.Fatalf("capture with explicit throttle failed: %s", out.Error)
	}
	if explicit := time.Since(start); explicit > slow {
		t.Errorf("an explicit throttle of 1 ms should beat the 120 ms default: explicit=%v default=%v", explicit, slow)
	}
}

func TestB4SettingsRoundTrip(t *testing.T) {
	eng, store, ca := testEngine(t, normalizeSettings(defaultSettings()))
	app := &App{store: store, engine: eng, ca: ca}

	s := normalizeSettings(eng.Settings())
	s.ComparerSyncScrollDefault = true
	s.SequencerCaptureThreads = 4
	s.SequencerCaptureThrottleMs = 250
	s.ShowMemoryMeter = false
	if _, err := app.SaveSettings(s); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	got := normalizeSettings(app.GetSettings())
	if !got.ComparerSyncScrollDefault || got.SequencerCaptureThreads != 4 || got.SequencerCaptureThrottleMs != 250 || got.ShowMemoryMeter {
		t.Fatalf("settings did not round-trip: %+v", got)
	}
	// R79 P51 — these are global (user) settings now: persisted in the shared settings file, not in
	// the project database. A fresh engine reading the same global file sees them again.
	raw, _, err := store.GetSetting("settings")
	if err != nil {
		t.Fatalf("settings row read: %v", err)
	}
	if strings.Contains(raw, "sequencerCaptureThreads") {
		t.Fatalf("a global-only section must not be stored in the project row: %s", raw)
	}
	shared, ok := loadGlobalSettings()
	if !ok {
		t.Fatal("global settings file was not written")
	}
	reloaded := normalizeSettings(shared)
	if reloaded.SequencerCaptureThreads != 4 || reloaded.SequencerCaptureThrottleMs != 250 || reloaded.ShowMemoryMeter || !reloaded.ComparerSyncScrollDefault {
		t.Fatalf("global settings lost the B4 fields: %+v", reloaded)
	}
}
