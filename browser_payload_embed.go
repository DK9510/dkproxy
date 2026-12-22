//go:build embedbrowser

package main

// The `embedbrowser` build tag puts the Chrome for Testing payload inside the executable, so one
// dkproxy binary is self-contained (no system Chrome / Chromium / Edge needed). The payload is a
// zip produced by scripts/fetch-chromium.py for the target platform:
//
//	python scripts/fetch-chromium.py --platform win64 --out build/browser/payload.zip
//
// plus the `<payload>.json` metadata the script writes next to it (version, url, bytes, sha256).

import (
	_ "embed"
	"encoding/json"
)

//go:embed build/browser/payload.zip
var bundledBrowserZip []byte

//go:embed build/browser/payload.zip.json
var bundledBrowserMeta []byte

// bundledBrowserVersion is filled from the payload metadata in init below.
var bundledBrowserVersion string

func init() {
	var meta struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(bundledBrowserMeta, &meta); err == nil {
		bundledBrowserVersion = meta.Version
	}
}
