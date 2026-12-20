package main

// R72 — Automatic backup (Settings → Project → Automatic backup).
// Snapshots the project's SQLite database into <project>/backups/ using VACUUM INTO, which is
// safe while the store is open and produces a consistent single-file copy (committed data only).
// "Backup now" is available manually; an optional interval (AutoBackupMinutes) starts a ticker in
// the App while the project is open. Backups can be listed and deleted from the settings page.

import (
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
}

// autoBackupUnit is the length of one "minute" for the auto-backup ticker (overridable in tests).
var autoBackupUnit = time.Minute

// BackupDir is the project-local folder holding backup snapshots.
func (s *Store) BackupDir() string { return filepath.Join(s.dir, "backups") }

// CreateBackup writes a consistent snapshot of the project database into the backups folder.
func (s *Store) CreateBackup() (BackupInfo, error) {
	dir := s.BackupDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return BackupInfo{}, fmt.Errorf("create backups folder: %w", err)
	}
	now := time.Now()
	name := "dkproxy-backup-" + now.Format("20060102-150405.000000") + ".db"
	dest := filepath.Join(dir, name)
	s.mu.Lock()
	_, err := s.db.Exec("VACUUM INTO '" + strings.ReplaceAll(dest, "'", "''") + "'")
	s.mu.Unlock()
	if err != nil {
		return BackupInfo{}, fmt.Errorf("backup failed: %w", err)
	}
	fi, err := os.Stat(dest)
	if err != nil {
		return BackupInfo{}, err
	}
	return BackupInfo{Name: name, Size: fi.Size(), CreatedAt: now.UnixMilli()}, nil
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
			out = append(out, BackupInfo{Name: e.Name(), Size: fi.Size(), CreatedAt: fi.ModTime().UnixMilli()})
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

func (a *App) CreateBackup() (BackupInfo, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return BackupInfo{}, err
	}
	return store.CreateBackup()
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
				if b, berr := store.CreateBackup(); berr != nil {
					engine.logEvent("auto backup failed: %v", berr)
				} else {
					engine.logEvent("auto backup saved: %s", b.Name)
				}
			}
		}
	}()
}
