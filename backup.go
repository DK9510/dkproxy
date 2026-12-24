package main

// R72 — Automatic backup (Settings → Project → Automatic backup).
// Snapshots the project's SQLite database into <project>/backups/ using VACUUM INTO, which is
// safe while the store is open and produces a consistent single-file copy (committed data only).
//
// R79 P43 — Burp Suite's Automatic backup options (Project → Automatic backup):
//   - "Automatically back up the project every N minutes": the ticker writes ONE rolling file
//     <project>/backups/auto-backup.db (overwritten on every tick, like Burp's single backup file);
//     "Backup now" keeps writing timestamped dkproxy-backup-<ts>.db snapshots.
//   - "Include in-scope items only": the snapshot keeps flows with in_scope = 1 plus the issues,
//     organizer items and extension runs that hang off them (and issues/organizer items/extension
//     runs with flow_id = 0) and WebSocket messages whose URL matches the project scope; every other
//     flow / child row is deleted from the copy. Repeater tabs, Intruder attacks, Decoder history,
//     Collaborator interactions, settings and extensions are not traffic and are kept whole.
//   - "Show progress dialog during backups": the App publishes a BackupStatus the UI polls to show
//     its modal while a backup runs (and for a moment after, so a fast backup is still visible).
//   - "Delete backup file on clean shutdown": App.CleanShutdownBackup removes auto-backup.db when
//     the app exits normally, so a file left on disk means the previous run did not shut down cleanly.

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// BackupInfo describes one backup file.
type BackupInfo struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt int64  `json:"createdAt"` // unix milliseconds
	Kind      string `json:"kind"`      // "auto" = the rolling automatic backup, "manual" = Backup now snapshot
}

// BackupOptions controls what a snapshot contains.
type BackupOptions struct {
	// InScopeOnly drops out-of-scope traffic from the copy ("Include in-scope items only").
	InScopeOnly bool
	// InScope is the project scope test used for rows without a stored flag (ws_messages). Nil keeps
	// every WebSocket message.
	InScope func(rawURL string) bool
}

// autoBackupName is the single rolling file the automatic backup ticker keeps up to date.
const autoBackupName = "auto-backup.db"

// BackupStatus is what the UI polls to drive the "Show progress dialog during backups" modal.
type BackupStatus struct {
	Running        bool   `json:"running"`
	StartedAt      int64  `json:"startedAt"`
	LastFile       string `json:"lastFile"`
	LastKind       string `json:"lastKind"`
	LastBytes      int64  `json:"lastBytes"`
	LastAt         int64  `json:"lastAt"`
	LastDurationMs int64  `json:"lastDurationMs"`
	LastError      string `json:"lastError"`
	InScopeOnly    bool   `json:"inScopeOnly"`
}

// autoBackupUnit is the length of one "minute" for the auto-backup ticker (overridable in tests).
var autoBackupUnit = time.Minute

// BackupDir is the project-local folder holding backup snapshots.
func (s *Store) BackupDir() string { return filepath.Join(s.dir, "backups") }

// AutoBackupPath is the rolling automatic backup file.
func (s *Store) AutoBackupPath() string { return filepath.Join(s.BackupDir(), autoBackupName) }

// snapshotTo writes a VACUUM INTO copy of the project database at dest (which must not exist) and
// applies the in-scope filter when asked.
func (s *Store) backupSnapshotTo(dest string, opts BackupOptions) error {
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return fmt.Errorf("create backups folder: %w", err)
	}
	_ = os.Remove(dest) // VACUUM INTO refuses an existing target
	s.mu.Lock()
	_, err := s.db.Exec("VACUUM INTO '" + strings.ReplaceAll(dest, "'", "''") + "'")
	s.mu.Unlock()
	if err != nil {
		return fmt.Errorf("backup failed: %w", err)
	}
	if opts.InScopeOnly {
		if ferr := filterBackupInScope(dest, opts.InScope); ferr != nil {
			_ = os.Remove(dest)
			return fmt.Errorf("in-scope filter failed: %w", ferr)
		}
	}
	return nil
}

// filterBackupInScope prunes out-of-scope traffic from a backup copy (see the file header for the
// exact rule set).
func filterBackupInScope(path string, inScope func(string) bool) error {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	stmts := []string{
		`DELETE FROM flows WHERE in_scope = 0`,
		`DELETE FROM issue_messages WHERE issue_id NOT IN (SELECT id FROM issues WHERE flow_id = 0 OR flow_id IN (SELECT id FROM flows))`,
		`DELETE FROM issues WHERE flow_id > 0 AND flow_id NOT IN (SELECT id FROM flows)`,
		`DELETE FROM organizer_items WHERE flow_id > 0 AND flow_id NOT IN (SELECT id FROM flows)`,
		`DELETE FROM extension_runs WHERE flow_id > 0 AND flow_id NOT IN (SELECT id FROM flows)`,
	}
	for _, q := range stmts {
		if _, err := db.Exec(q); err != nil && !strings.Contains(err.Error(), "no such table") {
			return err
		}
	}
	if inScope != nil {
		type row struct {
			id  int64
			url string
		}
		rows, err := db.Query(`SELECT id, url FROM ws_messages`)
		if err == nil {
			var drop []int64
			for rows.Next() {
				var r row
				if serr := rows.Scan(&r.id, &r.url); serr == nil && !inScope(r.url) {
					drop = append(drop, r.id)
				}
			}
			_ = rows.Close()
			for _, id := range drop {
				if _, derr := db.Exec(`DELETE FROM ws_messages WHERE id = ?`, id); derr != nil {
					return derr
				}
			}
		}
	}
	_, _ = db.Exec(`VACUUM`)
	return nil
}

// CreateBackup writes a timestamped snapshot of the project database into the backups folder
// ("Backup now").
func (s *Store) CreateBackup(opts BackupOptions) (BackupInfo, error) {
	now := time.Now()
	name := "dkproxy-backup-" + now.Format("20060102-150405.000000") + ".db"
	dest := filepath.Join(s.BackupDir(), name)
	if err := s.backupSnapshotTo(dest, opts); err != nil {
		return BackupInfo{}, err
	}
	fi, err := os.Stat(dest)
	if err != nil {
		return BackupInfo{}, err
	}
	return BackupInfo{Name: name, Size: fi.Size(), CreatedAt: now.UnixMilli(), Kind: "manual"}, nil
}

// WriteAutoBackup writes (overwrites) the single rolling automatic backup file. It is written to a
// temporary name first and renamed into place, so a reader never sees a half-written backup.
func (s *Store) WriteAutoBackup(opts BackupOptions) (BackupInfo, error) {
	now := time.Now()
	tmp := filepath.Join(s.BackupDir(), autoBackupName+".tmp")
	if err := s.backupSnapshotTo(tmp, opts); err != nil {
		return BackupInfo{}, err
	}
	if err := os.Rename(tmp, s.AutoBackupPath()); err != nil {
		_ = os.Remove(tmp)
		return BackupInfo{}, fmt.Errorf("publish auto backup: %w", err)
	}
	fi, err := os.Stat(s.AutoBackupPath())
	if err != nil {
		return BackupInfo{}, err
	}
	return BackupInfo{Name: autoBackupName, Size: fi.Size(), CreatedAt: now.UnixMilli(), Kind: "auto"}, nil
}

// RemoveAutoBackup deletes the rolling automatic backup file (clean shutdown). A missing file is
// not an error.
func (s *Store) RemoveAutoBackup() error {
	if err := os.Remove(s.AutoBackupPath()); err != nil && !os.IsNotExist(err) {
		return err
	}
	_ = os.Remove(s.AutoBackupPath() + ".tmp")
	return nil
}

// AutoBackupExists reports whether a rolling automatic backup file is on disk (it survives only an
// abnormal exit when "Delete backup file on clean shutdown" is on).
func (s *Store) AutoBackupExists() bool {
	_, err := os.Stat(s.AutoBackupPath())
	return err == nil
}

// ListBackups returns the backup snapshots, newest first.
func (s *Store) ListBackups() []BackupInfo {
	out := []BackupInfo{}
	entries, err := os.ReadDir(s.BackupDir())
	if err != nil {
		return out
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".db") {
			continue
		}
		if fi, err := e.Info(); err == nil {
			kind := "manual"
			if e.Name() == autoBackupName {
				kind = "auto"
			}
			out = append(out, BackupInfo{Name: e.Name(), Size: fi.Size(), CreatedAt: fi.ModTime().UnixMilli(), Kind: kind})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt > out[j].CreatedAt
		}
		return out[i].Name > out[j].Name
	})
	return out
}

// DeleteBackup removes one backup file (name must be a plain file name inside the backups folder).
func (s *Store) DeleteBackup(name string) error {
	name = strings.TrimSpace(name)
	if name == "" || name != filepath.Base(name) || name == "." || name == ".." {
		return fmt.Errorf("invalid backup name")
	}
	if err := os.Remove(filepath.Join(s.BackupDir(), name)); err != nil {
		return err
	}
	return nil
}

// ---- App bindings ----

// backupOptions reads the current snapshot options from the live settings.
func (a *App) backupOptions() BackupOptions {
	store, engine, _, err := a.refs()
	if err != nil {
		return BackupOptions{}
	}
	_ = store
	s := engine.Settings()
	opts := BackupOptions{InScopeOnly: s.AutoBackupInScopeOnly}
	if opts.InScopeOnly {
		opts.InScope = func(rawURL string) bool { return scopeAllows(s, rawURL) }
	}
	return opts
}

func (a *App) noteBackupStart(kind string) {
	a.backupMu.Lock()
	a.backupRunning = true
	a.backupStartedAt = time.Now().UnixMilli()
	a.backupLastKind = kind
	a.backupMu.Unlock()
}

func (a *App) noteBackupDone(kind string, info BackupInfo, berr error) {
	a.backupMu.Lock()
	started := a.backupStartedAt
	a.backupRunning = false
	a.backupStartedAt = 0
	a.backupLastKind = kind
	if berr != nil {
		a.backupLastError = berr.Error()
	} else {
		a.backupLastFile = info.Name
		a.backupLastBytes = info.Size
		a.backupLastError = ""
	}
	a.backupLastAt = time.Now().UnixMilli()
	if started > 0 {
		a.backupLastMs = a.backupLastAt - started
	} else {
		a.backupLastMs = 0
	}
	a.backupMu.Unlock()
}

// CreateBackup takes a manual "Backup now" snapshot, honouring "Include in-scope items only".
func (a *App) CreateBackup() (BackupInfo, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return BackupInfo{}, err
	}
	opts := a.backupOptions()
	a.noteBackupStart("manual")
	b, berr := store.CreateBackup(opts)
	a.noteBackupDone("manual", b, berr)
	return b, berr
}

func (a *App) ListBackups() []BackupInfo {
	store, _, _, err := a.refs()
	if err != nil {
		return []BackupInfo{}
	}
	return store.ListBackups()
}

func (a *App) DeleteBackup(name string) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteBackup(name)
}

// BackupStatus reports the last/current backup to the UI (polled while "Show progress dialog
// during backups" is on).
func (a *App) BackupStatus() BackupStatus {
	a.backupMu.Lock()
	defer a.backupMu.Unlock()
	st := BackupStatus{
		Running:        a.backupRunning,
		StartedAt:      a.backupStartedAt,
		LastFile:       a.backupLastFile,
		LastKind:       a.backupLastKind,
		LastBytes:      a.backupLastBytes,
		LastAt:         a.backupLastAt,
		LastDurationMs: a.backupLastMs,
		LastError:      a.backupLastError,
	}
	if _, engine, _, err := a.refs(); err == nil {
		st.InScopeOnly = engine.Settings().AutoBackupInScopeOnly
	}
	return st
}

// CleanShutdownBackup honours Burp's "Delete backup file on clean shutdown": called from main once
// the app has exited normally, it removes the rolling automatic backup file. An abnormal exit never
// reaches this, so the backup stays on disk for recovery.
func (a *App) CleanShutdownBackup() {
	store, engine, _, err := a.refs()
	if err != nil {
		return
	}
	if !engine.Settings().AutoBackupDeleteOnShutdown() {
		engine.logEvent("auto backup kept: delete-on-clean-shutdown is off")
		return
	}
	if !store.AutoBackupExists() {
		return
	}
	if rerr := store.RemoveAutoBackup(); rerr != nil {
		engine.logEvent("auto backup delete on shutdown failed: %v", rerr)
		return
	}
	engine.logEvent("auto backup deleted on clean shutdown")
}

// stopAutoBackup stops the periodic backup goroutine (if any).
func (a *App) stopAutoBackup() {
	a.backupMu.Lock()
	if a.backupStop != nil {
		close(a.backupStop)
		a.backupStop = nil
	}
	a.backupMu.Unlock()
}

// restartAutoBackup (re)starts the periodic backup goroutine from the current settings.
func (a *App) restartAutoBackup() {
	a.backupMu.Lock()
	if a.backupStop != nil {
		close(a.backupStop)
		a.backupStop = nil
	}
	// "Pause automated tasks" at startup suppresses the ticker until ResumeAutomatedTasks.
	if a.automationPaused {
		a.backupMu.Unlock()
		return
	}
	store, engine, _, err := a.refs()
	if err != nil {
		a.backupMu.Unlock()
		return
	}
	mins := engine.Settings().AutoBackupMinutes
	if mins <= 0 {
		a.backupMu.Unlock()
		return
	}
	if mins > 1440 {
		mins = 1440
	}
	stop := make(chan struct{})
	a.backupStop = stop
	a.backupMu.Unlock()
	go func() {
		t := time.NewTicker(time.Duration(mins) * autoBackupUnit)
		defer t.Stop()
		for {
			select {
			case <-stop:
				return
			case <-t.C:
				a.noteBackupStart("auto")
				b, berr := store.WriteAutoBackup(a.backupOptions())
				a.noteBackupDone("auto", b, berr)
				if berr != nil {
					engine.logEvent("auto backup failed: %v", berr)
				} else {
					engine.logEvent("auto backup saved: %s", b.Name)
				}
			}
		}
	}()
}
