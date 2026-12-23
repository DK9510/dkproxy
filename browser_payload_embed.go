//go:build embedbrowser

package main

// The `embedbrowser` build tag puts the browser payloads (Camoufox for the app window, Chrome
// for the proxy browser) inside the executable, so one
// dkproxy binary is self-contained (no system Chrome / Chromium / Edge needed). The payload is a
// zip produced by scripts/fetch-chrome.py for the target platform:
//
//	python scripts/fetch-chrome.py --platform win64 --out build/browser/payload.zip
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

// The proxy browser ("Open browser") is Chrome, carried as a second payload
// (scripts/fetch-chrome.py --platform <p> --out build/browser/chrome-<p>.zip).
//
//go:embed build/browser/chrome-win64.zip
var bundledChromeZip []byte

//go:embed build/browser/chrome-win64.zip.json
var bundledChromeMeta []byte

// bundledChromeVersion is filled from the Chrome payload metadata in init below.
var bundledChromeVersion string

// bundledBrowserVersion is filled from the payload metadata in init below.
var bundledBrowserVersion string

func init() {
	var meta struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(bundledBrowserMeta, &meta); err == nil {
		bundledBrowserVersion = meta.Version
	}
	var cmeta struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(bundledChromeMeta, &cmeta); err == nil {
		bundledChromeVersion = cmeta.Version
	}
}
