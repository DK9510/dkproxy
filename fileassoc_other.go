//go:build !windows

package main

// R79 P1 — no file association outside Windows (the .dk handler is registered by the desktop
// integration there; elsewhere the bundle is opened with `dkproxy --open <file.dk>`).

func ensureBundleFileAssociation() error { return nil }
