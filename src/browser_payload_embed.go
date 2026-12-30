//go:build embedbrowser

package main

// The `embedbrowser` build tag puts the Chromium payload inside the executable, so one
// dkproxy binary is self-contained (no system Chrome / Chromium / Edge needed). The payload is a
// zip produced by scripts/fetch-chromium.py for the target platform:
//
//	python scripts/fetch-chromium.py --platform win64 --out src/browser_payload/payload.zip
//
// plus the `<payload>.json` metadata the script writes next to it (version, url, bytes, sha256).

import (
	_ "embed"
	"encoding/json"
)

//go:embed browser_payload/payload.zip
var bundledBrowserZip []byte

//go:embed browser_payload/payload.zip.json
var bundledBrowserMeta []byte

// DOM Invader (Burp's extension) zipped by scripts/extract-dominvader.py; empty zip when the jar was
// not available at build time (browser_ext.go).
//
//go:embed browser_payload/ext.zip
var bundledExtZip []byte

//go:embed browser_payload/ext.zip.sha
var bundledExtDigest string

// bundledBrowserVersion is filled from the payload metadata in init below.
var bundledBrowserVersion string

// bundledBrowserDigest is the payload zip's SHA-256 (metadata), used to key the unpack cache.
var bundledBrowserDigest string

func init() {
	var meta struct {
		Version string `json:"version"`
		SHA256  string `json:"sha256"`
	}
	if err := json.Unmarshal(bundledBrowserMeta, &meta); err == nil {
		bundledBrowserVersion = meta.Version
		bundledBrowserDigest = meta.SHA256
	}
}
