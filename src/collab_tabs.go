package main

// R79 P17 — Collaborator client tabs. Burp's Collaborator client has numbered tabs: each tab keeps
// the payloads you generated in it, and its interaction log only lists interactions for those
// payloads. The "Settings" tab holds the OAST server settings (local listener, Interactsh server,
// Burp Collaborator server). Tabs and their payloads persist in the project database.

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// CollabTabPayload is one payload stored on a tab. Provider is "burpcollab" | "interactsh" | "local".
type CollabTabPayload struct {
	Provider  string `json:"provider"`
	ID        string `json:"id"`
	Host      string `json:"host"`
	URL       string `json:"url"`
	CreatedAt int64  `json:"createdAt"`
}

// CollabTab is one Collaborator client tab.
type CollabTab struct {
	ID        int64              `json:"id"`
	Name      string             `json:"name"`
	Payloads  []CollabTabPayload `json:"payloads"`
	CreatedAt int64              `json:"createdAt"`
}

// CollabTabResult is what a payload generation returns: the tab (with its new payloads) plus the
// payloads added by this call, so the UI can copy just those.
type CollabTabResult struct {
	Tab   CollabTab          `json:"tab"`
	Added []CollabTabPayload `json:"added"`
	Error string             `json:"error"`
}

// CollabPollSummary is the result of polling every connected OAST provider.
type CollabPollSummary struct {
	BurpCollabNew int      `json:"burpCollabNew"`
	InteractshNew int      `json:"interactshNew"`
	Errors        []string `json:"errors"`
}

// ---- store -----------------------------------------------------------------------------------

func (s *Store) ListCollabTabs() ([]CollabTab, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,name,payloads_json,created_at FROM collab_tabs ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CollabTab{}
	for rows.Next() {
		var t CollabTab
		var pj string
		if err := rows.Scan(&t.ID, &t.Name, &pj, &t.CreatedAt); err != nil {
			return nil, err
		}
		t.Payloads = []CollabTabPayload{}
		if strings.TrimSpace(pj) != "" {
			_ = json.Unmarshal([]byte(pj), &t.Payloads)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) getCollabTabLocked(id int64) (CollabTab, error) {
	var t CollabTab
	var pj string
	err := s.db.QueryRow(`SELECT id,name,payloads_json,created_at FROM collab_tabs WHERE id=?`, id).Scan(&t.ID, &t.Name, &pj, &t.CreatedAt)
	if err != nil {
		return CollabTab{}, err
	}
	t.Payloads = []CollabTabPayload{}
	if strings.TrimSpace(pj) != "" {
		_ = json.Unmarshal([]byte(pj), &t.Payloads)
	}
	return t, nil
}

// CreateCollabTab inserts a tab; an empty name picks the smallest number not used by another tab.
func (s *Store) CreateCollabTab(name string) (CollabTab, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	name = strings.TrimSpace(name)
	if name == "" {
		rows, err := s.db.Query(`SELECT name FROM collab_tabs`)
		if err != nil {
			return CollabTab{}, err
		}
		used := map[string]bool{}
		for rows.Next() {
			var n string
			if rows.Scan(&n) == nil {
				used[strings.TrimSpace(n)] = true
			}
		}
		rows.Close()
		for i := 1; ; i++ {
			cand := strconv.Itoa(i)
			if !used[cand] {
				name = cand
				break
			}
		}
	}
	res, err := s.db.Exec(`INSERT INTO collab_tabs(name,payloads_json,created_at) VALUES(?,?,?)`, name, "[]", nowMs())
	if err != nil {
		return CollabTab{}, err
	}
	id, _ := res.LastInsertId()
	return s.getCollabTabLocked(id)
}

// RenameCollabTab sets a Collaborator tab's name (R79 P72 — double-click rename, like Repeater
// tabs). The name is trimmed and capped at 60 characters; an empty name is refused so a tab always
// keeps a label (the default names are 1, 2, 3…).
func (s *Store) RenameCollabTab(id int64, name string) (CollabTab, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	name = strings.TrimSpace(name)
	if name == "" {
		return CollabTab{}, fmt.Errorf("tab name cannot be empty")
	}
	if r := []rune(name); len(r) > 60 {
		name = string(r[:60])
	}
	res, err := s.db.Exec(`UPDATE collab_tabs SET name=? WHERE id=?`, name, id)
	if err != nil {
		return CollabTab{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return CollabTab{}, fmt.Errorf("collaborator tab %d not found", id)
	}
	return s.getCollabTabLocked(id)
}

// DeleteCollabTab removes a tab and its payload list. Recorded interactions stay in the project.
func (s *Store) DeleteCollabTab(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM collab_tabs WHERE id=?`, id)
	return err
}

// AppendCollabTabPayloads adds payloads to a tab and returns the updated tab.
func (s *Store) AppendCollabTabPayloads(id int64, payloads []CollabTabPayload) (CollabTab, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, err := s.getCollabTabLocked(id)
	if err != nil {
		return CollabTab{}, err
	}
	t.Payloads = append(t.Payloads, payloads...)
	if len(t.Payloads) > 500 {
		t.Payloads = t.Payloads[len(t.Payloads)-500:]
	}
	raw, err := json.Marshal(t.Payloads)
	if err != nil {
		return CollabTab{}, err
	}
	if _, err := s.db.Exec(`UPDATE collab_tabs SET payloads_json=? WHERE id=?`, string(raw), id); err != nil {
		return CollabTab{}, err
	}
	return t, nil
}

// ---- App bindings ---------------------------------------------------------------------------

func (a *App) collabTabStore() (*Store, error) { return a.collaboratorStore() }

// ListCollabTabs returns the Collaborator client tabs (with their payloads).
func (a *App) ListCollabTabs() []CollabTab {
	st, err := a.collabTabStore()
	if err != nil {
		return []CollabTab{}
	}
	tabs, err := st.ListCollabTabs()
	if err != nil || tabs == nil {
		return []CollabTab{}
	}
	return tabs
}

// CreateCollabTab adds a tab (empty name → the next free number, like Burp's 1, 2, 3…).
func (a *App) CreateCollabTab(name string) CollabTab {
	st, err := a.collabTabStore()
	if err != nil {
		return CollabTab{Name: name, Payloads: []CollabTabPayload{}}
	}
	t, err := st.CreateCollabTab(name)
	if err != nil {
		return CollabTab{Name: name, Payloads: []CollabTabPayload{}}
	}
	return t
}

// RenameCollabTab renames a Collaborator tab (R79 P72 — double-click the tab name in the strip).
func (a *App) RenameCollabTab(id int64, name string) (CollabTab, error) {
	st, err := a.collabTabStore()
	if err != nil {
		return CollabTab{}, err
	}
	return st.RenameCollabTab(id, name)
}

// CloseCollabTab removes a Collaborator tab.
func (a *App) CloseCollabTab(id int64) error {
	st, err := a.collabTabStore()
	if err != nil {
		return err
	}
	return st.DeleteCollabTab(id)
}

// GenerateCollabTabPayloads generates count payloads from one provider and stores them on the tab:
//   - "burpcollab" — Burp Collaborator payloads (<id>.oastify.com) for the current session,
//   - "interactsh" — Interactsh payload hosts/URLs (the Interactsh client must be connected),
//   - "local"      — payload URLs for the local HTTP listener (the listener must be running).
func (a *App) GenerateCollabTabPayloads(tabID int64, provider string, count int) CollabTabResult {
	res := CollabTabResult{Added: []CollabTabPayload{}}
	st, err := a.collabTabStore()
	if err != nil {
		res.Error = err.Error()
		return res
	}
	if count <= 0 {
		count = 1
	}
	if count > 20 {
		count = 20
	}
	var added []CollabTabPayload
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "burpcollab", "burp", "burp-collaborator":
		stt := a.burpCollabClient().Mint(count)
		// the newest count payloads are the ones this call generated
		start := len(stt.Payloads) - count
		if start < 0 {
			start = 0
		}
		for _, p := range stt.Payloads[start:] {
			added = append(added, CollabTabPayload{Provider: burpCollabSource, ID: p.ID, Host: p.Host, URL: p.URL, CreatedAt: p.CreatedAt})
		}
	case "interactsh":
		sess := a.interactshSession()
		ist := sess.Mint(count)
		if ist.Error != "" {
			res.Error = ist.Error
			res.Tab, _ = st.getCollabTabOrEmpty(tabID)
			return res
		}
		start := len(ist.Payloads) - count
		if start < 0 {
			start = 0
		}
		for _, p := range ist.Payloads[start:] {
			added = append(added, CollabTabPayload{Provider: "interactsh", ID: p.ID, Host: p.Host, URL: p.URL, CreatedAt: nowMs()})
		}
	case "local":
		listener := a.collaboratorListener()
		lst := listener.Mint(count)
		if lst.Error != "" {
			res.Error = lst.Error
			res.Tab, _ = st.getCollabTabOrEmpty(tabID)
			return res
		}
		start := len(lst.Payloads) - count
		if start < 0 {
			start = 0
		}
		for _, p := range lst.Payloads[start:] {
			added = append(added, CollabTabPayload{Provider: "local", ID: p.Token, Host: strings.TrimPrefix(strings.TrimPrefix(p.URL, "http://"), "https://"), URL: p.URL, CreatedAt: nowMs()})
		}
	default:
		res.Error = fmt.Sprintf("unknown payload provider %q", provider)
		res.Tab, _ = st.getCollabTabOrEmpty(tabID)
		return res
	}
	tab, err := st.AppendCollabTabPayloads(tabID, added)
	if err != nil {
		res.Error = "could not store the payloads on the tab: " + err.Error()
		return res
	}
	res.Tab = tab
	res.Added = added
	return res
}

func (s *Store) getCollabTabOrEmpty(id int64) (CollabTab, error) {
	t, err := s.getCollabTabLocked(id)
	if err != nil {
		return CollabTab{ID: id, Payloads: []CollabTabPayload{}}, err
	}
	return t, nil
}

// PollCollaborator polls every provider that can answer for this project: the Burp Collaborator
// server (always — payloads need no registration) and the Interactsh client when it is connected.
func (a *App) PollCollaborator() CollabPollSummary {
	out := CollabPollSummary{Errors: []string{}}
	if st, err := a.collabTabStore(); err == nil {
		bc := a.burpCollabClient().Poll(st)
		out.BurpCollabNew = bc.New
		if bc.Error != "" {
			out.Errors = append(out.Errors, "Burp Collaborator: "+bc.Error)
		}
	}
	if sess := a.interactshSession(); sess != nil {
		if stt, err := a.collabTabStore(); err == nil && sess.running {
			ir := sess.Poll(stt)
			out.InteractshNew = ir.New
			if ir.Error != "" {
				out.Errors = append(out.Errors, "Interactsh: "+ir.Error)
			}
		}
	}
	return out
}

// SetCollaboratorComment stores the Comment column of one interaction row.
func (a *App) SetCollaboratorComment(id int64, comment string) error {
	st, err := a.collabTabStore()
	if err != nil {
		return err
	}
	if id <= 0 {
		return errors.New("no interaction selected")
	}
	return st.SetCollaboratorInteractionComment(id, comment)
}
