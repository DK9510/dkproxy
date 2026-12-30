package main

import (
	"encoding/json"
	"io"
	"os"
	"regexp"
	"strings"
	"testing"
)

// R78 E1: VERSION is the single source of truth for the release version.
func TestVersionEmbeddedFromFile(t *testing.T) {
	raw, err := os.ReadFile("VERSION")
	if err != nil {
		t.Fatalf("VERSION file missing: %v", err)
	}
	want := strings.TrimSpace(string(raw))
	if want == "" {
		t.Fatal("VERSION file is empty")
	}
	if appVersion != want {
		t.Fatalf("appVersion = %q, VERSION file = %q", appVersion, want)
	}
	if !regexp.MustCompile(`^\d+\.\d+\.\d+`).MatchString(appVersion) {
		t.Fatalf("appVersion %q is not a semver-looking version", appVersion)
	}
}

// The packaging metadata must carry the same version, otherwise installers would lie about what
// they install.
func TestPackagingMetadataMatchesVersion(t *testing.T) {
	var info struct {
		Fixed struct {
			FileVersion    string `json:"file_version"`
			ProductVersion string `json:"product_version"`
		} `json:"fixed"`
	}
	raw, err := os.ReadFile("../build/windows/info.json")
	if err != nil {
		t.Fatalf("../build/windows/info.json: %v", err)
	}
	if err := json.Unmarshal(raw, &info); err != nil {
		t.Fatalf("../build/windows/info.json parse: %v", err)
	}
	if info.Fixed.FileVersion != appVersion || info.Fixed.ProductVersion != appVersion {
		t.Errorf("windows info.json version = %q/%q, VERSION = %q", info.Fixed.FileVersion, info.Fixed.ProductVersion, appVersion)
	}

	nfpm, err := os.ReadFile("../build/linux/nfpm/nfpm.yaml")
	if err != nil {
		t.Fatalf("../build/linux/nfpm/nfpm.yaml: %v", err)
	}
	m := regexp.MustCompile(`(?m)^version:\s*"?([^"\s]+)"?`).FindSubmatch(nfpm)
	if len(m) != 2 || string(m[1]) != appVersion {
		t.Errorf("nfpm.yaml version = %q, VERSION = %q", string(m[1]), appVersion)
	}

	for _, name := range []string{"../build/darwin/Info.plist", "../build/darwin/Info.dev.plist"} {
		plist, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		count := strings.Count(string(plist), "<string>"+appVersion+"</string>")
		if count < 2 {
			t.Errorf("%s mentions %s %d times, expected the bundle short + version keys", name, appVersion, count)
		}
	}
}

func TestHandleVersionFlag(t *testing.T) {
	for _, args := range [][]string{
		{"dkproxy", "--version"},
		{"dkproxy", "-version"},
		{"dkproxy", "-V"},
	} {
		if !handleVersionFlag(args) {
			t.Errorf("handleVersionFlag(%v) = false, want true", args)
		}
	}
	for _, args := range [][]string{
		{"dkproxy"},
		{"dkproxy", "--port", "8080"},
		{"dkproxy", "version"}, // a bare word is not the flag
	} {
		if handleVersionFlag(args) {
			t.Errorf("handleVersionFlag(%v) = true, want false", args)
		}
	}
}

// The flag prints exactly "dkproxy <version>" and nothing else.
func TestVersionFlagOutput(t *testing.T) {
	old := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}
	os.Stdout = w
	handleVersionFlag([]string{"dkproxy", "--version"})
	w.Close()
	os.Stdout = old
	out, _ := io.ReadAll(r)
	r.Close()
	if got, want := strings.TrimSpace(string(out)), "dkproxy "+appVersion; got != want {
		t.Fatalf("--version printed %q, want %q", got, want)
	}
}
