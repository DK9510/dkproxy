package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// writeZip builds a small in-memory zip with the given entries (name -> content, mode).
func writeZip(t *testing.T, entries map[string]string, modes map[string]os.FileMode) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range entries {
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate}
		if m, ok := modes[name]; ok {
			hdr.SetMode(m)
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// fakeBrowserTree lays out an unpacked Chrome for Testing payload for this OS under root.
func fakeBrowserTree(t *testing.T, root string) string {
	t.Helper()
	exe := filepath.Join(root, browserRelPaths()[0])
	if err := os.MkdirAll(filepath.Dir(exe), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte("browser"), 0o755); err != nil {
		t.Fatal(err)
	}
	return exe
}

func TestBundledBrowserFromDirectory(t *testing.T) {
	dir := t.TempDir()
	exe := fakeBrowserTree(t, dir)
	t.Setenv("DKPROXY_BROWSER_DIR", dir)

	got, ok := bundledBrowser()
	if !ok {
		t.Fatalf("bundledBrowser() found nothing with DKPROXY_BROWSER_DIR=%s", dir)
	}
	if got != exe {
		t.Fatalf("bundledBrowser() = %q, want %q", got, exe)
	}
	if !strings.Contains(bundledBrowserName(), "Chrome for Testing") {
		t.Fatalf("bundledBrowserName() = %q", bundledBrowserName())
	}

	// A directory without a payload yields nothing.
	t.Setenv("DKPROXY_BROWSER_DIR", t.TempDir())
	if p, ok := bundledBrowser(); ok {
		t.Fatalf("bundledBrowser() should find nothing in an empty dir, got %q", p)
	}
}

func TestEnsureEmbeddedBrowserUnpacksOnce(t *testing.T) {
	cache := t.TempDir()
	oldRoot, oldZip, oldVer := browserCacheRoot, bundledBrowserZip, bundledBrowserVersion
	defer func() { browserCacheRoot, bundledBrowserZip, bundledBrowserVersion = oldRoot, oldZip, oldVer }()
	browserCacheRoot = func() string { return cache }
	bundledBrowserVersion = "149.0.1.2"

	rel := strings.ReplaceAll(browserRelPaths()[0], string(os.PathSeparator), "/")
	payload := writeZip(t,
		map[string]string{
			rel: "fake-browser-binary",
			"chrome-" + strings.TrimSuffix(platformDir(), "/") + "/resources.pak": "pak",
		},
		map[string]os.FileMode{rel: 0o755})
	bundledBrowserZip = payload
	t.Setenv("DKPROXY_BROWSER_DIR", "")

	exe, err := ensureEmbeddedBrowser()
	if err != nil {
		t.Fatalf("ensureEmbeddedBrowser: %v", err)
	}
	wantExe := filepath.Join(cache, "149.0.1.2", browserRelPaths()[0])
	if exe != wantExe {
		t.Fatalf("extracted browser = %q, want %q", exe, wantExe)
	}
	if b, err := os.ReadFile(exe); err != nil || string(b) != "fake-browser-binary" {
		t.Fatalf("extracted browser content = %q err=%v", string(b), err)
	}
	st, err := os.Stat(exe)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && st.Mode().Perm()&0o111 == 0 {
		t.Fatalf("extracted browser is not executable: %v", st.Mode())
	}
	if _, err := os.Stat(filepath.Join(cache, "149.0.1.2", ".dkproxy-browser-ok")); err != nil {
		t.Fatalf("marker file missing: %v", err)
	}
	// bundledBrowser() now finds the unpacked payload without touching the zip again.
	bundledBrowserZip = nil
	if p, ok := bundledBrowser(); !ok || p != wantExe {
		t.Fatalf("bundledBrowser() after unpacking = %q ok=%v, want %q", p, ok, wantExe)
	}
}

func TestUnzipBrowserRefusesTraversal(t *testing.T) {
	payload := writeZip(t, map[string]string{"../evil.txt": "x"}, nil)
	if err := unzipBrowser(payload, t.TempDir()); err == nil {
		t.Fatalf("unzipBrowser should refuse a ../ entry")
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(t.TempDir()), "evil.txt")); err == nil {
		t.Fatalf("refused entry must not be written")
	}
}

func TestProxyBrowserCandidatesPreferBundled(t *testing.T) {
	dir := t.TempDir()
	exe := fakeBrowserTree(t, dir)
	t.Setenv("DKPROXY_BROWSER_DIR", dir)

	cands := proxyBrowserCandidates()
	if len(cands) == 0 {
		t.Fatalf("expected candidates")
	}
	if cands[0].Path != exe || !strings.Contains(cands[0].Name, "bundled") {
		t.Fatalf("first candidate should be the bundled browser: %+v", cands[0])
	}
	for _, c := range cands {
		if !filepath.IsAbs(c.Path) || c.Name == "" {
			t.Fatalf("bad candidate: %+v", c)
		}
	}
	// Without a payload the bundled entry disappears and only system browsers remain.
	t.Setenv("DKPROXY_BROWSER_DIR", t.TempDir())
	for _, c := range proxyBrowserCandidates() {
		if strings.Contains(c.Name, "bundled") {
			t.Fatalf("bundled candidate present without a payload: %+v", c)
		}
	}
}

// platformDir is the zip's top-level directory name for this OS (chrome-win64, chrome-linux64, …).
func platformDir() string {
	switch runtime.GOOS {
	case "windows":
		return "chrome-win64"
	case "darwin":
		return "chrome-mac-arm64"
	default:
		return "chrome-linux64"
	}
}
