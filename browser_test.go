package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestProxyBrowserArgsAndCandidates(t *testing.T) {
	// Default URL + dedicated profile + proxy flags. No CA pin passed: the blanket switch is the
	// fallback for a build with no project CA.
	args := proxyBrowserArgs("127.0.0.1:18080", "", "", "")
	joined := strings.Join(args, " ")
	for _, want := range []string{
		"--proxy-server=http://127.0.0.1:18080",
		"--user-data-dir=" + proxyBrowserProfileDir(),
		"--ignore-certificate-errors",
		"--new-window",
		"--no-first-run",
		"--no-default-browser-check",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("browser args missing %q: %v", want, args)
		}
	}

	// With the dkproxy CA the blanket switch is replaced by a pin on exactly that CA.
	pinned := proxyBrowserArgs("127.0.0.1:18080", "", "", "AbCdEf0123456789=")
	pinnedJoined := strings.Join(pinned, " ")
	if !strings.Contains(pinnedJoined, "--ignore-certificate-errors-spki-list=AbCdEf0123456789=") {
		t.Fatalf("CA pin missing: %v", pinned)
	}
	for _, a := range pinned {
		if a == "--ignore-certificate-errors" {
			t.Fatalf("the blanket --ignore-certificate-errors must not be passed when a CA pin exists: %v", pinned)
		}
	}
	if args[len(args)-1] != proxyBrowserStartURL {
		t.Fatalf("browser args should end with the start URL, got %q", args[len(args)-1])
	}
	if !strings.HasPrefix(proxyBrowserProfileDir(), filepath.Join(mustUserConfigDir(t), "dkproxy", "browser-profile")) {
		t.Fatalf("profile dir should live under the dkproxy config dir: %s", proxyBrowserProfileDir())
	}

	// Explicit proxy/url/profile (trimmed) win over the defaults.
	args = proxyBrowserArgs("  127.0.0.1:9999  ", "  http://target.test/  ", "/tmp/dkproxy-prof x", "")
	if args[0] != "--proxy-server=http://127.0.0.1:9999" {
		t.Fatalf("explicit proxy wrong: %v", args)
	}
	if args[len(args)-1] != "http://target.test/" {
		t.Fatalf("explicit URL wrong: %q", args[len(args)-1])
	}
	foundProfile := false
	for _, a := range args {
		if a == "--user-data-dir=/tmp/dkproxy-prof x" {
			foundProfile = true
		}
	}
	if !foundProfile {
		t.Fatalf("explicit profile dir wrong: %v", args)
	}

	// Blank values fall back to the defaults.
	args = proxyBrowserArgs("", "", "", "")
	if args[0] != "--proxy-server=http://127.0.0.1:18080" || args[len(args)-1] != proxyBrowserStartURL {
		t.Fatalf("blank defaults wrong: %v", args)
	}

	// Candidate paths are non-empty absolutes for this OS.
	cands := proxyBrowserCandidates()
	// Windows/macOS always list known install paths; Linux may legitimately have no
	// Chromium-based browser installed (then OpenProxyBrowser falls back to the system browser).
	if (runtime.GOOS == "windows" || runtime.GOOS == "darwin") && len(cands) == 0 {
		t.Fatalf("expected at least one browser candidate on %s", runtime.GOOS)
	}
	for _, c := range cands {
		if c.Name == "" || !filepath.IsAbs(c.Path) {
			t.Fatalf("candidate should have a name and an absolute path: %+v", c)
		}
	}

	// findBrowserIn picks the first existing regular file; missing paths and directories are skipped.
	dir := t.TempDir()
	fake := filepath.Join(dir, "fake-browser-bin")
	if err := os.WriteFile(fake, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, ok := findBrowserIn([]browserCandidate{{"Missing", filepath.Join(dir, "nope")}, {"Fake", fake}, {"Later", fake}})
	if !ok || got.Name != "Fake" || got.Path != fake {
		t.Fatalf("findBrowserIn should pick the first existing file: %+v ok=%v", got, ok)
	}
	if _, ok := findBrowserIn([]browserCandidate{{"Missing", filepath.Join(dir, "nope")}}); ok {
		t.Fatalf("findBrowserIn should report false when nothing exists")
	}
	if _, ok := findBrowserIn([]browserCandidate{{"Dir", dir}}); ok {
		t.Fatalf("a directory is not a browser executable")
	}

	// Without a running proxy the binding returns a clear error and launches nothing.
	a := &App{} // no engine: the binding must refuse before launching anything
	res := a.OpenProxyBrowser()
	if res.OK || res.Started || res.Error == "" || !strings.Contains(res.Error, "proxy") {
		t.Fatalf("OpenProxyBrowser without a proxy should fail cleanly: %+v", res)
	}
	if err := openBrowserError(res); err == nil {
		t.Fatalf("openBrowserError should return the failure")
	}
}

func mustUserConfigDir(t *testing.T) string {
	t.Helper()
	d, err := os.UserConfigDir()
	if err != nil || d == "" {
		t.Fatalf("UserConfigDir unavailable: %v", err)
	}
	return d
}
