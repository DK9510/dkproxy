package main

import (
	"encoding/json"
	"testing"
)

// TestDisplaySettingsNormalize covers R61: Settings → User interface → Display fields
// (menu/UI font size 11–14 px default 12, table zebra "on"/"off" default "on") and their
// normalisation / JSON round-trip / safe defaults for older stored settings.
func TestDisplaySettingsNormalize(t *testing.T) {
	def := defaultSettings()
	if def.UIFontSize != 12 || def.TableZebra != "on" {
		t.Fatalf("display defaults wrong: uiFontSize=%d tableZebra=%q", def.UIFontSize, def.TableZebra)
	}
	// Zero-value Settings (older stored JSON without the new fields) normalises to the defaults.
	got := normalizeSettings(Settings{})
	if got.UIFontSize != 12 || got.TableZebra != "on" {
		t.Fatalf("zero Settings should normalise to display defaults: uiFontSize=%d tableZebra=%q", got.UIFontSize, got.TableZebra)
	}
	for _, tc := range []struct{ in, want int }{{11, 11}, {12, 12}, {13, 13}, {14, 14}, {0, 12}, {10, 12}, {15, 12}, {99, 12}, {-3, 12}} {
		if g := normalizeSettings(Settings{UIFontSize: tc.in}); g.UIFontSize != tc.want {
			t.Fatalf("UIFontSize %d normalised to %d, want %d", tc.in, g.UIFontSize, tc.want)
		}
	}
	if g := normalizeSettings(Settings{TableZebra: "off"}); g.TableZebra != "off" {
		t.Fatalf("tableZebra off should be preserved, got %q", g.TableZebra)
	}
	if g := normalizeSettings(Settings{TableZebra: "weird"}); g.TableZebra != "on" {
		t.Fatalf("unknown tableZebra should fall back to on, got %q", g.TableZebra)
	}
	// JSON round-trip.
	b, err := json.Marshal(normalizeSettings(Settings{UIFontSize: 14, TableZebra: "off"}))
	if err != nil {
		t.Fatal(err)
	}
	var back Settings
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	if back.UIFontSize != 14 || back.TableZebra != "off" {
		t.Fatalf("display settings JSON round-trip wrong: %+v", back)
	}
	// Old stored JSON (no display fields) → defaults after normalisation.
	var old Settings
	if err := json.Unmarshal([]byte(`{"proxyHost":"127.0.0.1","proxyPort":8080,"editorFontSize":11.5}`), &old); err != nil {
		t.Fatal(err)
	}
	old = normalizeSettings(old)
	if old.UIFontSize != 12 || old.TableZebra != "on" || old.EditorFontSize != 11.5 {
		t.Fatalf("old stored settings should gain display defaults: uiFontSize=%d tableZebra=%q editorFontSize=%v", old.UIFontSize, old.TableZebra, old.EditorFontSize)
	}
}
