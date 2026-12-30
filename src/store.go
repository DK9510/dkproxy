package main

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

	_ "modernc.org/sqlite"
)

// Store is a project's SQLite database (flows, Repeater tabs, settings). Project = directory;
// opening another project simply swaps the Store. This gives "save project / open existing
// project to continue" with no explicit save button: every captured flow/tab/setting is persisted.
type Store struct {
	mu   sync.Mutex
	db   *sql.DB
	dir  string
	name string
	// R78 C6: captured-flow cap (0 = unlimited) and a counter that throttles the prune check so a
	// busy capture session does not run a DELETE on every single insert.
	flowLimit   int
	flowInserts int
	// R79 P49 — Close marks the store closed instead of clearing db: a request still in flight
	// (an Intruder attack finishing after a project switch) then gets the ordinary
	// "sql: database is closed" error from database/sql instead of a nil-pointer panic on s.db.
	closed bool
}

func OpenStore(dir string) (*Store, error) {
	if dir == "" {
		return nil, errors.New("project directory is empty")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, err
	}
	dbPath := filepath.Join(abs, "dkproxy.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;`); err != nil {
		db.Close()
		return nil, err
	}
	s := &Store{db: db, dir: abs, name: filepath.Base(abs)}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	// R78 B2: seed the read-only built-in configuration library (inserts only what is missing).
	if err := seedConfigLibrary(s); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// R79 P49 — s.db is left in place (closed): database/sql then answers every later call
	// with "sql: database is closed". Clearing the pointer made a still-running Intruder
	// worker panic inside InsertFlow after a project switch.
	if s.db == nil || s.closed {
		return nil
	}
	s.closed = true
	return s.db.Close()
}

func (s *Store) Dir() string  { return s.dir }
func (s *Store) Name() string { return s.name }

// issueMessagesSchema is created in migrate() so a project opened from an older build gets the
// table on next open (R79 P35).
const issueMessagesSchema = `
CREATE TABLE IF NOT EXISTS issue_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  request TEXT NOT NULL DEFAULT '',
  response TEXT NOT NULL DEFAULT '',
  ordinal INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_issue_messages_issue ON issue_messages(issue_id, ordinal);`

func (s *Store) migrate() error {
	_, err := s.db.Exec(`
CREATE TABLE IF NOT EXISTS flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'proxy',
  started_at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  scheme TEXT NOT NULL DEFAULT 'http',
  host TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 80,
  ip TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT 'GET',
  path TEXT NOT NULL DEFAULT '/',
  http_version TEXT NOT NULL DEFAULT 'HTTP/1.1',
  status INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  highlight TEXT NOT NULL DEFAULT '',
  in_scope INTEGER NOT NULL DEFAULT 1,
  edited INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  has_response INTEGER NOT NULL DEFAULT 0,
  request_json TEXT NOT NULL DEFAULT '{}',
  response_json TEXT NOT NULL DEFAULT '{}',
  in_logger INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS flows_started_idx ON flows(started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS flows_logger_idx ON flows(in_logger, id);
CREATE TABLE IF NOT EXISTS repeater_tabs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL DEFAULT 'New tab',
  request_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0,
  group_name TEXT NOT NULL DEFAULT '',
  group_color TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comparer_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS comparer_draft (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  left_text TEXT NOT NULL DEFAULT '',
  right_text TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'lines',
  masks TEXT NOT NULL DEFAULT '',
  sync_scroll INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS locator_watch (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS locator_saved (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  params TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS organizer_collections (
  name TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS organizer_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_id INTEGER NOT NULL DEFAULT 0,
  collection TEXT NOT NULL DEFAULT 'Inbox',
  status TEXT NOT NULL DEFAULT 'New',
  note TEXT NOT NULL DEFAULT '',
  highlight TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  flow_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'intruder',
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'finished',
  detail TEXT NOT NULL DEFAULT '',
  ref_id INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  live_key TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS intruder_attacks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT 'Untitled attack',
  request_json TEXT NOT NULL DEFAULT '{}',
  options_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS resource_pools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT 'Resource pool',
  max_concurrent INTEGER NOT NULL DEFAULT 8,
  delay_ms INTEGER NOT NULL DEFAULT 0,
  random_delay_ms INTEGER NOT NULL DEFAULT 0,
  -- R79 P13: Burp's "Increase delay in increments of X milliseconds" (the throttle back-off step).
  delay_increment_ms INTEGER NOT NULL DEFAULT 1000,
  throttle_codes TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ws_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 0,
  direction TEXT NOT NULL DEFAULT 'to_server',
  opcode TEXT NOT NULL DEFAULT 'text',
  payload_text TEXT NOT NULL DEFAULT '',
  payload_base64 TEXT NOT NULL DEFAULT '',
  length INTEGER NOT NULL DEFAULT 0,
  edited INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL DEFAULT 0,
  listener_port INTEGER NOT NULL DEFAULT 0,
  in_logger INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS collaborator_interactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  query TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL DEFAULT '',
  remote_addr TEXT NOT NULL DEFAULT '',
  headers TEXT NOT NULL DEFAULT '[]',
  body_text TEXT NOT NULL DEFAULT '',
  body_base64 TEXT NOT NULL DEFAULT '',
  body_len INTEGER NOT NULL DEFAULT 0,
  protocol TEXT NOT NULL DEFAULT 'http',
  source TEXT NOT NULL DEFAULT 'local',
  raw_text TEXT NOT NULL DEFAULT '',
  received_at INTEGER NOT NULL DEFAULT 0,
  response_text TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS collab_tabs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  payloads_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL DEFAULT 0
);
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
);
CREATE TABLE IF NOT EXISTS extensions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'script',
  language TEXT NOT NULL DEFAULT 'javascript',
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS scan_rule_policy (
  check_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  threshold TEXT NOT NULL DEFAULT 'DEFAULT',
  strength TEXT NOT NULL DEFAULT 'DEFAULT',
  updated_at INTEGER NOT NULL DEFAULT 0
);
-- R78 C6: applied decodes in the Decoder tool — what was decoded, with which operation and what
-- came out. Only explicit Apply / Run / Smart decode actions are recorded (not live keystrokes).
CREATE TABLE IF NOT EXISTS decoder_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL DEFAULT '',
  input TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
-- R78 C1 (P1-15): one row per JavaScript extension check execution — what it printed, what it
-- reported and how (or whether) it failed. Backs Extensions -> Output | Errors.
CREATE TABLE IF NOT EXISTS extension_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  extension_id INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  flow_id INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 0,
  timed_out INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  output_json TEXT NOT NULL DEFAULT '[]',
  errors_json TEXT NOT NULL DEFAULT '[]',
  reports_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL DEFAULT 0
);
-- R78 B2 (P1-12): configuration library. source: builtin | user | imported. Built-in rows are
-- seeded from the bundled JSON and are read-only (the UI and the bindings refuse to edit/delete
-- them); seeding never overwrites or duplicates an existing built-in row.
CREATE TABLE IF NOT EXISTS config_library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  payload TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_config_library_name ON config_library(category, name);
	CREATE TABLE IF NOT EXISTS scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'passive',
  target TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'finished',
  issues_count INTEGER NOT NULL DEFAULT 0,
  requests_sent INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL DEFAULT 0,
	  finished_at INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS intruder_runs (
	  id INTEGER PRIMARY KEY AUTOINCREMENT,
	  attack_type TEXT NOT NULL DEFAULT '',
	  target TEXT NOT NULL DEFAULT '',
	  status TEXT NOT NULL DEFAULT 'finished',
	  total_requests INTEGER NOT NULL DEFAULT 0,
	  completed INTEGER NOT NULL DEFAULT 0,
	  stopped INTEGER NOT NULL DEFAULT 0,
	  paused INTEGER NOT NULL DEFAULT 0,
	  error TEXT NOT NULL DEFAULT '',
	  results_json TEXT NOT NULL DEFAULT '[]',
	  payloadsets_json TEXT NOT NULL DEFAULT '[]',
	  started_at INTEGER NOT NULL DEFAULT 0,
	  finished_at INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_run_id INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT NOT NULL DEFAULT '',
  check_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'info',
  confidence TEXT NOT NULL DEFAULT 'tentative',
  kind TEXT NOT NULL DEFAULT 'passive',
  family TEXT NOT NULL DEFAULT '',
  flow_id INTEGER NOT NULL DEFAULT 0,
  host TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  parameter TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  remediation TEXT NOT NULL DEFAULT '',
  references_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'New',
  created_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(fingerprint)
);
`)
	// Repeater per-tab history (R79 P5): every send keeps its request snapshot and response flow.
	// The table is created here rather than in the base schema so existing projects get it too.
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS repeater_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tab_id INTEGER NOT NULL,
  at INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  request_json TEXT NOT NULL DEFAULT '{}',
  flow_json TEXT NOT NULL DEFAULT '{}'
)`); err != nil {
		return err
	}
	if _, err := s.db.Exec(`CREATE INDEX IF NOT EXISTS repeater_history_tab_idx ON repeater_history(tab_id, id)`); err != nil {
		return err
	}
	// R79 P35 — an issue's request/response pairs (Burp's Request 1/Response 1, Request 2/Response 2
	// tabs). Created here rather than in the base schema so existing projects get it on next open.
	if _, err := s.db.Exec(issueMessagesSchema); err != nil {
		return err
	}
	// Additive migration for existing projects created before Repeater groups existed.
	// (SQLite returns an error if the column already exists; that is safe to ignore.)
	// R79 P13 — Burp's "Delay increment" on a resource pool.
	_, _ = s.db.Exec(`ALTER TABLE resource_pools ADD COLUMN delay_increment_ms INTEGER NOT NULL DEFAULT 1000`)
	// R79 P71 — the Logger's Clear log must not delete Proxy → HTTP history / WebSocket history.
	// The Logger lists rows with in_logger=1; clearing the log hides the history-owned rows
	// (in_logger=0) instead of deleting them. Existing rows default to 1 = visible in the Logger.
	_, _ = s.db.Exec(`ALTER TABLE flows ADD COLUMN in_logger INTEGER NOT NULL DEFAULT 1`)
	_, _ = s.db.Exec(`ALTER TABLE ws_messages ADD COLUMN in_logger INTEGER NOT NULL DEFAULT 1`)
	_, _ = s.db.Exec(`CREATE INDEX IF NOT EXISTS flows_logger_idx ON flows(in_logger, id)`)
	// R79 P15 — the payload sets a run used travel with the run.
	_, _ = s.db.Exec(`ALTER TABLE intruder_runs ADD COLUMN payloadsets_json TEXT NOT NULL DEFAULT '[]'`)
	_, _ = s.db.Exec(`ALTER TABLE repeater_tabs ADD COLUMN group_name TEXT NOT NULL DEFAULT ''`)
	_, _ = s.db.Exec(`ALTER TABLE repeater_tabs ADD COLUMN notes TEXT NOT NULL DEFAULT ''`)
	// R79 P7: the tab group's colour (Burp colours each group; the Edit group dialog picks it).
	_, _ = s.db.Exec(`ALTER TABLE repeater_tabs ADD COLUMN group_color TEXT NOT NULL DEFAULT ''`)
	// Additive migration for existing projects created before per-agent tool permissions existed.
	_, _ = s.db.Exec(`ALTER TABLE agents ADD COLUMN tools TEXT NOT NULL DEFAULT ''`)
	_, _ = s.db.Exec(`ALTER TABLE agents ADD COLUMN approval INTEGER NOT NULL DEFAULT 0`)
	// Additive migration for tasks: ref_id links an Intruder task to its persisted run; hidden
	// lets live tasks be deleted from the Dashboard without SyncLiveTasks recreating them.
	_, _ = s.db.Exec(`ALTER TABLE tasks ADD COLUMN ref_id INTEGER NOT NULL DEFAULT 0`)
	_, _ = s.db.Exec(`ALTER TABLE tasks ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`)
	// R79 P6: the live-task identity is its key, not its title, so renaming a live task from the
	// Dashboard (Burp's "Rename task") is not undone by the next SyncLiveTasks.
	_, _ = s.db.Exec(`ALTER TABLE tasks ADD COLUMN live_key TEXT NOT NULL DEFAULT ''`)
	// R79 P23: the live audit / live passive crawl tasks were removed from the product — drop the
	// rows older builds created so they never come back on a project opened by this build.
	_, _ = s.db.Exec(`DELETE FROM tasks WHERE kind='live'`)
	// Additive migration for Collaborator interactions coming from the Interactsh client:
	// protocol (http/https/dns/smtp/ldap/…), source (local | interactsh) and the raw detail text.
	_, _ = s.db.Exec(`ALTER TABLE collaborator_interactions ADD COLUMN protocol TEXT NOT NULL DEFAULT 'http'`)
	_, _ = s.db.Exec(`ALTER TABLE collaborator_interactions ADD COLUMN source TEXT NOT NULL DEFAULT 'local'`)
	_, _ = s.db.Exec(`ALTER TABLE collaborator_interactions ADD COLUMN raw_text TEXT NOT NULL DEFAULT ''`)
	// R79 P17 — Collaborator response text + per-row Comment, and the Collaborator client tabs
	// (each tab keeps the payloads it generated; its interactions are matched to them by token).
	_, _ = s.db.Exec(`ALTER TABLE collaborator_interactions ADD COLUMN response_text TEXT NOT NULL DEFAULT ''`)
	_, _ = s.db.Exec(`ALTER TABLE collaborator_interactions ADD COLUMN comment TEXT NOT NULL DEFAULT ''`)
	// Additive migration for Comparer source filters (R75): request | response | file | other.
	// Existing rows use '' and are classified from their legacy name prefix when read.
	_, _ = s.db.Exec(`ALTER TABLE comparer_items ADD COLUMN source TEXT NOT NULL DEFAULT ''`)
	// Additive migration for the Comparer A/B synchronised scrolling preference (R75).
	_, _ = s.db.Exec(`ALTER TABLE comparer_draft ADD COLUMN sync_scroll INTEGER NOT NULL DEFAULT 0`)
	// R78 B1: streaming (SSE) marker on flows.
	_, _ = s.db.Exec(`ALTER TABLE flows ADD COLUMN streaming INTEGER NOT NULL DEFAULT 0`)
	_, _ = s.db.Exec(`ALTER TABLE flows ADD COLUMN stream_id INTEGER NOT NULL DEFAULT 0`)
	// R78 C5: per-message notes (request / response) inside the message editor.
	_, _ = s.db.Exec(`ALTER TABLE flows ADD COLUMN request_note TEXT NOT NULL DEFAULT ''`)
	_, _ = s.db.Exec(`ALTER TABLE flows ADD COLUMN response_note TEXT NOT NULL DEFAULT ''`)
	// R79 H1b: remote IP of the upstream connection (Burp's IP column).
	_, _ = s.db.Exec(`ALTER TABLE flows ADD COLUMN ip TEXT NOT NULL DEFAULT ''`)
	return err
}

// RecomputeFlowScope rewrites the stored in_scope flag of every captured flow from the current
// scope rules (R79 P33). The flag is set once at capture time, so changing the target scope used to
// leave every existing flow with a stale value — Proxy history's "Show only in-scope items" and the
// Logger's scope filter then disagreed with the scope the user had just defined. Returns how many
// rows changed.
func (s *Store) RecomputeFlowScope(allow func(url string) bool) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id, url, in_scope FROM flows`)
	if err != nil {
		return 0, err
	}
	type change struct {
		id  int64
		now int
	}
	var changes []change
	for rows.Next() {
		var id int64
		var rawURL string
		var inScope int
		if err := rows.Scan(&id, &rawURL, &inScope); err != nil {
			rows.Close()
			return 0, err
		}
		want := 0
		if allow(rawURL) {
			want = 1
		}
		if want != inScope {
			changes = append(changes, change{id, want})
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()
	if len(changes) == 0 {
		return 0, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	stmt, err := tx.Prepare(`UPDATE flows SET in_scope = ? WHERE id = ?`)
	if err != nil {
		tx.Rollback()
		return 0, err
	}
	n := 0
	for _, c := range changes {
		if _, err := stmt.Exec(c.now, c.id); err != nil {
			stmt.Close()
			tx.Rollback()
			return 0, err
		}
		n++
	}
	stmt.Close()
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return n, nil
}

func (s *Store) InsertFlow(f *Flow) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if f.StartedAt == 0 {
		f.StartedAt = nowMs()
	}
	f.ensureURL()
	req, _ := json.Marshal(f.Request)
	resp, _ := json.Marshal(f.Response)
	res, err := s.db.Exec(`INSERT INTO flows(source,started_at,duration_ms,scheme,host,port,ip,method,path,http_version,status,mime,url,note,highlight,in_scope,edited,error,has_response,request_json,response_json,streaming,stream_id,request_note,response_note)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		f.Source, f.StartedAt, f.DurationMs, f.Scheme, f.Host, f.Port, f.IP, f.Method, f.Path, f.HTTPVersion, f.Status, f.Mime, f.URL, f.Note, f.Highlight, boolInt(f.InScope), boolInt(f.Edited), f.Error, boolInt(f.HasResponse), string(req), string(resp), boolInt(f.Streaming), f.StreamID, f.RequestNote, f.ResponseNote)
	if err != nil {
		return err
	}
	id, _ := res.LastInsertId()
	f.ID = id
	// R78 C6: cap the captured flows when a limit is configured.
	if s.flowLimit > 0 {
		s.flowInserts++
		if s.flowInserts >= 25 || s.flowInserts == 1 {
			s.flowInserts = 0
			_, _ = s.pruneFlowsLocked(s.flowLimit)
		}
	}
	return nil
}

// SetFlowLimit sets the maximum number of captured flows kept in this project (0 = unlimited).
func (s *Store) SetFlowLimit(n int) {
	if n < 0 {
		n = 0
	}
	s.mu.Lock()
	s.flowLimit = n
	s.mu.Unlock()
}

// PruneFlowsTo deletes the oldest captured flows beyond n and returns how many rows were removed.
// n <= 0 means "no limit" and deletes nothing.
func (s *Store) PruneFlowsTo(n int) (int, error) {
	if n <= 0 {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pruneFlowsLocked(n)
}

// pruneFlowsLocked keeps the newest n flows and deletes the rest. Issues keep their own rows: an
// issue already carries url/host/path, so it stays readable after its flow is pruned.
func (s *Store) pruneFlowsLocked(n int) (int, error) {
	res, err := s.db.Exec(`DELETE FROM flows WHERE id NOT IN (SELECT id FROM flows ORDER BY id DESC LIMIT ?)`, n)
	if err != nil {
		return 0, err
	}
	d, _ := res.RowsAffected()
	return int(d), nil
}

func (s *Store) UpdateFlow(f *Flow) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	f.ensureURL()
	req, _ := json.Marshal(f.Request)
	resp, _ := json.Marshal(f.Response)
	_, err := s.db.Exec(`UPDATE flows SET source=?,started_at=?,duration_ms=?,scheme=?,host=?,port=?,method=?,path=?,http_version=?,status=?,mime=?,url=?,note=?,highlight=?,in_scope=?,edited=?,error=?,has_response=?,request_json=?,response_json=?,streaming=?,stream_id=?,request_note=?,response_note=? WHERE id=?`,
		f.Source, f.StartedAt, f.DurationMs, f.Scheme, f.Host, f.Port, f.Method, f.Path, f.HTTPVersion, f.Status, f.Mime, f.URL, f.Note, f.Highlight, boolInt(f.InScope), boolInt(f.Edited), f.Error, boolInt(f.HasResponse), string(req), string(resp), boolInt(f.Streaming), f.StreamID, f.RequestNote, f.ResponseNote, f.ID)
	return err
}

const flowColumns = `id,source,started_at,duration_ms,scheme,host,port,ip,method,path,http_version,status,mime,url,note,highlight,in_scope,edited,error,has_response,request_json,response_json,streaming,stream_id,request_note,response_note`

func scanFlow(scan func(dest ...any) error) (Flow, error) {
	var f Flow
	var inScope, edited, hasResp, streaming int
	var reqJSON, respJSON string
	err := scan(&f.ID, &f.Source, &f.StartedAt, &f.DurationMs, &f.Scheme, &f.Host, &f.Port, &f.IP, &f.Method, &f.Path, &f.HTTPVersion, &f.Status, &f.Mime, &f.URL, &f.Note, &f.Highlight, &inScope, &edited, &f.Error, &hasResp, &reqJSON, &respJSON, &streaming, &f.StreamID, &f.RequestNote, &f.ResponseNote)
	if err != nil {
		return f, err
	}
	f.InScope = inScope != 0
	f.Edited = edited != 0
	f.HasResponse = hasResp != 0
	f.Streaming = streaming != 0
	_ = json.Unmarshal([]byte(reqJSON), &f.Request)
	_ = json.Unmarshal([]byte(respJSON), &f.Response)
	if f.Request.Headers == nil {
		f.Request.Headers = []Header{}
	}
	if f.Response.Headers == nil {
		f.Response.Headers = []Header{}
	}
	return f, nil
}

func (s *Store) GetFlow(id int64) (Flow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := s.db.QueryRow(`SELECT `+flowColumns+` FROM flows WHERE id=?`, id)
	f, err := scanFlow(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return f, fmt.Errorf("flow %d not found", id)
	}
	return f, err
}

func (s *Store) ListFlows(limit, offset int, query string) ([]Flow, int, error) {
	return s.listFlows("", limit, offset, query, false)
}

// ListLoggerFlows lists the rows the Logger shows: every flow with in_logger=1, i.e. every captured
// flow that has not been cleared from the Logger (R79 P71). Proxy → HTTP history reads the same
// table through ListFlowsBySource and is not affected by a Logger clear.
func (s *Store) ListLoggerFlows(limit, offset int, query string) ([]Flow, int, error) {
	return s.listFlows("", limit, offset, query, true)
}

// ListFlowsBySource lists flows captured by one tool/source ("proxy", "repeater", "intruder").
// HTTP history uses "proxy"; Logger uses all flows.
func (s *Store) ListFlowsBySource(source string, limit, offset int, query string) ([]Flow, int, error) {
	return s.listFlows(source, limit, offset, query, false)
}

func (s *Store) listFlows(source string, limit, offset int, query string, loggerOnly bool) ([]Flow, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 {
		limit = 200
	}
	if limit > 2000 {
		limit = 2000
	}
	if offset < 0 {
		offset = 0
	}
	conds := []string{}
	args := []any{}
	if loggerOnly {
		conds = append(conds, "in_logger = 1")
	}
	if strings.TrimSpace(source) != "" {
		conds = append(conds, "source = ?")
		args = append(args, strings.TrimSpace(source))
	}
	q := strings.TrimSpace(query)
	if q != "" {
		like := "%" + strings.ToLower(q) + "%"
		conds = append(conds, `(LOWER(url) LIKE ? OR LOWER(host) LIKE ? OR LOWER(method) LIKE ? OR LOWER(path) LIKE ? OR LOWER(note) LIKE ? OR LOWER(request_json) LIKE ? OR LOWER(response_json) LIKE ?)`)
		args = append(args, like, like, like, like, like, like, like)
	}
	where := ""
	if len(conds) > 0 {
		where = " WHERE " + strings.Join(conds, " AND ")
	}
	var total int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM flows`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	args = append(args, limit, offset)
	rows, err := s.db.Query(`SELECT `+flowColumns+` FROM flows`+where+` ORDER BY id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []Flow{}
	for rows.Next() {
		f, err := scanFlow(rows.Scan)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, f)
	}
	return out, total, rows.Err()
}

func (s *Store) DeleteFlow(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.Exec(`DELETE FROM flows WHERE id=?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("flow %d not found", id)
	}
	return nil
}

func (s *Store) ClearFlows() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM flows`)
	return err
}

// PruneFlows deletes all but the newest keep captured flows (keep <= 0 clears the table) and
// returns how many rows were removed. R79 P20 — backs the Logger's "Clear log" button so a large
// project can drop its older capture and reclaim the database space without losing the newest rows.
func (s *Store) PruneFlows(keep int) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var (
		res sql.Result
		err error
	)
	if keep <= 0 {
		res, err = s.db.Exec(`DELETE FROM flows`)
	} else {
		res, err = s.db.Exec(`DELETE FROM flows WHERE id NOT IN (SELECT id FROM flows ORDER BY id DESC LIMIT ?)`, keep)
	}
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// PruneWSMessages is PruneFlows for the Logger's WebSocket table.
func (s *Store) PruneWSMessages(keep int) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var (
		res sql.Result
		err error
	)
	if keep <= 0 {
		res, err = s.db.Exec(`DELETE FROM ws_messages`)
	} else {
		res, err = s.db.Exec(`DELETE FROM ws_messages WHERE id NOT IN (SELECT id FROM ws_messages ORDER BY id DESC LIMIT ?)`, keep)
	}
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// CountLoggerRows returns how many rows the Logger's HTTP flows and WebSocket message tables hold
// (R79 P71: only the rows the Logger still shows, in_logger=1).
func (s *Store) CountLoggerRows() (int64, int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var flows, ws int64
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM flows WHERE in_logger=1`).Scan(&flows)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM ws_messages WHERE in_logger=1`).Scan(&ws)
	return flows, ws
}

// ClearLoggerFlows clears the Logger's HTTP entries WITHOUT deleting Proxy → HTTP history (R79 P71).
// Keep > 0 keeps the newest `keep` Logger entries and clears the rest; keep <= 0 clears them all.
// A row the HTTP history owns (source='proxy') is only hidden from the Logger (in_logger=0); any
// other row (repeater, intruder, interactsh, …) only the Logger showed, so it is deleted outright.
// Returns (entries cleared from the Logger, flow rows physically deleted, error).
func (s *Store) ClearLoggerFlows(keep int) (int64, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return 0, 0, err
	}
	keepCond := ""
	args := []any{}
	if keep > 0 {
		keepCond = ` AND id NOT IN (SELECT id FROM flows WHERE in_logger=1 ORDER BY id DESC LIMIT ?)`
		args = append(args, keep)
	}
	hid, err := tx.Exec(`UPDATE flows SET in_logger=0 WHERE in_logger=1 AND source='proxy'`+keepCond, args...)
	if err != nil {
		_ = tx.Rollback()
		return 0, 0, err
	}
	hidden, _ := hid.RowsAffected()
	del, err := tx.Exec(`DELETE FROM flows WHERE in_logger=1 AND source<>'proxy'`+keepCond, args...)
	if err != nil {
		_ = tx.Rollback()
		return 0, 0, err
	}
	deleted, _ := del.RowsAffected()
	if err := tx.Commit(); err != nil {
		return 0, 0, err
	}
	return hidden + deleted, deleted, nil
}

// ClearLoggerWSMessages clears the Logger's WebSocket entries without deleting Proxy → WebSocket
// history: the ws_messages rows stay for the history view and are only hidden from the Logger
// (in_logger=0). Keep > 0 keeps the newest `keep` Logger entries. Returns the entries cleared.
func (s *Store) ClearLoggerWSMessages(keep int) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	q := `UPDATE ws_messages SET in_logger=0 WHERE in_logger=1`
	args := []any{}
	if keep > 0 {
		q += ` AND id NOT IN (SELECT id FROM ws_messages WHERE in_logger=1 ORDER BY id DESC LIMIT ?)`
		args = append(args, keep)
	}
	res, err := s.db.Exec(q, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// Compact rewrites the database file after a large delete so the space actually goes back to the
// disk (SQLite keeps deleted pages otherwise) and reports the file size before and after.
func (s *Store) Compact() (before int64, after int64, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	dbPath := filepath.Join(s.dir, "dkproxy.db")
	// Fold the WAL into the main file first so the sizes are comparable, then VACUUM, then fold
	// again: the -wal file is where a fresh write session actually keeps the bytes.
	_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	before = dbFootprint(dbPath)
	if _, err = s.db.Exec(`VACUUM`); err != nil {
		return before, before, err
	}
	_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	after = dbFootprint(dbPath)
	return before, after, nil
}

// dbFootprint is the disk space a project database holds: the main file plus its WAL.
func dbFootprint(dbPath string) int64 {
	total := int64(0)
	for _, p := range []string{dbPath, dbPath + "-wal"} {
		if fi, serr := os.Stat(p); serr == nil {
			total += fi.Size()
		}
	}
	return total
}

func (s *Store) UpdateFlowMeta(id int64, note, highlight string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE flows SET note=?, highlight=? WHERE id=?`, note, highlight, id)
	return err
}

// UpdateFlowMessageNote saves the per-message (request or response) note on a flow. kind is
// "request" or "response"; anything else is an error, so a typo cannot silently write nothing.
func (s *Store) UpdateFlowMessageNote(id int64, kind, note string) error {
	col := ""
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "request":
		col = "request_note"
	case "response":
		col = "response_note"
	default:
		return fmt.Errorf("unknown message kind %q (use request or response)", kind)
	}
	if len(note) > 64*1024 {
		note = note[:64*1024]
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE flows SET `+col+`=? WHERE id=?`, note, id)
	return err
}

func (s *Store) GetSetting(key string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var v string
	err := s.db.QueryRow(`SELECT value FROM settings WHERE key=?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return v, err == nil, err
}

func (s *Store) SetSetting(key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

func (s *Store) ListRepeaterTabs() ([]RepeaterTab, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,title,request_json,updated_at,group_name,group_color,notes FROM repeater_tabs ORDER BY updated_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RepeaterTab{}
	for rows.Next() {
		var t RepeaterTab
		var js string
		if err := rows.Scan(&t.ID, &t.Title, &js, &t.UpdatedAt, &t.Group, &t.GroupColor, &t.Notes); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(js), &t.Request)
		if t.Request.Headers == nil {
			t.Request.Headers = []Header{}
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) SaveRepeaterTab(t *RepeaterTab) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(t.Title) == "" {
		t.Title = "New tab"
	}
	js, _ := json.Marshal(t.Request)
	if t.UpdatedAt == 0 {
		t.UpdatedAt = nowMs()
	}
	if t.ID > 0 {
		_, err := s.db.Exec(`UPDATE repeater_tabs SET title=?,request_json=?,updated_at=?,group_name=?,group_color=?,notes=? WHERE id=?`, t.Title, string(js), t.UpdatedAt, t.Group, t.GroupColor, t.Notes, t.ID)
		return err
	}
	res, err := s.db.Exec(`INSERT INTO repeater_tabs(title,request_json,updated_at,group_name,group_color,notes) VALUES(?,?,?,?,?,?)`, t.Title, string(js), t.UpdatedAt, t.Group, t.GroupColor, t.Notes)
	if err != nil {
		return err
	}
	t.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) DeleteRepeaterTab(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = s.db.Exec(`DELETE FROM repeater_history WHERE tab_id=?`, id)
	_, err := s.db.Exec(`DELETE FROM repeater_tabs WHERE id=?`, id)
	return err
}

// ---- Repeater history ----

// repeaterHistoryCap bounds one tab's stored history so a long session cannot grow the project DB
// without limit; the oldest entries are dropped first.
const repeaterHistoryCap = 50

// ListRepeaterHistory returns one tab's history oldest-first (id ascending).
func (s *Store) ListRepeaterHistory(tabID int64) ([]RepeaterHistoryEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,tab_id,at,url,request_json,flow_json FROM repeater_history WHERE tab_id=? ORDER BY id ASC`, tabID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RepeaterHistoryEntry{}
	for rows.Next() {
		var e RepeaterHistoryEntry
		var reqJS, flowJS string
		if err := rows.Scan(&e.ID, &e.TabID, &e.At, &e.URL, &reqJS, &flowJS); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(reqJS), &e.Request)
		if e.Request.Headers == nil {
			e.Request.Headers = []Header{}
		}
		_ = json.Unmarshal([]byte(flowJS), &e.Flow)
		out = append(out, e)
	}
	return out, rows.Err()
}

// SearchRepeaterHistory lists Repeater sends newest-first across every tab (tabID <= 0) or for one
// tab (tabID > 0). query is a case-insensitive substring match over the entry URL and the stored
// request (host, path, headers, body), so an agent can find "that request I sent in Repeater last
// week" without walking every tab. limit caps the rows returned (1-200).
func (s *Store) SearchRepeaterHistory(tabID int64, query string, limit int) ([]RepeaterHistoryEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 {
		limit = 20
	}
	if limit > 200 {
		limit = 200
	}
	where := ""
	args := []any{}
	if tabID > 0 {
		where = " WHERE tab_id=?"
		args = append(args, tabID)
	}
	if q := strings.ToLower(strings.TrimSpace(query)); q != "" {
		like := "%" + q + "%"
		if where == "" {
			where = " WHERE "
		} else {
			where += " AND "
		}
		where += "(LOWER(url) LIKE ? OR LOWER(request_json) LIKE ?)"
		args = append(args, like, like)
	}
	args = append(args, limit)
	rows, err := s.db.Query(`SELECT id,tab_id,at,url,request_json,flow_json FROM repeater_history`+where+` ORDER BY id DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RepeaterHistoryEntry{}
	for rows.Next() {
		var e RepeaterHistoryEntry
		var reqJS, flowJS string
		if err := rows.Scan(&e.ID, &e.TabID, &e.At, &e.URL, &reqJS, &flowJS); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(reqJS), &e.Request)
		if e.Request.Headers == nil {
			e.Request.Headers = []Header{}
		}
		_ = json.Unmarshal([]byte(flowJS), &e.Flow)
		out = append(out, e)
	}
	return out, rows.Err()
}

// AddRepeaterHistory stores one send for a tab and returns the entry with its assigned id.
func (s *Store) AddRepeaterHistory(e *RepeaterHistoryEntry) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e.At == 0 {
		e.At = nowMs()
	}
	reqJS, _ := json.Marshal(e.Request)
	flowJS, _ := json.Marshal(e.Flow)
	res, err := s.db.Exec(`INSERT INTO repeater_history(tab_id,at,url,request_json,flow_json) VALUES(?,?,?,?,?)`, e.TabID, e.At, e.URL, string(reqJS), string(flowJS))
	if err != nil {
		return err
	}
	e.ID, _ = res.LastInsertId()
	// Prune the oldest entries beyond the cap.
	_, _ = s.db.Exec(`DELETE FROM repeater_history WHERE tab_id=? AND id NOT IN (SELECT id FROM repeater_history WHERE tab_id=? ORDER BY id DESC LIMIT ?)`, e.TabID, e.TabID, repeaterHistoryCap)
	return nil
}

// ClearRepeaterHistory drops one tab's history (tabID > 0) or every tab's (tabID == 0).
func (s *Store) ClearRepeaterHistory(tabID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if tabID > 0 {
		_, err := s.db.Exec(`DELETE FROM repeater_history WHERE tab_id=?`, tabID)
		return err
	}
	_, err := s.db.Exec(`DELETE FROM repeater_history`)
	return err
}

// ---- Organizer ----

func (s *Store) SaveOrganizerItem(item *OrganizerItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(item.Collection) == "" {
		item.Collection = "Inbox"
	}
	if strings.TrimSpace(item.Status) == "" {
		item.Status = "New"
	}
	now := nowMs()
	if item.CreatedAt == 0 {
		item.CreatedAt = now
	}
	item.UpdatedAt = now
	flowJSON, _ := json.Marshal(item.Flow)
	if item.ID > 0 {
		_, err := s.db.Exec(`UPDATE organizer_items SET flow_id=?,collection=?,status=?,note=?,highlight=?,updated_at=?,flow_json=? WHERE id=?`,
			item.FlowID, item.Collection, item.Status, item.Note, item.Highlight, item.UpdatedAt, string(flowJSON), item.ID)
		return err
	}
	res, err := s.db.Exec(`INSERT INTO organizer_items(flow_id,collection,status,note,highlight,created_at,updated_at,flow_json) VALUES(?,?,?,?,?,?,?,?)`,
		item.FlowID, item.Collection, item.Status, item.Note, item.Highlight, item.CreatedAt, item.UpdatedAt, string(flowJSON))
	if err != nil {
		return err
	}
	item.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) ListOrganizerItems(collection, status, query string) ([]OrganizerItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conds := []string{}
	args := []any{}
	if strings.TrimSpace(collection) != "" && !strings.EqualFold(strings.TrimSpace(collection), "all") {
		conds = append(conds, "collection = ?")
		args = append(args, strings.TrimSpace(collection))
	}
	if strings.TrimSpace(status) != "" && !strings.EqualFold(strings.TrimSpace(status), "all") {
		conds = append(conds, "status = ?")
		args = append(args, strings.TrimSpace(status))
	}
	if q := strings.TrimSpace(query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		conds = append(conds, "(LOWER(collection) LIKE ? OR LOWER(status) LIKE ? OR LOWER(note) LIKE ? OR LOWER(flow_json) LIKE ?)")
		args = append(args, like, like, like, like)
	}
	where := ""
	if len(conds) > 0 {
		where = " WHERE " + strings.Join(conds, " AND ")
	}
	rows, err := s.db.Query(`SELECT id,flow_id,collection,status,note,highlight,created_at,updated_at,flow_json FROM organizer_items`+where+` ORDER BY updated_at DESC, id DESC LIMIT 1000`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OrganizerItem{}
	for rows.Next() {
		var it OrganizerItem
		var fjs string
		if err := rows.Scan(&it.ID, &it.FlowID, &it.Collection, &it.Status, &it.Note, &it.Highlight, &it.CreatedAt, &it.UpdatedAt, &fjs); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(fjs), &it.Flow)
		if it.Flow.Request.Headers == nil {
			it.Flow.Request.Headers = []Header{}
		}
		if it.Flow.Response.Headers == nil {
			it.Flow.Response.Headers = []Header{}
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// MoveOrganizerItems moves several items into one collection in a single transaction and returns
// how many rows changed. A blank collection means "Inbox" (same default as saving a new item).
// R78 C6: Organizer bulk move.
func (s *Store) MoveOrganizerItems(ids []int64, collection string) (int, error) {
	collection = strings.TrimSpace(collection)
	if collection == "" {
		collection = "Inbox"
	}
	if len(ids) == 0 {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	now := nowMs()
	moved := 0
	for _, id := range ids {
		res, uerr := tx.Exec(`UPDATE organizer_items SET collection=?, updated_at=? WHERE id=?`, collection, now, id)
		if uerr != nil {
			return 0, uerr
		}
		if n, _ := res.RowsAffected(); n > 0 {
			moved += int(n)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return moved, nil
}

func (s *Store) DeleteOrganizerItem(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM organizer_items WHERE id=?`, id)
	return err
}

func (s *Store) OrganizerCollections() ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT DISTINCT collection FROM organizer_items ORDER BY LOWER(collection)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{"Inbox"}
	seen := map[string]bool{"Inbox": true}
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			return nil, err
		}
		if !seen[c] {
			seen[c] = true
			out = append(out, c)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Empty collections the user created are kept too, so they survive a reload.
	crows, cerr := s.db.Query(`SELECT name FROM organizer_collections ORDER BY LOWER(name)`)
	if cerr != nil {
		return out, nil
	}
	defer crows.Close()
	for crows.Next() {
		var c string
		if err := crows.Scan(&c); err != nil {
			continue
		}
		if c != "" && !seen[c] {
			seen[c] = true
			out = append(out, c)
		}
	}
	return out, nil
}

// AddOrganizerCollection stores a (possibly empty) collection by name. Duplicates are ignored.
func (s *Store) AddOrganizerCollection(name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`INSERT OR IGNORE INTO organizer_collections(name, created_at) VALUES(?,?)`, name, nowMs())
	return err
}

// RenameOrganizerCollection renames a collection and moves its items to the new name.
func (s *Store) RenameOrganizerCollection(oldName, newName string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var items, rows int
	_ = tx.QueryRow(`SELECT COUNT(*) FROM organizer_items WHERE collection=?`, oldName).Scan(&items)
	_ = tx.QueryRow(`SELECT COUNT(*) FROM organizer_collections WHERE name=?`, oldName).Scan(&rows)
	if items == 0 && rows == 0 {
		return errors.New("collection not found")
	}
	if _, err := tx.Exec(`UPDATE organizer_items SET collection=? WHERE collection=?`, newName, oldName); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM organizer_collections WHERE name=?`, oldName); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO organizer_collections(name, created_at) VALUES(?,?)`, newName, nowMs()); err != nil {
		return err
	}
	return tx.Commit()
}

// DeleteOrganizerCollection removes a collection and moves its items to Inbox.
func (s *Store) DeleteOrganizerCollection(name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var items, rows int
	_ = tx.QueryRow(`SELECT COUNT(*) FROM organizer_items WHERE collection=?`, name).Scan(&items)
	_ = tx.QueryRow(`SELECT COUNT(*) FROM organizer_collections WHERE name=?`, name).Scan(&rows)
	if items == 0 && rows == 0 {
		return errors.New("collection not found")
	}
	if _, err := tx.Exec(`UPDATE organizer_items SET collection='Inbox' WHERE collection=?`, name); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM organizer_collections WHERE name=?`, name); err != nil {
		return err
	}
	return tx.Commit()
}

// ---- Dashboard tasks ----

func (s *Store) SaveTask(t *Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := nowMs()
	if t.CreatedAt == 0 {
		t.CreatedAt = now
	}
	t.UpdatedAt = now
	if t.ID > 0 {
		_, err := s.db.Exec(`UPDATE tasks SET kind=?,title=?,status=?,detail=?,ref_id=?,updated_at=? WHERE id=?`, t.Kind, t.Title, t.Status, t.Detail, t.RefID, t.UpdatedAt, t.ID)
		return err
	}
	res, err := s.db.Exec(`INSERT INTO tasks(kind,title,status,detail,ref_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`, t.Kind, t.Title, t.Status, t.Detail, t.RefID, t.CreatedAt, t.UpdatedAt)
	if err != nil {
		return err
	}
	t.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) ListTasks(limit int) ([]Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := s.db.Query(`SELECT id,kind,title,status,detail,ref_id,created_at,updated_at FROM tasks WHERE hidden = 0 ORDER BY updated_at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Task{}
	for rows.Next() {
		var t Task
		if err := rows.Scan(&t.ID, &t.Kind, &t.Title, &t.Status, &t.Detail, &t.RefID, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) RenameTask(id int64, title string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.Exec(`UPDATE tasks SET title=?, updated_at=? WHERE id=?`, title, nowMs(), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("task %d not found", id)
	}
	return nil
}

// DeleteTask removes one Dashboard task.
func (s *Store) DeleteTask(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM tasks WHERE id=?`, id)
	return err
}

// DeleteTasks removes several Dashboard tasks in one transaction (R79 P69 — Dashboard multi-select).
// It reports how many rows actually went away; ids that no longer exist are ignored, so a stale
// selection never fails the whole delete.
func (s *Store) DeleteTasks(ids []int64) (int, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	deleted := 0
	for _, id := range ids {
		res, derr := tx.Exec(`DELETE FROM tasks WHERE id=?`, id)
		if derr != nil {
			_ = tx.Rollback()
			return 0, derr
		}
		if n, _ := res.RowsAffected(); n > 0 {
			deleted += int(n)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return deleted, nil
}

// ClearTasks deletes every Dashboard task.
func (s *Store) ClearTasks() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM tasks`)
	return err
}

// ---- Intruder attack configs ----

func (s *Store) ListIntruderAttacks() ([]IntruderAttackConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,name,request_json,options_json,updated_at FROM intruder_attacks ORDER BY updated_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []IntruderAttackConfig{}
	for rows.Next() {
		var c IntruderAttackConfig
		var reqJS, optJS string
		if err := rows.Scan(&c.ID, &c.Name, &reqJS, &optJS, &c.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(reqJS), &c.Request)
		_ = json.Unmarshal([]byte(optJS), &c.Options)
		if c.Request.Headers == nil {
			c.Request.Headers = []Header{}
		}
		if c.Options.PayloadSets == nil {
			c.Options.PayloadSets = []PayloadSet{}
		}
		if c.Options.Processing == nil {
			c.Options.Processing = []ProcessingRule{}
		}
		if c.Options.GrepMatch == nil {
			c.Options.GrepMatch = []string{}
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) SaveIntruderAttack(c *IntruderAttackConfig) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(c.Name) == "" {
		c.Name = "Untitled attack"
	}
	c.Name = strings.TrimSpace(c.Name)
	reqJS, _ := json.Marshal(c.Request)
	optJS, _ := json.Marshal(c.Options)
	c.UpdatedAt = nowMs()
	if c.ID > 0 {
		_, err := s.db.Exec(`UPDATE intruder_attacks SET name=?,request_json=?,options_json=?,updated_at=? WHERE id=?`, c.Name, string(reqJS), string(optJS), c.UpdatedAt, c.ID)
		return err
	}
	res, err := s.db.Exec(`INSERT INTO intruder_attacks(name,request_json,options_json,updated_at) VALUES(?,?,?,?)`, c.Name, string(reqJS), string(optJS), c.UpdatedAt)
	if err != nil {
		return err
	}
	c.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) DeleteIntruderAttack(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM intruder_attacks WHERE id=?`, id)
	return err
}

// ---- Resource pools ----

func (s *Store) ListResourcePools() ([]ResourcePool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,name,max_concurrent,delay_ms,random_delay_ms,delay_increment_ms,throttle_codes,updated_at FROM resource_pools ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ResourcePool{}
	for rows.Next() {
		var p ResourcePool
		if err := rows.Scan(&p.ID, &p.Name, &p.MaxConcurrent, &p.DelayMs, &p.RandomDelayMs, &p.DelayIncrementMs, &p.ThrottleCodes, &p.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) GetResourcePool(id int64) (*ResourcePool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var p ResourcePool
	err := s.db.QueryRow(`SELECT id,name,max_concurrent,delay_ms,random_delay_ms,delay_increment_ms,throttle_codes,updated_at FROM resource_pools WHERE id=?`, id).Scan(&p.ID, &p.Name, &p.MaxConcurrent, &p.DelayMs, &p.RandomDelayMs, &p.DelayIncrementMs, &p.ThrottleCodes, &p.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *Store) SaveResourcePool(p *ResourcePool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(p.Name) == "" {
		p.Name = "Resource pool"
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.MaxConcurrent <= 0 {
		p.MaxConcurrent = 8
	}
	if p.MaxConcurrent > 64 {
		p.MaxConcurrent = 64
	}
	if p.DelayMs < 0 {
		p.DelayMs = 0
	}
	if p.RandomDelayMs < 0 {
		p.RandomDelayMs = 0
	}
	if p.DelayIncrementMs <= 0 {
		p.DelayIncrementMs = 1000
	}
	p.UpdatedAt = nowMs()
	if p.ID > 0 {
		_, err := s.db.Exec(`UPDATE resource_pools SET name=?,max_concurrent=?,delay_ms=?,random_delay_ms=?,delay_increment_ms=?,throttle_codes=?,updated_at=? WHERE id=?`, p.Name, p.MaxConcurrent, p.DelayMs, p.RandomDelayMs, p.DelayIncrementMs, p.ThrottleCodes, p.UpdatedAt, p.ID)
		return err
	}
	res, err := s.db.Exec(`INSERT INTO resource_pools(name,max_concurrent,delay_ms,random_delay_ms,delay_increment_ms,throttle_codes,updated_at) VALUES(?,?,?,?,?,?,?)`, p.Name, p.MaxConcurrent, p.DelayMs, p.RandomDelayMs, p.DelayIncrementMs, p.ThrottleCodes, p.UpdatedAt)
	if err != nil {
		return err
	}
	p.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) DeleteResourcePool(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM resource_pools WHERE id=?`, id)
	return err
}

// ---- WebSocket messages ----

func (s *Store) InsertWSMessage(w *WSMessage) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if w.StartedAt == 0 {
		w.StartedAt = nowMs()
	}
	res, err := s.db.Exec(`INSERT INTO ws_messages(url,host,port,direction,opcode,payload_text,payload_base64,length,edited,notes,started_at,listener_port) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
		w.URL, w.Host, w.Port, w.Direction, w.Opcode, w.PayloadText, w.PayloadBase64, w.Length, boolInt(w.Edited), w.Notes, w.StartedAt, w.ListenerPort)
	if err != nil {
		return err
	}
	w.ID, _ = res.LastInsertId()
	return nil
}

// WSMessageFilter narrows a WebSocket message listing: a free-text query plus exact direction
// (to_server | to_client) and opcode (text | binary) filters (R79 P41, used by the MCP server).
type WSMessageFilter struct {
	Query     string
	Direction string
	Opcode    string
	// InLogger restricts the listing to the rows the Logger still shows (R79 P71).
	InLogger bool
}

func (s *Store) ListWSMessages(limit, offset int, query string) ([]WSMessage, int, error) {
	return s.SearchWSMessages(limit, offset, WSMessageFilter{Query: query})
}

// ListLoggerWSMessages lists the WebSocket messages the Logger shows (in_logger=1) — R79 P71.
func (s *Store) ListLoggerWSMessages(limit, offset int, query string) ([]WSMessage, int, error) {
	return s.SearchWSMessages(limit, offset, WSMessageFilter{Query: query, InLogger: true})
}

// SearchWSMessages lists stored WebSocket messages newest-first with the filter applied. The total
// is the count of rows matching the filter, so paging with direction/opcode stays consistent.
func (s *Store) SearchWSMessages(limit, offset int, f WSMessageFilter) ([]WSMessage, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 {
		limit = 200
	}
	if limit > 2000 {
		limit = 2000
	}
	if offset < 0 {
		offset = 0
	}
	where := ""
	args := []any{}
	if f.InLogger {
		where = " WHERE in_logger=1"
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		if where == "" {
			where = " WHERE "
		} else {
			where += " AND "
		}
		where += `(LOWER(url) LIKE ? OR LOWER(host) LIKE ? OR LOWER(direction) LIKE ? OR LOWER(opcode) LIKE ? OR LOWER(payload_text) LIKE ? OR LOWER(notes) LIKE ?)`
		args = append(args, like, like, like, like, like, like)
	}
	if d := strings.ToLower(strings.TrimSpace(f.Direction)); d != "" {
		if where == "" {
			where = " WHERE "
		} else {
			where += " AND "
		}
		where += "LOWER(direction)=?"
		args = append(args, d)
	}
	if o := strings.ToLower(strings.TrimSpace(f.Opcode)); o != "" {
		if where == "" {
			where = " WHERE "
		} else {
			where += " AND "
		}
		where += "LOWER(opcode)=?"
		args = append(args, o)
	}
	var total int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM ws_messages`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	args = append(args, limit, offset)
	rows, err := s.db.Query(`SELECT id,url,host,port,direction,opcode,payload_text,payload_base64,length,edited,notes,started_at,listener_port FROM ws_messages`+where+` ORDER BY id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []WSMessage{}
	for rows.Next() {
		var m WSMessage
		var edited int
		if err := rows.Scan(&m.ID, &m.URL, &m.Host, &m.Port, &m.Direction, &m.Opcode, &m.PayloadText, &m.PayloadBase64, &m.Length, &edited, &m.Notes, &m.StartedAt, &m.ListenerPort); err != nil {
			return nil, 0, err
		}
		m.Edited = edited != 0
		out = append(out, m)
	}
	return out, total, rows.Err()
}

// GetWSMessage returns one stored WebSocket message by id (ok=false when it does not exist).
func (s *Store) GetWSMessage(id int64) (WSMessage, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var m WSMessage
	var edited int
	err := s.db.QueryRow(`SELECT id,url,host,port,direction,opcode,payload_text,payload_base64,length,edited,notes,started_at,listener_port FROM ws_messages WHERE id=?`, id).
		Scan(&m.ID, &m.URL, &m.Host, &m.Port, &m.Direction, &m.Opcode, &m.PayloadText, &m.PayloadBase64, &m.Length, &edited, &m.Notes, &m.StartedAt, &m.ListenerPort)
	if errors.Is(err, sql.ErrNoRows) {
		return WSMessage{}, false, nil
	}
	if err != nil {
		return WSMessage{}, false, err
	}
	m.Edited = edited != 0
	return m, true, nil
}

func (s *Store) ClearWSMessages() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM ws_messages`)
	return err
}

func (s *Store) DeleteWSMessage(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM ws_messages WHERE id=?`, id)
	return err
}

func (s *Store) UpdateWSMessageNote(id int64, notes string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE ws_messages SET notes=? WHERE id=?`, notes, id)
	return err
}

// ---- Scanner: issues + scan runs ----

func (s *Store) AllFlows() ([]Flow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT ` + flowColumns + ` FROM flows ORDER BY id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Flow{}
	for rows.Next() {
		f, err := scanFlow(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func (s *Store) InsertIssue(i *Issue) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if i.CreatedAt == 0 {
		i.CreatedAt = nowMs()
	}
	if i.Status == "" {
		i.Status = "New"
	}
	refs, _ := json.Marshal(i.References)
	res, err := s.db.Exec(`INSERT OR IGNORE INTO issues(scan_run_id,fingerprint,check_id,title,severity,confidence,kind,family,flow_id,host,url,method,path,parameter,evidence,description,remediation,references_json,status,created_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		i.ScanRunID, i.Fingerprint, i.CheckID, i.Title, i.Severity, i.Confidence, i.Kind, i.Family, i.FlowID, i.Host, i.URL, i.Method, i.Path, i.Parameter, i.Evidence, i.Description, i.Remediation, string(refs), i.Status, i.CreatedAt)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		i.ID, _ = res.LastInsertId()
		return true, nil
	}
	return false, nil
}

func scanIssue(rows interface{ Scan(dest ...any) error }) (Issue, error) {
	var i Issue
	var refs string
	err := rows.Scan(&i.ID, &i.ScanRunID, &i.CheckID, &i.Title, &i.Severity, &i.Confidence, &i.Kind, &i.Family, &i.FlowID, &i.Host, &i.URL, &i.Method, &i.Path, &i.Parameter, &i.Evidence, &i.Description, &i.Remediation, &refs, &i.Status, &i.CreatedAt)
	if err != nil {
		return i, err
	}
	_ = json.Unmarshal([]byte(refs), &i.References)
	if i.References == nil {
		i.References = []string{}
	}
	return i, nil
}

const issueColumns = `id,scan_run_id,check_id,title,severity,confidence,kind,family,flow_id,host,url,method,path,parameter,evidence,description,remediation,references_json,status,created_at`

func (s *Store) ListIssues(f IssueFilter) ([]Issue, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conds := []string{}
	args := []any{}
	if strings.TrimSpace(f.Severity) != "" {
		conds = append(conds, "severity = ?")
		args = append(args, strings.TrimSpace(f.Severity))
	}
	if strings.TrimSpace(f.CheckID) != "" {
		conds = append(conds, "check_id = ?")
		args = append(args, strings.TrimSpace(f.CheckID))
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		conds = append(conds, "(LOWER(title) LIKE ? OR LOWER(url) LIKE ? OR LOWER(evidence) LIKE ? OR LOWER(check_id) LIKE ? OR LOWER(parameter) LIKE ?)")
		args = append(args, like, like, like, like, like)
	}
	where := ""
	if len(conds) > 0 {
		where = " WHERE " + strings.Join(conds, " AND ")
	}
	var total int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM issues`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.Query(`SELECT `+issueColumns+` FROM issues`+where+` ORDER BY CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END, id DESC LIMIT 2000`, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []Issue{}
	for rows.Next() {
		i, err := scanIssue(rows)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, i)
	}
	return out, total, rows.Err()
}

// GetIssue returns one issue by id, or (nil, nil) when it does not exist.
func (s *Store) GetIssue(id int64) (*Issue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	i, err := scanIssue(s.db.QueryRow(`SELECT `+issueColumns+` FROM issues WHERE id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &i, nil
}

func (s *Store) DeleteIssue(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// R79 P35: an issue's request/response pairs go with it.
	_, _ = s.db.Exec(`DELETE FROM issue_messages WHERE issue_id=?`, id)
	_, err := s.db.Exec(`DELETE FROM issues WHERE id=?`, id)
	return err
}

func (s *Store) ClearIssues() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = s.db.Exec(`DELETE FROM issue_messages`)
	_, err := s.db.Exec(`DELETE FROM issues`)
	return err
}

// R79 P35 — issue_messages: the request/response pairs behind an issue (Burp's Request 1 /
// Response 1, Request 2 / Response 2 tabs in the issue detail). Param Miner stores the baseline
// pair and the probe pair; anything else that has raw traffic to show can use the same table.

// InsertIssueMessage stores one pair. ordinal orders the pairs (0 = Request 1 / Response 1).
func (s *Store) InsertIssueMessage(m *IssueMessage) (int64, error) {
	if m == nil || m.IssueID <= 0 {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.Exec(`INSERT INTO issue_messages(issue_id,label,caption,request,response,ordinal) VALUES(?,?,?,?,?,?)`,
		m.IssueID, m.Label, m.Caption, m.Request, m.Response, m.Ordinal)
	if err != nil {
		return 0, err
	}
	id, _ := res.LastInsertId()
	m.ID = id
	return id, nil
}

// ListIssueMessages returns an issue's request/response pairs in ordinal order.
func (s *Store) ListIssueMessages(issueID int64) ([]IssueMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,issue_id,label,caption,request,response,ordinal FROM issue_messages WHERE issue_id=? ORDER BY ordinal, id`, issueID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []IssueMessage{}
	for rows.Next() {
		var m IssueMessage
		if err := rows.Scan(&m.ID, &m.IssueID, &m.Label, &m.Caption, &m.Request, &m.Response, &m.Ordinal); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) UpdateIssueStatus(id int64, status string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE issues SET status=? WHERE id=?`, status, id)
	return err
}

func (s *Store) CountIssues() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM issues`).Scan(&n)
	return n, err
}

func (s *Store) InsertScanRun(r *ScanRun) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r.StartedAt == 0 {
		r.StartedAt = nowMs()
	}
	if r.FinishedAt == 0 {
		r.FinishedAt = nowMs()
	}
	if r.Status == "" {
		r.Status = "finished"
	}
	res, err := s.db.Exec(`INSERT INTO scan_runs(kind,target,status,issues_count,requests_sent,started_at,finished_at) VALUES(?,?,?,?,?,?,?)`, r.Kind, r.Target, r.Status, r.IssuesCount, r.RequestsSent, r.StartedAt, r.FinishedAt)
	if err != nil {
		return err
	}
	r.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) ListScanRuns(limit int) ([]ScanRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := s.db.Query(`SELECT id,kind,target,status,issues_count,requests_sent,started_at,finished_at FROM scan_runs ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ScanRun{}
	for rows.Next() {
		var r ScanRun
		if err := rows.Scan(&r.ID, &r.Kind, &r.Target, &r.Status, &r.IssuesCount, &r.RequestsSent, &r.StartedAt, &r.FinishedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) UpdateScanRun(r *ScanRun) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r.FinishedAt == 0 {
		r.FinishedAt = nowMs()
	}
	_, err := s.db.Exec(`UPDATE scan_runs SET status=?,issues_count=?,requests_sent=?,finished_at=? WHERE id=?`, r.Status, r.IssuesCount, r.RequestsSent, r.FinishedAt, r.ID)
	return err
}

// DeleteScanRun removes one scan-run history row (issues it found are kept).
func (s *Store) DeleteScanRun(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM scan_runs WHERE id=?`, id)
	return err
}

// SaveIntruderRun inserts a completed Intruder run (results JSON) and trims history to the
// newest 50 runs. Sets run.ID.
func (s *Store) SaveIntruderRun(run *IntruderRun) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if run.StartedAt == 0 {
		run.StartedAt = nowMs()
	}
	if run.FinishedAt == 0 {
		run.FinishedAt = nowMs()
	}
	if run.Results == nil {
		run.Results = []IntruderResult{}
	}
	raw, err := json.Marshal(run.Results)
	if err != nil {
		return err
	}
	// R79 P15 — payload sets travel with the run so its results keep their own payloads.
	setsRaw, err := json.Marshal(run.PayloadSets)
	if err != nil {
		return err
	}
	if len(setsRaw) == 0 || string(setsRaw) == "null" {
		setsRaw = []byte("[]")
	}
	res, err := s.db.Exec(`INSERT INTO intruder_runs (attack_type,target,status,total_requests,completed,stopped,paused,error,results_json,payloadsets_json,started_at,finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
		run.AttackType, run.Target, run.Status, run.TotalRequests, run.Completed, boolInt(run.Stopped), boolInt(run.Paused), run.Error, string(raw), string(setsRaw), run.StartedAt, run.FinishedAt)
	if err != nil {
		return err
	}
	if id, err := res.LastInsertId(); err == nil {
		run.ID = id
	}
	_, _ = s.db.Exec(`DELETE FROM intruder_runs WHERE id NOT IN (SELECT id FROM intruder_runs ORDER BY id DESC LIMIT 50)`)
	return nil
}

// SetIntruderResultComment stores Burp's Comment column value for one result row of a saved run
// (R79 P12). Results live in one JSON column, so the row is updated in place and written back.
func (s *Store) SetIntruderResultComment(runID int64, index int, comment string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var raw string
	if err := s.db.QueryRow(`SELECT results_json FROM intruder_runs WHERE id=?`, runID).Scan(&raw); err != nil {
		return err
	}
	var results []IntruderResult
	if strings.TrimSpace(raw) != "" {
		if err := json.Unmarshal([]byte(raw), &results); err != nil {
			return err
		}
	}
	found := false
	for i := range results {
		if results[i].Index == index {
			results[i].Comment = strings.TrimSpace(comment)
			found = true
			break
		}
	}
	if !found {
		return fmt.Errorf("result %d is not part of run %d", index, runID)
	}
	out, err := json.Marshal(results)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`UPDATE intruder_runs SET results_json=? WHERE id=?`, string(out), runID)
	return err
}

// ListIntruderRuns returns Intruder run summaries (newest first, Results omitted).
func (s *Store) ListIntruderRuns(limit int) ([]IntruderRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 || limit > 200 {
		limit = 20
	}
	rows, err := s.db.Query(`SELECT id,attack_type,target,status,total_requests,completed,stopped,paused,error,started_at,finished_at FROM intruder_runs ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []IntruderRun{}
	for rows.Next() {
		var r IntruderRun
		var stopped, paused int
		if err := rows.Scan(&r.ID, &r.AttackType, &r.Target, &r.Status, &r.TotalRequests, &r.Completed, &stopped, &paused, &r.Error, &r.StartedAt, &r.FinishedAt); err != nil {
			return nil, err
		}
		r.Stopped = stopped != 0
		r.Paused = paused != 0
		out = append(out, r)
	}
	return out, rows.Err()
}

// GetIntruderRun returns one persisted Intruder run including its result rows.
func (s *Store) GetIntruderRun(id int64) (IntruderRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var r IntruderRun
	var stopped, paused int
	var raw string
	var setsRaw string
	err := s.db.QueryRow(`SELECT id,attack_type,target,status,total_requests,completed,stopped,paused,error,results_json,payloadsets_json,started_at,finished_at FROM intruder_runs WHERE id=?`, id).
		Scan(&r.ID, &r.AttackType, &r.Target, &r.Status, &r.TotalRequests, &r.Completed, &stopped, &paused, &r.Error, &raw, &setsRaw, &r.StartedAt, &r.FinishedAt)
	if err != nil {
		return IntruderRun{}, err
	}
	r.Stopped = stopped != 0
	r.Paused = paused != 0
	r.Results = []IntruderResult{}
	_ = json.Unmarshal([]byte(raw), &r.Results)
	r.PayloadSets = []IntruderRunSets{}
	_ = json.Unmarshal([]byte(setsRaw), &r.PayloadSets)
	// R79 P19 — runs stored before P15 carry no payloadsets_json: rebuild the payload list from the
	// payloads recorded on the result rows so an old result table never falls back to the live
	// attack configuration (which holds whatever was typed since).
	if len(r.PayloadSets) == 0 && len(r.Results) > 0 {
		if derived := deriveRunPayloadSets(r.Results); len(derived) > 0 {
			r.PayloadSets = derived
			r.PayloadSetsDerived = true
		}
	}
	return r, nil
}

// deriveRunPayloadSets rebuilds per-position payload lists from the payloads recorded on each
// result row. A single-position run keeps every row's payload in order (duplicates included, the
// list is exactly what was submitted); a multi-position run cannot tell a repeated payload from a
// second occurrence, so each column is de-duplicated in first-use order.
func deriveRunPayloadSets(results []IntruderResult) []IntruderRunSets {
	cols := 0
	for _, res := range results {
		if n := len(res.Payloads); n > cols {
			cols = n
		}
	}
	if cols == 0 {
		return nil
	}
	sets := make([]IntruderRunSets, 0, cols)
	for c := 0; c < cols; c++ {
		vals := make([]string, 0, len(results))
		seen := map[string]bool{}
		for _, res := range results {
			if c >= len(res.Payloads) {
				continue
			}
			v := res.Payloads[c]
			if cols > 1 {
				if seen[v] {
					continue
				}
				seen[v] = true
			}
			vals = append(vals, v)
		}
		if len(vals) > 5000 {
			vals = vals[:5000]
		}
		sets = append(sets, IntruderRunSets{Type: "list", Values: vals})
	}
	return sets
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ---- project registry (recent projects) ----

type registryFile struct {
	Projects []ProjectInfo `json:"projects"`
}

func projectsRoot() string {
	if d, err := os.UserConfigDir(); err == nil && d != "" {
		return filepath.Join(d, "dkproxy", "projects")
	}
	if h, err := os.UserHomeDir(); err == nil && h != "" {
		return filepath.Join(h, ".dkproxy", "projects")
	}
	return filepath.Join(".", "dkproxy-projects")
}

func registryPath() string {
	if d, err := os.UserConfigDir(); err == nil && d != "" {
		return filepath.Join(d, "dkproxy", "projects.json")
	}
	return filepath.Join(".", "dkproxy-projects.json")
}

func loadRegistry() []ProjectInfo {
	b, err := os.ReadFile(registryPath())
	if err != nil {
		return []ProjectInfo{}
	}
	var r registryFile
	if json.Unmarshal(b, &r) != nil {
		return []ProjectInfo{}
	}
	if r.Projects == nil {
		return []ProjectInfo{}
	}
	return r.Projects
}

func saveRegistry(projects []ProjectInfo) {
	b, _ := json.MarshalIndent(registryFile{Projects: projects}, "", "  ")
	if err := os.MkdirAll(filepath.Dir(registryPath()), 0o755); err == nil {
		_ = os.WriteFile(registryPath(), b, 0o600)
	}
}

func registerProject(path, name string) []ProjectInfo {
	abs, _ := filepath.Abs(path)
	list := loadRegistry()
	found := false
	for i := range list {
		if list[i].Path == abs {
			list[i].Name = name
			list[i].UpdatedAt = time.Now().UnixMilli()
			found = true
		}
	}
	if !found {
		list = append([]ProjectInfo{{Path: abs, Name: name, UpdatedAt: time.Now().UnixMilli()}}, list...)
	}
	// keep most recent first, cap 20
	if len(list) > 20 {
		list = list[:20]
	}
	saveRegistry(list)
	return list
}

func safeProjectName(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "project-" + time.Now().Format("20060102-150405")
	}
	var b strings.Builder
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == ' ' || r == '.' {
			b.WriteRune(r)
		} else {
			b.WriteRune('_')
		}
	}
	out := strings.TrimSpace(b.String())
	if out == "" || out == "." || out == ".." {
		out = "project-" + time.Now().Format("20060102-150405")
	}
	return out
}

// --- R78 C1 (P1-15): JavaScript extension run log -------------------------------------------------

// InsertExtensionRun stores one script execution and prunes the log to jsMaxRunsKept rows, so a
// scan over thousands of flows cannot grow the project database without bound.
func (s *Store) InsertExtensionRun(run *ExtensionRun) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if run.CreatedAt == 0 {
		run.CreatedAt = nowMs()
	}
	enc := func(v []string) string {
		if v == nil {
			v = []string{}
		}
		b, err := json.Marshal(v)
		if err != nil {
			return "[]"
		}
		return string(b)
	}
	res, err := s.db.Exec(`INSERT INTO extension_runs
	  (extension_id, name, flow_id, url, ok, timed_out, duration_ms, output_json, errors_json, reports_json, created_at)
	  VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
		run.ExtensionID, run.Name, run.FlowID, run.URL, boolInt(run.OK), boolInt(run.TimedOut), run.DurationMs,
		enc(run.Output), enc(run.Errors), enc(run.Reports), run.CreatedAt)
	if err != nil {
		return err
	}
	if id, err := res.LastInsertId(); err == nil {
		run.ID = id
	}
	_, _ = s.db.Exec(`DELETE FROM extension_runs WHERE id NOT IN (SELECT id FROM extension_runs ORDER BY id DESC LIMIT ?)`, jsMaxRunsKept)
	return nil
}

// ListExtensionRuns returns the newest runs first.
func (s *Store) ListExtensionRuns(limit int) ([]ExtensionRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 {
		limit = 50
	}
	if limit > jsMaxRunsKept {
		limit = jsMaxRunsKept
	}
	rows, err := s.db.Query(`SELECT id, extension_id, name, flow_id, url, ok, timed_out, duration_ms,
	  output_json, errors_json, reports_json, created_at FROM extension_runs ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExtensionRun{}
	for rows.Next() {
		var r ExtensionRun
		var okInt, toInt int
		var outJSON, errJSON, repJSON string
		if err := rows.Scan(&r.ID, &r.ExtensionID, &r.Name, &r.FlowID, &r.URL, &okInt, &toInt, &r.DurationMs,
			&outJSON, &errJSON, &repJSON, &r.CreatedAt); err != nil {
			return nil, err
		}
		r.OK = okInt != 0
		r.TimedOut = toInt != 0
		_ = json.Unmarshal([]byte(outJSON), &r.Output)
		_ = json.Unmarshal([]byte(errJSON), &r.Errors)
		_ = json.Unmarshal([]byte(repJSON), &r.Reports)
		if r.Output == nil {
			r.Output = []string{}
		}
		if r.Errors == nil {
			r.Errors = []string{}
		}
		if r.Reports == nil {
			r.Reports = []string{}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ClearExtensionRuns empties the run log.
func (s *Store) ClearExtensionRuns() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM extension_runs`)
	return err
}

// ---- R78 C6: decoder history ----

const decoderHistoryMax = 40

// InsertDecoderHistory records one applied decode and prunes the table to the newest
// decoderHistoryMax rows, so the history cannot grow without bound.
func (s *Store) InsertDecoderHistory(e *DecoderHistoryEntry) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e.CreatedAt == 0 {
		e.CreatedAt = nowMs()
	}
	res, err := s.db.Exec(`INSERT INTO decoder_history (op, input, output, error, created_at) VALUES (?,?,?,?,?)`,
		e.Op, e.Input, e.Output, e.Error, e.CreatedAt)
	if err != nil {
		return err
	}
	if id, ierr := res.LastInsertId(); ierr == nil {
		e.ID = id
	}
	_, _ = s.db.Exec(`DELETE FROM decoder_history WHERE id NOT IN (SELECT id FROM decoder_history ORDER BY id DESC LIMIT ?)`, decoderHistoryMax)
	return nil
}

// ListDecoderHistory returns the newest entries first.
func (s *Store) ListDecoderHistory(limit int) ([]DecoderHistoryEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 || limit > decoderHistoryMax {
		limit = decoderHistoryMax
	}
	rows, err := s.db.Query(`SELECT id, op, input, output, error, created_at FROM decoder_history ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DecoderHistoryEntry{}
	for rows.Next() {
		var e DecoderHistoryEntry
		if err := rows.Scan(&e.ID, &e.Op, &e.Input, &e.Output, &e.Error, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ClearDecoderHistory drops every recorded decode.
func (s *Store) ClearDecoderHistory() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM decoder_history`)
	return err
}
