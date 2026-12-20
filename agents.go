package main

// Agents â€” MCP (Model Context Protocol) server for local AI tools (Open Suite's Agents tab,
// reimplemented in pure Go for dkproxy). Each agent has a name, a bearer token (shown once),
// a pause switch, and a record of every tool call it makes. The server speaks JSON-RPC 2.0
// over HTTP (loopback by default, or 0.0.0.0 for network access): initialize, tools/list and tools/call (plain
// JSON responses). Read-only inspection tools (status, flows, issues, policy, search, decode) plus an explicit passive scan and one Repeater send are exposed.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	agentDefaultPort = 9333
	agentMaxCalls    = 500
)

// agentApprovalWait is how long a tools/call waits for the operator to approve or deny it
// when the agent requires approval (a variable so tests can shorten it).
var agentApprovalWait = 30 * time.Second

type AgentInfo struct {
	ID         int64    `json:"id"`
	Name       string   `json:"name"`
	TokenHint  string   `json:"tokenHint"`
	Paused     bool     `json:"paused"`
	CreatedAt  int64    `json:"createdAt"`
	Calls      int      `json:"calls"`
	LastCallAt int64    `json:"lastCallAt"`
	Tools      []string `json:"tools"`
	Approval   bool     `json:"approval"`
}

type AgentCallInfo struct {
	ID         int64  `json:"id"`
	AgentID    int64  `json:"agentId"`
	AgentName  string `json:"agentName"`
	Tool       string `json:"tool"`
	Args       string `json:"args"`
	OK         bool   `json:"ok"`
	Error      string `json:"error"`
	At         int64  `json:"at"`
	DurationMs int64  `json:"durationMs"`
}

type AgentToolInfo struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type AgentApprovalInfo struct {
	ID        int64  `json:"id"`
	AgentID   int64  `json:"agentId"`
	AgentName string `json:"agentName"`
	Tool      string `json:"tool"`
	Args      string `json:"args"`
	Status    string `json:"status"` // pending | approved | denied | timeout
	At        int64  `json:"at"`
	DecidedAt int64  `json:"decidedAt"`
}

type AgentsState struct {
	Agents       []AgentInfo         `json:"agents"`
	Approvals    []AgentApprovalInfo `json:"approvals"`
	Calls        []AgentCallInfo     `json:"calls"`
	TotalCalls   int                 `json:"totalCalls"`
	AllPaused    bool                `json:"allPaused"`
	Running      bool                `json:"running"`
	Addr         string              `json:"addr"`
	Port         int                 `json:"port"`
	Error        string              `json:"error"`
	NewToken     string              `json:"newToken"`
	NewAgentName string              `json:"newAgentName"`
	Tools        []AgentToolInfo     `json:"tools"`
	Protocol     string              `json:"protocol"`
	Bind         string              `json:"bind"`     // configured/effective listen host: 127.0.0.1 or 0.0.0.0
	LANAddrs     []string            `json:"lanAddrs"` // non-loopback IPv4 ip:port addresses when listening on 0.0.0.0
}

type agentServer struct {
	srv  *http.Server
	addr string
	port int
	bind string
}

// ---------------------------------------------------------------- store helpers

func (s *Store) ListAgents() ([]AgentInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,name,token_hint,paused,created_at,tools,approval FROM agents ORDER BY id ASC`)
	if err != nil {
		return nil, err
	}
	var out []AgentInfo
	for rows.Next() {
		var a AgentInfo
		var paused, approval int
		var toolsRaw string
		if err := rows.Scan(&a.ID, &a.Name, &a.TokenHint, &paused, &a.CreatedAt, &toolsRaw, &approval); err != nil {
			rows.Close()
			return nil, err
		}
		a.Paused = paused != 0
		a.Tools = parseAgentTools(toolsRaw)
		a.Approval = approval != 0
		out = append(out, a)
	}
	rows.Close()
	for i := range out {
		var cnt int
		var last int64
		_ = s.db.QueryRow(`SELECT COUNT(*), COALESCE(MAX(at),0) FROM agent_calls WHERE agent_id=?`, out[i].ID).Scan(&cnt, &last)
		out[i].Calls = cnt
		out[i].LastCallAt = last
	}
	if out == nil {
		out = []AgentInfo{}
	}
	return out, nil
}

func (s *Store) InsertAgent(name, tokenHash, tokenHint string) (AgentInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := AgentInfo{Name: name, TokenHint: tokenHint, CreatedAt: nowMs()}
	res, err := s.db.Exec(`INSERT INTO agents(name,token_hash,token_hint,created_at,paused) VALUES(?,?,?,?,0)`, name, tokenHash, tokenHint, a.CreatedAt)
	if err != nil {
		return AgentInfo{}, err
	}
	a.ID, _ = res.LastInsertId()
	return a, nil
}

func (s *Store) UpdateAgentToken(id int64, tokenHash, tokenHint string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE agents SET token_hash=?, token_hint=? WHERE id=?`, tokenHash, tokenHint, id)
	return err
}

func (s *Store) SetAgentPaused(id int64, paused bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := 0
	if paused {
		v = 1
	}
	_, err := s.db.Exec(`UPDATE agents SET paused=? WHERE id=?`, v, id)
	return err
}

func (s *Store) DeleteAgent(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.db.Exec(`DELETE FROM agent_calls WHERE agent_id=?`, id); err != nil {
		return err
	}
	_, err := s.db.Exec(`DELETE FROM agents WHERE id=?`, id)
	return err
}

// FindAgentByTokenHash returns the agent owning a token hash, or ok=false.
func (s *Store) FindAgentByTokenHash(hash string) (AgentInfo, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var a AgentInfo
	var paused int
	var toolsRaw string
	var approval int
	err := s.db.QueryRow(`SELECT id,name,token_hint,paused,created_at,tools,approval FROM agents WHERE token_hash=?`, hash).Scan(&a.ID, &a.Name, &a.TokenHint, &paused, &a.CreatedAt, &toolsRaw, &approval)
	if err != nil {
		if strings.Contains(err.Error(), "no rows") {
			return AgentInfo{}, false, nil
		}
		return AgentInfo{}, false, err
	}
	a.Paused = paused != 0
	a.Tools = parseAgentTools(toolsRaw)
	a.Approval = approval != 0
	return a, true, nil
}

// SetAgentApproval stores the per-agent "ask before each tool call" flag.
func (s *Store) SetAgentApproval(id int64, require bool) error {
	v := 0
	if require {
		v = 1
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE agents SET approval=? WHERE id=?`, v, id)
	return err
}

// parseAgentTools turns the stored JSON list into tool names; empty means "all tools".
func parseAgentTools(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil || len(out) == 0 {
		return nil
	}
	return out
}

// SetAgentTools stores the per-agent allow-list; an empty list means all tools are allowed.
func (s *Store) SetAgentTools(id int64, tools []string) error {
	raw := ""
	if len(tools) > 0 {
		b, _ := json.Marshal(tools)
		raw = string(b)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE agents SET tools=? WHERE id=?`, raw, id)
	return err
}

// agentAllowsTool reports whether the agent may call tool name (nil/empty Tools = unrestricted).
func agentAllowsTool(a AgentInfo, name string) bool {
	if len(a.Tools) == 0 {
		return true
	}
	for _, t := range a.Tools {
		if t == name {
			return true
		}
	}
	return false
}

const agentApprovalColumns = `id,agent_id,tool,args,status,at,decided_at`

func scanAgentApproval(rows interface{ Scan(dest ...any) error }) (AgentApprovalInfo, error) {
	var a AgentApprovalInfo
	err := rows.Scan(&a.ID, &a.AgentID, &a.Tool, &a.Args, &a.Status, &a.At, &a.DecidedAt)
	return a, err
}

// InsertAgentApproval records a pending approval request for one tool call.
func (s *Store) InsertAgentApproval(agentID int64, tool, args string) (AgentApprovalInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := AgentApprovalInfo{AgentID: agentID, Tool: tool, Args: args, Status: "pending", At: nowMs()}
	res, err := s.db.Exec(`INSERT INTO agent_approvals(agent_id,tool,args,status,at,decided_at) VALUES(?,?,?,'pending',?,0)`, agentID, tool, args, a.At)
	if err != nil {
		return AgentApprovalInfo{}, err
	}
	a.ID, _ = res.LastInsertId()
	return a, nil
}

// ListAgentApprovals returns approval requests newest first; status "" or "pending" = pending only.
func (s *Store) ListAgentApprovals(status string, limit int) ([]AgentApprovalInfo, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	q := `SELECT ` + agentApprovalColumns + ` FROM agent_approvals`
	args := []any{}
	if status == "" || status == "pending" {
		q += ` WHERE status='pending'`
	} else if status != "all" {
		q += ` WHERE status=?`
		args = append(args, status)
	}
	q += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AgentApprovalInfo{}
	for rows.Next() {
		a, err := scanAgentApproval(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// GetAgentApproval returns one approval request, or (nil, nil) when it does not exist.
func (s *Store) GetAgentApproval(id int64) (*AgentApprovalInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := scanAgentApproval(s.db.QueryRow(`SELECT `+agentApprovalColumns+` FROM agent_approvals WHERE id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// DecideAgentApproval approves or denies a still-pending request; false when it was already decided.
func (s *Store) DecideAgentApproval(id int64, approve bool) (bool, error) {
	status := "denied"
	if approve {
		status = "approved"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.Exec(`UPDATE agent_approvals SET status=?, decided_at=? WHERE id=? AND status='pending'`, status, nowMs(), id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// TimeoutAgentApproval marks a pending request as timed out; false when it was already decided.
func (s *Store) TimeoutAgentApproval(id int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.Exec(`UPDATE agent_approvals SET status='timeout', decided_at=? WHERE id=? AND status='pending'`, nowMs(), id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func (s *Store) InsertAgentCall(c *AgentCallInfo) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.Exec(`INSERT INTO agent_calls(agent_id,tool,args,ok,error,at,duration_ms) VALUES(?,?,?,?,?,?,?)`, c.AgentID, c.Tool, c.Args, agentBoolInt(c.OK), c.Error, c.At, c.DurationMs)
	if err != nil {
		return err
	}
	c.ID, _ = res.LastInsertId()
	// Keep the newest agentMaxCalls calls overall.
	_, _ = s.db.Exec(`DELETE FROM agent_calls WHERE id NOT IN (SELECT id FROM agent_calls ORDER BY id DESC LIMIT ?)`, agentMaxCalls)
	return nil
}

func agentBoolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func (s *Store) ListAgentCalls(agentID int64, limit int) ([]AgentCallInfo, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	where := ""
	args := []any{}
	if agentID > 0 {
		where = " WHERE c.agent_id=?"
		args = append(args, agentID)
	}
	var total int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM agent_calls c`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	q := `SELECT c.id,c.agent_id,COALESCE(a.name,''),c.tool,c.args,c.ok,c.error,c.at,c.duration_ms FROM agent_calls c LEFT JOIN agents a ON a.id=c.agent_id` + where + ` ORDER BY c.id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []AgentCallInfo{}
	for rows.Next() {
		var c AgentCallInfo
		var ok int
		if err := rows.Scan(&c.ID, &c.AgentID, &c.AgentName, &c.Tool, &c.Args, &ok, &c.Error, &c.At, &c.DurationMs); err != nil {
			return nil, 0, err
		}
		c.OK = ok != 0
		out = append(out, c)
	}
	return out, total, nil
}

func (s *Store) ClearAgentCalls(agentID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if agentID > 0 {
		_, err := s.db.Exec(`DELETE FROM agent_calls WHERE agent_id=?`, agentID)
		return err
	}
	_, err := s.db.Exec(`DELETE FROM agent_calls`)
	return err
}

func (s *Store) GetAgentMeta(key, def string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var v string
	if err := s.db.QueryRow(`SELECT v FROM agent_meta WHERE k=?`, key).Scan(&v); err != nil {
		return def
	}
	return v
}

func (s *Store) SetAgentMeta(key, val string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`INSERT INTO agent_meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, key, val)
	return err
}

// ---------------------------------------------------------------- token helpers

func agentNewToken() (token, hash, hint string, err error) {
	buf := make([]byte, 24)
	if _, err = rand.Read(buf); err != nil {
		return "", "", "", err
	}
	token = hex.EncodeToString(buf)
	sum := sha256.Sum256([]byte(token))
	hash = hex.EncodeToString(sum[:])
	if len(token) >= 4 {
		hint = token[len(token)-4:]
	}
	return token, hash, hint, nil
}

func agentHashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// ---------------------------------------------------------------- app bindings

func (a *App) agentStore() *Store {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.store
}

func (a *App) AgentsSnapshot(newToken, newAgentName string) AgentsState {
	st := AgentsState{NewToken: newToken, NewAgentName: newAgentName, Tools: agentToolInfos(), Protocol: "mcp-jsonrpc-2.0", Port: agentDefaultPort, Bind: "127.0.0.1", LANAddrs: []string{}}
	store := a.agentStore()
	if store == nil {
		st.Error = "no project is open"
		return st
	}
	if p := store.GetAgentMeta("port", ""); p != "" {
		if n, err := atoiSafe(p); err == nil && n > 0 {
			st.Port = n
		}
	}
	if raw := store.GetAgentMeta("bind", ""); raw != "" {
		if b, berr := normalizeAgentBind(raw); berr == nil {
			st.Bind = b
		}
	}
	st.AllPaused = store.GetAgentMeta("allPaused", "") == "1"
	agents, err := store.ListAgents()
	if err != nil {
		st.Error = err.Error()
		return st
	}
	st.Agents = agents
	calls, total, err := store.ListAgentCalls(0, 100)
	if err != nil {
		st.Error = err.Error()
		return st
	}
	st.Calls = calls
	st.TotalCalls = total
	if aps, aerr := store.ListAgentApprovals("pending", 50); aerr == nil {
		nameByID := map[int64]string{}
		for _, ag := range agents {
			nameByID[ag.ID] = ag.Name
		}
		for i := range aps {
			aps[i].AgentName = nameByID[aps[i].AgentID]
		}
		st.Approvals = aps
	} else {
		st.Approvals = []AgentApprovalInfo{}
	}
	a.agentMu.Lock()
	if a.agentSrv != nil {
		st.Running = true
		st.Addr = a.agentSrv.addr
		st.Port = a.agentSrv.port
		st.Bind = a.agentSrv.bind
	}
	a.agentMu.Unlock()
	if st.Running && st.Bind == "0.0.0.0" {
		st.LANAddrs = agentLANAddrs(st.Port)
	}
	return st
}

func atoiSafe(s string) (int, error) {
	n := 0
	if s == "" {
		return 0, errors.New("empty")
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return 0, errors.New("not a number")
		}
		n = n*10 + int(c-'0')
		if n > 1000000 {
			return 0, errors.New("too large")
		}
	}
	return n, nil
}

func (a *App) GetAgentsState() AgentsState { return a.AgentsSnapshot("", "") }

// CreateAgent adds an agent with a fresh token. The plain token is returned once in NewToken.
func (a *App) CreateAgent(name string) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Agent"
	}
	if len(name) > 80 {
		name = name[:80]
	}
	token, hash, hint, err := agentNewToken()
	if err != nil {
		return AgentsState{Error: "could not generate token: " + err.Error()}
	}
	if _, err := store.InsertAgent(name, hash, hint); err != nil {
		return AgentsState{Error: err.Error()}
	}
	st := a.AgentsSnapshot(token, name)
	return st
}

func (a *App) SetAgentPaused(id int64, paused bool) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	if err := store.SetAgentPaused(id, paused); err != nil {
		return AgentsState{Error: err.Error()}
	}
	return a.AgentsSnapshot("", "")
}

// SetAgentApproval turns the per-agent "ask before each tool call" approval prompt on/off.
func (a *App) SetAgentApproval(id int64, require bool) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	agents, err := store.ListAgents()
	if err != nil {
		return AgentsState{Error: err.Error()}
	}
	found := false
	for _, ag := range agents {
		if ag.ID == id {
			found = true
			break
		}
	}
	if !found {
		st := a.AgentsSnapshot("", "")
		st.Error = "agent not found"
		return st
	}
	if err := store.SetAgentApproval(id, require); err != nil {
		st := a.AgentsSnapshot("", "")
		st.Error = err.Error()
		return st
	}
	return a.AgentsSnapshot("", "")
}

// GetAgentApprovals returns pending tool-call approval requests (used by the Agents tab to
// notice new requests without re-rendering on every poll).
func (a *App) GetAgentApprovals() []AgentApprovalInfo {
	store := a.agentStore()
	if store == nil {
		return []AgentApprovalInfo{}
	}
	aps, err := store.ListAgentApprovals("pending", 50)
	if err != nil || aps == nil {
		return []AgentApprovalInfo{}
	}
	agents, _ := store.ListAgents()
	nameByID := map[int64]string{}
	for _, ag := range agents {
		nameByID[ag.ID] = ag.Name
	}
	for i := range aps {
		aps[i].AgentName = nameByID[aps[i].AgentID]
	}
	return aps
}

// DecideAgentApproval approves or denies a pending request; the waiting tools/call then
// continues (approved) or returns an MCP error result (denied).
func (a *App) DecideAgentApproval(id int64, approve bool) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	ok, err := store.DecideAgentApproval(id, approve)
	if err != nil {
		st := a.AgentsSnapshot("", "")
		st.Error = err.Error()
		return st
	}
	if !ok {
		st := a.AgentsSnapshot("", "")
		st.Error = "approval request not found or already decided"
		return st
	}
	return a.AgentsSnapshot("", "")
}

// SetAgentTools sets the per-agent MCP tool allow-list (empty = all tools). Unknown names are
// dropped; a non-empty request with no valid tool is refused.
func (a *App) SetAgentTools(id int64, tools []string) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	agents, err := store.ListAgents()
	if err != nil {
		return AgentsState{Error: err.Error()}
	}
	found := false
	for _, ag := range agents {
		if ag.ID == id {
			found = true
			break
		}
	}
	if !found {
		st := a.AgentsSnapshot("", "")
		st.Error = "agent not found"
		return st
	}
	valid := map[string]bool{}
	order := []string{}
	for _, d := range agentToolDefsAll() {
		valid[d.Name] = true
		order = append(order, d.Name)
	}
	seen := map[string]bool{}
	for _, t := range tools {
		if t = strings.TrimSpace(t); valid[t] {
			seen[t] = true
		}
	}
	if len(tools) > 0 && len(seen) == 0 {
		st := a.AgentsSnapshot("", "")
		st.Error = "no valid tools selected"
		return st
	}
	ordered := make([]string, 0, len(seen))
	for _, name := range order {
		if seen[name] {
			ordered = append(ordered, name)
		}
	}
	if err := store.SetAgentTools(id, ordered); err != nil {
		st := a.AgentsSnapshot("", "")
		st.Error = err.Error()
		return st
	}
	return a.AgentsSnapshot("", "")
}

func (a *App) SetAllAgentsPaused(paused bool) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	v := "0"
	if paused {
		v = "1"
	}
	if err := store.SetAgentMeta("allPaused", v); err != nil {
		return AgentsState{Error: err.Error()}
	}
	return a.AgentsSnapshot("", "")
}

func (a *App) RotateAgentToken(id int64) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	token, hash, hint, err := agentNewToken()
	if err != nil {
		return AgentsState{Error: err.Error()}
	}
	if err := store.UpdateAgentToken(id, hash, hint); err != nil {
		return AgentsState{Error: err.Error()}
	}
	name := ""
	if agents, err := store.ListAgents(); err == nil {
		for _, ag := range agents {
			if ag.ID == id {
				name = ag.Name
			}
		}
	}
	return a.AgentsSnapshot(token, name)
}

func (a *App) DeleteAgent(id int64) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	if err := store.DeleteAgent(id); err != nil {
		return AgentsState{Error: err.Error()}
	}
	return a.AgentsSnapshot("", "")
}

func (a *App) ClearAgentCalls(agentID int64) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	if err := store.ClearAgentCalls(agentID); err != nil {
		return AgentsState{Error: err.Error()}
	}
	return a.AgentsSnapshot("", "")
}

// normalizeAgentBind accepts the MCP listen host from the UI: loopback only (localhost /
// 127.0.0.1) or every interface (0.0.0.0, so other machines on the network can connect).
// Anything else is refused — the endpoint is bearer-token protected either way.
func normalizeAgentBind(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "localhost", "127.0.0.1", "loopback":
		return "127.0.0.1", nil
	case "0.0.0.0", "all", "*", "any":
		return "0.0.0.0", nil
	}
	return "", fmt.Errorf("invalid bind host %q — use 127.0.0.1 (this computer only) or 0.0.0.0 (whole network)", raw)
}

// agentLANAddrs lists this machine's non-loopback IPv4 ip:port addresses for a server listening
// on 0.0.0.0, so the UI can show URLs other devices on the network can use.
func agentLANAddrs(port int) []string {
	out := []string{}
	ifaces, err := net.Interfaces()
	if err != nil {
		return out
	}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := ifc.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip4 := ipnet.IP.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
				continue
			}
			out = append(out, net.JoinHostPort(ip4.String(), fmt.Sprintf("%d", port)))
		}
	}
	sort.Strings(out)
	return out
}

// StartAgentServer starts the MCP HTTP server. port 0 = saved port/default. bindHost "" = the
// saved bind (default loopback 127.0.0.1); "0.0.0.0" listens on all interfaces so the whole
// network can reach the endpoint (each agent still needs its bearer token).
func (a *App) StartAgentServer(port int, bindHost string) AgentsState {
	store := a.agentStore()
	if store == nil {
		return AgentsState{Error: "no project is open"}
	}
	a.agentMu.Lock()
	if a.agentSrv != nil {
		a.agentMu.Unlock()
		return a.AgentsSnapshot("", "")
	}
	if port <= 0 {
		port = agentDefaultPort
		if p := store.GetAgentMeta("port", ""); p != "" {
			if n, err := atoiSafe(p); err == nil && n > 0 {
				port = n
			}
		}
	}
	if port < 1 || port > 65535 {
		a.agentMu.Unlock()
		st := a.AgentsSnapshot("", "")
		st.Error = fmt.Sprintf("invalid port %d (use 1-65535)", port)
		return st
	}
	if strings.TrimSpace(bindHost) == "" {
		bindHost = store.GetAgentMeta("bind", "")
	}
	bind, berr := normalizeAgentBind(bindHost)
	if berr != nil {
		a.agentMu.Unlock()
		st := a.AgentsSnapshot("", "")
		st.Error = berr.Error()
		return st
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(bind, fmt.Sprintf("%d", port)))
	if err != nil {
		a.agentMu.Unlock()
		st := a.AgentsSnapshot("", "")
		st.Error = fmt.Sprintf("could not listen on %s:%d: %v", bind, port, err)
		return st
	}
	srv := &http.Server{Handler: http.HandlerFunc(a.handleAgentMCP), ReadHeaderTimeout: 5 * time.Second}
	bindAddr := ln.Addr().String()
	if bind == "0.0.0.0" {
		// On dual-stack hosts ln.Addr() reports [::]:port; show the requested wildcard address.
		bindAddr = net.JoinHostPort(bind, fmt.Sprintf("%d", port))
	}
	a.agentSrv = &agentServer{srv: srv, addr: bindAddr, port: port, bind: bind}
	a.agentMu.Unlock()
	_ = store.SetAgentMeta("port", fmt.Sprintf("%d", port))
	_ = store.SetAgentMeta("bind", bind)
	go func() { _ = srv.Serve(ln) }()
	return a.AgentsSnapshot("", "")
}

func (a *App) StopAgentServer() AgentsState {
	a.agentMu.Lock()
	s := a.agentSrv
	a.agentSrv = nil
	a.agentMu.Unlock()
	if s != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = s.srv.Shutdown(ctx)
		cancel()
	}
	return a.AgentsSnapshot("", "")
}

// stopAgentServerOnExit is called from main on shutdown.
func (a *App) stopAgentServerOnExit() {
	a.agentMu.Lock()
	s := a.agentSrv
	a.agentSrv = nil
	a.agentMu.Unlock()
	if s != nil {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_ = s.srv.Shutdown(ctx)
		cancel()
	}
}

// ---------------------------------------------------------------- MCP JSON-RPC

type agentRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type agentToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func agentToolDefs() []agentToolDef {
	obj := func(props map[string]any, required []string) map[string]any {
		m := map[string]any{"type": "object", "properties": props}
		if len(required) > 0 {
			m["required"] = required
		}
		return m
	}
	return []agentToolDef{
		{Name: "dkproxy_status", Description: "Project and proxy status: project name, proxy address/running state, captured flow count and issue count.", InputSchema: obj(map[string]any{}, nil)},
		{Name: "dkproxy_list_flows", Description: "List the newest captured flows (HTTP traffic) with id, method, url, status, source and time. Optional query filters flows by URL/path/header text.", InputSchema: obj(map[string]any{"limit": map[string]any{"type": "integer", "description": "How many flows to return (1-100, default 20)"}, "query": map[string]any{"type": "string", "description": "Optional text filter"}}, nil)},
		{Name: "dkproxy_get_flow", Description: "Get one captured flow by id: request/response headers and body excerpts (capped).", InputSchema: obj(map[string]any{"id": map[string]any{"type": "integer", "description": "Flow id"}}, []string{"id"})},
		{Name: "dkproxy_list_issues", Description: "List scanner issues, optionally filtered by severity (high|medium|low|info) or text query.", InputSchema: obj(map[string]any{"severity": map[string]any{"type": "string"}, "query": map[string]any{"type": "string"}, "limit": map[string]any{"type": "integer"}}, nil)},
		{Name: "dkproxy_run_passive_scan", Description: "Run the passive scanner over all captured flows (no network requests) and return new/total issue counts.", InputSchema: obj(map[string]any{}, nil)},
		{Name: "dkproxy_search_flows", Description: "Search captured flows for text (or a regular expression) across request/response headers and bodies. Returns matching flow ids with previews.", InputSchema: obj(map[string]any{"text": map[string]any{"type": "string", "description": "Text or regex to search for"}, "regex": map[string]any{"type": "boolean", "description": "Treat text as a Go regular expression"}, "matchCase": map[string]any{"type": "boolean", "description": "Case-sensitive search"}, "limit": map[string]any{"type": "integer", "description": "Max hits (1-100, default 20)"}}, []string{"text"})},
		{Name: "dkproxy_get_issue", Description: "Get one scanner issue by id with full description, remediation, evidence, URL, flow id, references and triage status.", InputSchema: obj(map[string]any{"id": map[string]any{"type": "integer", "description": "Issue id from dkproxy_list_issues"}}, []string{"id"})},
		{Name: "dkproxy_get_scan_policy", Description: "Get the project's scan rule policy (passive/active rules with enabled, threshold and strength) and the check catalogue definitions.", InputSchema: obj(map[string]any{}, nil)},
		{Name: "dkproxy_decode", Description: "Decode/transform text. Omit op (or op=smart) for automatic one-layer detection (JWT, JSON, URL, HTML, hex, Base64), or pass an explicit decoder operation such as base64_decode, hex_decode, url_decode, jwt_decode, json_pretty.", InputSchema: obj(map[string]any{"input": map[string]any{"type": "string", "description": "Text to decode"}, "op": map[string]any{"type": "string", "description": "Decoder operation id, or smart (default)"}}, []string{"input"})},
		{Name: "dkproxy_send_repeater", Description: "Send one HTTP request through the Repeater engine (records a flow) and return its status, summary and a capped response body excerpt. Pass tabId to also record the send on that Repeater tab's history. Only use against targets you are authorised to test.", InputSchema: obj(map[string]any{"url": map[string]any{"type": "string", "description": "Absolute http:// or https:// URL"}, "method": map[string]any{"type": "string", "description": "HTTP method (default GET)"}, "headers": map[string]any{"type": "object", "description": "Request headers as an object of name -> value"}, "body": map[string]any{"type": "string", "description": "Request body text"}, "followRedirects": map[string]any{"type": "boolean", "description": "Follow 3xx redirects (default false)"}, "tabId": map[string]any{"type": "integer", "description": "Optional Repeater tab id to log the send on (see dkproxy_save_repeater_tab)"}}, []string{"url"})},
	}
}

// agentToolDefsAll is the complete catalog: the original ten tools plus the R79 P18 pack
// (agents_tools_ext.go: history bodies, global search, Repeater tabs, Intruder, Collaborator, crawl).
func agentToolDefsAll() []agentToolDef {
	return append(agentToolDefs(), agentToolDefsExt()...)
}

func agentToolInfos() []AgentToolInfo {
	defs := agentToolDefsAll()
	out := make([]AgentToolInfo, 0, len(defs))
	for _, d := range defs {
		out = append(out, AgentToolInfo{Name: d.Name, Description: d.Description})
	}
	return out
}

func agentRPCError(w http.ResponseWriter, id json.RawMessage, code int, msg string) {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}})
}

func agentRPCResult(w http.ResponseWriter, id json.RawMessage, result any) {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func agentBearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "Bearer ") {
		return strings.TrimSpace(h[7:])
	}
	if t := strings.TrimSpace(r.Header.Get("X-Agent-Token")); t != "" {
		return t
	}
	return ""
}

func (a *App) handleAgentMCP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet || r.Method == http.MethodDelete {
		// Stateless HTTP transport: no SSE stream / session to manage.
		w.WriteHeader(http.StatusMethodNotAllowed)
		_, _ = w.Write([]byte("dkproxy MCP endpoint: POST JSON-RPC 2.0 requests with Authorization: Bearer <token>\n"))
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	store := a.agentStore()
	if store == nil {
		http.Error(w, "no project is open", http.StatusServiceUnavailable)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "could not read request", http.StatusBadRequest)
		return
	}
	var req agentRPCRequest
	if err := json.Unmarshal(body, &req); err != nil {
		agentRPCError(w, nil, -32700, "parse error: "+err.Error())
		return
	}
	token := agentBearerToken(r)
	if token == "" {
		w.Header().Set("WWW-Authenticate", `Bearer realm="dkproxy MCP"`)
		http.Error(w, "missing agent token: send Authorization: Bearer <token>", http.StatusUnauthorized)
		return
	}
	agent, found, ferr := store.FindAgentByTokenHash(agentHashToken(token))
	if ferr != nil {
		http.Error(w, "agent lookup failed", http.StatusInternalServerError)
		return
	}
	if !found {
		w.Header().Set("WWW-Authenticate", `Bearer realm="dkproxy MCP"`)
		http.Error(w, "unknown agent token", http.StatusUnauthorized)
		return
	}
	allPaused := store.GetAgentMeta("allPaused", "") == "1"

	switch req.Method {
	case "initialize":
		pv := "2025-03-26"
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if len(req.Params) > 0 && json.Unmarshal(req.Params, &params) == nil && params.ProtocolVersion != "" {
			pv = params.ProtocolVersion
		}
		agentRPCResult(w, req.ID, map[string]any{
			"protocolVersion": pv,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "dkproxy", "version": appVersion},
			"instructions":    "dkproxy is a desktop interception workbench. Use the dkproxy_* tools to read project status, captured flows and scanner issues. Only use on systems you are authorised to test.",
		})
		return
	case "notifications/initialized", "notifications/cancelled":
		w.WriteHeader(http.StatusAccepted)
		return
	case "ping":
		agentRPCResult(w, req.ID, map[string]any{})
		return
	case "tools/list":
		defs := agentToolDefsAll()
		if len(agent.Tools) > 0 {
			filtered := make([]agentToolDef, 0, len(agent.Tools))
			for _, d := range defs {
				if agentAllowsTool(agent, d.Name) {
					filtered = append(filtered, d)
				}
			}
			defs = filtered
		}
		agentRPCResult(w, req.ID, map[string]any{"tools": defs})
		return
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil || p.Name == "" {
			agentRPCError(w, req.ID, -32602, "tools/call requires params.name")
			return
		}
		started := time.Now()
		argsJSON, _ := json.Marshal(p.Arguments)
		argsSummary := string(argsJSON)
		if len(argsSummary) > 400 {
			argsSummary = argsSummary[:400] + "â€¦"
		}
		rec := AgentCallInfo{AgentID: agent.ID, AgentName: agent.Name, Tool: p.Name, Args: argsSummary, At: nowMs()}
		if allPaused || agent.Paused {
			rec.OK = false
			rec.Error = "agent is paused"
			rec.DurationMs = time.Since(started).Milliseconds()
			_ = store.InsertAgentCall(&rec)
			agentRPCResult(w, req.ID, map[string]any{"content": []map[string]any{{"type": "text", "text": "This dkproxy agent is paused. Resume it in the Agents tab before calling tools."}}, "isError": true})
			return
		}
		if !agentAllowsTool(agent, p.Name) {
			rec.OK = false
			rec.Error = "tool not permitted for this agent"
			rec.DurationMs = time.Since(started).Milliseconds()
			_ = store.InsertAgentCall(&rec)
			agentRPCResult(w, req.ID, map[string]any{"content": []map[string]any{{"type": "text", "text": "Tool " + p.Name + " is not permitted for this agent. Ask the operator to enable it in Agents → Tool permissions."}}, "isError": true})
			return
		}
		if agent.Approval {
			ap, aerr := store.InsertAgentApproval(agent.ID, p.Name, argsSummary)
			if aerr != nil {
				rec.OK = false
				rec.Error = "approval request failed: " + aerr.Error()
				rec.DurationMs = time.Since(started).Milliseconds()
				_ = store.InsertAgentCall(&rec)
				agentRPCResult(w, req.ID, map[string]any{"content": []map[string]any{{"type": "text", "text": "Could not create the approval request: " + aerr.Error()}}, "isError": true})
				return
			}
			status := a.waitForAgentApproval(store, ap.ID, agentApprovalWait)
			if status != "approved" {
				rec.OK = false
				if status == "denied" {
					rec.Error = "denied by operator"
				} else {
					rec.Error = "approval timed out"
				}
				rec.DurationMs = time.Since(started).Milliseconds()
				_ = store.InsertAgentCall(&rec)
				msg := "Tool call " + p.Name + " was denied by the operator."
				if status != "denied" {
					msg = "Tool call " + p.Name + " was not approved in time — the request timed out."
				}
				agentRPCResult(w, req.ID, map[string]any{"content": []map[string]any{{"type": "text", "text": msg}}, "isError": true})
				return
			}
		}
		text, terr := a.runAgentTool(store, p.Name, p.Arguments)
		rec.DurationMs = time.Since(started).Milliseconds()
		if terr != nil {
			rec.OK = false
			rec.Error = terr.Error()
			_ = store.InsertAgentCall(&rec)
			agentRPCResult(w, req.ID, map[string]any{"content": []map[string]any{{"type": "text", "text": terr.Error()}}, "isError": true})
			return
		}
		rec.OK = true
		_ = store.InsertAgentCall(&rec)
		agentRPCResult(w, req.ID, map[string]any{"content": []map[string]any{{"type": "text", "text": text}}, "isError": false})
		return
	default:
		agentRPCError(w, req.ID, -32601, "method not found: "+req.Method)
		return
	}
}

// waitForAgentApproval blocks until the operator decides the request (or the timeout fires,
// or the agent's server is stopped) and returns "approved", "denied" or "timeout".
func (a *App) waitForAgentApproval(store *Store, id int64, timeout time.Duration) string {
	deadline := time.Now().Add(timeout)
	for {
		ap, err := store.GetAgentApproval(id)
		if err == nil && ap != nil && ap.Status != "pending" {
			return ap.Status
		}
		if time.Now().After(deadline) {
			ok, _ := store.TimeoutAgentApproval(id)
			if !ok {
				// Decided in the meantime — report the final state.
				if ap2, e := store.GetAgentApproval(id); e == nil && ap2 != nil {
					return ap2.Status
				}
			}
			return "timeout"
		}
		// Stop waiting promptly when the agent server is shut down.
		a.agentMu.Lock()
		stopped := a.agentSrv == nil
		a.agentMu.Unlock()
		if stopped {
			_, _ = store.TimeoutAgentApproval(id)
			return "timeout"
		}
		time.Sleep(40 * time.Millisecond)
	}
}

func agentArgInt(args map[string]any, key string, def, min, max int) int {
	n := def
	if v, ok := args[key]; ok {
		switch t := v.(type) {
		case float64:
			n = int(t)
		case int:
			n = t
		case string:
			if p, err := atoiSafe(t); err == nil {
				n = p
			}
		}
	}
	if n < min {
		n = min
	}
	if n > max {
		n = max
	}
	return n
}

func agentArgStr(args map[string]any, key string) string {
	if v, ok := args[key]; ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func agentArgBool(args map[string]any, key string) bool {
	if v, ok := args[key]; ok {
		switch t := v.(type) {
		case bool:
			return t
		case string:
			s := strings.ToLower(strings.TrimSpace(t))
			return s == "true" || s == "1" || s == "yes"
		case float64:
			return t != 0
		}
	}
	return false
}

// agentArgHeaders accepts {"Header": "value"} or [{"name":"Header","value":"value"}].
func agentArgHeaders(args map[string]any, key string) []Header {
	out := []Header{}
	v, ok := args[key]
	if !ok || v == nil {
		return out
	}
	switch t := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(t))
		for k := range t {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			out = append(out, Header{Name: k, Value: fmt.Sprint(t[k])})
		}
	case []any:
		for _, raw := range t {
			if m, ok := raw.(map[string]any); ok {
				name := agentArgStr(m, "name")
				if name == "" {
					name = agentArgStr(m, "Name")
				}
				val := agentArgStr(m, "value")
				if val == "" {
					val = agentArgStr(m, "Value")
				}
				if name != "" {
					out = append(out, Header{Name: name, Value: val})
				}
			}
		}
	}
	return out
}

func agentClip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + fmt.Sprintf("\nâ€¦ (%d more bytes)", len(s)-n)
}

func agentMessageText(m Message) string {
	var b strings.Builder
	for _, h := range m.Headers {
		b.WriteString(h.Name + ": " + h.Value + "\n")
	}
	b.WriteString("\n")
	if m.BodyText != "" {
		b.WriteString(m.BodyText)
	} else if m.BodyBase64 != "" {
		b.WriteString("[binary body, base64] " + m.BodyBase64)
	}
	return b.String()
}

func agentSummaries(flows []Flow) []map[string]any {
	out := make([]map[string]any, 0, len(flows))
	for _, f := range flows {
		out = append(out, map[string]any{"id": f.ID, "method": f.Method, "url": f.URL, "status": f.Status, "source": f.Source, "mime": f.Mime, "startedAt": f.StartedAt, "inScope": f.InScope})
	}
	return out
}

func (a *App) runAgentTool(store *Store, name string, args map[string]any) (string, error) {
	switch name {
	case "dkproxy_status":
		h := a.GetHealth()
		project := ""
		a.mu.RLock()
		project = a.project.Name
		a.mu.RUnlock()
		out, _ := json.MarshalIndent(map[string]any{"project": project, "health": h, "version": appVersion, "note": "Use the dkproxy_* tools to inspect flows and issues; stay within the project's authorised scope."}, "", "  ")
		return string(out), nil
	case "dkproxy_list_flows":
		limit := agentArgInt(args, "limit", 20, 1, 100)
		query := agentArgStr(args, "query")
		flows, total, err := store.ListFlows(limit, 0, query)
		if err != nil {
			return "", err
		}
		out, _ := json.MarshalIndent(map[string]any{"total": total, "returned": len(flows), "query": query, "flows": agentSummaries(flows)}, "", "  ")
		return string(out), nil
	case "dkproxy_get_flow":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", errors.New("id is required (an integer flow id from dkproxy_list_flows)")
		}
		f, err := store.GetFlow(id)
		if err != nil {
			return "", fmt.Errorf("flow #%d not found", id)
		}
		out, _ := json.MarshalIndent(map[string]any{
			"id": f.ID, "method": f.Method, "url": f.URL, "status": f.Status, "source": f.Source, "mime": f.Mime,
			"startedAt": f.StartedAt, "durationMs": f.DurationMs, "inScope": f.InScope, "note": f.Note,
			"request":  agentClip(agentMessageText(f.Request), 6000),
			"response": agentClip(agentMessageText(f.Response), 6000),
		}, "", "  ")
		return string(out), nil
	case "dkproxy_list_issues":
		sev := strings.ToLower(agentArgStr(args, "severity"))
		query := agentArgStr(args, "query")
		limit := agentArgInt(args, "limit", 50, 1, 200)
		issues, total, err := store.ListIssues(IssueFilter{Severity: sev, Query: query})
		if err != nil {
			return "", err
		}
		if len(issues) > limit {
			issues = issues[:limit]
		}
		items := make([]map[string]any, 0, len(issues))
		for _, is := range issues {
			items = append(items, map[string]any{"id": is.ID, "severity": is.Severity, "confidence": is.Confidence, "checkId": is.CheckID, "title": is.Title, "url": is.URL, "parameter": is.Parameter, "status": is.Status, "evidence": is.Evidence})
		}
		out, _ := json.MarshalIndent(map[string]any{"total": total, "returned": len(items), "severity": sev, "query": query, "issues": items}, "", "  ")
		return string(out), nil
	case "dkproxy_run_passive_scan":
		out, err := a.RunPassiveScan()
		if err != nil {
			return "", err
		}
		b, _ := json.MarshalIndent(map[string]any{"newIssues": out.NewIssues, "totalIssues": out.TotalIssues, "flowsScanned": out.FlowsScanned, "runId": out.Run.ID, "note": "Passive-only analysis of captured flows; no network requests were sent."}, "", "  ")
		return string(b), nil
	case "dkproxy_search_flows":
		text := agentArgStr(args, "text")
		if text == "" {
			return "", errors.New("text is required")
		}
		limit := agentArgInt(args, "limit", 20, 1, 100)
		res := a.SearchLocator(LocatorRequest{Type: "text", Text: text, Regex: agentArgBool(args, "regex"), MatchCase: agentArgBool(args, "matchCase"), RequestHeaders: true, RequestBody: true, ResponseHeaders: true, ResponseBody: true, Limit: limit})
		if res.Error != "" {
			return "", errors.New(res.Error)
		}
		hits := res.Hits
		if hits == nil {
			hits = []LocatorHit{}
		}
		out, _ := json.MarshalIndent(map[string]any{"query": text, "regex": agentArgBool(args, "regex"), "matchCase": agentArgBool(args, "matchCase"), "count": res.Count, "scanned": res.Scanned, "hits": hits}, "", "  ")
		return string(out), nil
	case "dkproxy_get_issue":
		id := int64(agentArgInt(args, "id", 0, 0, 1<<31-1))
		if id <= 0 {
			return "", errors.New("id is required (an integer issue id from dkproxy_list_issues)")
		}
		iss, gerr := store.GetIssue(id)
		if gerr != nil {
			return "", gerr
		}
		if iss == nil {
			return "", fmt.Errorf("issue #%d not found", id)
		}
		out, _ := json.MarshalIndent(iss, "", "  ")
		return string(out), nil
	case "dkproxy_get_scan_policy":
		pol := a.GetScanRulePolicy()
		out, _ := json.MarshalIndent(map[string]any{"policy": pol, "catalog": checkCatalog}, "", "  ")
		return string(out), nil
	case "dkproxy_decode":
		input := agentArgStr(args, "input")
		if input == "" {
			return "", errors.New("input is required")
		}
		op := strings.ToLower(agentArgStr(args, "op"))
		if op == "" || op == "smart" {
			r := a.SmartDecode(input)
			if r.Error != "" {
				return "", errors.New(r.Error)
			}
			out, _ := json.MarshalIndent(map[string]any{"mode": "smart", "operation": r.Operation, "label": r.Label, "output": agentClip(r.Output, 50000), "binary": r.Binary, "tried": r.Tried}, "", "  ")
			return string(out), nil
		}
		r := ApplyDecoder(op, input)
		if r.Error != "" {
			return "", errors.New(r.Error)
		}
		out, _ := json.MarshalIndent(map[string]any{"mode": op, "operation": op, "output": agentClip(r.Output, 50000), "binary": r.Binary}, "", "  ")
		return string(out), nil
	case "dkproxy_send_repeater":
		rawURL := agentArgStr(args, "url")
		if rawURL == "" {
			return "", errors.New("url is required (an absolute http:// or https:// URL)")
		}
		u, uerr := url.Parse(rawURL)
		if uerr != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return "", errors.New("url must be an absolute http:// or https:// URL")
		}
		method := strings.ToUpper(agentArgStr(args, "method"))
		if method == "" {
			method = "GET"
		}
		port := 80
		if u.Scheme == "https" {
			port = 443
		}
		if ps := u.Port(); ps != "" {
			if pn, perr := atoiSafe(ps); perr == nil && pn > 0 && pn < 65536 {
				port = pn
			}
		}
		path := u.RequestURI()
		if path == "" {
			path = "/"
		}
		req := RepeaterRequest{Scheme: u.Scheme, Host: u.Hostname(), Port: port, Method: method, Path: path, Headers: agentArgHeaders(args, "headers"), BodyText: agentArgStr(args, "body"), FollowRedirects: agentArgBool(args, "followRedirects")}
		flow, serr := a.SendRepeater(req)
		if serr != nil {
			return "", serr
		}
		if tabID := int64(agentArgInt(args, "tabId", 0, 0, 1<<31-1)); tabID > 0 {
			a.agentSendRepeaterTab(tabID, req, flow)
		}
		out, _ := json.MarshalIndent(map[string]any{"flowId": flow.ID, "status": flow.Status, "url": flow.URL, "durationMs": flow.DurationMs, "mime": flow.Mime, "error": flow.Error, "responseHeaders": flow.Response.Headers, "responseBody": agentClip(agentMessageText(flow.Response), 8000)}, "", "  ")
		return string(out), nil
	default:
		if out, handled, xerr := a.runAgentToolExt(store, name, args); handled {
			return out, xerr
		}
		return "", fmt.Errorf("unknown tool %q (use tools/list to see available dkproxy_* tools)", name)
	}
}

// ensure the agent server type stays referenced even if unused in some builds.
var _ = sync.Mutex{}
