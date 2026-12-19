package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowStateRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nested", "window-state.json")
	st := windowState{X: 120, Y: 90, Width: 1600, Height: 1000, Maximised: true, HasXY: true}
	if err := saveWindowState(path, st); err != nil {
		t.Fatal(err)
	}
	got, ok := loadWindowState(path)
	if !ok {
		t.Fatal("loadWindowState returned ok=false for a saved valid state")
	}
	if got != st {
		t.Fatalf("round trip mismatch: got %+v want %+v", got, st)
	}
	// overwrite
	st2 := windowState{X: -350, Y: 42, Width: 1280, Height: 860, HasXY: true}
	if err := saveWindowState(path, st2); err != nil {
		t.Fatal(err)
	}
	got2, ok := loadWindowState(path)
	if !ok || got2 != st2 {
		t.Fatalf("overwrite mismatch: ok=%v got=%+v want=%+v", ok, got2, st2)
	}
}

func TestWindowStateMissingOrMalformed(t *testing.T) {
	dir := t.TempDir()
	for name, file := range map[string]string{"missing": filepath.Join(dir, "nope.json"), "emptyobj": filepath.Join(dir, "empty.json"), "malformed": filepath.Join(dir, "bad.json")} {
		if name == "emptyobj" {
			_ = os.WriteFile(file, []byte("{}"), 0o644)
		}
		if name == "malformed" {
			_ = os.WriteFile(file, []byte("{not json"), 0o644)
		}
		st, ok := loadWindowState(file)
		if ok {
			t.Errorf("%s: expected ok=false, got %+v", name, st)
		}
		if st.Width != defaultWindowWidth || st.Height != defaultWindowHeight {
			t.Errorf("%s: defaults wrong: %+v", name, st)
		}
	}
	if _, ok := loadWindowState(""); ok {
		t.Error("empty path should not load")
	}
}

func TestWindowStateSanitize(t *testing.T) {
	st := sanitizeWindowState(windowState{X: 50, Y: 60, Width: 200, Height: 100, HasXY: true})
	if st.Width != defaultWindowWidth || st.Height != defaultWindowHeight {
		t.Errorf("out-of-range dimensions should fall back to defaults, got %+v", st)
	}
	if st.X != 50 || st.Y != 60 || !st.HasXY {
		t.Errorf("valid position should be kept, got %+v", st)
	}
	// A saved file with an off-screen position is sanitized on load: dimensions kept, position dropped.
	dir := t.TempDir()
	path := filepath.Join(dir, "off.json")
	_ = os.WriteFile(path, []byte(`{"x":999999,"y":-999999,"width":1500,"height":950,"maximised":false,"hasXY":true}`), 0o644)
	got, ok := loadWindowState(path)
	if !ok {
		t.Fatal("valid dimensions with off-screen position should still load")
	}
	if got.Width != 1500 || got.Height != 950 || got.HasXY || got.X != 0 || got.Y != 0 {
		t.Fatalf("off-screen state not sanitized: %+v", got)
	}
	// Width 1600/height 1000 valid; below min resets.
	if s := sanitizeWindowState(windowState{Width: minWindowWidth, Height: minWindowHeight}); s.Width != minWindowWidth || s.Height != minWindowHeight {
		t.Errorf("minimum valid size should be kept: %+v", s)
	}
}
