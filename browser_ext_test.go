package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestExtensionArgsLoadDOMInvader(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(`{"name":"DOM Invader","version":"3.5.8"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DKPROXY_EXTENSION_DIR", dir)

	args := extensionArgs()
	if len(args) != 2 {
		t.Fatalf("extensionArgs() = %v, want the two load switches", args)
	}
	if args[0] != "--disable-extensions-except="+dir || args[1] != "--load-extension="+dir {
		t.Fatalf("extensionArgs() = %v, want --disable-extensions-except/--load-extension for %s", args, dir)
	}
	// The proxy browser and the app window both carry the switches.
	for _, a := range proxyBrowserArgs("127.0.0.1:8080", "http://example.com/", t.TempDir(), "PIN") {
		if strings.HasPrefix(a, "--load-extension=") {
			return
		}
	}
	t.Fatal("proxyBrowserArgs() is missing --load-extension")
}

func TestEmbeddedExtensionUnpacksOnce(t *testing.T) {
	cache := t.TempDir()
	oldRoot, oldZip, oldDig := browserCacheRoot, bundledExtZip, bundledExtDigest
	defer func() { browserCacheRoot, bundledExtZip, bundledExtDigest = oldRoot, oldZip, oldDig }()
	browserCacheRoot = func() string { return cache }
	t.Setenv("DKPROXY_EXTENSION_DIR", "")
	bundledExtZip = writeZip(t, map[string]string{
		"dominvader/manifest.json": `{"name":"DOM Invader","version":"3.5.8"}`,
		"dominvader/background.js": "// sw",
	}, map[string]os.FileMode{"dominvader/background.js": 0o644})
	bundledExtDigest = "1764a94ca216d3ed7459411fe32fc117ddc6914b9e4e1524cb94fe95b2ebff0e"

	dir := extensionDir()
	if dir == "" {
		t.Fatal("extensionDir() = \"\" with an embedded extension")
	}
	if !strings.HasSuffix(filepath.ToSlash(dir), "ext-1764a94ca216/dominvader") {
		t.Fatalf("extensionDir() = %q, want <cache>/ext-1764a94ca216/dominvader", dir)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "manifest.json")); err != nil || !strings.Contains(string(b), "DOM Invader") {
		t.Fatalf("unpacked manifest = %q err=%v", string(b), err)
	}
	// With the zip gone the unpacked directory still resolves.
	bundledExtZip = nil
	if d2 := extensionDir(); d2 != dir {
		t.Fatalf("second extensionDir() = %q, want %q", d2, dir)
	}
}

func TestTrackedBrowserProcessesCleanedOnShutdown(t *testing.T) {
	browserProcs.mu.Lock()
	saved := browserProcs.pids
	browserProcs.pids = nil
	browserProcs.mu.Unlock()
	defer func() {
		browserProcs.mu.Lock()
		browserProcs.pids = saved
		browserProcs.mu.Unlock()
	}()

	trackBrowserProcess(&exec.Cmd{Process: &os.Process{Pid: 999999}})
	if got := trackedBrowserPIDs(); len(got) != 1 || got[0] != 999999 {
		t.Fatalf("trackedBrowserPIDs() = %v, want [999999]", got)
	}
	// nil/empty commands are ignored.
	trackBrowserProcess(nil)
	trackBrowserProcess(&exec.Cmd{})
	if got := trackedBrowserPIDs(); len(got) != 1 {
		t.Fatalf("trackedBrowserPIDs() after nil/empty = %v, want 1 entry", got)
	}
	killTrackedBrowsers()
	if got := trackedBrowserPIDs(); len(got) != 0 {
		t.Fatalf("trackedBrowserPIDs() after killTrackedBrowsers = %v, want empty", got)
	}
}
