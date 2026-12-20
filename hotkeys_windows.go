//go:build windows

package main

// R79 P3 — Ctrl+Shift+I has to reach dkproxy, but the shipping build hosts the UI in a Chromium app
// window and Chrome claims Ctrl+Shift+I for DevTools: it is a browser-level accelerator, so the
// page never gets the keydown and cannot cancel it. dkproxy therefore watches the combo itself with
// a low-level keyboard hook, but only while its own app window is the foreground window: the combo
// is swallowed and the "Go to Intruder" command is emitted over the same "dkproxy:menu" event the
// native menu and the hotkey dispatcher use. Every other keystroke — and Ctrl+Shift+I while any
// other window is in front — is passed straight through to Windows unchanged.

import (
	"os"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

var (
	modUser32Hook         = syscall.NewLazyDLL("user32.dll")
	procSetWindowsHook    = modUser32Hook.NewProc("SetWindowsHookExW")
	procUnhookWindowsHook = modUser32Hook.NewProc("UnhookWindowsHookEx")
	procCallNextHook      = modUser32Hook.NewProc("CallNextHookEx")
	procGetMessageHook    = modUser32Hook.NewProc("GetMessageW")
	procForegroundWnd     = modUser32Hook.NewProc("GetForegroundWindow")
	procAsyncKeyState     = modUser32Hook.NewProc("GetAsyncKeyState")
)

const (
	whKeyboardLL  = 13 // WH_KEYBOARD_LL
	wmKeyDownHook = 0x0100
	wmKeyUpHook   = 0x0101
	wmSysKeyDown  = 0x0104
	wmSysKeyUp    = 0x0105
	vkI           = 0x49
	vkControlHook = 0x11
	vkShiftHook   = 0x10
	vkMenuHook    = 0x12
	// goIntruderMenuAction is the Command-Palette id for "Go to Intruder" as a menu action.
	goIntruderMenuAction = "cmd:go-intruder"
	appWindowTitle       = "dkproxy"
)

// kbdllHookStruct mirrors KBDLLHOOKSTRUCT.
type kbdllHookStruct struct {
	VkCode    uint32
	ScanCode  uint32
	Flags     uint32
	Time      uint32
	ExtraInfo uintptr
}

// hookState is only touched from the hook callback (which runs on the hook thread) and the emit
// goroutine, so the flag lives here as a plain bool plus a buffered channel.
type hookState struct {
	a         *App
	swallowed bool
	emit      chan string
}

var appHook *hookState

// startAppHotkeyHook installs the Ctrl+Shift+I hook for the Chromium-host build. It is a no-op when
// DKPROXY_NO_HOTKEY_HOOK=1 (used to show the devtools behaviour the hook prevents).
func startAppHotkeyHook(a *App) {
	if strings.TrimSpace(os.Getenv("DKPROXY_NO_HOTKEY_HOOK")) == "1" || a == nil {
		return
	}
	st := &hookState{a: a, emit: make(chan string, 4)}
	appHook = st
	go func() {
		for action := range st.emit {
			if st.a.wailsApp != nil {
				st.a.wailsApp.Event.Emit(menuEventName, action)
			}
		}
	}()
	go func() {
		// The hook callback runs on the thread that installed it, and that thread must pump
		// messages: pin it, install, then run a message loop for the life of the process.
		runtime.LockOSThread()
		cb := syscall.NewCallback(hookProc)
		if setKeyboardHook(cb) == 0 {
			return
		}
		var msg [48]byte
		for {
			if r, _, _ := procGetMessageHook.Call(uintptr(unsafe.Pointer(&msg[0])), 0, 0, 0); int32(r) <= 0 {
				return
			}
		}
	}()
}

// hookProc is the WH_KEYBOARD_LL callback. Arguments arrive as uintptr/pointer sized values; it
// must stay fast because Windows calls it for every keystroke on the machine.
func hookProc(nCode int32, wParam uintptr, lParam unsafe.Pointer) uintptr {
	st := appHook
	if st == nil || int(nCode) < 0 || lParam == nil {
		return callNextHook(nCode, wParam, lParam)
	}
	switch wParam {
	case wmKeyUpHook, wmSysKeyUp:
		if st.swallowed {
			st.swallowed = false
			return 1 // swallow the release of a key we swallowed the press for
		}
		return callNextHook(nCode, wParam, lParam)
	case wmKeyDownHook, wmSysKeyDown:
	default:
		return callNextHook(nCode, wParam, lParam)
	}
	kb := (*kbdllHookStruct)(lParam)
	if !swallowCombo(wParam, kb.VkCode, ctrlShiftDown(), appWindowForeground()) {
		return callNextHook(nCode, wParam, lParam)
	}
	st.swallowed = true
	select {
	case st.emit <- goIntruderMenuAction:
	default: // a full queue means the UI is slow; never block a system-wide hook for it
	}
	return 1
}

// swallowCombo is the whole decision: the press of Ctrl+Shift+I (no Alt) while the dkproxy app
// window is in front. The inputs are parameters so the rule is testable without real input state.
func swallowCombo(wParam uintptr, vk uint32, ctrlShift, fgIsApp bool) bool {
	if wParam != wmKeyDownHook && wParam != wmSysKeyDown {
		return false
	}
	return vk == vkI && ctrlShift && fgIsApp
}

// setKeyboardHook installs the WH_KEYBOARD_LL hook on the calling thread (which must pump
// messages). Split out so a test can prove the hook really installs.
func setKeyboardHook(proc uintptr) uintptr {
	h, _, _ := procSetWindowsHook.Call(whKeyboardLL, proc, 0, 0)
	return h
}

func callNextHook(nCode int32, wParam uintptr, lParam unsafe.Pointer) uintptr {
	r, _, _ := procCallNextHook.Call(0, uintptr(nCode), wParam, uintptr(lParam))
	return r
}

// ctrlShiftDown reports Control+Shift held with Alt released (GetAsyncKeyState reads the keyboard
// state at the moment of the callback).
func ctrlShiftDown() bool {
	down := func(vk uintptr) bool {
		r, _, _ := procAsyncKeyState.Call(vk)
		return r&0x8000 != 0
	}
	return down(vkControlHook) && down(vkShiftHook) && !down(vkMenuHook)
}

// appWindowForeground reports whether the foreground window is the Chromium app window hosting the
// dkproxy UI.
func appWindowForeground() bool {
	fg, _, _ := procForegroundWnd.Call()
	if fg == 0 {
		return false
	}
	var pid uint32
	procGetWindowPID.Call(fg, uintptr(unsafe.Pointer(&pid)))
	buf := make([]uint16, 128)
	n, _, _ := procGetWindowTextW.Call(fg, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	title := ""
	if n > 0 {
		title = syscall.UTF16ToString(buf[:n])
	}
	return isAppWindow(pid, uint32(os.Getpid()), title)
}

// isAppWindow reports whether a window is the dkproxy UI: another process, titled exactly
// "dkproxy". A browser tab reads "<page> - Google Chrome", so the match cannot catch the user's
// normal browsing window and the hook never touches it.
func isAppWindow(pid, myPid uint32, title string) bool {
	return pid != 0 && pid != myPid && strings.EqualFold(title, appWindowTitle)
}
