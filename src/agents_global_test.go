package main

// R79 P77 — the Agents (MCP) registry is global to the dkproxy install: these tests pin that an
// agent/token created in one project authenticates in another one, that legacy per-project agents
// are imported, and that the MCP server starts itself on the shared port when a project opens.

import (
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// isolateAgentsRegistry gives a test its own config dir, so its agents.db does not collide with
// the shared TestMain folder or with the developer's real %APPDATA%\dkproxy.
func isolateAgentsRegistry(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("APPDATA", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("HOME", dir)
	// LIFO: this runs before t.TempDir's RemoveAll, so Windows can delete agents.db.
	t.Cleanup(closeAgentRegistry)
	return dir
}

func TestAgentsRegistryIsGlobalAcrossProjects(t *testing.T) {
	isolateAgentsRegistry(t)
	a := agentTestApp(t)
	st := a.CreateAgent("Hermes")
	if st.NewToken == "" || len(st.Agents) != 1 {
		t.Fatalf("CreateAgent: %+v", st)
	}
	token := st.NewToken
	hash := agentHashToken(token)

	// The registry file lives in the per-install config dir (os.UserConfigDir(): %APPDATA% on
	// Windows, $HOME/Library/Application Support on macOS, $XDG_CONFIG_HOME on Linux), and the
	// project database holds no agent rows.
	regPath := agentsRegistryPath()
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		t.Fatalf("UserConfigDir: %v", err)
	}
	if want := filepath.Join(cfgDir, "dkproxy", "agents.db"); regPath != want {
		t.Fatalf("agentsRegistryPath() = %q, want %q", regPath, want)
	}
	if _, err := os.Stat(regPath); err != nil {
		t.Fatalf("registry file missing: %v", err)
	}
	var projectAgents int
	if err := a.store.db.QueryRow(`SELECT COUNT(*) FROM agents`).Scan(&projectAgents); err != nil {
		t.Fatalf("project agents count: %v", err)
	}
	if projectAgents != 0 {
		t.Fatalf("project database still holds %d agent row(s)", projectAgents)
	}

	if !st.Global || st.RegistryPath != regPath || !st.AutoStart {
		t.Fatalf("snapshot flags: global=%v registry=%q autoStart=%v", st.Global, st.RegistryPath, st.AutoStart)
	}

	// Another project (a brand-new store) sees the same agent and authenticates the same token.
	_, store2, _ := testEngine(t, defaultSettings())
	ag, ok, err := store2.FindAgentByTokenHash(hash)
	if err != nil || !ok {
		t.Fatalf("second project cannot authenticate the token: ok=%v err=%v", ok, err)
	}
	if ag.Name != "Hermes" {
		t.Fatalf("agent name = %q", ag.Name)
	}
	list, err := store2.ListAgents()
	if err != nil || len(list) != 1 {
		t.Fatalf("second project ListAgents = %v, %v", list, err)
	}
}

func TestAgentMCPCallFromSecondProject(t *testing.T) {
	isolateAgentsRegistry(t)
	a := agentTestApp(t)
	port := agentFreePort(t)
	st := a.CreateAgent("Hermes")
	if st.Error != "" || st.NewToken == "" {
		t.Fatalf("CreateAgent: %+v", st)
	}
	if s := a.StartAgentServer(port, "127.0.0.1"); s.Error != "" {
		t.Fatalf("StartAgentServer: %s", s.Error)
	}
	t.Cleanup(func() { a.StopAgentServer() })
	addr := st2Addr(t, a)

	// Initialize works with the token (sanity) — then swap to another project and call a tool.
	code, _, raw := agentPost(t, addr, st.NewToken, map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "initialize",
		"params": map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "t", "version": "1"}},
	})
	if code != http.StatusOK {
		t.Fatalf("initialize code=%d body=%s", code, raw)
	}

	// Project B: a fresh store/engine, exactly what opening another project swaps in.
	eng2, store2, ca2 := testEngine(t, defaultSettings())
	a.mu.Lock()
	oldStore, oldEng, oldCA := a.store, a.engine, a.ca
	a.store, a.engine, a.ca = store2, eng2, ca2
	a.mu.Unlock()
	t.Cleanup(func() {
		a.mu.Lock()
		a.store, a.engine, a.ca = oldStore, oldEng, oldCA
		a.mu.Unlock()
	})

	code, out, raw := agentPost(t, addr, st.NewToken, map[string]any{
		"jsonrpc": "2.0", "id": 2, "method": "tools/call",
		"params": map[string]any{"name": "dkproxy_status", "arguments": map[string]any{}},
	})
	if code != http.StatusOK {
		t.Fatalf("tools/call in second project code=%d body=%s", code, raw)
	}
	if txt, isErr := agentCallResult(t, out); isErr || txt == "" {
		t.Fatalf("tools/call in second project failed: %s", raw)
	}
}

// st2Addr reads the running server address from the snapshot.
func st2Addr(t *testing.T, a *App) string {
	t.Helper()
	s := a.GetAgentsState()
	if !s.Running || s.Addr == "" {
		t.Fatalf("server not running: %+v", s)
	}
	return s.Addr
}

func TestMigrateProjectAgentsImportsLegacyRows(t *testing.T) {
	isolateAgentsRegistry(t)
	_, store, _ := testEngine(t, defaultSettings())
	token, hash, hint, err := agentNewToken()
	if err != nil {
		t.Fatal(err)
	}
	// A project database written by an older build: agent + port/bind/calls/approvals in the
	// project tables.
	if _, err := store.db.Exec(`INSERT INTO agents(name,token_hash,token_hint,paused,tools,approval,created_at) VALUES(?,?,?,0,'',0,?)`, "legacy", hash, hint, int64(1700000000000)); err != nil {
		t.Fatal(err)
	}
	var legacyID int64
	if err := store.db.QueryRow(`SELECT id FROM agents WHERE token_hash=?`, hash).Scan(&legacyID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`INSERT INTO agent_meta(k,v) VALUES('port','9411'),('bind','0.0.0.0'),('allPaused','1')`); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`INSERT INTO agent_calls(agent_id,tool,args,ok,error,at,duration_ms) VALUES(?,?,?,?,?,?,?)`, legacyID, "dkproxy_status", "{}", 1, "", int64(1700000001000), 12); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`INSERT INTO agent_approvals(agent_id,tool,args,status,at,decided_at) VALUES(?,?,?,?,?,?)`, legacyID, "dkproxy_scan", "{}", "approved", int64(1700000002000), int64(1700000003000)); err != nil {
		t.Fatal(err)
	}

	migrateProjectAgents(store)

	ag, ok, err := store.FindAgentByTokenHash(hash)
	if err != nil || !ok {
		t.Fatalf("legacy token not imported: ok=%v err=%v", ok, err)
	}
	if ag.Name != "legacy" {
		t.Fatalf("imported agent name = %q", ag.Name)
	}
	if got := store.GetAgentMeta("port", ""); got != "9411" {
		t.Fatalf("legacy port not imported: %q", got)
	}
	if got := store.GetAgentMeta("bind", ""); got != "0.0.0.0" {
		t.Fatalf("legacy bind not imported: %q", got)
	}
	calls, total, err := store.ListAgentCalls(ag.ID, 10)
	if err != nil || total != 1 || len(calls) != 1 || calls[0].Tool != "dkproxy_status" {
		t.Fatalf("legacy call log not imported: calls=%v total=%d err=%v", calls, total, err)
	}
	apps, err := store.ListAgentApprovals("all", 10)
	if err != nil || len(apps) != 1 || apps[0].Status != "approved" {
		t.Fatalf("legacy approvals not imported: %v %v", apps, err)
	}

	// Running it again must not duplicate anything.
	migrateProjectAgents(store)
	list, _ := store.ListAgents()
	if len(list) != 1 {
		t.Fatalf("second migration duplicated agents: %v", list)
	}

	// A registry value already set wins over the legacy one.
	if err := store.SetAgentMeta("port", "9999"); err != nil {
		t.Fatal(err)
	}
	migrateProjectAgents(store)
	if got := store.GetAgentMeta("port", ""); got != "9999" {
		t.Fatalf("migration overwrote the registry port: %q", got)
	}
	_ = token
}

func TestAgentServerStopOffStartOnGlobally(t *testing.T) {
	isolateAgentsRegistry(t)
	a := agentTestApp(t)

	// Start server arms the global auto-start (so the next project that opens has the endpoint).
	// Ephemeral ports on Windows can be grabbed between agentFreePort and the listen, so retry.
	var port int
	var st AgentsState
	for i := 0; i < 5; i++ {
		port = agentFreePort(t)
		st = a.StartAgentServer(port, "127.0.0.1")
		if st.Error == "" {
			break
		}
	}
	if st.Error != "" {
		t.Fatalf("StartAgentServer: %s", st.Error)
	}
	if !agentAutoStart() {
		t.Fatal("Start server should arm auto-start")
	}
	// An explicit Stop is remembered: the next project open does NOT bring the server back.
	a.StopAgentServer()
	if agentAutoStart() {
		t.Fatal("Stop server should turn the global auto-start off")
	}
	a.startAgentServerOnOpen()
	if st := a.GetAgentsState(); st.Running {
		t.Fatalf("server came back after an explicit stop: %+v", st)
	}
	// Start server again: armed again, and a project switch (listener dropped by CloseProject,
	// intent kept) brings it back on the saved port.
	if s := a.StartAgentServer(0, ""); s.Error != "" {
		t.Fatalf("StartAgentServer: %s", s.Error)
	}
	if !agentAutoStart() {
		t.Fatal("Start server should re-arm auto-start")
	}
	a.stopAgentServerOnExit() // what CloseProject does: listener gone, the setting untouched
	if !agentAutoStart() {
		t.Fatal("closing a project must not clear the auto-start setting")
	}
	a.startAgentServerOnOpen()
	t.Cleanup(func() { a.stopAgentServerOnExit() })
	if st := a.GetAgentsState(); !st.Running || st.Port != port {
		t.Fatalf("auto-start did not bring the server back on %d: %+v", port, st)
	}
}

func TestAgentAutoStartOnProjectOpen(t *testing.T) {
	isolateAgentsRegistry(t)
	a := agentTestApp(t)
	port := agentFreePort(t)
	if err := a.store.SetAgentMeta("port", strconv.Itoa(port)); err != nil {
		t.Fatal(err)
	}

	// Default: autoStart is on, so the server comes up on the shared port by itself.
	if !agentAutoStart() {
		t.Fatal("autoStart default is off")
	}
	a.startAgentServerOnOpen()
	t.Cleanup(func() { a.StopAgentServer() })
	st := a.GetAgentsState()
	if !st.Running || st.Port != port {
		t.Fatalf("auto-start did not start the server on %d: %+v", port, st)
	}

	// Off: nothing is started for the next project.
	a.StopAgentServer()
	if err := a.store.SetAgentMeta(agentMetaAutoStart, "0"); err != nil {
		t.Fatal(err)
	}
	a.startAgentServerOnOpen()
	if s := a.GetAgentsState(); s.Running {
		t.Fatalf("autoStart=0 still started the server: %+v", s)
	}
}
