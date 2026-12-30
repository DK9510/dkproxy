package main

// R79 P1 — who may claim the .dk file association.
//
// Only the shipped desktop binary (dkproxy.exe) registers itself as the handler for .dk project
// files; the server harness (dkproxy-server.exe), the test binary (dkproxy.test.exe) and any other
// name must never take the extension over. DKPROXY_NO_FILEASSOC=1 opts out entirely.

import (
	"os"
	"path/filepath"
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
	return strings.EqualFold(filepath.Base(exePath), "dkproxy.exe")
}
