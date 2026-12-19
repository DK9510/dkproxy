package main

// Comparer draft persistence — the A/B text, compare mode and mask checkboxes survive a
// reload/project switch (the item shelf already persists via comparer_items, R9).
// Bindings: GetComparerDraft, SaveComparerDraft, ClearComparerDraft.

import (
	"database/sql"
	"encoding/json"
	"errors"
)

const comparerDraftMaxText = 2 << 20 // 2 MiB per side

type ComparerDraft struct {
	Left  string          `json:"left"`
	Right string          `json:"right"`
	Mode  string          `json:"mode"`
	Masks map[string]bool `json:"masks"`
	// SyncScroll links the A and B panes' vertical scroll positions proportionally (R75).
	SyncScroll bool  `json:"syncScroll"`
	UpdatedAt  int64 `json:"updatedAt"`
}

// normalizeComparerDraft validates the mode and text sizes and fills defaults.
func normalizeComparerDraft(d *ComparerDraft) error {
	switch d.Mode {
	case "":
		d.Mode = "lines"
	case "lines", "words", "semantic", "hex":
	default:
		return errors.New("unsupported Comparer mode")
	}
	if len(d.Left) > comparerDraftMaxText || len(d.Right) > comparerDraftMaxText {
		return errors.New("Comparer draft text is too large (2 MB per side max)")
	}
	clean := map[string]bool{}
	for _, k := range []string{"dates", "uuids", "hex", "numbers"} {
		clean[k] = d.Masks[k]
	}
	d.Masks = clean
	return nil
}

// ---------------------------------------------------------------- store

func (s *Store) GetComparerDraft() (ComparerDraft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var d ComparerDraft
	var rawMasks string
	var syncScroll int
	err := s.db.QueryRow(`SELECT left_text,right_text,mode,masks,sync_scroll,updated_at FROM comparer_draft WHERE id=1`).Scan(&d.Left, &d.Right, &d.Mode, &rawMasks, &syncScroll, &d.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ComparerDraft{}, nil
	}
	if err != nil {
		return ComparerDraft{}, err
	}
	d.Masks = map[string]bool{"dates": false, "uuids": false, "hex": false, "numbers": false}
	if rawMasks != "" {
		_ = json.Unmarshal([]byte(rawMasks), &d.Masks)
	}
	if d.Mode == "" {
		d.Mode = "lines"
	}
	d.SyncScroll = syncScroll != 0
	return d, nil
}

func (s *Store) SaveComparerDraft(d ComparerDraft) (ComparerDraft, error) {
	rawMasks, _ := json.Marshal(d.Masks)
	d.UpdatedAt = nowMs()
	syncScroll := 0
	if d.SyncScroll {
		syncScroll = 1
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`INSERT INTO comparer_draft(id,left_text,right_text,mode,masks,sync_scroll,updated_at) VALUES(1,?,?,?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET left_text=excluded.left_text,right_text=excluded.right_text,mode=excluded.mode,masks=excluded.masks,sync_scroll=excluded.sync_scroll,updated_at=excluded.updated_at`,
		d.Left, d.Right, d.Mode, string(rawMasks), syncScroll, d.UpdatedAt)
	if err != nil {
		return ComparerDraft{}, err
	}
	return d, nil
}

func (s *Store) ClearComparerDraft() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM comparer_draft WHERE id=1`)
	return err
}

// ---------------------------------------------------------------- bindings

func (a *App) GetComparerDraft() (ComparerDraft, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return ComparerDraft{}, err
	}
	d, err := store.GetComparerDraft()
	if err != nil {
		return d, err
	}
	// R78 B4: a fresh draft (never saved) takes its linked-scrolling default from
	// Settings -> Tools -> Comparer; a saved draft keeps whatever the user last chose.
	if d.UpdatedAt == 0 && engine != nil {
		d.SyncScroll = normalizeSettings(engine.Settings()).ComparerSyncScrollDefault
	}
	return d, nil
}

func (a *App) SaveComparerDraft(d ComparerDraft) (ComparerDraft, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return ComparerDraft{}, err
	}
	if verr := normalizeComparerDraft(&d); verr != nil {
		return ComparerDraft{}, verr
	}
	return store.SaveComparerDraft(d)
}

func (a *App) ClearComparerDraft() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearComparerDraft()
}
