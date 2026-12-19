package main

// Locator Watch persistence — the round-7 Watch (a live search that keeps matching new traffic)
// lived in page memory only and died on reload/project switch. This file stores the active
// watch (query params, initial hit ids, accumulated hits, new count, paused flag) in SQLite so
// opening the project restores it and polling resumes. Bindings: GetLocatorWatch,
// SaveLocatorWatch, DeleteLocatorWatch.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

const locatorWatchMaxHits = 2000
const locatorWatchMaxBytes = 8 * 1024 * 1024

type LocatorWatchState struct {
	Active     bool           `json:"active"`
	Paused     bool           `json:"paused"`
	Params     LocatorRequest `json:"params"`
	InitialIDs []int64        `json:"initialIds"`
	Hits       []LocatorHit   `json:"hits"`
	NewCount   int            `json:"newCount"`
	Sig        string         `json:"sig"`
	StartedAt  int64          `json:"startedAt"`
	LastCheck  int64          `json:"lastCheck"`
}

// ---------------------------------------------------------------- store

func (s *Store) GetLocatorWatch() (*LocatorWatchState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var raw string
	err := s.db.QueryRow(`SELECT state FROM locator_watch WHERE id=1`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var w LocatorWatchState
	if err := json.Unmarshal([]byte(raw), &w); err != nil {
		return nil, err
	}
	if w.InitialIDs == nil {
		w.InitialIDs = []int64{}
	}
	if w.Hits == nil {
		w.Hits = []LocatorHit{}
	}
	return &w, nil
}

func (s *Store) SaveLocatorWatch(w *LocatorWatchState) error {
	raw, err := json.Marshal(w)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err = s.db.Exec(`INSERT OR REPLACE INTO locator_watch(id,state,updated_at) VALUES(1,?,?)`, string(raw), nowMs())
	return err
}

func (s *Store) DeleteLocatorWatch() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM locator_watch WHERE id=1`)
	return err
}

// ---------------------------------------------------------------- bindings

func (a *App) GetLocatorWatch() (*LocatorWatchState, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.GetLocatorWatch()
}

// SaveLocatorWatch stores the active watch; an inactive state clears it (so callers can either
// delete or save active=false). Query params are validated and the limit is clamped to 1..500.
func (a *App) SaveLocatorWatch(w LocatorWatchState) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	if !w.Active {
		return store.DeleteLocatorWatch()
	}
	switch w.Params.Type {
	case "text", "comments", "scripts", "references", "parameters":
	default:
		return errors.New("unsupported Locator watch type")
	}
	if w.Params.Type == "text" && strings.TrimSpace(w.Params.Text) == "" {
		return errors.New("a text watch needs a pattern")
	}
	if w.Params.Limit <= 0 {
		w.Params.Limit = 200
	}
	if w.Params.Limit > 500 {
		w.Params.Limit = 500
	}
	if len(w.Hits) > locatorWatchMaxHits {
		return errors.New("too many hits for a Locator watch")
	}
	if w.InitialIDs == nil {
		w.InitialIDs = []int64{}
	}
	if w.Hits == nil {
		w.Hits = []LocatorHit{}
	}
	if w.StartedAt == 0 {
		w.StartedAt = nowMs()
	}
	if w.LastCheck == 0 {
		w.LastCheck = w.StartedAt
	}
	// Recompute the new count from initial ids so a stale client value cannot disagree.
	n := 0
	for _, h := range w.Hits {
		found := false
		for _, id := range w.InitialIDs {
			if id == h.FlowID {
				found = true
				break
			}
		}
		if !found {
			n++
		}
	}
	w.NewCount = n
	raw, _ := json.Marshal(w)
	if len(raw) > locatorWatchMaxBytes {
		return errors.New("Locator watch state is too large")
	}
	return store.SaveLocatorWatch(&w)
}

func (a *App) DeleteLocatorWatch() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteLocatorWatch()
}
