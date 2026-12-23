package main

// dkproxy's own browser: the shipped packages carry an open-source **Chromium** build (win64/linux64
// ungoogled-chromium, mac-arm64 the chromium.org snapshot) downloaded by scripts/fetch-chromium.py,
// so the app has no dependency on a system Chrome / Chromium / Edge (the way Burp Suite bundles its
// browser). R79 P40: back to Chromium after the Chrome-stable and Camoufox detours — no Google
// branding, no "Chrome for Testing" infobar, and the lightest payload of the three (win64 208 MB zip
// vs Chrome for Testing 218 MB, Chrome stable 259 MB, Camoufox 493 MB).
// Two delivery shapes are handled by one lookup:
//
//   - embedded — an `embedbrowser` build has the payload zip inside the executable
//     (browser_payload_embed.go); the first run unpacks it into the user cache dir.
//   - bundled  — the macOS .app and the Linux .deb carry the already-unpacked Chrome tree next to
//     the binary (Contents/Resources/browser, /usr/lib/dkproxy/chromium).
//
// Lookup order: DKPROXY_CHROMIUM (explicit path) > DKPROXY_BROWSER_DIR (a payload directory, used by
// tests) > the bundled/embedded browser > a system Chromium / Chrome.

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// bundledBrowserZip / bundledBrowserVersion are declared per build: browser_payload_embed.go
// (`embedbrowser`) fills them from the embedded Chromium payload, browser_payload_default.go
// leaves them empty so a plain build uses a system browser.

// bundledBrowserName is the human name used in logs and in the "Open browser" result.
func bundledBrowserName() string {
	if bundledBrowserVersion != "" {
		return "dkproxy bundled Chromium " + bundledBrowserVersion
	}
	return "dkproxy bundled Chromium"
}

// browserRelPaths lists, per OS, where the Chromium executable sits inside an unpacked payload tree
// (scripts/fetch-chromium.py repacks win/linux into chrome-<platform>/; the macOS chromium.org zip
// keeps its chrome-mac/Chromium.app layout).
func browserRelPaths() []string {
	switch runtime.GOOS {
	case "windows":
		return []string{
			filepath.Join("chrome-win64", "chrome.exe"),
			"chrome.exe",
		}
	case "darwin":
		return []string{
			// chromium.org snapshot layout: chrome-mac/Chromium.app/Contents/MacOS/Chromium
			filepath.Join("chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
			filepath.Join("Chromium.app", "Contents", "MacOS", "Chromium"),
			// Chromium builds that use the chrome-mac-arm64/ top directory
			filepath.Join("chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
		}
	default:
		return []string{
			filepath.Join("chrome-linux64", "chrome"),
			"chrome",
		}
	}
}

// browserChoice resolves the browser dkproxy would use for the app window and for "Open browser":
// the DKPROXY_CHROMIUM override, then dkproxy's own bundled/embedded Chromium, then a system
// Chromium-family browser. The second result names where it came from.
func browserChoice() (string, string) {
	if env := strings.TrimSpace(os.Getenv("DKPROXY_CHROMIUM")); env != "" && isRegularFile(env) {
		return env, "DKPROXY_CHROMIUM"
	}
	if p, ok := bundledBrowser(); ok {
		return p, "bundled"
	}
	if cand, ok := findBrowserIn(proxyBrowserCandidates()); ok {
		return cand.Path, "system: " + cand.Name
	}
	return "", ""
}

// handleBrowserFlag implements `dkproxy --browser`: print the browser dkproxy would use and exit,
// before any window, store or proxy listener exists (used to prove which browser a package carries).
func handleBrowserFlag(args []string) bool {
	want := false
	for _, a := range args[1:] {
		if a == "--browser" || a == "-browser" || a == "--which-browser" {
			want = true
		}
	}
	if !want {
		return false
	}
	exe, src := browserChoice()
	if exe == "" {
		fmt.Println("dkproxy: no browser available — this build carries no bundled browser and no Chromium/Chrome is installed")
		os.Exit(1)
	}
	fmt.Printf("dkproxy browser: %s [%s]\n", exe, src)
	ext := extensionDir()
	if ext == "" {
		fmt.Println("dkproxy extension: none")
	} else {
		fmt.Printf("dkproxy extension: %s [DOM Invader]\n", ext)
	}
	os.Exit(0)
	return true
}

func isRegularFile(path string) bool {
	if path == "" {
		return false
	}
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}

// browserInRoot returns the Chrome executable under root, or "".
func browserInRoot(root string) string {
	if root == "" {
		return ""
	}
	for _, rel := range browserRelPaths() {
		if p := filepath.Join(root, rel); isRegularFile(p) {
			return p
		}
	}
	return ""
}

// browserCacheRoot is where an embedded payload is unpacked (a variable so tests can redirect it).
var browserCacheRoot = func() string {
	if d, err := os.UserCacheDir(); err == nil && d != "" {
		return filepath.Join(d, "dkproxy", "browser")
	}
	return filepath.Join(os.TempDir(), "dkproxy-browser")
}

// bundledBrowserRoots lists the directories that may hold an unpacked Chrome tree, in
// lookup order: DKPROXY_BROWSER_DIR, next to the executable (per-OS layout), then the unpacked
// embedded payload under the user cache dir.
func bundledBrowserRoots() []string {
	var roots []string
	if env := strings.TrimSpace(os.Getenv("DKPROXY_BROWSER_DIR")); env != "" {
		roots = append(roots, env)
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		if runtime.GOOS == "darwin" {
			// dkproxy.app/Contents/MacOS/dkproxy -> dkproxy.app/Contents/Resources/browser
			roots = append(roots, filepath.Join(dir, "..", "Resources", "browser"), filepath.Join(dir, "browser"))
		} else {
			// plain tree: <exe dir>/{browser,chromium}; .deb: /usr/bin/dkproxy ->
			// /usr/lib/dkproxy/{chromium,browser} (also lets a relocated/extracted package resolve it)
			roots = append(roots,
				filepath.Join(dir, "browser"), filepath.Join(dir, "chromium"),
				filepath.Join(dir, "..", "lib", "dkproxy", "chromium"),
				filepath.Join(dir, "..", "lib", "dkproxy", "browser"))
		}
	}
	if runtime.GOOS == "linux" {
		roots = append(roots, "/usr/lib/dkproxy/chromium", "/usr/lib/dkproxy/browser")
	}
	cache := browserCacheRoot()
	roots = append(roots, cache)
	// The unpacked payload directory is keyed on the payload DIGEST as well as its version: two
	// different payloads can share a version string (Chrome for Testing 159.0.8154.112 and
	// ungoogled-chromium 159.0.8154.112 both do), and a plain <cache>/<version> dir was reused
	// across a payload swap — the R79 P40 build kept launching an old Chrome for Testing binary.
	if d := embeddedBrowserDir(); d != "" {
		roots = append(roots, d)
	}
	return roots
}

// bundledBrowser returns the executable of dkproxy's own browser when this build/package has one:
// an unpacked bundle first, then the payload embedded in the executable (unpacked on first use).
func bundledBrowser() (string, bool) {
	for _, root := range bundledBrowserRoots() {
		if p := browserInRoot(root); p != "" {
			return p, true
		}
	}
	if len(bundledBrowserZip) > 0 {
		if p, err := ensureEmbeddedBrowser(); err == nil && p != "" {
			return p, true
		}
	}
	return "", false
}

// ensureEmbeddedBrowser unpacks the payload embedded in this build into
// <user cache>/dkproxy/browser/<version>/ once, then returns the executable path.
func ensureEmbeddedBrowser() (string, error) {
	if len(bundledBrowserZip) == 0 {
		return "", fmt.Errorf("this build carries no embedded browser")
	}
	dest := embeddedBrowserDir()
	marker := filepath.Join(dest, ".dkproxy-browser-ok")
	if isRegularFile(marker) {
		// The marker carries the payload digest: a directory left by a different payload (same
		// version string, different browser build) is not reused.
		if want := payloadDigest(); want == "" {
			if p := browserInRoot(dest); p != "" {
				return p, nil
			}
		} else if b, err := os.ReadFile(marker); err == nil && strings.TrimSpace(string(b)) == want {
			if p := browserInRoot(dest); p != "" {
				return p, nil
			}
		}
	}
	tmp := fmt.Sprintf("%s.tmp-%d", dest, os.Getpid())
	_ = os.RemoveAll(tmp)
	if err := unzipBrowser(bundledBrowserZip, tmp); err != nil {
		_ = os.RemoveAll(tmp)
		return "", err
	}
	_ = os.RemoveAll(dest)
	if err := os.Rename(tmp, dest); err != nil {
		// The rename normally stays on one volume; a cross-device cache falls back to a second unpack.
		if err2 := unzipBrowser(bundledBrowserZip, dest); err2 != nil {
			_ = os.RemoveAll(tmp)
			return "", err2
		}
		_ = os.RemoveAll(tmp)
	}
	markerBody := payloadDigest()
	if markerBody == "" {
		markerBody = "ok"
	}
	if err := os.WriteFile(marker, []byte(markerBody+"\n"), 0o600); err != nil {
		return "", err
	}
	p := browserInRoot(dest)
	if p == "" {
		return "", fmt.Errorf("the embedded browser payload has no executable for %s", runtime.GOOS)
	}
	return p, nil
}

// payloadDigest is the SHA-256 of the embedded payload zip (from the payload metadata the fetch
// script writes), or "" when the build carries no metadata.
func payloadDigest() string { return strings.TrimSpace(bundledBrowserDigest) }

// embeddedBrowserDir is the directory the embedded payload unpacks into: <cache>/<version>-<digest12>.
// Keying on the digest keeps a payload swap from reusing an older browser that shares the version.
func embeddedBrowserDir() string {
	version := strings.TrimSpace(bundledBrowserVersion)
	if version == "" && len(bundledBrowserZip) == 0 {
		return ""
	}
	if version == "" {
		version = "embedded"
	}
	dir := version
	if d := payloadDigest(); d != "" {
		if len(d) > 12 {
			d = d[:12]
		}
		dir = version + "-" + d
	}
	return filepath.Join(browserCacheRoot(), dir)
}

// unzipBrowser writes a zip payload into dir: directories, files with their unix permissions and
// symlinks (the Chrome macOS/Linux trees contain both).
func unzipBrowser(data []byte, dir string) error {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	clean := filepath.Clean(dir)
	for _, f := range zr.File {
		name := filepath.Clean(filepath.FromSlash(f.Name))
		if name == "." || name == ".." || strings.HasPrefix(name, ".."+string(os.PathSeparator)) || filepath.IsAbs(name) {
			return fmt.Errorf("refusing zip entry %q", f.Name)
		}
		target := filepath.Join(clean, name)
		if target != clean && !strings.HasPrefix(target, clean+string(os.PathSeparator)) {
			return fmt.Errorf("refusing zip entry %q", f.Name)
		}
		mode := f.Mode()
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		if mode&os.ModeSymlink != 0 {
			link, rerr := io.ReadAll(rc)
			_ = rc.Close()
			if rerr != nil {
				return rerr
			}
			_ = os.Remove(target)
			if err := os.Symlink(string(link), target); err != nil {
				return err
			}
			continue
		}
		perm := os.FileMode(0o644)
		if mode&0o111 != 0 {
			perm = 0o755
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, perm)
		if err != nil {
			_ = rc.Close()
			return err
		}
		_, cerr := io.Copy(out, rc)
		_ = out.Close()
		_ = rc.Close()
		if cerr != nil {
			return cerr
		}
	}
	return nil
}
