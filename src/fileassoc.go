package main

// R79 P1 — who may claim the .dk file association.
//
// Only the shipped desktop binary (dkproxy.exe) registers itself as the handler for .dk project
// files; the server harness (dkproxy-server.exe), the test binary (dkproxy.test.exe) and any other
// name must never take the extension over. DKPROXY_NO_FILEASSOC=1 opts out entirely.

import (
	"os"
	"strings"
)

// shouldRegisterAssociation reports whether the executable at exePath should register itself as
// the handler for .dk files.
func shouldRegisterAssociation(exePath string) bool {
	if strings.TrimSpace(exePath) == "" {
		return false
	}
	if os.Getenv("DKPROXY_NO_FILEASSOC") == "1" {
		return false
	}
	return strings.EqualFold(exeName(exePath), "dkproxy.exe")
}

// exeName returns the last path element of exePath. Both separators are honoured so the check is
// host-independent (filepath.Base on Linux/macOS does not split a Windows path, which made the
// shipped-name rule unreadable off Windows).
func exeName(exePath string) string {
	if i := strings.LastIndexAny(exePath, `\/`); i >= 0 {
		return exePath[i+1:]
	}
	return exePath
}
