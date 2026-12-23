package main

// dkproxy's proxy browser ("Open browser" on Proxy > Intercept) is Google Chrome (stable), carried
// as a second payload — scripts/fetch-chrome.py writes build/browser/chrome-win64.zip — and the
// dkproxy CA reaches it as a CA-scoped SPKI pin on the launch command line
// (--ignore-certificate-errors-spki-list=<base64 sha256(CA SPKI)>, see browser_ca.go). Nothing is
// written into the OS trust store or a browser policy: the pin is per-launch and dies with the
// window.
//
// The app window is hosted by Camoufox instead (browser_payload.go / browser_camoufox.go).

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// chromeRelPaths lists, per OS, where Chrome's executable sits inside an unpacked payload (the zip
// scripts/fetch-chrome.py writes keeps a chrome-<platform>/ top directory).
func chromeRelPaths() []string {
	switch runtime.GOOS {
	case "windows":
		return []string{filepath.Join("chrome-win64", "chrome.exe"), "chrome.exe"}
	case "darwin":
		return []string{
			filepath.Join("chrome-mac-arm64", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
			filepath.Join("chrome-mac-x64", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
			filepath.Join("Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
		}
	default:
		return []string{filepath.Join("chrome-linux64", "chrome"), "chrome"}
	}
}

// chromeInRoot returns the Chrome executable under root, or "".
func chromeInRoot(root string) string {
	if root == "" {
		return ""
	}
	for _, rel := range chromeRelPaths() {
		if p := filepath.Join(root, rel); isRegularFile(p) {
			return p
		}
	}
	return ""
}

// bundledChromeName is the human name used in the "Open browser" result.
func bundledChromeName() string {
	if bundledChromeVersion != "" {
		return "dkproxy bundled Chrome " + bundledChromeVersion
	}
	return "dkproxy bundled Chrome"
}

// bundledChromeRoots lists the directories that may hold the unpacked Chrome payload, in lookup
// order: DKPROXY_BROWSER_DIR, next to the executable (per-OS layout), then the unpacked embedded
// payload under the user cache dir.
func bundledChromeRoots() []string {
	var roots []string
	if env := strings.TrimSpace(os.Getenv("DKPROXY_BROWSER_DIR")); env != "" {
		roots = append(roots, env)
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		if runtime.GOOS == "darwin" {
			// dkproxy.app/Contents/MacOS/dkproxy -> dkproxy.app/Contents/Resources/chrome
			roots = append(roots, filepath.Join(dir, "..", "Resources", "chrome"), filepath.Join(dir, "chrome"))
		} else {
			roots = append(roots, filepath.Join(dir, "chrome"), filepath.Join(dir, "chromium"))
		}
	}
	if runtime.GOOS == "linux" {
		roots = append(roots, "/usr/lib/dkproxy/chrome", "/usr/lib/dkproxy/chromium")
	}
	cache := browserCacheRoot()
	roots = append(roots, cache)
	if v := strings.TrimSpace(bundledChromeVersion); v != "" {
		roots = append(roots, filepath.Join(cache, chromeVersionDir(v)))
	}
	return roots
}

// chromeVersionDir is the cache directory name used for a Chrome payload version.
func chromeVersionDir(version string) string {
	if version == "" {
		version = "embedded"
	}
	return "chrome-" + version
}

// bundledChrome returns the executable of the Chrome payload carried by this build/package: an
// unpacked bundle first, then the embedded zip (unpacked on first use).
func bundledChrome() (string, bool) {
	for _, root := range bundledChromeRoots() {
		if p := chromeInRoot(root); p != "" {
			return p, true
		}
	}
	if len(bundledChromeZip) > 0 {
		if p, err := ensureEmbeddedChrome(); err == nil && p != "" {
			return p, true
		}
	}
	return "", false
}

// ensureEmbeddedChrome unpacks the Chrome payload embedded in this build into
// <user cache>/dkproxy/browser/chrome-<version>/ once, then returns the executable path.
func ensureEmbeddedChrome() (string, error) {
	if len(bundledChromeZip) == 0 {
		return "", fmt.Errorf("this build carries no embedded Chrome payload")
	}
	dest := filepath.Join(browserCacheRoot(), chromeVersionDir(strings.TrimSpace(bundledChromeVersion)))
	return ensureEmbeddedZip(bundledChromeZip, dest, chromeInRoot)
}
