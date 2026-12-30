package main

// R78 B2 (P1-12): configuration library.
//
// A per-project table of named configuration items in five categories. Built-in rows are seeded
// from builtin_config_library.json (embedded) and are read-only: seeding inserts only what is
// missing, and the store refuses to update or delete a builtin row, so a user can never lose them.
//
// Categories and what "Apply" does for each:
//   project-settings, suite-settings -> the payload is a (partial) Settings JSON object, merged
//       onto the active settings and saved through SaveSettings (only the fields present in the
//       payload change).
//   logger-preset -> the payload is a LoggerFilterPreset JSON object, upserted into
//       Settings.LoggerPresets by name.
//   decoder-recipe, scanner-profile -> stored, exported and imported, but Apply reports that it is
//       not supported yet: there is no persisted recipe/profile state to write into (decoder
//       recipes are executed ad hoc and scanner profiles are built-in).

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

//go:embed builtin_config_library.json
var builtinConfigLibraryJSON []byte

const (
	cfgCatScanner = "scanner-profile"
	cfgCatLogger  = "logger-preset"
	cfgCatDecoder = "decoder-recipe"
	cfgCatProject = "project-settings"
	cfgCatSuite   = "suite-settings"

	cfgSourceBuiltin  = "builtin"
	cfgSourceUser     = "user"
	cfgSourceImported = "imported"

	configLibraryVersion  = 1
	configLibraryMaxBytes = 1 << 20 // 1 MiB per item payload / import envelope
)

// ConfigLibraryItem is one saved configuration.
type ConfigLibraryItem struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Category  string `json:"category"`
	Source    string `json:"source"` // builtin | user | imported
	Payload   string `json:"payload"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
	ReadOnly  bool   `json:"readOnly"` // true for builtin rows
}

// configLibraryEnvelope is the import/export wrapper.
type configLibraryEnvelope struct {
	Version  int    `json:"version"`
	Name     string `json:"name"`
	Category string `json:"category"`
	Payload  string `json:"payload"`
}

var (
	errConfigReadOnly    = errors.New("built-in configuration is read-only")
	errConfigNameExists  = errors.New("a configuration with that name already exists in this category")
	errConfigBadCategory = errors.New("unknown configuration category")
)

func validConfigCategory(c string) bool {
	switch c {
	case cfgCatScanner, cfgCatLogger, cfgCatDecoder, cfgCatProject, cfgCatSuite:
		return true
	}
	return false
}

// ---- store ----

// ListConfigLibrary returns the library, optionally filtered to one category.
func (s *Store) ListConfigLibrary(category string) ([]ConfigLibraryItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	q := `SELECT id,name,category,source,payload,created_at,updated_at FROM config_library`
	args := []any{}
	if category != "" {
		q += ` WHERE category=?`
		args = append(args, category)
	}
	q += ` ORDER BY category ASC, source DESC, name ASC`
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ConfigLibraryItem{}
	for rows.Next() {
		var it ConfigLibraryItem
		if err := rows.Scan(&it.ID, &it.Name, &it.Category, &it.Source, &it.Payload, &it.CreatedAt, &it.UpdatedAt); err != nil {
			return nil, err
		}
		it.ReadOnly = it.Source == cfgSourceBuiltin
		out = append(out, it)
	}
	return out, rows.Err()
}

func (s *Store) GetConfigLibraryItem(id int64) (ConfigLibraryItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getConfigLibraryItemLocked(id)
}

func (s *Store) getConfigLibraryItemLocked(id int64) (ConfigLibraryItem, error) {
	var it ConfigLibraryItem
	err := s.db.QueryRow(`SELECT id,name,category,source,payload,created_at,updated_at FROM config_library WHERE id=?`, id).
		Scan(&it.ID, &it.Name, &it.Category, &it.Source, &it.Payload, &it.CreatedAt, &it.UpdatedAt)
	if err != nil {
		return it, fmt.Errorf("configuration %d not found", id)
	}
	it.ReadOnly = it.Source == cfgSourceBuiltin
	return it, nil
}

// SaveConfigLibraryItem inserts a new item (id 0) or updates an existing user/imported one. It
// refuses built-in rows and duplicate names inside a category.
func (s *Store) SaveConfigLibraryItem(it ConfigLibraryItem) (ConfigLibraryItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it.Name = strings.TrimSpace(it.Name)
	it.Category = strings.TrimSpace(it.Category)
	if it.Name == "" {
		return it, errors.New("configuration name is required")
	}
	if !validConfigCategory(it.Category) {
		return it, fmt.Errorf("%w: %q", errConfigBadCategory, it.Category)
	}
	if len(it.Payload) > configLibraryMaxBytes {
		return it, fmt.Errorf("payload is %d bytes, the limit is %d", len(it.Payload), configLibraryMaxBytes)
	}
	now := nowMs()
	if it.ID == 0 {
		if it.Source == "" {
			it.Source = cfgSourceUser
		}
		var dup int
		_ = s.db.QueryRow(`SELECT COUNT(1) FROM config_library WHERE category=? AND name=?`, it.Category, it.Name).Scan(&dup)
		if dup > 0 {
			return it, errConfigNameExists
		}
		res, err := s.db.Exec(`INSERT INTO config_library(name,category,source,payload,created_at,updated_at) VALUES(?,?,?,?,?,?)`,
			it.Name, it.Category, it.Source, it.Payload, now, now)
		if err != nil {
			return it, err
		}
		id, _ := res.LastInsertId()
		it.ID = id
		it.CreatedAt, it.UpdatedAt = now, now
		it.ReadOnly = it.Source == cfgSourceBuiltin
		return it, nil
	}
	old, err := s.getConfigLibraryItemLocked(it.ID)
	if err != nil {
		return it, err
	}
	if old.Source == cfgSourceBuiltin {
		return it, errConfigReadOnly
	}
	var dup int
	_ = s.db.QueryRow(`SELECT COUNT(1) FROM config_library WHERE category=? AND name=? AND id<>?`, it.Category, it.Name, it.ID).Scan(&dup)
	if dup > 0 {
		return it, errConfigNameExists
	}
	if _, err := s.db.Exec(`UPDATE config_library SET name=?,category=?,payload=?,updated_at=? WHERE id=?`,
		it.Name, it.Category, it.Payload, now, it.ID); err != nil {
		return it, err
	}
	it.Source = old.Source
	it.CreatedAt = old.CreatedAt
	it.UpdatedAt = now
	it.ReadOnly = false
	return it, nil
}

// DeleteConfigLibraryItem deletes a user/imported item; built-in rows are read-only.
func (s *Store) DeleteConfigLibraryItem(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, err := s.getConfigLibraryItemLocked(id)
	if err != nil {
		return err
	}
	if old.Source == cfgSourceBuiltin {
		return errConfigReadOnly
	}
	_, err = s.db.Exec(`DELETE FROM config_library WHERE id=?`, id)
	return err
}

// SeedConfigLibrary inserts any built-in item that is not already present. Existing rows are never
// touched, so a user's edits (or an imported row with the same name) survive.
func (s *Store) SeedConfigLibrary(items []ConfigLibraryItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := nowMs()
	for _, it := range items {
		var n int
		_ = s.db.QueryRow(`SELECT COUNT(1) FROM config_library WHERE category=? AND name=?`, it.Category, it.Name).Scan(&n)
		if n > 0 {
			continue
		}
		if _, err := s.db.Exec(`INSERT INTO config_library(name,category,source,payload,created_at,updated_at) VALUES(?,?,?,?,?,?)`,
			it.Name, it.Category, cfgSourceBuiltin, it.Payload, now, now); err != nil {
			return err
		}
	}
	return nil
}

func parseBuiltinConfigLibrary(raw []byte) ([]ConfigLibraryItem, error) {
	var items []ConfigLibraryItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, err
	}
	for i := range items {
		items[i].Source = cfgSourceBuiltin
		if !validConfigCategory(items[i].Category) {
			return nil, fmt.Errorf("built-in configuration %q has unknown category %q", items[i].Name, items[i].Category)
		}
	}
	return items, nil
}

// seedConfigLibrary runs at project open; a parse error is returned so a broken bundle is loud in
// tests rather than silently giving an empty library.
func seedConfigLibrary(s *Store) error {
	items, err := parseBuiltinConfigLibrary(builtinConfigLibraryJSON)
	if err != nil {
		return err
	}
	return s.SeedConfigLibrary(items)
}

// ---- App bindings ----

// GetConfigLibrary lists the library, filtered by category when category is not empty.
func (a *App) GetConfigLibrary(category string) ([]ConfigLibraryItem, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return nil, err
	}
	return store.ListConfigLibrary(strings.TrimSpace(category))
}

// SaveConfigLibrary creates or updates an item. A zero ID creates; built-in rows are refused.
func (a *App) SaveConfigLibrary(item ConfigLibraryItem) (ConfigLibraryItem, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return item, err
	}
	return store.SaveConfigLibraryItem(item)
}

// DeleteConfigLibrary removes a user/imported item; built-in rows are refused.
func (a *App) DeleteConfigLibrary(id int64) error {
	store, _, _, err := a.refs()
	if err != nil {
		return err
	}
	return store.DeleteConfigLibraryItem(id)
}

// ExportConfigLibrary returns the envelope JSON for one item, ready to be imported elsewhere.
func (a *App) ExportConfigLibrary(id int64) (string, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return "", err
	}
	it, err := store.GetConfigLibraryItem(id)
	if err != nil {
		return "", err
	}
	env := configLibraryEnvelope{Version: configLibraryVersion, Name: it.Name, Category: it.Category, Payload: it.Payload}
	b, err := json.MarshalIndent(env, "", "  ")
	return string(b), err
}

// ImportConfigLibrary validates an envelope and stores it as a new 'imported' item. onConflict:
// "" (default) refuses a duplicate name, "rename" suffixes it, "overwrite" replaces the existing
// user item of that name (a built-in row still refuses).
func (a *App) ImportConfigLibrary(envelopeJSON string, onConflict string) (ConfigLibraryItem, error) {
	store, _, _, err := a.refs()
	if err != nil {
		return ConfigLibraryItem{}, err
	}
	if len(envelopeJSON) > configLibraryMaxBytes {
		return ConfigLibraryItem{}, fmt.Errorf("import is %d bytes, the limit is %d", len(envelopeJSON), configLibraryMaxBytes)
	}
	var env configLibraryEnvelope
	if err := json.Unmarshal([]byte(envelopeJSON), &env); err != nil {
		return ConfigLibraryItem{}, fmt.Errorf("import is not valid JSON: %v", err)
	}
	if env.Version != configLibraryVersion {
		return ConfigLibraryItem{}, fmt.Errorf("unsupported configuration version %d (expected %d)", env.Version, configLibraryVersion)
	}
	env.Name = strings.TrimSpace(env.Name)
	env.Category = strings.TrimSpace(env.Category)
	if env.Name == "" {
		return ConfigLibraryItem{}, errors.New("import has no name")
	}
	if !validConfigCategory(env.Category) {
		return ConfigLibraryItem{}, fmt.Errorf("%w: %q", errConfigBadCategory, env.Category)
	}
	if len(env.Payload) > configLibraryMaxBytes {
		return ConfigLibraryItem{}, fmt.Errorf("payload is %d bytes, the limit is %d", len(env.Payload), configLibraryMaxBytes)
	}

	existing, _ := store.ListConfigLibrary(env.Category)
	var match *ConfigLibraryItem
	for i := range existing {
		if existing[i].Name == env.Name {
			match = &existing[i]
			break
		}
	}
	switch strings.ToLower(strings.TrimSpace(onConflict)) {
	case "overwrite":
		if match != nil {
			if match.ReadOnly {
				return ConfigLibraryItem{}, errConfigReadOnly
			}
			return store.SaveConfigLibraryItem(ConfigLibraryItem{ID: match.ID, Name: env.Name, Category: env.Category, Payload: env.Payload})
		}
	case "rename":
		if match != nil {
			base := env.Name
			for n := 2; n < 1000; n++ {
				cand := fmt.Sprintf("%s (%d)", base, n)
				taken := false
				for _, it := range existing {
					if it.Name == cand {
						taken = true
						break
					}
				}
				if !taken {
					env.Name = cand
					match = nil
					break
				}
			}
		}
	}
	if match != nil {
		return ConfigLibraryItem{}, errConfigNameExists
	}
	return store.SaveConfigLibraryItem(ConfigLibraryItem{Name: env.Name, Category: env.Category, Source: cfgSourceImported, Payload: env.Payload})
}

// ApplyConfigLibrary writes a saved item into the active project settings and returns the settings
// that are now in effect.
func (a *App) ApplyConfigLibrary(id int64) (Settings, error) {
	store, engine, _, err := a.refs()
	if err != nil {
		return Settings{}, err
	}
	it, err := store.GetConfigLibraryItem(id)
	if err != nil {
		return Settings{}, err
	}
	switch it.Category {
	case cfgCatProject, cfgCatSuite:
		cur := normalizeSettings(engine.Settings())
		if err := json.Unmarshal([]byte(it.Payload), &cur); err != nil {
			return Settings{}, fmt.Errorf("configuration %q is not valid settings JSON: %v", it.Name, err)
		}
		return a.SaveSettings(cur)
	case cfgCatLogger:
		var p LoggerFilterPreset
		if err := json.Unmarshal([]byte(it.Payload), &p); err != nil {
			return Settings{}, fmt.Errorf("configuration %q is not a valid logger preset: %v", it.Name, err)
		}
		if strings.TrimSpace(p.Name) == "" {
			p.Name = it.Name
		}
		cur := normalizeSettings(engine.Settings())
		replaced := false
		for i := range cur.LoggerPresets {
			if cur.LoggerPresets[i].Name == p.Name {
				cur.LoggerPresets[i] = p
				replaced = true
				break
			}
		}
		if !replaced {
			cur.LoggerPresets = append(cur.LoggerPresets, p)
		}
		return a.SaveSettings(cur)
	default:
		return Settings{}, fmt.Errorf("applying a %q configuration is not supported yet — it can still be stored, exported and imported", it.Category)
	}
}
