//go:build windows

package main

import (
	"runtime"
	"syscall"
	"testing"
	"unsafe"
)

// TestSwallowCombo pins the hook rule: only the press of Ctrl+Shift+I (no Alt) while the dkproxy
// app window is in front is swallowed. Everything else — including the same combo in any other
// window — has to pass straight through to Windows.
func TestSwallowCombo(t *testing.T) {
	if !swallowCombo(wmKeyDownHook, vkI, true, true) {
		t.Error("Ctrl+Shift+I in the dkproxy window must be swallowed")
	}
	if !swallowCombo(wmSysKeyDown, vkI, true, true) {
		t.Error("a system key down of Ctrl+Shift+I must be swallowed too")
	}
	cases := []struct {
		name     string
		wParam   uintptr
		vk       uint32
		ctrlShif bool
		fgApp    bool
	}{
		{"other window in front", wmKeyDownHook, vkI, true, false},
		{"no Ctrl+Shift", wmKeyDownHook, vkI, false, true},
		{"different key", wmKeyDownHook, 'J', true, true},
		{"key up", wmKeyUpHook, vkI, true, true},
		{"system key up", wmSysKeyUp, vkI, true, true},
	}
	for _, c := range cases {
		if swallowCombo(c.wParam, c.vk, c.ctrlShif, c.fgApp) {
			t.Errorf("%s: must not be swallowed", c.name)
		}
	}
}

// TestIsAppWindow pins which windows the hook considers dkproxy's own: another process titled
// exactly "dkproxy" — never our own process, never a browser window.
func TestIsAppWindow(t *testing.T) {
	if !isAppWindow(4242, 1000, "dkproxy") {
		t.Error("the Chromium app window (other pid, title dkproxy) must count as the app window")
	}
	if !isAppWindow(4242, 1000, "DKProxy") {
		t.Error("the title comparison should be case-insensitive")
	}
	if isAppWindow(1000, 1000, "dkproxy") {
		t.Error("our own process must never count as the app window")
	}
	if isAppWindow(4242, 1000, "dkproxy - Google Chrome") {
		t.Error("a browser window with a dkproxy tab must not count")
	}
	if isAppWindow(0, 1000, "dkproxy") {
		t.Error("no process means no app window")
	}
	if isAppWindow(4242, 1000, "") {
		t.Error("an untitled window must not count")
	}
}

// TestKeyboardHookInstalls proves SetWindowsHookEx(WH_KEYBOARD_LL) succeeds from this binary — the
// hook mechanism the Chromium-host build relies on to keep Ctrl+Shift+I away from Chrome.
func TestKeyboardHookInstalls(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	cb := syscall.NewCallback(func(nCode int32, wParam uintptr, lParam unsafe.Pointer) uintptr {
		return 0
	})
	h := setKeyboardHook(cb)
	if h == 0 {
		t.Fatalf("SetWindowsHookEx(WH_KEYBOARD_LL) failed: %v", syscall.GetLastError())
	}
	if r, _, err := procUnhookWindowsHook.Call(h); r == 0 {
		t.Errorf("UnhookWindowsHookEx failed: %v", err)
	}
}
