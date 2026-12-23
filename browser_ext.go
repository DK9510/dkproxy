package main

// Burp Suite's DOM Invader extension, loaded into dkproxy's bundled Chromium (R79 P40c).
//
// DOM Invader ships inside Burp's jar as an MV3 Chrome extension (`resources/Browser/DomInvader/`).
// scripts/extract-dominvader.py pulls it out and zips it to build/browser/ext.zip, which an
// `embedbrowser` build compiles in (bundledExtZip). At run time it is unpacked once into
// <UserCacheDir>/dkproxy/ext/<digest12>/dominvader and handed to Chromium with
// `--load-extension=<dir>` + `--disable-extensions-except=<dir>` (the second switch keeps the
// profile free of any other extension, the way a dedicated pentest profile should be).
//
// When no extension was embedded (a plain build, or a machine without Burp's jar at build time)
// extensionDir() returns "" and no switch is added — the browser still starts.

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

var extUnpackMu sync.Mutex

// extensionDir returns the on-disk DOM Invader extension directory, unpacking the embedded zip on
// first use, or "" when this build/package carries no extension.
func extensionDir() string {
	extUnpackMu.Lock()
	defer extUnpackMu.Unlock()
	for _, root := range extensionRoots() {
		if isRegularFile(filepath.Join(root, "manifest.json")) {
			return root
		}
	}
	if len(bundledExtZip) == 0 {
		return ""
	}
	dir := embeddedExtDir()
	if dir == "" {
		return ""
	}
	if isRegularFile(filepath.Join(dir, "manifest.json")) {
		return dir
	}
	if err := unzipBrowser(bundledExtZip, dir); err != nil {
		return ""
	}
	// the zip keeps a top-level dominvader/ directory
	if isRegularFile(filepath.Join(dir, "dominvader", "manifest.json")) {
		return filepath.Join(dir, "dominvader")
	}
	if isRegularFile(filepath.Join(dir, "manifest.json")) {
		return dir
	}
	return ""
}

// extensionRoots lists places an unpacked extension may sit, per package layout (mirroring
// bundledBrowserRoots):
//   - darwin .app:  dkproxy.app/Contents/MacOS/dkproxy -> Contents/Resources/ext/dominvader
//   - linux .deb:   /usr/bin/dkproxy -> /usr/lib/dkproxy/ext/dominvader
//   - plain trees:  <exe dir>/ext/dominvader (the dist linux ELF, the macOS zip's dkproxy-server)
//   - the cache copy of an embedded extension
func extensionRoots() []string {
	var roots []string
	if env := strings.TrimSpace(os.Getenv("DKPROXY_EXTENSION_DIR")); env != "" {
		roots = append(roots, env)
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		if runtime.GOOS == "darwin" {
			roots = append(roots,
				filepath.Join(dir, "..", "Resources", "ext", "dominvader"),
				filepath.Join(dir, "..", "Resources", "ext"))
		} else {
			roots = append(roots,
				filepath.Join(dir, "..", "lib", "dkproxy", "ext", "dominvader"),
				filepath.Join(dir, "..", "lib", "dkproxy", "ext"))
		}
		roots = append(roots, filepath.Join(dir, "ext", "dominvader"))
	}
	if runtime.GOOS == "linux" {
		roots = append(roots, "/usr/lib/dkproxy/ext/dominvader", "/usr/lib/dkproxy/ext")
	}
	roots = append(roots, filepath.Join(browserCacheRoot(), "ext", "dominvader"))
	if d := embeddedExtDir(); d != "" {
		roots = append(roots, d, filepath.Join(d, "dominvader"))
	}
	return roots
}

// embeddedExtDir is <cache>/ext/<digest12> for the embedded extension zip.
func embeddedExtDir() string {
	if len(bundledExtZip) == 0 && strings.TrimSpace(bundledExtDigest) == "" {
		return ""
	}
	id := "ext"
	if d := strings.TrimSpace(bundledExtDigest); d != "" {
		if len(d) > 12 {
			d = d[:12]
		}
		id = "ext-" + d
	}
	return filepath.Join(browserCacheRoot(), id)
}

// extensionArgs are the Chromium switches that load DOM Invader into a profile.
func extensionArgs() []string {
	dir := extensionDir()
	if dir == "" {
		return nil
	}
	return []string{
		"--disable-extensions-except=" + dir,
		"--load-extension=" + dir,
	}
}
