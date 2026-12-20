package main

// Live Dashboard tasks — Open Suite always lists "Live audit from Proxy (all traffic)" and
// "Live passive crawl from Proxy (all traffic)" in the Tasks rail. dkproxy derives those two
// tasks from the project state and keeps them in sync whenever the task list is requested.

import "fmt"

const (
	liveAuditTaskTitle = "Live audit from Proxy (all traffic)"
	liveCrawlTaskTitle = "Live passive crawl from Proxy (all traffic)"
	// Stable identities, used instead of the (renameable) title to find the two live rows.
	liveAuditTaskKey = "audit"
	liveCrawlTaskKey = "crawl"
)

// SyncLiveTasks creates the two live dashboard tasks if missing and refreshes their detail
// (request / issue counts) when it changed. Rows are only touched when the detail differs, so
// polling the task list does not keep bumping updated_at.
func (s *Store) SyncLiveTasks() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var flows, issues int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM flows`).Scan(&flows); err != nil {
		return err
	}
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM issues`).Scan(&issues); err != nil {
		return err
	}
	now := nowMs()
	defs := []struct{ key, title, detail string }{
		{liveAuditTaskKey, liveAuditTaskTitle, fmt.Sprintf("Audit checks · passive · %d request(s) · %d issue(s)", flows, issues)},
		{liveCrawlTaskKey, liveCrawlTaskTitle, fmt.Sprintf("Crawl and audit · Lightweight · %d request(s) · %d issue(s)", flows, issues)},
	}
	for _, d := range defs {
		var id int64
		var detail string
		var hidden int
		// Find the row by its live_key; rows written before the column existed are matched by title.
		err := s.db.QueryRow(`SELECT id, detail, hidden FROM tasks WHERE kind='live' AND live_key=? ORDER BY id LIMIT 1`, d.key).Scan(&id, &detail, &hidden)
		if err != nil {
			err = s.db.QueryRow(`SELECT id, detail, hidden FROM tasks WHERE kind='live' AND live_key='' AND title=? ORDER BY id LIMIT 1`, d.title).Scan(&id, &detail, &hidden)
			if err == nil {
				_, _ = s.db.Exec(`UPDATE tasks SET live_key=? WHERE id=?`, d.key, id)
			}
		}
		if err == nil {
			if hidden != 0 {
				continue // dismissed from the Dashboard: stay hidden until RestoreLiveTasks
			}
			if detail != d.detail {
				if _, uerr := s.db.Exec(`UPDATE tasks SET detail=?, updated_at=? WHERE id=?`, d.detail, now, id); uerr != nil {
					return uerr
				}
			}
			continue
		}
		if _, ierr := s.db.Exec(`INSERT INTO tasks(kind,title,status,detail,live_key,created_at,updated_at) VALUES('live',?,?,?,?,?,?)`, d.title, "running", d.detail, d.key, now, now); ierr != nil {
			return ierr
		}
	}
	return nil
}
