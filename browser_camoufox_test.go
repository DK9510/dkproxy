package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCamoufoxLaunchShape(t *testing.T) {
	if !isCamoufoxExe(`C:\x\camoufox.exe`) || !isCamoufoxExe("/opt/camoufox") {
		t.Fatal("camoufox executables should be recognised")
	}
	if isCamoufoxExe(`C:\x\chrome.exe`) || isCamoufoxExe("/usr/bin/chromium") {
		t.Fatal("Chromium executables must not be treated as Camoufox")
	}

	// The proxy lives in the profile, not on the command line.
	prefs := camoufoxProxyPrefs("  127.0.0.1:8080  ")
	got := map[string]string{}
	for _, kv := range prefs {
		got[kv[0]] = kv[1]
	}
	if got["network.proxy.type"] != "1" || got["network.proxy.http"] != `"127.0.0.1"` ||
		got["network.proxy.http_port"] != "8080" || got["network.proxy.ssl_port"] != "8080" {
		t.Fatalf("proxy prefs wrong: %v", got)
	}
	if got["network.proxy.share_proxy_settings"] != "true" || got["network.proxy.allow_hijacking_localhost"] != "true" {
		t.Fatalf("proxy prefs missing share/hijack: %v", got)
	}
	if got["security.enterprise_roots.enabled"] != "true" {
		t.Fatalf("Camoufox must read the OS trust store for the dkproxy CA: %v", got)
	}
	// A blank address falls back to the loopback default port.
	p2 := camoufoxProxyPrefs("")
	joined := ""
	for _, kv := range p2 {
		joined += kv[0] + "=" + kv[1] + " "
	}
	if !strings.Contains(joined, "network.proxy.http_port=18080") {
		t.Fatalf("blank proxy address should default to 18080: %s", joined)
	}

	// Camoufox's command line is -profile DIR -no-remote URL.
	args := camoufoxArgs(`C:\prof dir`, "http://example.com/")
	if len(args) != 4 || args[0] != "-profile" || args[1] != `C:\prof dir` || args[2] != "-no-remote" || args[3] != "http://example.com/" {
		t.Fatalf("camoufox args wrong: %v", args)
	}

	// The CA helpers: the thumbprint is the SHA-1 hex certutil uses, and an empty CA is refused.
	ca, err := EnsureCA(t.TempDir())
	if err != nil {
		t.Fatalf("EnsureCA: %v", err)
	}
	thumb := camoufoxCAThumbprint(ca.CertDER())
	if len(thumb) != 40 {
		t.Fatalf("thumbprint should be 40 hex chars, got %q", thumb)
	}
	if _, err := installCamoufoxCATrust(nil); err == nil {
		t.Fatal("installCamoufoxCATrust with no certificate should fail")
	}
}

func TestCamoufoxProfiles(t *testing.T) {
	base := t.TempDir()
	t.Setenv("APPDATA", base)

	dir, err := prepareCamoufoxAppProfile()
	if err != nil {
		t.Fatalf("prepareCamoufoxAppProfile: %v", err)
	}
	if !strings.HasPrefix(dir, filepath.Join(base, "dkproxy", "camoufox-app-profile")) {
		t.Fatalf("app profile should live under APPDATA/dkproxy: %s", dir)
	}
	userJS, err := os.ReadFile(filepath.Join(dir, "user.js"))
	if err != nil {
		t.Fatalf("app profile has no user.js: %v", err)
	}
	if !strings.Contains(string(userJS), `user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);`) {
		t.Fatalf("app profile must enable userChrome.css: %s", userJS)
	}
	css, err := os.ReadFile(filepath.Join(dir, "chrome", "userChrome.css"))
	if err != nil {
		t.Fatalf("app profile has no chrome/userChrome.css: %v", err)
	}
	for _, sel := range []string{"#TabsToolbar", "#nav-bar", "#PersonalToolbar"} {
		if !strings.Contains(string(css), sel) {
			t.Fatalf("userChrome.css should collapse %s: %s", sel, css)
		}
	}

	// The proxy profile carries the proxy prefs.
	pdir, err := prepareCamoufoxProxyProfile("127.0.0.1:9999")
	if err != nil {
		t.Fatalf("prepareCamoufoxProxyProfile: %v", err)
	}
	pjs, err := os.ReadFile(filepath.Join(pdir, "user.js"))
	if err != nil {
		t.Fatalf("proxy profile has no user.js: %v", err)
	}
	if !strings.Contains(string(pjs), "network.proxy.http_port\", 9999") {
		t.Fatalf("proxy profile should carry the port: %s", pjs)
	}
	// A second call rewrites, not appends.
	if err := writeCamoufoxUserJS(pdir, camoufoxProxyPrefs("127.0.0.1:1234")); err != nil {
		t.Fatalf("rewrite user.js: %v", err)
	}
	pjs2, _ := os.ReadFile(filepath.Join(pdir, "user.js"))
	if strings.Count(string(pjs2), "network.proxy.http_port") != 1 || !strings.Contains(string(pjs2), "1234") {
		t.Fatalf("user.js should be rewritten, not appended: %s", pjs2)
	}
}
