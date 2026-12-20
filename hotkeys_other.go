//go:build !windows

package main

// startAppHotkeyHook has no work outside Windows: the Chromium-host build that needs it is
// Windows-only (hotkeys_windows.go holds the WH_KEYBOARD_LL implementation).
func startAppHotkeyHook(a *App) {}
