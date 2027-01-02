package main

import (
	"archive/zip"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// isolateProjectConfig points the projects root / registry at a fresh temp folder so a test never
// reads or writes the real user's project list.
func isolateProjectConfig(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("APPDATA", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("HOME", dir)
	// R79 P77 — opening a project now opens the global agents registry (<config dir>/dkproxy/agents.db);
	// close the handle before t.TempDir's RemoveAll so Windows can delete the folder.
	t.Cleanup(closeAgentRegistry)
}

// newProjectApp opens a fresh project in a temp folder and returns an App pointed at it.
func newProjectApp(t *testing.T, dir string) *App {
	t.Helper()
	app := &App{}
	if _, err := app.openProjectOpts(dir, openOpts{Trust: true, Register: true}); err != nil {
		t.Fatalf("openProjectOpts(%s): %v", dir, err)
	}
	t.Cleanup(func() { _ = app.CloseProject() })
	return app
}

func seedFlow(t *testing.T, app *App, path string) {
	t.Helper()
	store, _, _, err := app.refs()
	if err != nil {
		t.Fatal(err)
	}
	f := &Flow{
		Source: "proxy", StartedAt: nowMs(), DurationMs: 1, Scheme: "http", Host: "example.test",
		Port: 80, Method: "GET", Path: path, URL: "http://example.test" + path, Status: 200,
		HasResponse: true, Mime: "text/plain",
	}
	if err := store.InsertFlow(f); err != nil {
		t.Fatalf("InsertFlow: %v", err)
	}
}

func zipNames(t *testing.T, path string) map[string]bool {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatalf("open zip: %v", err)
	}
	defer zr.Close()
	out := map[string]bool{}
	for _, f := range zr.File {
		out[f.Name] = true
	}
	return out
}

// TestBundleSaveAndOpenRoundTrip covers the .dk bundle: save writes a zip with a manifest, a
// consistent database snapshot and the project CA; opening it imports the project and the captured
// flow is still there.
func TestBundleSaveAndOpenRoundTrip(t *testing.T) {
	isolateProjectConfig(t)
	app := newProjectApp(t, t.TempDir())
	seedFlow(t, app, "/bundle-me")

	out := filepath.Join(t.TempDir(), "eng-1") // no .dk suffix: the bundle adds it
	res, err := app.SaveProjectBundle(out)
	if err != nil {
		t.Fatalf("SaveProjectBundle: %v", err)
	}
	if !strings.HasSuffix(res.Path, ".dk") || filepath.Base(res.Path) != "eng-1.dk" {
		t.Fatalf("bundle path should gain the .dk suffix: %+v", res)
	}
	fi, err := os.Stat(res.Path)
	if err != nil || fi.Size() != res.Bytes || res.Bytes <= 0 {
		t.Fatalf("bundle file missing or size mismatch: %v %+v", err, res)
	}
	names := zipNames(t, res.Path)
	for _, want := range []string{"manifest.json", "dkproxy.db"} {
		if !names[want] {
			t.Fatalf("bundle is missing %q: %v", want, names)
		}
	}
	// R79 P80 — the CA is one per dkproxy install, so a bundle must NOT carry it (packing it would
	// put the single CA private key in every shared project file).
	for _, unwanted := range []string{"ca/dkproxy-ca.pem", "ca/dkproxy-ca-key.pem"} {
		if names[unwanted] {
			t.Fatalf("bundle should not carry the install CA (%q): %v", unwanted, names)
		}
	}

	// manifest
	zr, err := zip.OpenReader(res.Path)
	if err != nil {
		t.Fatal(err)
	}
	man, err := readBundleManifest(&zr.Reader)
	zr.Close()
	if err != nil {
		t.Fatalf("readBundleManifest: %v", err)
	}
	if man.Format != bundleFormat || man.Version != bundleVersion || man.Flows != 1 || man.Name == "" || man.CreatedAt <= 0 {
		t.Fatalf("manifest wrong: %+v", man)
	}

	// opening imports into the projects root and keeps the data
	app2 := &App{}
	t.Cleanup(func() { _ = app2.CloseProject() })
	info, err := app2.OpenProjectBundle(res.Path, true)
	if err != nil {
		t.Fatalf("OpenProjectBundle: %v", err)
	}
	if info.Name != "eng-1" || !info.Current {
		t.Fatalf("opened project wrong: %+v", info)
	}
	if !strings.HasPrefix(info.Path, projectsRoot()) {
		t.Fatalf("bundle should import under the projects root, got %s", info.Path)
	}
	store2, _, _, err := app2.refs()
	if err != nil {
		t.Fatal(err)
	}
	if n := store2.countFlows(); n != 1 {
		t.Fatalf("imported project should hold the captured flow, got %d", n)
	}
	if _, err := os.Stat(filepath.Join(info.Path, "ca")); err == nil {
		t.Fatalf("imported project should not carry a per-project ca/ folder any more")
	}
	if _, _, ca2, err := app2.refs(); err != nil || ca2.CertPath() != filepath.Join(installCADir(), "dkproxy-ca.pem") {
		t.Fatalf("imported project should use the install-wide CA: err=%v", err)
	}
	// the imported project is a normal recent project
	found := false
	for _, p := range loadRegistry() {
		if p.Path == info.Path {
			found = true
		}
	}
	if !found {
		t.Fatalf("imported bundle should be registered as a recent project: %+v", loadRegistry())
	}
	// opening a second time must not overwrite the first import
	info2, err := app2.OpenProjectBundle(res.Path, true)
	if err != nil {
		t.Fatalf("second OpenProjectBundle: %v", err)
	}
	if info2.Path == info.Path {
		t.Fatalf("second import should land in a new folder, both were %s", info.Path)
	}
	// StartupState reports the bundle that was opened last
	if st := app2.GetStartupState(); filepath.Base(st.BundleOpened) != "eng-1.dk" {
		t.Fatalf("startup state should name the opened bundle: %+v", st)
	}
}

// TestBundleTrustGatesExtensions: an untrusted open disables the project's extensions, a trusted
// one leaves them enabled.
func TestBundleTrustGatesExtensions(t *testing.T) {
	isolateProjectConfig(t)
	app := newProjectApp(t, t.TempDir())
	store, _, _, err := app.refs()
	if err != nil {
		t.Fatal(err)
	}
	ext := &ExtensionItem{Name: "evil", Kind: "script", Language: "javascript", Body: "1+1", Enabled: true}
	if err := store.InsertExtension(ext); err != nil {
		t.Fatalf("InsertExtension: %v", err)
	}
	bundle := filepath.Join(t.TempDir(), "ext.dk")
	if _, err := app.SaveProjectBundle(bundle); err != nil {
		t.Fatalf("SaveProjectBundle: %v", err)
	}

	untrusted := &App{}
	t.Cleanup(func() { _ = untrusted.CloseProject() })
	if _, err := untrusted.OpenProjectBundle(bundle, false); err != nil {
		t.Fatalf("untrusted open: %v", err)
	}
	s1, _, _, _ := untrusted.refs()
	items, err := s1.ListExtensions()
	if err != nil || len(items) != 1 {
		t.Fatalf("imported extension missing: %v %+v", err, items)
	}
	if items[0].Enabled {
		t.Fatalf("an untrusted project must disable its extensions: %+v", items[0])
	}

	trusted := &App{}
	t.Cleanup(func() { _ = trusted.CloseProject() })
	if _, err := trusted.OpenProjectBundle(bundle, true); err != nil {
		t.Fatalf("trusted open: %v", err)
	}
	s2, _, _, _ := trusted.refs()
	items2, _ := s2.ListExtensions()
	if len(items2) != 1 || !items2[0].Enabled {
		t.Fatalf("a trusted open should keep the extension enabled: %+v", items2)
	}
}

// TestBundleRejectsHostileAndBrokenFiles: zip-slip entries, wrong format, missing manifest and a
// plain non-zip file are refused and nothing is written outside the project folder.
func TestBundleRejectsHostileAndBrokenFiles(t *testing.T) {
	isolateProjectConfig(t)
	dir := t.TempDir()

	writeZip := func(name string, entries map[string]string) string {
		p := filepath.Join(dir, name)
		f, err := os.Create(p)
		if err != nil {
			t.Fatal(err)
		}
		zw := zip.NewWriter(f)
		for n, body := range entries {
			w, err := zw.Create(n)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := w.Write([]byte(body)); err != nil {
				t.Fatal(err)
			}
		}
		zw.Close()
		f.Close()
		return p
	}
	goodMan, _ := json.Marshal(BundleManifest{Format: bundleFormat, Version: bundleVersion, Name: "x", CreatedAt: nowMs()})

	app := &App{}
	t.Cleanup(func() { _ = app.CloseProject() })

	cases := []struct {
		name string
		path string
		want string
	}{
		{"slip", writeZip("slip.dk", map[string]string{"manifest.json": string(goodMan), "../escape.txt": "pwn"}), "unexpected entry"},
		{"abs", writeZip("abs.dk", map[string]string{"manifest.json": string(goodMan), "/etc/passwd": "pwn"}), "unexpected entry"},
		{"extra", writeZip("extra.dk", map[string]string{"manifest.json": string(goodMan), "notes.txt": "x"}), "unexpected entry"},
		{"format", writeZip("format.dk", map[string]string{"manifest.json": `{"format":"other-tool","version":1}`}), "not a dkproxy project file"},
		{"nomanifest", writeZip("nomanifest.dk", map[string]string{"dkproxy.db": "x"}), "no manifest.json"},
		{"newer", writeZip("newer.dk", map[string]string{"manifest.json": `{"format":"dkproxy-project","version":99}`}), "newer"},
	}
	for _, c := range cases {
		if _, err := app.OpenProjectBundle(c.path, true); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Fatalf("%s: want error containing %q, got %v", c.name, c.want, err)
		}
	}
	// a bundle with a manifest but no database
	empty := writeZip("nodb.dk", map[string]string{"manifest.json": string(goodMan)})
	if _, err := app.OpenProjectBundle(empty, true); err == nil || !strings.Contains(err.Error(), "no dkproxy.db") {
		t.Fatalf("bundle without a database should be refused, got %v", err)
	}
	// nothing escaped next to the archive
	if _, err := os.Stat(filepath.Join(filepath.Dir(dir), "escape.txt")); err == nil {
		t.Fatalf("zip-slip entry was written outside the project folder")
	}
	// not a zip at all
	plain := filepath.Join(dir, "plain.dk")
	if err := os.WriteFile(plain, []byte("not a zip"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := app.OpenProjectBundle(plain, true); err == nil || !strings.Contains(err.Error(), "not a dkproxy project file") {
		t.Fatalf("non-zip file should be refused, got %v", err)
	}
}

// TestNewProjectAtRefusesExistingProject: "New project on disk" creates the folder and refuses to
// overwrite a project that is already there.
func TestNewProjectAtRefusesExistingProject(t *testing.T) {
	isolateProjectConfig(t)
	app := &App{}
	t.Cleanup(func() { _ = app.CloseProject() })
	loc := filepath.Join(t.TempDir(), "engagement", "att")
	info, err := app.NewProjectAt(loc)
	if err != nil {
		t.Fatalf("NewProjectAt: %v", err)
	}
	if info.Name != "att" || info.Path != loc {
		t.Fatalf("project should open at the chosen folder: %+v", info)
	}
	if _, err := os.Stat(filepath.Join(loc, "dkproxy.db")); err != nil {
		t.Fatalf("project database not created: %v", err)
	}
	if _, err := (&App{}).NewProjectAt(loc); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("existing project should be refused, got %v", err)
	}
	if _, err := (&App{}).NewProjectAt("  "); err == nil {
		t.Fatalf("empty location should be refused")
	}
}

// TestTemporaryProjectIsScratchAndCleanedUp: the "Temporary project in memory" choice opens a
// scratch project under the temp root, keeps it out of the recent list and deletes it on close.
func TestTemporaryProjectIsScratchAndCleanedUp(t *testing.T) {
	isolateProjectConfig(t)
	app := &App{}
	info, err := app.NewTemporaryProject()
	if err != nil {
		t.Fatalf("NewTemporaryProject: %v", err)
	}
	if !info.Temp {
		t.Fatalf("temporary project should be flagged: %+v", info)
	}
	if !strings.HasPrefix(info.Path, tempProjectRoot()) {
		t.Fatalf("temporary project should live under %s, got %s", tempProjectRoot(), info.Path)
	}
	if _, err := os.Stat(filepath.Join(info.Path, "dkproxy.db")); err != nil {
		t.Fatalf("temporary project database missing: %v", err)
	}
	for _, p := range loadRegistry() {
		if p.Path == info.Path {
			t.Fatalf("temporary project must not join the recent list: %+v", p)
		}
	}
	if err := app.CloseProject(); err != nil {
		t.Fatalf("CloseProject: %v", err)
	}
	if _, err := os.Stat(info.Path); err == nil {
		t.Fatalf("temporary project folder should be removed on close: %s", info.Path)
	}
}

// TestAutomationPauseStopsAutoBackup: "Pause automated tasks" keeps the auto-backup ticker off
// until ResumeAutomatedTasks is called.
func TestAutomationPauseStopsAutoBackup(t *testing.T) {
	isolateProjectConfig(t)
	app := newProjectApp(t, t.TempDir())
	_, eng, _, err := app.refs()
	if err != nil {
		t.Fatal(err)
	}
	s := eng.Settings()
	s.AutoBackupMinutes = 1
	eng.UpdateSettings(s)

	app.SetAutomationPaused(true)
	if st := app.GetStartupState(); !st.AutomationPaused {
		t.Fatalf("startup state should report the pause: %+v", st)
	}
	app.restartAutoBackup()
	app.backupMu.Lock()
	running := app.backupStop != nil
	app.backupMu.Unlock()
	if running {
		t.Fatalf("auto-backup ticker must stay off while automated tasks are paused")
	}

	if err := app.ResumeAutomatedTasks(); err != nil {
		t.Fatalf("ResumeAutomatedTasks: %v", err)
	}
	app.backupMu.Lock()
	running = app.backupStop != nil
	app.backupMu.Unlock()
	if !running {
		t.Fatalf("auto-backup ticker should start after ResumeAutomatedTasks")
	}
	app.stopAutoBackup()
	if st := app.GetStartupState(); st.AutomationPaused {
		t.Fatalf("pause should be cleared after resume: %+v", st)
	}
}

// TestLaunchBundleArg: a .dk file passed on the command line (or --open) is the bundle to open.
func TestLaunchBundleArg(t *testing.T) {
	cases := []struct {
		args []string
		want string
	}{
		{[]string{"dkproxy.exe", `D:\proj\att.dk`}, `D:\proj\att.dk`},
		{[]string{"dkproxy.exe", "--open", "/tmp/att.dk"}, "/tmp/att.dk"},
		{[]string{"dkproxy.exe", "--open=/tmp/att.DK"}, "/tmp/att.DK"},
		{[]string{"dkproxy.exe", "--version"}, ""},
		{[]string{"dkproxy.exe", "--open"}, ""},
		{[]string{"dkproxy.exe"}, ""},
		{[]string{"dkproxy.exe", "--open", "/tmp/x.burp"}, "/tmp/x.burp"},
		{[]string{"dkproxy.exe", "--some-flag", "/tmp/y.dk"}, "/tmp/y.dk"},
	}
	for _, c := range cases {
		if got := launchBundleArg(c.args); got != c.want {
			t.Fatalf("launchBundleArg(%v) = %q, want %q", c.args, got, c.want)
		}
	}
}

// TestShouldRegisterAssociation: only the shipped dkproxy.exe may claim .dk files.
func TestShouldRegisterAssociation(t *testing.T) {
	yes := []string{`C:\Program Files\dkproxy\dkproxy.exe`, `/usr/local/bin/dkproxy.exe`, `dkproxy.EXE`}
	for _, p := range yes {
		if !shouldRegisterAssociation(p) {
			t.Fatalf("%q should register the .dk association", p)
		}
	}
	no := []string{"", `C:\repo\bin\dkproxy-server.exe`, `C:\repo\dkproxy.test.exe`, `/usr/bin/dkproxy`, `C:\tools\other.exe`}
	for _, p := range no {
		if shouldRegisterAssociation(p) {
			t.Fatalf("%q must not claim the .dk association", p)
		}
	}
	t.Setenv("DKPROXY_NO_FILEASSOC", "1")
	if shouldRegisterAssociation(`C:\Program Files\dkproxy\dkproxy.exe`) {
		t.Fatalf("DKPROXY_NO_FILEASSOC=1 must opt out")
	}
}

// TestBundleTimestampKeepsManifestVersion guards against a future manifest silently being treated
// as current: the version is written from the constant and compared on open.
func TestBundleTimestampKeepsManifestVersion(t *testing.T) {
	isolateProjectConfig(t)
	app := newProjectApp(t, t.TempDir())
	b := filepath.Join(t.TempDir(), "v.dk")
	if _, err := app.SaveProjectBundle(b); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.OpenReader(b)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	man, err := readBundleManifest(&zr.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if man.Version != bundleVersion {
		t.Fatalf("manifest version %d should equal bundleVersion %d", man.Version, bundleVersion)
	}
	if nowMs()-man.CreatedAt > 60000 || man.CreatedAt-time.Now().UnixMilli() > 60000 {
		t.Fatalf("manifest timestamp should be now: %d", man.CreatedAt)
	}
}
