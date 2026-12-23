//go:build !embedbrowser

package main

// A plain build (no `embedbrowser` tag) carries no browser payload: dkproxy then looks for an
// unpacked Chrome next to the binary (the mac .app / Linux .deb layouts), and finally
// falls back to a system Chromium / Chrome. Build with -tags embedbrowser to compile the payload in
// (see scripts/fetch-chrome.py and scripts/build.ps1 -EmbedBrowser).
var (
	bundledBrowserZip     []byte
	bundledBrowserVersion string
	bundledChromeZip      []byte
	bundledChromeVersion  string
)
