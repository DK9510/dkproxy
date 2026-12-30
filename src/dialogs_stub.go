//go:build !windows

package main

import "errors"

// nativePickDialog is only implemented on Windows (dialogs_windows.go). The Chromium-host build is
// Windows-only, so this stub just reports the gap rather than pretending to have a picker.
func nativePickDialog(fd fileDialog) (string, error) {
	return "", errors.New("no native file dialog on this platform")
}
