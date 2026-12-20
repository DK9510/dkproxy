package main

// R79 P1 — .dk project bundles and the startup project chooser.
//
// A dkproxy project is a folder (dkproxy.db + ca/). A .dk bundle is a zip that carries a
// consistent snapshot of that folder (VACUUM INTO so the WAL is folded in), a manifest, and the
// project CA. Saving writes one portable file; opening imports it into the projects root as a
// normal project and opens it. The app is launched with `dkproxy <file.dk>` (or `--open <file.dk>`)
// to open a bundle straight from the Explorer, and `?startup=1` in the UI URL shows the Burp-style
// new-project chooser (Temporary project in memory · New project on disk · Open existing project).

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

const (
	bundleExt     = ".dk"
	bundleFormat  = "dkproxy-project"
	bundleVersion = 1
	// maxBundleUnpacked caps what a .dk may unpack to (a project with history can be large, but a
	// hostile archive should not be able to fill the disk).
	maxBundleUnpacked = int64(4) << 30
)

// BundleManifest is the manifest.json entry of a .dk archive.
type BundleManifest struct {
	Format     string `json:"format"`
	Version    int    `json:"version"`
	Name       string `json:"name"`
	AppVersion string `json:"appVersion"`
	CreatedAt  int64  `json:"createdAt"`
	Flows      int    `json:"flows"`
}

// BundleResult describes a written .dk bundle.
type BundleResult struct {
	Path  string `json:"path"`
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

// StartupState is what the startup chooser and the project menu read from the backend.
type StartupState struct {
	ProjectsRoot     string      `json:"projectsRoot"`
	Current          ProjectInfo `json:"current"`
	AutomationPaused bool        `json:"automationPaused"`
	BundleOpened     string      `json:"bundleOpened"`
	AppVersion       string      `json:"appVersion"`
}

// openOpts are the per-open switches (see openProjectOpts).
type openOpts struct {
	Trust    bool // false: extensions carried by the project are disabled before it is used
	Register bool // add the project to the recent-projects list
	Temp     bool // scratch project: not registered, deleted when it is closed
}

// ---- store helpers ---------------------------------------------------------

// snapshotTo writes a consistent copy of the project database to dest (VACUUM INTO folds the WAL
// in, so the copy is a single self-contained file that can be zipped).
func (s *Store) snapshotTo(dest string) error {
	s.mu.Lock()
	_, err := s.db.Exec("VACUUM INTO '" + strings.ReplaceAll(dest, "'", "''") + "'")
	s.mu.Unlock()
	if err != nil {
		return fmt.Errorf("snapshot project database: %w", err)
	}
	return nil
}

func (s *Store) countFlows() int {
	var n int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM flows").Scan(&n); err != nil {
		return 0
	}
	return n
}

// disableExtensions turns off every extension stored in the project and reports how many changed.
// Opening a project file that was not trusted must not run its JavaScript.
func (s *Store) disableExtensions() int {
	items, err := s.ListExtensions()
	if err != nil {
		return 0
	}
	n := 0
	for _, it := range items {
		if !it.Enabled {
			continue
		}
		if s.SetExtensionEnabled(it.ID, false) == nil {
			n++
		}
	}
	return n
}

// ---- save ------------------------------------------------------------------

// SaveProjectBundle writes the open project to a .dk file at path (the .dk suffix is added when
// missing) and returns what it wrote.
func (a *App) SaveProjectBundle(path string) (BundleResult, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return BundleResult{}, err
	}
	path = strings.TrimSpace(path)
	if path == "" {
		return BundleResult{}, errors.New("choose a file name for the project bundle")
	}
	if !strings.HasSuffix(strings.ToLower(path), bundleExt) {
		path += bundleExt
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return BundleResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return BundleResult{}, fmt.Errorf("create bundle folder: %w", err)
	}

	snap := filepath.Join(os.TempDir(), fmt.Sprintf("dkproxy-bundle-%d.db", time.Now().UnixNano()))
	defer os.Remove(snap)
	if err := store.snapshotTo(snap); err != nil {
		return BundleResult{}, err
	}

	a.mu.RLock()
	proj := a.project
	a.mu.RUnlock()
	man := BundleManifest{
		Format:     bundleFormat,
		Version:    bundleVersion,
		Name:       proj.Name,
		AppVersion: appVersion,
		CreatedAt:  nowMs(),
		Flows:      store.countFlows(),
	}
	manJSON, err := json.MarshalIndent(man, "", "  ")
	if err != nil {
		return BundleResult{}, err
	}

	part := abs + ".part"
	f, err := os.Create(part)
	if err != nil {
		return BundleResult{}, fmt.Errorf("create project bundle: %w", err)
	}
	zw := zip.NewWriter(f)
	fail := func(err error) (BundleResult, error) {
		_ = zw.Close()
		_ = f.Close()
		_ = os.Remove(part)
		return BundleResult{}, err
	}
	if err := zipWriteBytes(zw, "manifest.json", manJSON); err != nil {
		return fail(err)
	}
	if err := zipWriteFile(zw, "dkproxy.db", snap); err != nil {
		return fail(err)
	}
	for name, file := range map[string]string{
		"ca/dkproxy-ca.pem":     "dkproxy-ca.pem",
		"ca/dkproxy-ca-key.pem": "dkproxy-ca-key.pem",
	} {
		src := filepath.Join(store.dir, "ca", file)
		if _, err := os.Stat(src); err != nil {
			continue // a project that never started the proxy has no CA yet
		}
		if err := zipWriteFile(zw, name, src); err != nil {
			return fail(err)
		}
	}
	if err := zw.Close(); err != nil {
		_ = f.Close()
		_ = os.Remove(part)
		return BundleResult{}, err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(part)
		return BundleResult{}, err
	}
	if err := os.Rename(part, abs); err != nil {
		_ = os.Remove(part)
		return BundleResult{}, err
	}
	fi, err := os.Stat(abs)
	if err != nil {
		return BundleResult{}, err
	}
	return BundleResult{Path: abs, Name: filepath.Base(abs), Bytes: fi.Size()}, nil
}

// SaveProjectBundleDialog shows the native save dialog and writes the bundle where the user chose.
func (a *App) SaveProjectBundleDialog() (BundleResult, error) {
	if a.wailsApp == nil {
		return BundleResult{}, errors.New("native dialog not ready")
	}
	name := "project"
	if a.mu.RLock(); true {
		if strings.TrimSpace(a.project.Name) != "" {
			name = a.project.Name
		}
		a.mu.RUnlock()
	}
	path, err := a.wailsApp.Dialog.SaveFile().
		SetMessage("Save dkproxy project file").
		AddFilter("dkproxy project (*.dk)", "*"+bundleExt).
		SetFilename(safeProjectName(name) + bundleExt).
		PromptForSingleSelection()
	if err != nil {
		return BundleResult{}, err
	}
	if strings.TrimSpace(path) == "" {
		return BundleResult{}, errors.New("cancelled")
	}
	return a.SaveProjectBundle(path)
}

func zipWriteBytes(zw *zip.Writer, name string, data []byte) error {
	w, err := zw.Create(name)
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func zipWriteFile(zw *zip.Writer, name, src string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	w, err := zw.Create(name)
	if err != nil {
		return err
	}
	if _, err := io.Copy(w, in); err != nil {
		return err
	}
	return nil
}

// ---- open ------------------------------------------------------------------

// OpenProjectBundle imports a .dk file into the projects root and opens the resulting project.
// trust=false disables the extensions saved in the project so opening a project file from someone
// else cannot run their JavaScript.
func (a *App) OpenProjectBundle(path string, trust bool) (ProjectInfo, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return ProjectInfo{}, errors.New("project file path is empty")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return ProjectInfo{}, err
	}
	zr, err := zip.OpenReader(abs)
	if err != nil {
		return ProjectInfo{}, fmt.Errorf("not a dkproxy project file: %w", err)
	}
	defer zr.Close()

	man, err := readBundleManifest(&zr.Reader)
	if err != nil {
		return ProjectInfo{}, err
	}
	if man.Format != bundleFormat {
		return ProjectInfo{}, fmt.Errorf("not a dkproxy project file (format %q)", man.Format)
	}
	if man.Version > bundleVersion {
		return ProjectInfo{}, fmt.Errorf("project file version %d is newer than this dkproxy (%d)", man.Version, bundleVersion)
	}

	base := safeProjectName(strings.TrimSuffix(filepath.Base(abs), filepath.Ext(abs)))
	dest := filepath.Join(projectsRoot(), base)
	if _, err := os.Stat(dest); err == nil {
		dest = filepath.Join(projectsRoot(), fmt.Sprintf("%s-%d", base, time.Now().Unix()))
	}
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return ProjectInfo{}, fmt.Errorf("create project folder: %w", err)
	}
	if err := extractBundle(&zr.Reader, dest); err != nil {
		_ = os.RemoveAll(dest)
		return ProjectInfo{}, err
	}
	if _, err := os.Stat(filepath.Join(dest, "dkproxy.db")); err != nil {
		_ = os.RemoveAll(dest)
		return ProjectInfo{}, errors.New("project file has no dkproxy.db")
	}
	info, err := a.openProjectOpts(dest, openOpts{Trust: trust, Register: true})
	if err != nil {
		_ = os.RemoveAll(dest)
		return ProjectInfo{}, err
	}
	a.mu.Lock()
	a.startupBundle = abs
	a.mu.Unlock()
	return info, nil
}

// OpenProjectBundleDialog shows the native open dialog and imports the chosen .dk file.
func (a *App) OpenProjectBundleDialog(trust bool) (ProjectInfo, error) {
	if a.wailsApp == nil {
		return ProjectInfo{}, errors.New("native dialog not ready")
	}
	path, err := a.wailsApp.Dialog.OpenFile().
		SetTitle("Open dkproxy project file").
		AddFilter("dkproxy project (*.dk)", "*"+bundleExt).
		CanChooseFiles(true).CanChooseDirectories(false).
		SetDirectory(projectsRoot()).
		PromptForSingleSelection()
	if err != nil {
		return ProjectInfo{}, err
	}
	if strings.TrimSpace(path) == "" {
		return ProjectInfo{}, errors.New("cancelled")
	}
	return a.OpenProjectBundle(path, trust)
}

// PickProjectBundle shows the native open dialog and returns the chosen .dk path without opening
// it — the startup chooser fills its selection first and applies "Trust this project file" on Next.
func (a *App) PickProjectBundle() (string, error) {
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	path, err := a.wailsApp.Dialog.OpenFile().
		SetTitle("Open dkproxy project file").
		AddFilter("dkproxy project (*.dk)", "*"+bundleExt).
		CanChooseFiles(true).CanChooseDirectories(false).
		SetDirectory(projectsRoot()).
		PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(path), nil
}

func readBundleManifest(r *zip.Reader) (BundleManifest, error) {
	var man BundleManifest
	for _, f := range r.File {
		if path.Clean(strings.ReplaceAll(f.Name, "\\", "/")) != "manifest.json" {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return man, err
		}
		defer rc.Close()
		b, err := io.ReadAll(io.LimitReader(rc, 1<<20))
		if err != nil {
			return man, err
		}
		if err := json.Unmarshal(b, &man); err != nil {
			return man, errors.New("project file manifest is not valid JSON")
		}
		return man, nil
	}
	return man, errors.New("project file has no manifest.json")
}

// extractBundle unpacks the archive into dest. Entry names are an allow-list and any traversal
// attempt is refused rather than sanitised, so a hostile .dk cannot write outside dest.
func extractBundle(r *zip.Reader, dest string) error {
	var total int64
	for _, f := range r.File {
		raw := strings.ReplaceAll(f.Name, "\\", "/")
		if strings.HasSuffix(raw, "/") {
			continue // plain directory entry
		}
		if strings.HasPrefix(raw, "/") || strings.Contains(raw, ":") || strings.Contains(raw, "..") || path.Clean(raw) != raw {
			return fmt.Errorf("project file contains an unexpected entry %q", f.Name)
		}
		allowed := raw == "manifest.json" || raw == "dkproxy.db" ||
			(strings.HasPrefix(raw, "ca/") && !strings.Contains(strings.TrimPrefix(raw, "ca/"), "/"))
		if !allowed {
			return fmt.Errorf("project file contains an unexpected entry %q", f.Name)
		}
		if raw == "manifest.json" {
			continue
		}
		total += int64(f.UncompressedSize64)
		if total > maxBundleUnpacked {
			return errors.New("project file is too large")
		}
		out := filepath.Join(dest, filepath.FromSlash(raw))
		if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
			return err
		}
		mode := os.FileMode(0o644)
		if raw == "ca/dkproxy-ca-key.pem" {
			mode = 0o600
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		w, err := os.OpenFile(out, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(w, io.LimitReader(rc, maxBundleUnpacked))
		rc.Close()
		cerr := w.Close()
		if err != nil {
			return err
		}
		if cerr != nil {
			return cerr
		}
	}
	return nil
}

// ---- project creation at a chosen location / temporary project -------------

// NewProjectAt creates a project folder at location and opens it. An existing project at that
// location is refused rather than overwritten.
func (a *App) NewProjectAt(location string) (ProjectInfo, error) {
	loc := strings.TrimSpace(location)
	if loc == "" {
		return ProjectInfo{}, errors.New("choose a folder for the new project")
	}
	abs, err := filepath.Abs(loc)
	if err != nil {
		return ProjectInfo{}, err
	}
	if fi, err := os.Stat(abs); err == nil {
		if !fi.IsDir() {
			return ProjectInfo{}, fmt.Errorf("%s exists and is not a folder", abs)
		}
		if _, err := os.Stat(filepath.Join(abs, "dkproxy.db")); err == nil {
			return ProjectInfo{}, fmt.Errorf("a dkproxy project already exists at %s — open it instead", abs)
		}
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return ProjectInfo{}, fmt.Errorf("create project folder: %w", err)
	}
	return a.openProjectOpts(abs, openOpts{Trust: true, Register: true})
}

// NewTemporaryProject opens a scratch project under the system temp folder. It is not added to the
// recent projects list and its folder is deleted when the project is closed or dkproxy exits.
func (a *App) NewTemporaryProject() (ProjectInfo, error) {
	dir := filepath.Join(tempProjectRoot(), "tmp-"+time.Now().Format("20060102-150405.000"))
	return a.openProjectOpts(dir, openOpts{Trust: true, Register: false, Temp: true})
}

func tempProjectRoot() string {
	return filepath.Join(os.TempDir(), "dkproxy-temp")
}

// PickProjectLocation shows the native folder picker for the new-project Location field.
func (a *App) PickProjectLocation() (string, error) {
	if a.wailsApp == nil {
		return "", errors.New("native dialog not ready")
	}
	path, err := a.wailsApp.Dialog.OpenFile().
		SetTitle("Choose a folder for the new dkproxy project").
		CanChooseFiles(false).CanChooseDirectories(true).CanCreateDirectories(true).
		SetDirectory(projectsRoot()).
		PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	return path, nil
}

// ---- automation pause ------------------------------------------------------

// SetAutomationPaused turns the automatic background work off (or back on) for this session. The
// startup chooser's "Pause automated tasks" calls it before opening the project; automatic backups
// are the automated task dkproxy runs while a project is open.
func (a *App) SetAutomationPaused(paused bool) {
	a.backupMu.Lock()
	a.automationPaused = paused
	a.backupMu.Unlock()
	if paused {
		a.stopAutoBackup()
	}
}

// ResumeAutomatedTasks clears the pause and restarts the automated tasks.
func (a *App) ResumeAutomatedTasks() error {
	a.SetAutomationPaused(false)
	a.restartAutoBackup()
	return nil
}

// GetStartupState reports what the startup chooser and project menu need.
func (a *App) GetStartupState() StartupState {
	a.mu.RLock()
	proj, bundle := a.project, a.startupBundle
	a.mu.RUnlock()
	a.backupMu.Lock()
	paused := a.automationPaused
	a.backupMu.Unlock()
	proj.Current = true
	return StartupState{
		ProjectsRoot:     projectsRoot(),
		Current:          proj,
		AutomationPaused: paused,
		BundleOpened:     bundle,
		AppVersion:       appVersion,
	}
}

// ---- launch arguments ------------------------------------------------------

// launchBundleArg returns the .dk file the process was launched with: a positional `*.dk`
// argument (what the Windows file association passes) or `--open <path>` / `--open=<path>`.
func launchBundleArg(args []string) string {
	for i := 1; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--open" || a == "-open" || a == "--open-project":
			if i+1 < len(args) {
				return strings.TrimSpace(args[i+1])
			}
			return ""
		case strings.HasPrefix(a, "--open="):
			return strings.TrimSpace(strings.TrimPrefix(a, "--open="))
		case strings.HasPrefix(a, "-"):
			continue
		case strings.HasSuffix(strings.ToLower(a), bundleExt):
			return a
		}
	}
	return ""
}

// ---- temp project cleanup --------------------------------------------------

// cleanupTempProject deletes the scratch project folder when it is closed. Only folders under the
// temp-project root are ever removed.
func (a *App) cleanupProjectDir(p ProjectInfo) {
	if !p.Temp || p.Path == "" {
		return
	}
	root := tempProjectRoot()
	if !strings.HasPrefix(p.Path, root+string(os.PathSeparator)) {
		return
	}
	_ = os.RemoveAll(p.Path)
}
