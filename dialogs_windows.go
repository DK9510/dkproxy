//go:build windows

package main

// R79 P2 — the Windows file dialogs behind pickDialog.
//
// The shipping build runs Wails in server mode, where its dialog service is a stub that fails with
// "file dialogs not available in server mode". dkproxy opens the OS dialog itself instead, through
// the Vista+ IFileOpenDialog / IFileSaveDialog COM interfaces (a folder picker is the open dialog
// with FOS_PICKFOLDERS). No Wails window is involved, so it behaves the same in the WebView2 build
// and in the Chromium-host build.

import (
	"fmt"
	"os"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	modOle32             = syscall.NewLazyDLL("ole32.dll")
	procCoInitEx         = modOle32.NewProc("CoInitializeEx")
	procCoUninit         = modOle32.NewProc("CoUninitialize")
	procCoCreateInst     = modOle32.NewProc("CoCreateInstance")
	procCoTaskMemFree    = modOle32.NewProc("CoTaskMemFree")
	modShell32Dlg        = syscall.NewLazyDLL("shell32.dll")
	procSHCreateItem     = modShell32Dlg.NewProc("SHCreateItemFromParsingName")
	modUser32Dlg         = syscall.NewLazyDLL("user32.dll")
	procEnumWindowsDlg   = modUser32Dlg.NewProc("EnumWindows")
	procGetWindowTextW   = modUser32Dlg.NewProc("GetWindowTextW")
	procGetWindowPID     = modUser32Dlg.NewProc("GetWindowThreadProcessId")
	procIsWindowVisible  = modUser32Dlg.NewProc("IsWindowVisible")
	procSetWindowPosDlg  = modUser32Dlg.NewProc("SetWindowPos")
	procSetWindowLongPtr = modUser32Dlg.NewProc("SetWindowLongPtrW")
	procSetForegroundW   = modUser32Dlg.NewProc("SetForegroundWindow")
)

var (
	clsidFileOpenDialog = syscall.GUID{Data1: 0xDC1C5A9C, Data2: 0xE88A, Data3: 0x4DDE, Data4: [8]byte{0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7}}
	clsidFileSaveDialog = syscall.GUID{Data1: 0xC0B4E2F3, Data2: 0xBA21, Data3: 0x4773, Data4: [8]byte{0x8D, 0xBA, 0x33, 0x5E, 0xC9, 0x46, 0xEB, 0x8B}}
	iidIFileOpenDialog  = syscall.GUID{Data1: 0xD57C7288, Data2: 0xD4AD, Data3: 0x4768, Data4: [8]byte{0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60}}
	iidIFileSaveDialog  = syscall.GUID{Data1: 0x84BCCD23, Data2: 0x5FDE, Data3: 0x4CDB, Data4: [8]byte{0xAE, 0xA4, 0xAF, 0x64, 0xB8, 0x3D, 0x78, 0xAB}}
	iidIShellItem       = syscall.GUID{Data1: 0x43826D1E, Data2: 0xE718, Data3: 0x42EE, Data4: [8]byte{0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE}}
)

// IFileDialog::SetOptions flags (shobjidl_core.h).
const (
	fosOverwritePrompt  = 0x00000002
	fosNoChangeDir      = 0x00000008
	fosPickFolders      = 0x00000020
	fosForceFileSystem  = 0x00000040
	fosPathMustExist    = 0x00000800
	fosFileMustExist    = 0x00001000
	fosNoReadOnlyReturn = 0x00008000
	fosDontAddToRecent  = 0x02000000
)

// hresults returned by IFileDialog::Show and friends.
const (
	hrErrorCancelled   = 0x800704C7 // HRESULT_FROM_WIN32(ERROR_CANCELLED)
	hrChangedMode      = 0x80010106 // RPC_E_CHANGED_MODE
	sigdnFileSysPath   = 0x80058000
	coinitApartment    = 0x2
	clsctxInProcServer = 0x1
	swpNoSize          = 0x0001
	swpNoMove          = 0x0002
	swpNoActivate      = 0x0010
	swpShowWindow      = 0x0040
)

// comdlgFilterSpec mirrors COMDLG_FILTERSPEC.
type comdlgFilterSpec struct {
	name *uint16
	spec *uint16
}

// nativePickDialog shows the OS dialog described by fd and returns the chosen path ("" when the
// user cancelled).
func nativePickDialog(fd fileDialog) (string, error) {
	done, err := comInit()
	if err != nil {
		return "", err
	}
	defer done()

	dlg, err := newFileDialogCOM(fd.Save)
	if err != nil {
		return "", err
	}
	defer comRelease(dlg)

	// The default options already say "real file system, path must exist"; add the mode.
	var opts uint32
	if hr := comCallHR(dlg, 10, uintptr(unsafe.Pointer(&opts))); hr < 0 {
		return "", hresultError("dialog: read options", uint32(hr))
	}
	if hr := comCallHR(dlg, 9, uintptr(dialogOptions(opts, fd))); hr < 0 {
		return "", hresultError("dialog: set options", uint32(hr))
	}

	// Everything handed to the dialog as a string must stay alive until Show returns.
	var keep []any
	keepUTF16 := func(s string) *uint16 {
		p, err := syscall.UTF16PtrFromString(s)
		if err != nil {
			return nil
		}
		keep = append(keep, p)
		return p
	}
	if p := keepUTF16(fd.Title); p != nil {
		comCallHR(dlg, 17, uintptr(unsafe.Pointer(p))) // SetTitle
	}
	if !fd.Folder && fd.FilterName != "" && fd.Pattern != "" {
		filters := []comdlgFilterSpec{{name: keepUTF16(fd.FilterName), spec: keepUTF16(fd.Pattern)}}
		comCallHR(dlg, 4, 1, uintptr(unsafe.Pointer(&filters[0]))) // SetFileTypes
		runtime.KeepAlive(filters)
	}
	if fd.StartDir != "" {
		if item, err := shellItemFromPath(fd.StartDir); err == nil {
			comCallHR(dlg, 12, uintptr(item)) // SetFolder
			comRelease(item)
		}
	}
	if fd.Save && fd.Filename != "" {
		if p := keepUTF16(fd.Filename); p != nil {
			comCallHR(dlg, 15, uintptr(unsafe.Pointer(p))) // SetFileName
		}
	}

	// Show is modal: it returns when the user picks a file or closes the dialog. A background poll
	// lifts the dialog above the Chromium app window — a process that is not foreground gets its
	// window created behind the foreground one otherwise.
	stop := make(chan struct{})
	go liftOwnWindow(fd.Title, stop)
	hr := comCallHR(dlg, 3, 0) // Show(0): no owner window; the poll above handles stacking
	close(stop)
	runtime.KeepAlive(keep)
	if uint32(hr) == hrErrorCancelled {
		return "", nil
	}
	if hr < 0 {
		return "", hresultError("dialog: show", uint32(hr))
	}

	var item unsafe.Pointer
	if hr := comCallHR(dlg, 20, uintptr(unsafe.Pointer(&item))); hr < 0 {
		return "", hresultError("dialog: read the result", uint32(hr))
	}
	if item == nil {
		return "", nil
	}
	defer comRelease(item)
	return shellItemPath(item)
}

// liftOwnWindow waits for the dialog window (same process, matching title), makes the dkproxy app
// window its owner and raises it. The UI lives in a Chromium window (another process), so the
// dialog dkproxy creates is not owned by anything and Windows stacks it behind the front window:
// owning it to the app window puts the picker on top of the app, where the click came from.
func liftOwnWindow(title string, stop <-chan struct{}) {
	pid := uint32(os.Getpid())
	for i := 0; i < 50; i++ {
		select {
		case <-stop:
			return
		default:
		}
		if hwnd := ownWindowByTitle(pid, title); hwnd != 0 {
			if host := hostWindow(); host != 0 {
				procSetWindowLongPtr.Call(hwnd, ^uintptr(7) /* GWLP_HWNDPARENT = -8 */, host)
			}
			procSetWindowPosDlg.Call(hwnd, ^uintptr(1) /* HWND_NOTOPMOST = -2 */, 0, 0, 0, 0,
				swpNoSize|swpNoMove|swpShowWindow)
			procSetForegroundW.Call(hwnd)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// hostWindow finds the Chromium app window hosting dkproxy's UI: a visible top-level window of
// another process titled "dkproxy" (the app window's title; a browser tab would be "<page> - ...").
func hostWindow() uintptr {
	pid := uint32(os.Getpid())
	var found uintptr
	cb := syscall.NewCallback(func(hwnd syscall.Handle, lparam uintptr) uintptr {
		var wpid uint32
		procGetWindowPID.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&wpid)))
		if wpid == pid {
			return 1
		}
		if vis, _, _ := procIsWindowVisible.Call(uintptr(hwnd)); vis == 0 {
			return 1
		}
		buf := make([]uint16, 260)
		n, _, _ := procGetWindowTextW.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if n > 0 && strings.EqualFold(syscall.UTF16ToString(buf[:n]), "dkproxy") {
			found = uintptr(hwnd)
			return 0
		}
		return 1
	})
	procEnumWindowsDlg.Call(cb, 0)
	return found
}

func ownWindowByTitle(pid uint32, title string) uintptr {
	var found uintptr
	cb := syscall.NewCallback(func(hwnd syscall.Handle, lparam uintptr) uintptr {
		var wpid uint32
		procGetWindowPID.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&wpid)))
		if wpid != pid {
			return 1
		}
		if vis, _, _ := procIsWindowVisible.Call(uintptr(hwnd)); vis == 0 {
			return 1
		}
		buf := make([]uint16, 260)
		n, _, _ := procGetWindowTextW.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if n > 0 && syscall.UTF16ToString(buf[:n]) == title {
			found = uintptr(hwnd)
			return 0
		}
		return 1
	})
	procEnumWindowsDlg.Call(cb, 0)
	return found
}

// dialogOptions folds the mode into the dialog's existing options. A folder picker is the open
// dialog with FOS_PICKFOLDERS; a save dialog prompts before overwriting.
func dialogOptions(opts uint32, fd fileDialog) uint32 {
	opts |= fosForceFileSystem | fosPathMustExist | fosNoChangeDir | fosDontAddToRecent
	switch {
	case fd.Folder:
		opts |= fosPickFolders
	case fd.Save:
		opts |= fosOverwritePrompt | fosNoReadOnlyReturn
	default:
		opts |= fosFileMustExist
	}
	return opts
}

// comInit pins this goroutine to its own STA thread for the COM dialog and returns the undo.
func comInit() (func(), error) {
	runtime.LockOSThread()
	hr, _, _ := procCoInitEx.Call(0, coinitApartment)
	if int32(hr) >= 0 {
		return func() { procCoUninit.Call(); runtime.UnlockOSThread() }, nil
	}
	if uint32(hr) == hrChangedMode {
		return runtime.UnlockOSThread, nil
	}
	runtime.UnlockOSThread()
	return nil, hresultError("dialog: COM init", uint32(hr))
}

// newFileDialogCOM creates the shell dialog object (IFileOpenDialog / IFileSaveDialog).
func newFileDialogCOM(save bool) (unsafe.Pointer, error) {
	clsid, iid := clsidFileOpenDialog, iidIFileOpenDialog
	if save {
		clsid, iid = clsidFileSaveDialog, iidIFileSaveDialog
	}
	var dlg unsafe.Pointer
	hr, _, _ := procCoCreateInst.Call(uintptr(unsafe.Pointer(&clsid)), 0,
		clsctxInProcServer, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&dlg)))
	if int32(hr) < 0 {
		return nil, hresultError("dialog: create the file dialog", uint32(hr))
	}
	return dlg, nil
}

// shellItemFromPath makes an IShellItem for a folder, for IFileDialog::SetFolder.
func shellItemFromPath(path string) (unsafe.Pointer, error) {
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	var item unsafe.Pointer
	hr, _, _ := procSHCreateItem.Call(uintptr(unsafe.Pointer(p)), 0,
		uintptr(unsafe.Pointer(&iidIShellItem)), uintptr(unsafe.Pointer(&item)))
	runtime.KeepAlive(p)
	if int32(hr) < 0 {
		return nil, hresultError("dialog: start folder", uint32(hr))
	}
	return item, nil
}

// shellItemPath resolves the chosen IShellItem to a file-system path.
func shellItemPath(item unsafe.Pointer) (string, error) {
	var p *uint16
	if hr := comCallHR(item, 5, uintptr(sigdnFileSysPath), uintptr(unsafe.Pointer(&p))); hr < 0 || p == nil {
		return "", hresultError("dialog: resolve the chosen path", uint32(hr))
	}
	defer procCoTaskMemFree.Call(uintptr(unsafe.Pointer(p)))
	return utf16PtrToString(p), nil
}

// comCallHR calls vtable method index on a COM interface pointer and returns its HRESULT. The
// interface pointer stays an unsafe.Pointer: its first word is the vtable pointer.
func comCallHR(obj unsafe.Pointer, index int, args ...uintptr) int32 {
	vtbl := *(*unsafe.Pointer)(obj)
	fn := *(*uintptr)(unsafe.Add(vtbl, uintptr(index)*unsafe.Sizeof(uintptr(0))))
	r1, _, _ := syscall.SyscallN(fn, append([]uintptr{uintptr(obj)}, args...)...)
	return int32(r1)
}

func comRelease(obj unsafe.Pointer) {
	if obj != nil {
		comCallHR(obj, 2) // IUnknown::Release
	}
}

func utf16PtrToString(p *uint16) string {
	if p == nil {
		return ""
	}
	n := 0
	for ptr := unsafe.Pointer(p); n < 32768; ptr = unsafe.Add(ptr, 2) {
		if *(*uint16)(ptr) == 0 {
			break
		}
		n++
	}
	return syscall.UTF16ToString(unsafe.Slice(p, n))
}

func hresultError(what string, hr uint32) error {
	return fmt.Errorf("%s failed (HRESULT 0x%08X)", what, hr)
}
