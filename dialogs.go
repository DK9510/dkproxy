package main

// R79 P2 — one dialog layer for every file/folder picker in the app.
//
// The Windows shipping build (-tags chromiumhost) runs Wails in server mode, where the Wails
// dialog service is a stub: every Dialog.OpenFile()/SaveFile() call fails with "file dialogs not
// available in server mode". dkproxy therefore opens the OS dialog itself on Windows
// (dialogs_windows.go); the Wails dialog stays in use for the WebView2 build.

import "errors"

// fileDialog describes one native file/folder dialog request.
type fileDialog struct {
	Title      string // window title (and the message line on a save dialog)
	StartDir   string // folder the dialog opens in
	Filename   string // default file name, save dialogs only
	FilterName string // filter label, e.g. "dkproxy project (*.dk)"
	Pattern    string // filter pattern, e.g. "*.dk"
	Folder     bool   // pick a folder instead of a file
	Save       bool   // save dialog instead of an open dialog
}

// errDialogNotReady is what a headless test sees: there is no app to own a dialog.
var errDialogNotReady = errors.New("native dialog not ready")

// pickDialog shows the OS dialog described by fd and returns the chosen path. An empty path with a
// nil error means the user cancelled — callers turn that into their own "cancelled" error.
func (a *App) pickDialog(fd fileDialog) (string, error) {
	if a.wailsApp == nil {
		return "", errDialogNotReady
	}
	if chromiumHost && !serverModeActive {
		return nativePickDialog(fd)
	}
	return a.wailsPickDialog(fd)
}

// wailsPickDialog is the WebView2-build path: the same request through the Wails dialog builders.
func (a *App) wailsPickDialog(fd fileDialog) (string, error) {
	if fd.Save {
		d := a.wailsApp.Dialog.SaveFile().SetMessage(fd.Title)
		if fd.Filename != "" {
			d = d.SetFilename(fd.Filename)
		}
		if fd.FilterName != "" && fd.Pattern != "" {
			d = d.AddFilter(fd.FilterName, fd.Pattern)
		}
		if fd.StartDir != "" {
			d = d.SetDirectory(fd.StartDir)
		}
		return d.PromptForSingleSelection()
	}
	d := a.wailsApp.Dialog.OpenFile().SetTitle(fd.Title)
	d = d.CanChooseFiles(!fd.Folder).CanChooseDirectories(fd.Folder).CanCreateDirectories(fd.Folder)
	if fd.FilterName != "" && fd.Pattern != "" {
		d = d.AddFilter(fd.FilterName, fd.Pattern)
	}
	if fd.StartDir != "" {
		d = d.SetDirectory(fd.StartDir)
	}
	return d.PromptForSingleSelection()
}
