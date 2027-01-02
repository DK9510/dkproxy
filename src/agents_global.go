package main

// R79 P77 — the Agents (MCP) registry is GLOBAL to the dkproxy install, not per project.
//
// Before this, agents, their bearer tokens and the MCP port/bind lived in the project database
// (<project>/dkproxy.db: agents / agent_meta / agent_calls / agent_approvals). A token created in
// one project therefore did not exist in the next one: the agent's MCP config (url +
// "Authorization: Bearer <token>") had to be redone for every new project, and the server had to
// be started again per project. That is backwards for what an agent config is — one dkproxy
// install per machine, one stable MCP endpoint the agent reaches whichever project is open, past
// or future.
//
// Storage: <config dir>/dkproxy/agents.db, next to settings.json and projects.json
//
//	Windows   %APPDATA%\dkproxy\agents.db
//	macOS     ~/Library/Application Support/dkproxy/agents.db
//	Linux     $XDG_CONFIG_HOME/dkproxy/agents.db (usually ~/.config)
//
// Tables: agents, agent_meta (port, bind, allPaused, autoStart), agent_approvals, agent_calls.
// Tool calls still act on the project open at that moment (App.agentStore()).
//
// Existing per-project agents are imported the first time a project is opened with the new build
// (migrateProjectAgents), matched by token hash, so a token already pasted into an agent's config
// keeps authenticating.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// agentMetaAutoStart is the global agent_meta key that decides whether the MCP server starts by
// itself when a project opens ("1", the default) or only from the Agents tab ("0").
const agentMetaAutoStart = "autoStart"

type agentRegistry struct {
	mu     sync.Mutex
	db     *sql.DB
	path   string
	failed error
}

var (
	agentRegMu  sync.Mutex
	agentRegCur *agentRegistry
)

const agentRegistrySchema = `
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL DEFAULT '',
  token_hint TEXT NOT NULL DEFAULT '',
  paused INTEGER NOT NULL DEFAULT 0,
  tools TEXT NOT NULL DEFAULT '',
  approval INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL DEFAULT 0,
  tool TEXT NOT NULL DEFAULT '',
  args TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  at INTEGER NOT NULL DEFAULT 0,
  decided_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL DEFAULT 0,
  tool TEXT NOT NULL DEFAULT '',
  args TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL DEFAULT ''
);`

// agentsRegistryPath is <config dir>/dkproxy/agents.db — the same directory registryPath()
// (projects.json) and globalSettingsPath() (settings.json) use.
func agentsRegistryPath() string {
	if d, err := os.UserConfigDir(); err == nil && d != "" {
		return filepath.Join(d, "dkproxy", "agents.db")
	}
	return filepath.Join(".", "dkproxy-agents.db")
}

// agentRegistry returns the process-wide registry for the current config directory. A config-dir
// change (tests point APPDATA / XDG_CONFIG_HOME at a temp folder with t.Setenv) reopens the file
// instead of reusing the previous handle.
func agentReg() *agentRegistry {
	path := agentsRegistryPath()
	agentRegMu.Lock()
	defer agentRegMu.Unlock()
	if agentRegCur != nil && agentRegCur.path == path && agentRegCur.db != nil {
		return agentRegCur
	}
	if agentRegCur != nil && agentRegCur.db != nil {
		_ = agentRegCur.db.Close()
	}
	agentRegCur = openAgentRegistryAt(path)
	return agentRegCur
}

// openAgentRegistryAt opens (creating when missing) the sqlite registry at path. When the file
// cannot be opened the registry degrades to an in-memory database so the Agents tab keeps working
// for the session; failed records why, and AgentsSnapshot reports it.
func openAgentRegistryAt(path string) *agentRegistry {
	r := &agentRegistry{path: path}
	open := func(dsn string) error {
		db, err := sql.Open("sqlite", dsn)
		if err != nil {
			return err
		}
		db.SetMaxOpenConns(1)
		if _, err := db.Exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;`); err != nil {
			db.Close()
			return err
		}
		if _, err := db.Exec(agentRegistrySchema); err != nil {
			db.Close()
			return err
		}
		r.db = db
		return nil
	}
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			r.failed = err
			_ = open("file:dkproxy-agents?mode=memory&cache=shared")
			return r
		}
	}
	if err := open(path); err == nil {
		_ = os.Chmod(path, 0o600)
		return r
	} else {
		r.failed = err
	}
	if err := open("file:dkproxy-agents?mode=memory&cache=shared"); err != nil {
		r.failed = errors.Join(r.failed, err)
	}
	return r
}

// closeAgentRegistry closes the cached handle so the file can be removed; the next agentReg() call
// reopens it. Used by tests, whose config dir is a t.TempDir that Windows cannot delete while the
// sqlite handle is open.
func closeAgentRegistry() {
	agentRegMu.Lock()
	defer agentRegMu.Unlock()
	if agentRegCur != nil {
		agentRegCur.mu.Lock()
		if agentRegCur.db != nil {
			_ = agentRegCur.db.Close()
			agentRegCur.db = nil
		}
		agentRegCur.mu.Unlock()
	}
	agentRegCur = nil
}

// Err is the reason the on-disk registry could not be opened (nil when it is the real file).
func (r *agentRegistry) Err() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.failed
}

// ---------------------------------------------------------------- registry methods
//
// These are the bodies that used to live on *Store (the project database); the *Store methods in
// agents.go are now thin forwarders to them.

func (r *agentRegistry) ListAgents() ([]AgentInfo, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return nil, errors.New("agents registry is unavailable")
	}
	rows, err := r.db.Query(`SELECT id,name,token_hint,paused,created_at,tools,approval FROM agents ORDER BY id ASC`)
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
		_ = r.db.QueryRow(`SELECT COUNT(*), COALESCE(MAX(at),0) FROM agent_calls WHERE agent_id=?`, out[i].ID).Scan(&cnt, &last)
		out[i].Calls = cnt
		out[i].LastCallAt = last
	}
	if out == nil {
		out = []AgentInfo{}
	}
	return out, nil
}

func (r *agentRegistry) InsertAgent(name, tokenHash, tokenHint string) (AgentInfo, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a := AgentInfo{Name: name, TokenHint: tokenHint, CreatedAt: nowMs()}
	if r.db == nil {
		return AgentInfo{}, errors.New("agents registry is unavailable")
	}
	res, err := r.db.Exec(`INSERT INTO agents(name,token_hash,token_hint,created_at,paused) VALUES(?,?,?,?,0)`, name, tokenHash, tokenHint, a.CreatedAt)
	if err != nil {
		return AgentInfo{}, err
	}
	a.ID, _ = res.LastInsertId()
	return a, nil
}

func (r *agentRegistry) UpdateAgentToken(id int64, tokenHash, tokenHint string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	_, err := r.db.Exec(`UPDATE agents SET token_hash=?, token_hint=? WHERE id=?`, tokenHash, tokenHint, id)
	return err
}

func (r *agentRegistry) SetAgentPaused(id int64, paused bool) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	v := 0
	if paused {
		v = 1
	}
	_, err := r.db.Exec(`UPDATE agents SET paused=? WHERE id=?`, v, id)
	return err
}

func (r *agentRegistry) DeleteAgent(id int64) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	if _, err := r.db.Exec(`DELETE FROM agent_calls WHERE agent_id=?`, id); err != nil {
		return err
	}
	_, err := r.db.Exec(`DELETE FROM agents WHERE id=?`, id)
	return err
}

// FindAgentByTokenHash returns the agent owning a token hash, or ok=false.
func (r *agentRegistry) FindAgentByTokenHash(hash string) (AgentInfo, bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return AgentInfo{}, false, errors.New("agents registry is unavailable")
	}
	var a AgentInfo
	var paused int
	var toolsRaw string
	var approval int
	err := r.db.QueryRow(`SELECT id,name,token_hint,paused,created_at,tools,approval FROM agents WHERE token_hash=?`, hash).Scan(&a.ID, &a.Name, &a.TokenHint, &paused, &a.CreatedAt, &toolsRaw, &approval)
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
func (r *agentRegistry) SetAgentApproval(id int64, require bool) error {
	v := 0
	if require {
		v = 1
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	_, err := r.db.Exec(`UPDATE agents SET approval=? WHERE id=?`, v, id)
	return err
}

// SetAgentTools stores the per-agent allow-list; an empty list means all tools are allowed.
func (r *agentRegistry) SetAgentTools(id int64, tools []string) error {
	raw := ""
	if len(tools) > 0 {
		b, _ := json.Marshal(tools)
		raw = string(b)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	_, err := r.db.Exec(`UPDATE agents SET tools=? WHERE id=?`, raw, id)
	return err
}

// InsertAgentApproval records a pending approval request for one tool call.
func (r *agentRegistry) InsertAgentApproval(agentID int64, tool, args string) (AgentApprovalInfo, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a := AgentApprovalInfo{AgentID: agentID, Tool: tool, Args: args, Status: "pending", At: nowMs()}
	if r.db == nil {
		return AgentApprovalInfo{}, errors.New("agents registry is unavailable")
	}
	res, err := r.db.Exec(`INSERT INTO agent_approvals(agent_id,tool,args,status,at,decided_at) VALUES(?,?,?,'pending',?,0)`, agentID, tool, args, a.At)
	if err != nil {
		return AgentApprovalInfo{}, err
	}
	a.ID, _ = res.LastInsertId()
	return a, nil
}

// ListAgentApprovals returns approval requests newest first; status "" or "pending" = pending only.
func (r *agentRegistry) ListAgentApprovals(status string, limit int) ([]AgentApprovalInfo, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return nil, errors.New("agents registry is unavailable")
	}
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
	rows, err := r.db.Query(q, args...)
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
func (r *agentRegistry) GetAgentApproval(id int64) (*AgentApprovalInfo, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return nil, errors.New("agents registry is unavailable")
	}
	a, err := scanAgentApproval(r.db.QueryRow(`SELECT `+agentApprovalColumns+` FROM agent_approvals WHERE id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// DecideAgentApproval approves or denies a still-pending request; false when it was already decided.
func (r *agentRegistry) DecideAgentApproval(id int64, approve bool) (bool, error) {
	status := "denied"
	if approve {
		status = "approved"
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return false, errors.New("agents registry is unavailable")
	}
	res, err := r.db.Exec(`UPDATE agent_approvals SET status=?, decided_at=? WHERE id=? AND status='pending'`, status, nowMs(), id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// TimeoutAgentApproval marks a pending request as timed out; false when it was already decided.
func (r *agentRegistry) TimeoutAgentApproval(id int64) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return false, errors.New("agents registry is unavailable")
	}
	res, err := r.db.Exec(`UPDATE agent_approvals SET status='timeout', decided_at=? WHERE id=? AND status='pending'`, nowMs(), id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func (r *agentRegistry) InsertAgentCall(c *AgentCallInfo) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	res, err := r.db.Exec(`INSERT INTO agent_calls(agent_id,tool,args,ok,error,at,duration_ms) VALUES(?,?,?,?,?,?,?)`, c.AgentID, c.Tool, c.Args, agentBoolInt(c.OK), c.Error, c.At, c.DurationMs)
	if err != nil {
		return err
	}
	c.ID, _ = res.LastInsertId()
	// Keep the newest agentMaxCalls calls overall.
	_, _ = r.db.Exec(`DELETE FROM agent_calls WHERE id NOT IN (SELECT id FROM agent_calls ORDER BY id DESC LIMIT ?)`, agentMaxCalls)
	return nil
}

func (r *agentRegistry) ListAgentCalls(agentID int64, limit int) ([]AgentCallInfo, int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return nil, 0, errors.New("agents registry is unavailable")
	}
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
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM agent_calls c`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	q := `SELECT c.id,c.agent_id,COALESCE(a.name,''),c.tool,c.args,c.ok,c.error,c.at,c.duration_ms FROM agent_calls c LEFT JOIN agents a ON a.id=c.agent_id` + where + ` ORDER BY c.id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := r.db.Query(q, args...)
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

func (r *agentRegistry) ClearAgentCalls(agentID int64) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	if agentID > 0 {
		_, err := r.db.Exec(`DELETE FROM agent_calls WHERE agent_id=?`, agentID)
		return err
	}
	_, err := r.db.Exec(`DELETE FROM agent_calls`)
	return err
}

func (r *agentRegistry) GetAgentMeta(key, def string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return def
	}
	var v string
	if err := r.db.QueryRow(`SELECT v FROM agent_meta WHERE k=?`, key).Scan(&v); err != nil {
		return def
	}
	return v
}

func (r *agentRegistry) SetAgentMeta(key, val string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.db == nil {
		return errors.New("agents registry is unavailable")
	}
	_, err := r.db.Exec(`INSERT INTO agent_meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, key, val)
	return err
}

// ---------------------------------------------------------------- migration

// migrateProjectAgents imports the agent rows of a project database into the global registry so a
// token created by an older build (or in another project) keeps authenticating after the move.
// Agents are matched by token hash: an existing registry agent is reused, never duplicated, and
// the registry's own meta values (port, bind, autoStart) always win. It runs on every project
// open and is a no-op once the project has nothing new to offer.
func migrateProjectAgents(s *Store) {
	if s == nil {
		return
	}
	reg := agentReg()
	if reg.db == nil {
		return
	}
	s.mu.Lock()
	db := s.db
	s.mu.Unlock()
	if db == nil {
		return
	}
	rows, err := db.Query(`SELECT id,name,token_hash,token_hint,paused,tools,approval,created_at FROM agents`)
	if err != nil {
		return // pre-agents database: nothing to import
	}
	type legacyAgent struct {
		id                      int64
		name, hash, hint, tools string
		paused, approval        int
		createdAt               int64
	}
	var legacy []legacyAgent
	for rows.Next() {
		var la legacyAgent
		if err := rows.Scan(&la.id, &la.name, &la.hash, &la.hint, &la.paused, &la.tools, &la.approval, &la.createdAt); err == nil {
			legacy = append(legacy, la)
		}
	}
	rows.Close()
	if len(legacy) == 0 {
		return
	}
	reg.mu.Lock()
	defer reg.mu.Unlock()
	if reg.db == nil {
		return
	}
	idMap := map[int64]int64{}
	imported := 0
	for _, la := range legacy {
		if strings.TrimSpace(la.hash) == "" {
			continue
		}
		var existing int64
		err := reg.db.QueryRow(`SELECT id FROM agents WHERE token_hash=?`, la.hash).Scan(&existing)
		if err == nil {
			idMap[la.id] = existing
			continue
		}
		if !strings.Contains(err.Error(), "no rows") {
			continue
		}
		res, ierr := reg.db.Exec(`INSERT INTO agents(name,token_hash,token_hint,paused,tools,approval,created_at) VALUES(?,?,?,?,?,?,?)`,
			la.name, la.hash, la.hint, la.paused, la.tools, la.approval, la.createdAt)
		if ierr != nil {
			continue
		}
		newID, _ := res.LastInsertId()
		idMap[la.id] = newID
		imported++
		// Bring the agent's call log and approval rows across, once (the registry has none for a
		// freshly imported agent).
		var regCalls int
		if reg.db.QueryRow(`SELECT COUNT(*) FROM agent_calls WHERE agent_id=?`, newID).Scan(&regCalls) == nil && regCalls == 0 {
			if crows, cerr := db.Query(`SELECT tool,args,ok,error,at,duration_ms FROM agent_calls WHERE agent_id=? ORDER BY id ASC`, la.id); cerr == nil {
				for crows.Next() {
					var tool, args, errText string
					var ok, dur int64
					var at int64
					if crows.Scan(&tool, &args, &ok, &errText, &at, &dur) == nil {
						_, _ = reg.db.Exec(`INSERT INTO agent_calls(agent_id,tool,args,ok,error,at,duration_ms) VALUES(?,?,?,?,?,?,?)`, newID, tool, args, ok, errText, at, dur)
					}
				}
				crows.Close()
			}
		}
		var regApps int
		if reg.db.QueryRow(`SELECT COUNT(*) FROM agent_approvals WHERE agent_id=?`, newID).Scan(&regApps) == nil && regApps == 0 {
			if arows, aerr := db.Query(`SELECT tool,args,status,at,decided_at FROM agent_approvals WHERE agent_id=? ORDER BY id ASC`, la.id); aerr == nil {
				for arows.Next() {
					var tool, args, status string
					var at, decided int64
					if arows.Scan(&tool, &args, &status, &at, &decided) == nil {
						_, _ = reg.db.Exec(`INSERT INTO agent_approvals(agent_id,tool,args,status,at,decided_at) VALUES(?,?,?,?,?,?)`, newID, tool, args, status, at, decided)
					}
				}
				arows.Close()
			}
		}
	}
	// Legacy agent_meta: port / bind / allPaused carry over only when the registry has no value yet.
	if mrows, merr := db.Query(`SELECT k,v FROM agent_meta`); merr == nil {
		for mrows.Next() {
			var k, v string
			if mrows.Scan(&k, &v) == nil && strings.TrimSpace(k) != "" {
				_, _ = reg.db.Exec(`INSERT OR IGNORE INTO agent_meta(k,v) VALUES(?,?)`, k, v)
			}
		}
		mrows.Close()
	}
	_ = imported
}

// agentsRegistrySummary is the one-line proof the Agents tab shows: which file holds the shared
// agents and how many of them there are.
func agentsRegistrySummary() string {
	r := agentReg()
	if r.Err() != nil {
		return fmt.Sprintf("in-memory only (could not write %s: %v)", r.path, r.Err())
	}
	return r.path
}

// agentAutoStart reports the global MCP auto-start flag (default on).
func agentAutoStart() bool {
	return agentReg().GetAgentMeta(agentMetaAutoStart, "1") != "0"
}

// startAgentServerOnOpen starts the MCP server for the project that just opened when auto-start is
// on and no server is running yet — the agent config saved once in the agent reaches every project.
func (a *App) startAgentServerOnOpen() {
	if a == nil || !agentAutoStart() {
		return
	}
	a.agentMu.Lock()
	running := a.agentSrv != nil
	a.agentMu.Unlock()
	if running {
		return
	}
	started := time.Now()
	st := a.StartAgentServer(0, "")
	if st.Error != "" {
		a.mu.RLock()
		eng := a.engine
		a.mu.RUnlock()
		if eng != nil {
			eng.logEvent("agents: MCP server not started automatically: %s", st.Error)
		}
		return
	}
	a.mu.RLock()
	eng := a.engine
	a.mu.RUnlock()
	if eng != nil {
		eng.logEvent("agents: MCP server listening on %s (%s) — shared by every project (startup %d ms)", st.Addr, agentsRegistryPath(), time.Since(started).Milliseconds())
	}
}
