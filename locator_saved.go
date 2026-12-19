package main

// Named saved Locator searches — a library of reusable Locator queries (search type, pattern,
// regex/case/invert, look-in parts, scope-only, limit). Distinct from the active Watch: saving
// keeps the query for later, Loading applies it and runs the search. Bindings:
// GetLocatorSaved, SaveLocatorSaved, DeleteLocatorSaved.

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

const locatorSavedMaxName = 80

type LocatorSavedSearch struct {
	ID        int64          `json:"id"`
	Name      string         `json:"name"`
	Params    LocatorRequest `json:"params"`
	CreatedAt int64          `json:"createdAt"`
}

// validateLocatorSearchParams checks a Locator request and clamps its limit (1..500, default 200).
func validateLocatorSearchParams(p *LocatorRequest) error {
	switch p.Type {
	case "text", "comments", "scripts", "references", "parameters":
	default:
		return errors.New("unsupported Locator search type")
	}
	if p.Type == "text" && strings.TrimSpace(p.Text) == "" {
		return errors.New("a text search needs a pattern")
	}
	if p.Limit <= 0 {
		p.Limit = 200
	}
	if p.Limit > 500 {
		p.Limit = 500
	}
	return nil
}

// ---------------------------------------------------------------- store

func (s *Store) ListLocatorSaved() ([]LocatorSavedSearch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,name,params,created_at FROM locator_saved ORDER BY LOWER(name), id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LocatorSavedSearch{}
	for rows.Next() {
		var it LocatorSavedSearch
		var raw string
		if err := rows.Scan(&it.ID, &it.Name, &raw, &it.CreatedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &it.Params); err != nil {
			continue
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// SaveLocatorSaved upserts by case-insensitive name: an existing name is updated in place
// (id and createdAt kept), otherwise a new row is inserted.
func (s *Store) SaveLocatorSaved(name string, params LocatorRequest) (LocatorSavedSearch, error) {
	raw, err := json.Marshal(params)
	if err != nil {
		return LocatorSavedSearch{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var id int64
	var created int64
	err = s.db.QueryRow(`SELECT id,created_at FROM locator_saved WHERE name = ? COLLATE NOCASE LIMIT 1`, name).Scan(&id, &created)
	if err == nil && id > 0 {
		if _, uerr := s.db.Exec(`UPDATE locator_saved SET name=?, params=? WHERE id=?`, name, string(raw), id); uerr != nil {
			return LocatorSavedSearch{}, uerr
		}
		return LocatorSavedSearch{ID: id, Name: name, Params: params, CreatedAt: created}, nil
	}
	created = nowMs()
	res, ierr := s.db.Exec(`INSERT INTO locator_saved(name,params,created_at) VALUES(?,?,?)`, name, string(raw), created)
	if ierr != nil {
		return LocatorSavedSearch{}, ierr
	}
	id, _ = res.LastInsertId()
	return LocatorSavedSearch{ID: id, Name: name, Params: params, CreatedAt: created}, nil
}

func (s *Store) DeleteLocatorSaved(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM locator_saved WHERE id=?`, id)
	return err
}

// ---------------------------------------------------------------- bindings

func (a *App) GetLocatorSaved() ([]LocatorSavedSearch, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListLocatorSaved()
}

func (a *App) SaveLocatorSaved(name string, params LocatorRequest) (LocatorSavedSearch, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return LocatorSavedSearch{}, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return LocatorSavedSearch{}, errors.New("a name is required for a saved search")
	}
	if utf8.RuneCountInString(name) > locatorSavedMaxName {
		return LocatorSavedSearch{}, errors.New("the name is too long (80 characters max)")
	}
	if verr := validateLocatorSearchParams(&params); verr != nil {
		return LocatorSavedSearch{}, verr
	}
	return store.SaveLocatorSaved(name, params)
}

func (a *App) DeleteLocatorSaved(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	if id <= 0 {
		return errors.New("choose a saved search to delete")
	}
	return store.DeleteLocatorSaved(id)
}
