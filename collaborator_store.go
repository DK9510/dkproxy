package main

import (
	"encoding/json"
)

// insertCollaboratorLocked writes one interaction row (caller holds s.mu).
func (s *Store) insertCollaboratorLocked(c *CollaboratorInteraction) error {
	if c.ReceivedAt == 0 {
		c.ReceivedAt = nowMs()
	}
	if c.Headers == nil {
		c.Headers = []Header{}
	}
	if c.Protocol == "" {
		c.Protocol = "http"
	}
	if c.Source == "" {
		c.Source = "local"
	}
	hj, err := json.Marshal(c.Headers)
	if err != nil {
		return err
	}
	res, err := s.db.Exec(`INSERT INTO collaborator_interactions(token,method,path,query,host,remote_addr,headers,body_text,body_base64,body_len,protocol,source,raw_text,received_at,response_text,comment) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		c.Token, c.Method, c.Path, c.Query, c.Host, c.RemoteAddr, string(hj), c.BodyText, c.BodyBase64, c.BodyLen, c.Protocol, c.Source, c.RawText, c.ReceivedAt, c.ResponseText, c.Comment)
	if err != nil {
		return err
	}
	c.ID, _ = res.LastInsertId()
	return nil
}

// InsertBurpCollabInteraction stores one Burp Collaborator interaction (R79 P17). The server
// replays every interaction of the session on each poll, so an identical row (same token, time and
// raw text) is skipped; the bool reports whether a new row was inserted.
func (s *Store) InsertBurpCollabInteraction(c *CollaboratorInteraction) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.Source == "" {
		c.Source = burpCollabSource
	}
	var exists int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM collaborator_interactions WHERE source=? AND token=? AND received_at=? AND raw_text=?`,
		c.Source, c.Token, c.ReceivedAt, c.RawText).Scan(&exists); err != nil {
		return false, err
	}
	if exists > 0 {
		return false, nil
	}
	if err := s.insertCollaboratorLocked(c); err != nil {
		return false, err
	}
	return true, nil
}

// SetCollaboratorInteractionComment stores the Comment column of one interaction row.
func (s *Store) SetCollaboratorInteractionComment(id int64, comment string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE collaborator_interactions SET comment=? WHERE id=?`, comment, id)
	return err
}

// InsertCollaboratorInteraction stores one recorded local-listener callback and assigns its ID.
func (s *Store) InsertCollaboratorInteraction(c *CollaboratorInteraction) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.insertCollaboratorLocked(c)
}

// InsertInteractshInteraction stores one decrypted Interactsh interaction. Polls can replay
// data after a dropped response, so an identical row (same source + raw detail text) is
// skipped; the bool reports whether a new row was inserted.
func (s *Store) InsertInteractshInteraction(c *CollaboratorInteraction) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.Source == "" {
		c.Source = "interactsh"
	}
	var exists int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM collaborator_interactions WHERE source='interactsh' AND raw_text=?`, c.RawText).Scan(&exists); err != nil {
		return false, err
	}
	if exists > 0 {
		return false, nil
	}
	if err := s.insertCollaboratorLocked(c); err != nil {
		return false, err
	}
	return true, nil
}

// ListCollaboratorInteractions returns recorded callbacks newest-first, plus the total count.
func (s *Store) ListCollaboratorInteractions(limit int) ([]CollaboratorInteraction, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 {
		limit = 200
	}
	if limit > 2000 {
		limit = 2000
	}
	var total int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM collaborator_interactions`).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.Query(`SELECT id,token,method,path,query,host,remote_addr,headers,body_text,body_base64,body_len,received_at,protocol,source,raw_text,response_text,comment FROM collaborator_interactions ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []CollaboratorInteraction{}
	for rows.Next() {
		var c CollaboratorInteraction
		var hj string
		if err := rows.Scan(&c.ID, &c.Token, &c.Method, &c.Path, &c.Query, &c.Host, &c.RemoteAddr, &hj, &c.BodyText, &c.BodyBase64, &c.BodyLen, &c.ReceivedAt, &c.Protocol, &c.Source, &c.RawText, &c.ResponseText, &c.Comment); err != nil {
			return nil, 0, err
		}
		if c.Protocol == "" {
			c.Protocol = "http"
		}
		if c.Source == "" {
			c.Source = "local"
		}
		c.Headers = []Header{}
		if hj != "" {
			_ = json.Unmarshal([]byte(hj), &c.Headers)
		}
		out = append(out, c)
	}
	return out, total, rows.Err()
}

// ClearCollaboratorInteractions deletes every recorded callback for this project.
func (s *Store) ClearCollaboratorInteractions() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM collaborator_interactions`)
	return err
}

// DeleteCollaboratorInteraction deletes one recorded callback.
func (s *Store) DeleteCollaboratorInteraction(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM collaborator_interactions WHERE id=?`, id)
	return err
}
