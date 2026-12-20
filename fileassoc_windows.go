//go:build windows

package main

// R79 P1 — register .dk under HKCU\Software\Classes so double-clicking a project file opens it
// with dkproxy. Per-user, so no administrator rights are needed; the installer writes the
// machine-wide keys as well.

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

func ensureBundleFileAssociation() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if !shouldRegisterAssociation(exe) {
		return nil
	}
	exe = strings.ReplaceAll(exe, `"`, "")
	entries := [][]string{
		{"add", `HKCU\Software\Classes\.dk`, "/ve", "/d", "dkproxy.project", "/f"},
		{"add", `HKCU\Software\Classes\.dk`, "/v", "Content Type", "/d", "application/x-dkproxy-project", "/f"},
		{"add", `HKCU\Software\Classes\dkproxy.project`, "/ve", "/d", "dkproxy project bundle", "/f"},
		{"add", `HKCU\Software\Classes\dkproxy.project\DefaultIcon`, "/ve", "/d", exe + ",0", "/f"},
		{"add", `HKCU\Software\Classes\dkproxy.project\shell\open\command`, "/ve", "/d", `"` + exe + `" "%1"`, "/f"},
	}
	for _, e := range entries {
		out, err := exec.Command("reg", e...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("reg %s: %v: %s", strings.Join(e[:2], " "), err, strings.TrimSpace(string(out)))
		}
	}
	return nil
}
