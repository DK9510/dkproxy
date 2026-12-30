package main

import (
	_ "embed"
	"fmt"
	"strings"
)

// R78 E1: the release version has ONE source of truth — the VERSION file at the repo root, which
// is embedded into the binary at compile time. The packaging metadata (build/windows/info.json,
// build/linux/nfpm/nfpm.yaml, build/darwin/Info*.plist) is checked against it by version_test.go,
// and ProjectVersion is what Health/ exports report. A build can still override it:
//
//	go build -ldflags "-X main.appVersion=0.3.0"
//
//go:embed VERSION
var versionFile string

// appVersion is the version this binary reports. It is a var (not a const) so -X can stamp it.
var appVersion = strings.TrimSpace(versionFile)

// handleVersionFlag prints the version and reports whether the process should exit right away.
// It runs before any Wails/Go backend startup, so `dkproxy --version` is instant and side-effect
// free (no window, no proxy listener, no store opened).
func handleVersionFlag(args []string) bool {
	for _, a := range args[1:] {
		switch a {
		case "--version", "-version", "-V":
			fmt.Printf("dkproxy %s\n", appVersion)
			return true
		}
	}
	return false
}
