package main

// Comparer item shelf persistence — Open Suite keeps its Comparer items with the project.
// The shelf UI (round 8) starts as page state; this file stores the items in SQLite so they
// survive reloads and project switches. Bindings: GetComparerItems, AddComparerItem,
// DeleteComparerItem, ClearComparerItems.

import (
	"errors"
	"strings"
)

const comparerShelfMaxItems = 50
const comparerShelfMaxBytes = 2 * 1024 * 1024

type ComparerShelfItem struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Text      string `json:"text"`
	Source    string `json:"source"` // request | response | file | other
	Size      int    `json:"size"`
	CreatedAt int64  `json:"createdAt"`
}

// normalizeComparerSource accepts the four Burp Comparer item sources (plus plural aliases)
// and returns the canonical value stored in comparer_items.source.
func normalizeComparerSource(source string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "", "other":
		return "other", true
	case "request", "requests":
		return "request", true
	case "response", "responses":
		return "response", true
	case "file", "files":
		return "file", true
	default:
		return "", false
	}
}

// inferLegacyComparerSource classifies rows written before the source column existed. The old
// UI encoded enough in the name ("File: …", "… · response body", "… · request") to recover the
// useful buckets; everything else stays Other.
func inferLegacyComparerSource(name string) string {
	n := strings.ToLower(strings.TrimSpace(name))
	switch {
	case strings.HasPrefix(n, "file:"):
		return "file"
	case strings.Contains(n, "response body"), strings.Contains(n, "response headers"), strings.Contains(n, "· response"):
		return "response"
	case strings.HasSuffix(n, " request"), strings.Contains(n, "· request"), strings.Contains(n, "request body"):
		return "request"
	default:
		return "other"
	}
}

// ---------------------------------------------------------------- store

func (s *Store) ListComparerItems() ([]ComparerShelfItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,name,text,source,created_at FROM comparer_items ORDER BY id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ComparerShelfItem{}
	for rows.Next() {
		var it ComparerShelfItem
		if err := rows.Scan(&it.ID, &it.Name, &it.Text, &it.Source, &it.CreatedAt); err != nil {
			return nil, err
		}
		if strings.TrimSpace(it.Source) == "" {
			it.Source = inferLegacyComparerSource(it.Name)
		} else if norm, ok := normalizeComparerSource(it.Source); ok {
			it.Source = norm
		} else {
			it.Source = "other"
		}
		it.Size = len(it.Text)
		out = append(out, it)
	}
	return out, rows.Err()
}

func (s *Store) CountComparerItems() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM comparer_items`).Scan(&n)
	return n, err
}

func (s *Store) InsertComparerItem(it *ComparerShelfItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if it.CreatedAt == 0 {
		it.CreatedAt = nowMs()
	}
	if it.Source == "" {
		it.Source = "other"
	}
	res, err := s.db.Exec(`INSERT INTO comparer_items(name,text,source,created_at) VALUES(?,?,?,?)`, it.Name, it.Text, it.Source, it.CreatedAt)
	if err != nil {
		return err
	}
	it.ID, _ = res.LastInsertId()
	it.Size = len(it.Text)
	return nil
}

func (s *Store) DeleteComparerItem(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM comparer_items WHERE id=?`, id)
	return err
}

func (s *Store) ClearComparerItems() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM comparer_items`)
	return err
}

// ---------------------------------------------------------------- bindings

func (a *App) GetComparerItems() ([]ComparerShelfItem, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListComparerItems()
}

// AddComparerItem appends one shelf item with the legacy two-argument contract; it is filed
// under Other. New callers that know the origin use AddComparerShelfItem instead.
func (a *App) AddComparerItem(name string, text string) (ComparerShelfItem, error) {
	return a.AddComparerShelfItem(name, text, "other")
}

// AddComparerShelfItem appends one shelf item (name fallback "Item N", text kept verbatim)
// classified as request, response, file or other. Bindings: AddComparerShelfItem.
func (a *App) AddComparerShelfItem(name string, text string, source string) (ComparerShelfItem, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return ComparerShelfItem{}, err
	}
	normSource, ok := normalizeComparerSource(source)
	if !ok {
		return ComparerShelfItem{}, errors.New("unsupported Comparer item source (use request, response, file or other)")
	}
	if strings.TrimSpace(text) == "" {
		return ComparerShelfItem{}, errors.New("nothing to add — the text is empty")
	}
	if len(text) > comparerShelfMaxBytes {
		return ComparerShelfItem{}, errors.New("item is too large (max 2 MB)")
	}
	n, err := store.CountComparerItems()
	if err != nil {
		return ComparerShelfItem{}, err
	}
	if n >= comparerShelfMaxItems {
		return ComparerShelfItem{}, errors.New("Comparer shelf is limited to 50 items")
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Item"
	}
	if len(name) > 160 {
		name = name[:160]
	}
	it := ComparerShelfItem{Name: name, Text: text, Source: normSource}
	if err := store.InsertComparerItem(&it); err != nil {
		return ComparerShelfItem{}, err
	}
	return it, nil
}

func (a *App) DeleteComparerItem(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	if id <= 0 {
		return errors.New("choose a shelf item to remove")
	}
	return store.DeleteComparerItem(id)
}

func (a *App) ClearComparerItems() error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.ClearComparerItems()
}
