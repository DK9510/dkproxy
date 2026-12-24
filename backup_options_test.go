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

// TestBackupInScopeOnlyFilter covers R79 P43 "Include in-scope items only": the snapshot keeps the
// in-scope flow and the issues hanging off it, drops out-of-scope flows and their issues, and a
// plain backup keeps everything.
func TestBackupInScopeOnlyFilter(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "backup-scope-origin")
	}))
	defer origin.Close()
	ta := origin.Listener.Addr().(*net.TCPAddr)
	for _, p := range []string{"/inscope", "/outscope"} {
		if f, err := eng.SendRepeater(RepeaterRequest{Scheme: "http", Host: "127.0.0.1", Port: ta.Port, Method: "GET", Path: p}); err != nil || f.Status != 200 {
			t.Fatalf("seed flow %s failed: %v status=%d", p, err, f.Status)
		}
	}
	if _, err := store.RecomputeFlowScope(func(rawURL string) bool { return strings.Contains(rawURL, "/inscope") }); err != nil {
		t.Fatalf("RecomputeFlowScope: %v", err)
	}
	flows, _, err := store.ListFlows(50, 0, "")
	if err != nil {
		t.Fatalf("ListFlows: %v", err)
	}
	var inFlow, outFlow int64
	for _, f := range flows {
		if strings.Contains(f.URL, "/inscope") {
			inFlow = f.ID
		} else if strings.Contains(f.URL, "/outscope") {
			outFlow = f.ID
		}
	}
	if inFlow == 0 || outFlow == 0 {
		t.Fatalf("seeded flows not found: in=%d out=%d", inFlow, outFlow)
	}
	for _, ins := range []struct {
		fp    string
		flow  int64
		url   string
		title string
	}{
		{"fp-inscope", inFlow, "http://127.0.0.1/inscope", "in-scope issue"},
		{"fp-outscope", outFlow, "http://127.0.0.1/outscope", "out-of-scope issue"},
	} {
		if _, err := store.InsertIssue(&Issue{Fingerprint: ins.fp, CheckID: "test", Title: ins.title, Severity: "info", Confidence: "firm", Kind: "passive", FlowID: ins.flow, URL: ins.url}); err != nil {
			t.Fatalf("InsertIssue %s: %v", ins.fp, err)
		}
	}

	// in-scope only
	bIn, err := store.CreateBackup(BackupOptions{InScopeOnly: true})
	if err != nil {
		t.Fatalf("CreateBackup(in-scope): %v", err)
	}
	db := openBackupDB(t, filepath.Join(store.BackupDir(), bIn.Name))
	var flowsIn, issuesIn int
	var issueTitles []string
	if err := db.QueryRow(`SELECT count(*) FROM flows`).Scan(&flowsIn); err != nil {
		t.Fatalf("count flows: %v", err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM issues`).Scan(&issuesIn); err != nil {
		t.Fatalf("count issues: %v", err)
	}
	rows, err := db.Query(`SELECT title FROM issues`)
	if err != nil {
		t.Fatalf("select issues: %v", err)
	}
	for rows.Next() {
		var title string
		if err := rows.Scan(&title); err == nil {
			issueTitles = append(issueTitles, title)
		}
	}
	_ = rows.Close()
	// the settings row survives the filter: a backup is a full project DB, not only traffic
	var settingsRows int
	if err := db.QueryRow(`SELECT count(*) FROM settings`).Scan(&settingsRows); err != nil {
		t.Fatalf("count settings: %v", err)
	}
	_ = db.Close()
	if flowsIn != 1 {
		t.Fatalf("in-scope backup should keep exactly 1 flow (got %d)", flowsIn)
	}
	if issuesIn != 1 || len(issueTitles) != 1 || issueTitles[0] != "in-scope issue" {
		t.Fatalf("in-scope backup should keep only the in-scope issue, got %d %v", issuesIn, issueTitles)
	}

	// a plain backup keeps both flows and both issues
	bAll, err := store.CreateBackup(BackupOptions{})
	if err != nil {
		t.Fatalf("CreateBackup(full): %v", err)
	}
	db2 := openBackupDB(t, filepath.Join(store.BackupDir(), bAll.Name))
	var flowsAll, issuesAll int
	if err := db2.QueryRow(`SELECT count(*) FROM flows`).Scan(&flowsAll); err != nil {
		t.Fatalf("count flows (full): %v", err)
	}
	if err := db2.QueryRow(`SELECT count(*) FROM issues`).Scan(&issuesAll); err != nil {
		t.Fatalf("count issues (full): %v", err)
	}
	_ = db2.Close()
	if flowsAll != 2 || issuesAll != 2 {
		t.Fatalf("plain backup should keep every flow/issue, got flows=%d issues=%d", flowsAll, issuesAll)
	}

	// App.CreateBackup honours the setting from the live engine settings.
	app := &App{store: store, engine: eng, ca: ca}
	s := eng.Settings()
	s.AutoBackupInScopeOnly = true
	eng.UpdateSettings(s)
	ba, err := app.CreateBackup()
	if err != nil {
		t.Fatalf("App.CreateBackup: %v", err)
	}
	db3 := openBackupDB(t, filepath.Join(store.BackupDir(), ba.Name))
	var appFlows int
	if err := db3.QueryRow(`SELECT count(*) FROM flows`).Scan(&appFlows); err != nil {
		t.Fatalf("count flows (app): %v", err)
	}
	_ = db3.Close()
	if appFlows != 1 {
		t.Fatalf("App.CreateBackup with Include in-scope items only on should keep 1 flow, got %d", appFlows)
	}
	if ba.Kind != "manual" {
		t.Fatalf("Backup now snapshot should be kind manual, got %q", ba.Kind)
	}
}

func openBackupDB(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open backup %s: %v", path, err)
	}
	return db
}

// TestAutoBackupRollingFileAndCleanShutdown covers R79 P43: the ticker writes ONE rolling
// auto-backup.db (overwritten on the next tick), "Delete backup file on clean shutdown" removes it
// on a clean exit (default on) and leaves it when switched off, and BackupStatus reports what the
// last backup did.
func TestAutoBackupRollingFileAndCleanShutdown(t *testing.T) {
	eng, store, ca := testEngine(t, defaultSettings())
	app := &App{store: store, engine: eng, ca: ca}
	old := autoBackupUnit
	autoBackupUnit = 25 * time.Millisecond
	defer func() { autoBackupUnit = old }()
	defer app.stopAutoBackup()

	if got := defaultSettings().AutoBackupDeleteOnShutdown(); !got {
		t.Fatalf("delete-on-clean-shutdown must default to on (Burp's checked state)")
	}
	// a settings record that never stored the option is normalised to Burp's checked default, and an
	// explicit false survives.
	if g := normalizeSettings(Settings{}); !g.AutoBackupDeleteOnShutdown() {
		t.Fatalf("normalizeSettings must default delete-on-clean-shutdown to on")
	}
	if g := normalizeSettings(Settings{AutoBackupDeleteOnExit: boolPtr(false)}); g.AutoBackupDeleteOnShutdown() {
		t.Fatalf("an explicit delete-on-clean-shutdown=false must be kept")
	}
	if g := normalizeSettings(Settings{}); g.AutoBackupInScopeOnly || g.AutoBackupShowProgress {
		t.Fatalf("Include in-scope items only / Show progress dialog must default to off: %+v", g)
	}

	// rolling file: one entry, same name after a second tick
	b1, err := store.WriteAutoBackup(BackupOptions{})
	if err != nil {
		t.Fatalf("WriteAutoBackup: %v", err)
	}
	if b1.Name != autoBackupName || b1.Kind != "auto" || b1.Size <= 0 {
		t.Fatalf("auto backup info wrong: %+v", b1)
	}
	if !store.AutoBackupExists() {
		t.Fatalf("auto-backup.db should exist after WriteAutoBackup")
	}
	b2, err := store.WriteAutoBackup(BackupOptions{})
	if err != nil {
		t.Fatalf("second WriteAutoBackup: %v", err)
	}
	if b2.Name != autoBackupName {
		t.Fatalf("rolling auto backup must keep one name, got %q then %q", b1.Name, b2.Name)
	}
	l := store.ListBackups()
	autoCount := 0
	for _, b := range l {
		if b.Kind == "auto" {
			autoCount++
		}
	}
	if autoCount != 1 {
		t.Fatalf("exactly one rolling auto backup expected, got %d in %+v", autoCount, l)
	}
	if leftover, _ := filepath.Glob(filepath.Join(store.BackupDir(), "auto-backup.db.tmp")); len(leftover) != 0 {
		t.Fatalf("temporary snapshot left behind: %v", leftover)
	}

	// the ticker writes the rolling file, not a timestamped snapshot
	s := eng.Settings()
	s.AutoBackupMinutes = 1
	s.AutoBackupDeleteOnExit = boolPtr(true)
	eng.UpdateSettings(s)
	app.restartAutoBackup()
	deadline := time.Now().Add(3 * time.Second)
	for {
		st := app.BackupStatus()
		if st.LastAt > 0 && !st.Running {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("auto-backup ticker did not finish a backup in time: %+v", st)
		}
		time.Sleep(10 * time.Millisecond)
	}
	app.stopAutoBackup()
	st := app.BackupStatus()
	if st.LastKind != "auto" || st.LastFile != autoBackupName || st.LastBytes <= 0 || st.LastAt <= 0 {
		t.Fatalf("BackupStatus after the ticker wrong: %+v", st)
	}
	if st.Running {
		t.Fatalf("BackupStatus.running should be false once the tick is done: %+v", st)
	}
	manualBefore := 0
	for _, b := range store.ListBackups() {
		if b.Kind == "manual" {
			manualBefore++
		}
	}
	if manualBefore != 0 {
		t.Fatalf("the ticker must not create timestamped snapshots, found %d", manualBefore)
	}

	// clean shutdown with the option on (default) deletes the rolling file
	app.CleanShutdownBackup()
	if store.AutoBackupExists() {
		t.Fatalf("auto-backup.db should be deleted on a clean shutdown with the option on")
	}

	// option off → the file survives a clean shutdown
	s = eng.Settings()
	s.AutoBackupDeleteOnExit = boolPtr(false)
	eng.UpdateSettings(s)
	if _, err := store.WriteAutoBackup(BackupOptions{}); err != nil {
		t.Fatalf("WriteAutoBackup (opt off): %v", err)
	}
	app.CleanShutdownBackup()
	if !store.AutoBackupExists() {
		t.Fatalf("auto-backup.db must survive a clean shutdown when the option is off")
	}

	// a manual Backup now snapshot is never removed by the clean-shutdown hook
	s.AutoBackupDeleteOnExit = boolPtr(true)
	eng.UpdateSettings(s)
	mb, err := app.CreateBackup()
	if err != nil {
		t.Fatalf("App.CreateBackup: %v", err)
	}
	app.CleanShutdownBackup()
	if _, serr := os.Stat(filepath.Join(store.BackupDir(), mb.Name)); serr != nil {
		t.Fatalf("manual snapshot %s must not be deleted by the clean-shutdown hook: %v", mb.Name, serr)
	}
	if st := app.BackupStatus(); st.LastKind != "manual" || st.LastFile != mb.Name || st.LastError != "" {
		t.Fatalf("BackupStatus after a manual backup wrong: %+v", st)
	}
}
