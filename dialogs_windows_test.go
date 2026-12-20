//go:build windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"unsafe"
)

func TestDialogOptions(t *testing.T) {
	open := dialogOptions(0, fileDialog{Title: "open"})
	if open&fosFileMustExist == 0 {
		t.Errorf("an open dialog must require an existing file: 0x%08X", open)
	}
	if open&fosPickFolders != 0 || open&fosOverwritePrompt != 0 {
		t.Errorf("an open dialog must not set folder/save flags: 0x%08X", open)
	}
	if open&(fosForceFileSystem|fosPathMustExist) != fosForceFileSystem|fosPathMustExist {
		t.Errorf("every dialog needs a real path: 0x%08X", open)
	}

	folder := dialogOptions(0, fileDialog{Title: "folder", Folder: true})
	if folder&fosPickFolders == 0 {
		t.Errorf("a folder picker must set FOS_PICKFOLDERS: 0x%08X", folder)
	}
	if folder&fosFileMustExist != 0 {
		t.Errorf("a folder picker must not require a file: 0x%08X", folder)
	}

	save := dialogOptions(0, fileDialog{Title: "save", Save: true})
	if save&fosOverwritePrompt == 0 {
		t.Errorf("a save dialog must prompt before overwriting: 0x%08X", save)
	}
	if save&fosPickFolders != 0 {
		t.Errorf("a save dialog must not be a folder picker: 0x%08X", save)
	}

	// The dialog's own defaults (passed in) survive.
	if got := dialogOptions(0x00000100, fileDialog{}); got&0x00000100 == 0 {
		t.Errorf("existing options were dropped: 0x%08X", got)
	}
}

// TestComCreatesFileDialogObjects proves the CLSIDs / IIDs and the vtable plumbing: the objects
// are created and IFileDialog::GetOptions answers. A wrong GUID would fail here with
// E_NOINTERFACE, not only when a user clicks Browse.
func TestComCreatesFileDialogObjects(t *testing.T) {
	done, err := comInit()
	if err != nil {
		t.Fatalf("COM init: %v", err)
	}
	defer done()
	for _, save := range []bool{false, true} {
		dlg, err := newFileDialogCOM(save)
		if err != nil {
			t.Fatalf("create file dialog (save=%v): %v", save, err)
		}
		var opts uint32
		if hr := comCallHR(dlg, 10, uintptr(unsafe.Pointer(&opts))); hr < 0 {
			comRelease(dlg)
			t.Fatalf("IFileDialog::GetOptions (save=%v) failed: 0x%08X", save, uint32(hr))
		}
		if opts == 0 {
			t.Errorf("IFileDialog::GetOptions returned 0 options (save=%v)", save)
		}
		comRelease(dlg)
	}
}

// TestShellItemRoundTrip covers the start-folder item and the result path resolution.
func TestShellItemRoundTrip(t *testing.T) {
	done, err := comInit()
	if err != nil {
		t.Fatalf("COM init: %v", err)
	}
	defer done()
	want := filepath.Clean(os.TempDir())
	item, err := shellItemFromPath(want)
	if err != nil {
		t.Fatalf("start folder item: %v", err)
	}
	defer comRelease(item)
	got, err := shellItemPath(item)
	if err != nil {
		t.Fatalf("resolve item path: %v", err)
	}
	if !strings.EqualFold(filepath.Clean(got), want) {
		t.Errorf("shell item path = %q, want %q", got, want)
	}
}

func TestUTF16PtrToString(t *testing.T) {
	if got := utf16PtrToString(nil); got != "" {
		t.Errorf("nil pointer should read empty, got %q", got)
	}
	p, err := syscall.UTF16PtrFromString(`D:\dkproxy\projects\att`)
	if err != nil {
		t.Fatalf("pointer: %v", err)
	}
	if got := utf16PtrToString(p); got != `D:\dkproxy\projects\att` {
		t.Errorf("utf16PtrToString = %q", got)
	}
}

// TestPickDialogNeedsAnApp keeps the headless contract: no app, no dialog attempt.
func TestPickDialogNeedsAnApp(t *testing.T) {
	a := &App{}
	if _, err := a.pickDialog(fileDialog{Title: "x", Folder: true}); err != errDialogNotReady {
		t.Fatalf("pickDialog without an app = %v, want %v", err, errDialogNotReady)
	}
}
