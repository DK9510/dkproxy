package main

import (
	"database/sql"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestBackupCreateListDelete covers R72: manual backup via SQLite VACUUM INTO, listing, deleting,
// App bindings and validation. The snapshot must be a valid SQLite database containing the flow
// that was captured before the backup.
func TestBackupCreateListDelete(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "backup-origin")
	}))
	defer origin.Close()
	ta := origin.Listener.Addr().(*net.TCPAddr)
	if f, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: ta.Port, Method: "GET", Path: "/backup-me"}); err != nil || f.Status != 200 {
		t.Fatalf("seed flow failed: %v status=%d", err, f.Status)
	}
	if l := store.ListBackups(); len(l) != 0 {
		t.Fatalf("fresh project should have no backups, got %d", len(l))
	}

	b, err := store.CreateBackup(BackupOptions{})
	if err != nil {
		t.Fatalf("CreateBackup: %v", err)
	}
	if !strings.HasPrefix(b.Name, "dkproxy-backup-") || !strings.HasSuffix(b.Name, ".db") || b.Size <= 0 || b.CreatedAt <= 0 {
		t.Fatalf("backup info wrong: %+v", b)
	}
	path := filepath.Join(store.BackupDir(), b.Name)
	if fi, err := os.Stat(path); err != nil || fi.Size() != b.Size {
		t.Fatalf("backup file missing or size mismatch: %v %+v", err, fi)
	}
	// Snapshot validity: open it as SQLite and count the captured flow rows.
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open backup as sqlite: %v", err)
	}
	var n int
	if err := db.QueryRow("SELECT count(*) FROM flows").Scan(&n); err != nil {
		t.Fatalf("query backup flows: %v", err)
	}
	_ = db.Close()
	if n < 1 {
		t.Fatalf("backup should contain the flow captured before the backup, got %d rows", n)
	}

	// List shows the newest first.
	l := store.ListBackups()
	if len(l) != 1 || l[0].Name != b.Name {
		t.Fatalf("ListBackups wrong: %+v", l)
	}

	// App bindings.
	app := &App{store: store, engine: eng, ca: ca}
	b2, err := app.CreateBackup()
	if err != nil {
		t.Fatalf("App.CreateBackup: %v", err)
	}
	if b2.Name == b.Name {
		t.Fatalf("second backup should have a distinct name: %q", b2.Name)
	}
	if l2 := app.ListBackups(); len(l2) != 2 {
		t.Fatalf("App.ListBackups should show 2 backups, got %d", len(l2))
	}
	if err := app.DeleteBackup(b.Name); err != nil {
		t.Fatalf("App.DeleteBackup: %v", err)
	}
	if l3 := app.ListBackups(); len(l3) != 1 || l3[0].Name != b2.Name {
		t.Fatalf("after delete list wrong: %+v", l3)
	}
	// validation
	if err := store.DeleteBackup("../escape.db"); err == nil {
		t.Fatalf("path traversal name should be rejected")
	}
	if err := store.DeleteBackup(""); err == nil {
		t.Fatalf("empty name should be rejected")
	}
	if err := store.DeleteBackup("does-not-exist.db"); err == nil {
		t.Fatalf("missing backup should return an error")
	}
	// no project open
	empty := &App{}
	if _, err := empty.CreateBackup(); err == nil {
		t.Fatalf("CreateBackup without a project should error")
	}
	if got := empty.ListBackups(); len(got) != 0 {
		t.Fatalf("ListBackups without a project should be empty")
	}
}

// TestAutoBackupTicker covers R72 automatic backups: disabled with interval 0; enabled interval
// starts a ticker (autoBackupUnit shortened for the test) that writes backups; settings clamp.
func TestAutoBackupTicker(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}
	old := autoBackupUnit
	autoBackupUnit = 25 * time.Millisecond
	defer func() { autoBackupUnit = old }()
	defer app.stopAutoBackup()

	// interval 0 → no backup created
	s := eng.Settings()
	s.AutoBackupMinutes = 0
	eng.UpdateSettings(s)
	app.restartAutoBackup()
	time.Sleep(120 * time.Millisecond)
	if len(store.ListBackups()) != 0 {
		t.Fatalf("no automatic backup expected while disabled, got %d", len(store.ListBackups()))
	}

	// interval 1 → ticker writes backups
	s = eng.Settings()
	s.AutoBackupMinutes = 1
	eng.UpdateSettings(s)
	app.restartAutoBackup()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && len(store.ListBackups()) == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	app.stopAutoBackup()
	if len(store.ListBackups()) == 0 {
		t.Fatalf("auto-backup ticker did not create a backup")
	}

	// normalisation
	if g := normalizeSettings(Settings{AutoBackupMinutes: -3}); g.AutoBackupMinutes != 0 {
		t.Fatalf("negative interval should normalise to 0, got %d", g.AutoBackupMinutes)
	}
	if g := normalizeSettings(Settings{AutoBackupMinutes: 99999}); g.AutoBackupMinutes != 1440 {
		t.Fatalf("large interval should clamp to 1440, got %d", g.AutoBackupMinutes)
	}
	if g := normalizeSettings(Settings{AutoBackupMinutes: 15}); g.AutoBackupMinutes != 15 {
		t.Fatalf("valid interval should be preserved, got %d", g.AutoBackupMinutes)
	}
	if def := defaultSettings(); def.AutoBackupMinutes != 0 {
		t.Fatalf("default auto backup should be off, got %d", def.AutoBackupMinutes)
	}
}
