package main

// Extensions â€” script / custom-check library for dkproxy (Open Suite's Extensions tab).
// Open Suite loads Java jar extensions; dkproxy is pure Go + Wails, so this tab is a
// project-scoped library of snippets, custom-check definitions/notes and templates that you can
// add, enable, edit and delete. Script execution against traffic is not wired yet (documented
// in the UI); the extension points listed are the hooks where it will attach.

import (
	"errors"
	"fmt"
	"strings"
)

type ExtensionItem struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`     // script | check | template
	Language    string `json:"language"` // javascript | go | text
	Description string `json:"description"`
	Body        string `json:"body"`
	Enabled     bool   `json:"enabled"`
	CreatedAt   int64  `json:"createdAt"`
	UpdatedAt   int64  `json:"updatedAt"`
}

type ExtensionHook struct {
	Name        string `json:"name"`
	Stage       string `json:"stage"`
	Description string `json:"description"`
	Status      string `json:"status"` // available | planned
}

type ExtensionsState struct {
	Items    []ExtensionItem      `json:"items"`
	Hooks    []ExtensionHook      `json:"hooks"`
	Store    []ExtensionStoreItem `json:"store"`
	Settings ExtensionSettings    `json:"settings"`
	Error    string               `json:"error"`
	NextStep string               `json:"nextStep"`
	// R79 P25: the live JavaScript extension runtime (Extensions → APIs).
	Loaded []ExtensionLoaded `json:"loaded"`
	Tabs   []ExtensionTab    `json:"tabs"`
	// R79 P63: the second-tier capabilities — message-editor tabs and flow context-menu items.
	EditorTabs []ExtensionEditorTab `json:"editorTabs"`
	MenuItems  []ExtensionMenuItem  `json:"menuItems"`
}

// ExtensionStoreItem is one built-in catalogue entry (Open Suite's "Store" tab). Installing it
// copies the entry into the project library as a normal script/check/template.
type ExtensionStoreItem struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Language    string `json:"language"`
	Description string `json:"description"`
	Author      string `json:"author"`
	Version     string `json:"version"`
	Body        string `json:"body"`
	Installed   bool   `json:"installed"`
}

type ExtensionSettings struct {
	DefaultLanguage string `json:"defaultLanguage"`
	AutoEnable      bool   `json:"autoEnable"`
}

// ---------------------------------------------------------------- store

func (s *Store) ListExtensions() ([]ExtensionItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT id,name,kind,language,description,body,enabled,created_at,updated_at FROM extensions ORDER BY updated_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExtensionItem{}
	for rows.Next() {
		var e ExtensionItem
		var enabled int
		if err := rows.Scan(&e.ID, &e.Name, &e.Kind, &e.Language, &e.Description, &e.Body, &enabled, &e.CreatedAt, &e.UpdatedAt); err != nil {
			return nil, err
		}
		e.Enabled = enabled != 0
		out = append(out, e)
	}
	return out, nil
}

func (s *Store) InsertExtension(e *ExtensionItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := nowMs()
	if e.CreatedAt == 0 {
		e.CreatedAt = now
	}
	e.UpdatedAt = now
	en := 0
	if e.Enabled {
		en = 1
	}
	res, err := s.db.Exec(`INSERT INTO extensions(name,kind,language,description,body,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`, e.Name, e.Kind, e.Language, e.Description, e.Body, en, e.CreatedAt, e.UpdatedAt)
	if err != nil {
		return err
	}
	e.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) UpdateExtension(e *ExtensionItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	e.UpdatedAt = nowMs()
	en := 0
	if e.Enabled {
		en = 1
	}
	_, err := s.db.Exec(`UPDATE extensions SET name=?,kind=?,language=?,description=?,body=?,enabled=?,updated_at=? WHERE id=?`, e.Name, e.Kind, e.Language, e.Description, e.Body, en, e.UpdatedAt, e.ID)
	return err
}

func (s *Store) DeleteExtension(id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`DELETE FROM extensions WHERE id=?`, id)
	return err
}

func (s *Store) SetExtensionEnabled(id int64, enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	en := 0
	if enabled {
		en = 1
	}
	_, err := s.db.Exec(`UPDATE extensions SET enabled=?, updated_at=? WHERE id=?`, en, nowMs(), id)
	return err
}

// ---------------------------------------------------------------- bindings

func extensionHooks() []ExtensionHook {
	return []ExtensionHook{
		{Name: "Library entry", Stage: "project", Description: "Store scripts, custom-check definitions/notes and templates in the project database; enable/disable, edit and delete them here.", Status: "available"},
		{Name: "onRequest", Stage: "proxy / repeater / intruder", Description: "Inspect or rewrite a request before it is sent (Open Suite jar extensions use this hook).", Status: "available"},
		{Name: "onResponse", Stage: "proxy", Description: "Inspect or rewrite a response before it is stored.", Status: "available"},
		{Name: "scanCheck", Stage: "scanner", Description: "Contribute a custom passive/active check to Scanner â†’ Checks and the New scan wizard.", Status: "available"},
		{Name: "uiTab", Stage: "shell", Description: "Contribute an extra tab and menus to the suite (Go plugins/build-time registration).", Status: "available"},
		// R79 P63 — the second-tier capabilities (extension_extra.go): the same API families Burp's
		// Montoya surface offers a real extension.
		{Name: "editorTab", Stage: "message editor", Description: "Add a tab to every message editor — Repeater request/response, Proxy history detail, Logger and Intruder results (fn({kind, raw}) → HTML).", Status: "available"},
		{Name: "sendRequest", Stage: "network", Description: "Send an HTTP request through the engine (api.sendRequest({url, method, headers, body})); the send is recorded in the Logger as Tool “extension”.", Status: "available"},
		{Name: "history", Stage: "project", Description: "Read the captured traffic: api.history({limit, query, source}) and api.flow(id) for the request/response bodies.", Status: "available"},
		{Name: "contextMenu", Stage: "flows", Description: "Add an item to the flow row context menu (api.contextMenu(label, fn(flow)) → toast message).", Status: "available"},
		{Name: "settings", Stage: "project", Description: "Per-extension settings stored on the project: api.getSetting(key) / api.setSetting(key, value).", Status: "available"},
	}
}

// extensionStoreCatalog is the bundled catalogue shown in Extensions → Store: the built-in
// templates below plus the BApp Store ports embedded from bapp/*.js (R79 P62). Nothing is
// downloaded.
func extensionStoreCatalog() []ExtensionStoreItem {
	return append(extensionStoreCatalogBase(), bappStoreCatalog()...)
}

// extensionStoreCatalogBase is the hand-written part of the catalogue (checks, snippets, templates).
func extensionStoreCatalogBase() []ExtensionStoreItem {
	return []ExtensionStoreItem{
		{ID: "check-missing-nosniff", Name: "Missing X-Content-Type-Options check", Kind: "check", Language: "json", Description: "Passive rule: reports responses that omit X-Content-Type-Options. Runs in the next passive scan once enabled.", Author: "dkproxy", Version: "1.0", Body: `{
  "title": "Missing X-Content-Type-Options: nosniff",
  "severity": "low",
  "confidence": "firm",
  "description": "The response omits X-Content-Type-Options, so browsers may MIME-sniff the body.",
  "remediation": "Send X-Content-Type-Options: nosniff on every response.",
  "evidence": "Response headers did not include X-Content-Type-Options",
  "match": {
    "responseHeaderMissing": "x-content-type-options"
  }
}`},
		{ID: "check-cors-wildcard", Name: "CORS wildcard with credentials check", Kind: "check", Language: "json", Description: "Passive rule: flags Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true.", Author: "dkproxy", Version: "1.0", Body: `{
  "title": "CORS wildcard allows credentials",
  "severity": "medium",
  "confidence": "certain",
  "description": "Access-Control-Allow-Origin is * while Access-Control-Allow-Credentials is true, so any origin can read credentialed responses.",
  "remediation": "Allow-list specific origins; never combine a wildcard Access-Control-Allow-Origin with credentials.",
  "evidence": "Access-Control-Allow-Origin: * with Access-Control-Allow-Credentials: true",
  "match": {
    "responseHeaderContains": {
      "access-control-allow-origin": "*",
      "access-control-allow-credentials": "true"
    }
  }
}`},
		{ID: "check-jwt-none", Name: "JWT alg=none in a response check", Kind: "check", Language: "json", Description: "Passive rule: reports a response body that contains a JWT payload or header declaring alg none.", Author: "dkproxy", Version: "1.0", Body: `{
  "title": "JWT with alg=none appears in a response",
  "severity": "high",
  "confidence": "tentative",
  "description": "A response body contains JSON that declares \"alg\": \"none\". A server that accepts such tokens bypasses signature verification.",
  "remediation": "Reject tokens whose alg is none; pin the accepted algorithms on the server.",
  "evidence": "Response body contained a JWT-like JSON object with alg none",
  "match": {
    "bodyRegex": "\"alg\"\\s*:\\s*\"none\""
  }
}`},
		{ID: "check-cache-control", Name: "Sensitive JSON response cacheable check", Kind: "check", Language: "json", Description: "Passive rule: reports 200 JSON responses that omit Cache-Control.", Author: "dkproxy", Version: "1.0", Body: `{
  "title": "JSON response lacks Cache-Control protection",
  "severity": "low",
  "confidence": "tentative",
  "description": "A 200 JSON response was returned without a Cache-Control header, so it may be cached by browsers or intermediaries.",
  "remediation": "Send Cache-Control: no-store on responses that carry session or personal data.",
  "evidence": "200 application/json response without Cache-Control",
  "match": {
    "status": [
      200
    ],
    "contentTypeContains": "application/json",
    "responseHeaderMissing": "cache-control"
  }
}`},
		{ID: "param-miner", Name: "Param Miner (embedded)", Kind: "script", Language: "go", Description: "Embedded port of burpsuite/param-miner: Guess params / cookies / headers from any captured flow's right-click menu (or App.ParamMineFlow / the dkproxy_param_mine MCP tool). Built-in wordlist plus words harvested from the project's traffic, baseline response diff, one confirmation re-test, confirmed hits reported as Issues in Target → Issues and the probe flow kept for Repeater.", Author: "PortSwigger param-miner — native dkproxy port", Version: "1.0", Body: `// Param Miner — native dkproxy extension (Go, built in)
//
// Guess hidden, unlinked parameters the way burpsuite/param-miner does:
//
//   Right-click any flow in Proxy history / Logger / Organizer / Repeater →
//     "Guess params"   query parameters (one probe per candidate name, random value)
//     "Guess cookies"  cookies appended to the Cookie header
//     "Guess headers"  headers added to the request
//     "Guess all"      all three kinds
//
// Engine: App.ParamMineFlow(flowID, "params,cookies,headers") — baseline request, then one probe
// per candidate (embedded wordlist + every param/cookie/header name seen in the project's
// captured traffic), a hit = status / body length / body hash difference from the baseline,
// confirmed by a second identical probe. Confirmed hits become Issues (checkId
// "param-miner-<kind>") and the probe flow is recorded so it can be opened in Repeater.
//
// MCP: dkproxy_param_mine { flowId, kinds }
//
// Not implemented (documented limits): the upstream binary-search that encodes 65,000 names into
// one request, and the cache-poisoning / cache-entanglement specific probes.`},
		{ID: "script-auth-header", Name: "Auth header injector (script)", Kind: "script", Language: "javascript", Description: "Reusable snippet that adds bearer auth to a request tab; stored for reference until script hooks run.", Author: "dkproxy", Version: "1.0", Body: "// Script: add an Authorization header to a request\nfunction onRequest(req) {\n  req.headers[\"Authorization\"] = \"Bearer \" + (env.token || \"<token>\");\n  return req;\n}"},
		{ID: "script-redact-cookies", Name: "Cookie redactor for reports", Kind: "script", Language: "javascript", Description: "Snippet that replaces session cookie values with *** before sharing evidence.", Author: "dkproxy", Version: "1.0", Body: "// Script: redact cookie values in shared evidence\nfunction redact(headers) {\n  return headers.map((h) => h.name.toLowerCase() === \"cookie\"\n    ? { name: h.name, value: h.value.replace(/=[^;]+/g, \"=***\") }\n    : h);\n}"},
		{ID: "script-api-example", Name: "Example extension (JavaScript API)", Kind: "script", Language: "javascript", Description: "Working extension showing every Extender API hook: onRequest (adds X-Dkproxy-Ext to every request), onResponse (reports 5xx), scanCheck (end-of-life Apache), uiTab (an extra tab). Install it, send a request, watch Extensions → APIs.", Author: "dkproxy", Version: "1.0", Body: "// dkproxy JavaScript extension — initialize(api) receives the Extender API (R79 P25).\n// Hooks: api.onRequest(fn) / api.onResponse(fn) / api.scanCheck(fn) / api.uiTab(title, fn).\n// Helpers: api.log(...args), api.issue(title, severity, detail), api.version, api.name.\n\napi.log(\"example extension loaded, \" + api.version);\n\napi.onRequest(function (request) {\n  // runs before the request goes upstream (Proxy and Repeater/Intruder)\n  var headers = {};\n  var names = Object.keys(request.headers || {});\n  for (var i = 0; i < names.length; i++) headers[names[i]] = request.headers[names[i]];\n  if (!headers[\"x-dkproxy-ext\"]) {\n    headers[\"x-dkproxy-ext\"] = \"example-ext\";\n    api.log(\"onRequest \" + request.method + \" \" + request.path + \" -> added X-Dkproxy-Ext\");\n    return { headers: headers };\n  }\n});\n\napi.onResponse(function (request, response) {\n  // runs after the response is captured: report anything interesting\n  if (response.hasResponse && response.status >= 500) {\n    api.issue(\"Extension example: server error on \" + request.path, \"info\",\n      \"Status \" + response.status + \" for \" + request.method + \" \" + request.url);\n  }\n});\n\napi.scanCheck(function (request, response) {\n  // runs inside the passive scan\n  if (response.hasResponse && String(response.headers[\"server\"] || \"\").indexOf(\"Apache/2.2\") === 0) {\n    api.issue(\"Extension example: end-of-life Apache detected\", \"low\",\n      \"Server header: \" + response.headers[\"server\"] + \" on \" + request.url);\n  }\n});\n\napi.uiTab(\"Example extension\", function () {\n  return '<div class=\"ext-tab-demo\"><b>Example extension tab</b>' +\n    '<p>Rendered by a uiTab hook.</p></div>';\n});\n"},
		{ID: "script-jwt-decode", Name: "JWT decode helper", Kind: "script", Language: "javascript", Description: "Tiny base64url decoder for a JWT header/payload inside a Decoder note.", Author: "dkproxy", Version: "1.0", Body: "// Script: decode JWT parts\nfunction decodeJwt(token) {\n  const [h, p] = token.split(\".\");\n  const dec = (s) => JSON.parse(atob(s.replace(/-/g, \"+\").replace(/_/g, \"/\")));\n  return { header: dec(h), payload: dec(p) };\n}"},
		{ID: "template-engagement-note", Name: "Engagement finding note template", Kind: "template", Language: "text", Description: "Markdown skeleton for documenting a confirmed finding: summary, request, evidence, impact, remediation, references.", Author: "dkproxy", Version: "1.0", Body: "## <Finding title>\n\n**Severity:** high Â· **Confidence:** firm\n**Where:** METHOD URL\n\n### Evidence\n...\n\n### Impact\n...\n\n### Remediation\n...\n\n### References\n- OWASP WSTG ...\n"},
		// R79 P63 — the second-tier API example: a suite tab (uiTab in the nav strip), a message-editor
		// tab (editorTab), a flow context-menu item (contextMenu), per-extension settings and a
		// scanCheck issue reported through the api.scanner namespace.
		{ID: "script-full-api-example", Name: "Full Extender API example", Kind: "script", Language: "javascript", Description: "Working example of the second-tier Extender APIs: api.uiTab (a real suite tab), api.editorTab (a tab in every message editor), api.contextMenu (a flow row menu item), api.getSetting/setSetting, api.sendRequest and the api.http / api.ui / api.proxy / api.scanner / api.persistence namespaces.", Author: "dkproxy", Version: "1.0", Body: "// dkproxy JavaScript extension — the full Extender API (R79 P63).\n// Hooks: api.onRequest / api.onResponse / api.scanCheck / api.uiTab / api.editorTab / api.contextMenu.\n// Capabilities: api.sendRequest (== api.http.send), api.history, api.flow, api.getSetting / api.setSetting.\n// Same calls grouped by family: api.http.* / api.proxy.* / api.scanner.* / api.ui.* / api.persistence.*\n\napi.log(\"full-api example loaded, \" + api.version);\napi.persistence.set(\"greets\", \"0\");\n\napi.scanCheck(function (request, response) {\n  var n = Number(api.getSetting(\"greets\") || \"0\") + 1;\n  api.setSetting(\"greets\", String(n));\n  api.scanner.issue(\"Full API example saw \" + request.method + \" \" + request.path, \"info\", \"greeting #\" + n);\n});\n\napi.ui.tab(\"Full API example\", function () {\n  return '<div id=\"full-api-tab\"><b>Full API example</b><p>Rendered by a uiTab hook — this is a suite tab in the nav strip.</p></div>';\n});\n\napi.ui.editorTab(\"Line count\", function (msg) {\n  var lines = String(msg.raw).split(\"\\n\").length;\n  var bytes = String(msg.raw).length;\n  return '<div id=\"full-api-editor-tab\" data-kind=\"' + msg.kind + '\"><b>' + msg.kind + '</b> · ' + lines + ' lines · ' + bytes + ' bytes</div>';\n});\n\napi.ui.contextMenu(\"Full API: count response bytes\", function (flow) {\n  return \"flow #\" + flow.id + \" response \" + String((flow.response && flow.response.body) || \"\").length + \" bytes\";\n});\n"},
		{ID: "template-auth-check-plan", Name: "Auth testing checklist template", Kind: "template", Language: "text", Description: "Checklist for session, access-control and JWT tests to run against a target.", Author: "dkproxy", Version: "1.0", Body: "### Auth testing checklist\n- [ ] Session fixation\n- [ ] Cookie flags (Secure, HttpOnly, SameSite)\n- [ ] JWT signature / alg confusion\n- [ ] Password reset token entropy\n- [ ] IDOR on object ids\n- [ ] Logout invalidation\n"},
	}
}

func extSettingsFromStore(store *Store) ExtensionSettings {
	s := ExtensionSettings{DefaultLanguage: store.GetAgentMeta("ext.defaultLanguage", "javascript"), AutoEnable: store.GetAgentMeta("ext.autoEnable", "1") == "1"}
	if s.DefaultLanguage != "javascript" && s.DefaultLanguage != "go" && s.DefaultLanguage != "text" && s.DefaultLanguage != "json" {
		s.DefaultLanguage = "javascript"
	}
	return s
}

func extStoreSnapshot(store *Store, items []ExtensionItem) []ExtensionStoreItem {
	cat := extensionStoreCatalog()
	have := map[string]bool{}
	for _, it := range items {
		have[it.Name] = true
	}
	for i := range cat {
		cat[i].Installed = have[cat[i].Name]
	}
	return cat
}

func (a *App) ExtensionsSnapshot(errMsg string) ExtensionsState {
	st := ExtensionsState{Hooks: extensionHooks(), Error: errMsg, NextStep: "JavaScript script entries run for real: initialize(api) registers onRequest / onResponse / scanCheck / uiTab hooks (see Extensions → APIs). Java jar extensions are not loadable in this Go build."}
	if a.ext != nil {
		st.Loaded = a.ext.Loaded()
		st.Tabs = a.ext.Tabs()
		st.EditorTabs = a.ext.EditorTabs()
		st.MenuItems = a.ext.MenuItems()
		st.Hooks = extensionHooksWithStatus(a.ext.HookStatuses())
	}
	store := a.agentStore()
	if store == nil {
		st.Error = "no project is open"
		return st
	}
	items, err := store.ListExtensions()
	if err != nil {
		st.Error = err.Error()
		return st
	}
	st.Items = items
	st.Settings = extSettingsFromStore(store)
	st.Store = extStoreSnapshot(store, items)
	return st
}

func (a *App) GetExtensionsState() ExtensionsState { return a.ExtensionsSnapshot("") }

// SaveExtension creates (ID==0) or updates an extension entry and returns the new state.
func (a *App) SaveExtension(item ExtensionItem) ExtensionsState {
	store := a.agentStore()
	if store == nil {
		return ExtensionsState{Error: "no project is open"}
	}
	item.Name = strings.TrimSpace(item.Name)
	if item.Name == "" {
		return a.ExtensionsSnapshot("Name is required")
	}
	if len(item.Name) > 120 {
		item.Name = item.Name[:120]
	}
	if item.Kind != "script" && item.Kind != "check" && item.Kind != "template" {
		item.Kind = "script"
	}
	if len(item.Body) > 256*1024 {
		return a.ExtensionsSnapshot("Body is too large (max 256 KB)")
	}
	settings := extSettingsFromStore(store)
	if item.Language == "" {
		item.Language = settings.DefaultLanguage
	}
	if err := validateExtensionRule(item.Kind, item.Language, item.Name, item.Body); err != nil {
		return a.ExtensionsSnapshot(err.Error())
	}
	var err error
	wasUpdate := item.ID > 0
	if item.ID > 0 {
		err = store.UpdateExtension(&item)
	} else {
		item.Enabled = settings.AutoEnable
		err = store.InsertExtension(&item)
	}
	if err != nil {
		return a.ExtensionsSnapshot(err.Error())
	}
	// R79 P50 — the Event log records extension lifecycle; reloadExt() follows with the load line.
	if a.engine != nil {
		verb := "created"
		if wasUpdate {
			verb = "saved"
		}
		a.engine.logEvent("extension %s: %s (%s, %s)", verb, item.Name, item.Kind, item.Language)
	}
	a.reloadExt()
	return a.ExtensionsSnapshot("")
}

// InstallExtensionTemplate copies a Store catalogue entry into the project library.
func (a *App) InstallExtensionTemplate(storeID string) ExtensionsState {
	store := a.agentStore()
	if store == nil {
		return ExtensionsState{Error: "no project is open"}
	}
	for _, t := range extensionStoreCatalog() {
		if t.ID != storeID {
			continue
		}
		items, _ := store.ListExtensions()
		for _, it := range items {
			if it.Name == t.Name {
				return a.ExtensionsSnapshot("already installed: " + t.Name)
			}
		}
		settings := extSettingsFromStore(store)
		item := ExtensionItem{Name: t.Name, Kind: t.Kind, Language: t.Language, Description: t.Description, Body: t.Body, Enabled: settings.AutoEnable}
		if item.Language == "" {
			item.Language = settings.DefaultLanguage
		}
		if err := store.InsertExtension(&item); err != nil {
			return a.ExtensionsSnapshot(err.Error())
		}
		if a.engine != nil {
			a.engine.logEvent("extension installed: %s (%s, %s)", item.Name, item.Kind, item.Language)
		}
		a.reloadExt()
		return a.ExtensionsSnapshot("")
	}
	return a.ExtensionsSnapshot("unknown store item: " + storeID)
}

// SaveExtensionSettings persists the Extensions settings tab (default language for new entries,
// and whether new / installed entries start enabled).
func (a *App) SaveExtensionSettings(defaultLanguage string, autoEnable bool) ExtensionsState {
	store := a.agentStore()
	if store == nil {
		return ExtensionsState{Error: "no project is open"}
	}
	defaultLanguage = strings.ToLower(strings.TrimSpace(defaultLanguage))
	if defaultLanguage != "javascript" && defaultLanguage != "go" && defaultLanguage != "text" && defaultLanguage != "json" {
		return a.ExtensionsSnapshot(fmt.Sprintf("invalid default language %q (use javascript, go, text or json)", defaultLanguage))
	}
	ae := "0"
	if autoEnable {
		ae = "1"
	}
	if err := store.SetAgentMeta("ext.defaultLanguage", defaultLanguage); err != nil {
		return a.ExtensionsSnapshot(err.Error())
	}
	if err := store.SetAgentMeta("ext.autoEnable", ae); err != nil {
		return a.ExtensionsSnapshot(err.Error())
	}
	return a.ExtensionsSnapshot("")
}

func (a *App) DeleteExtension(id int64) ExtensionsState {
	store := a.agentStore()
	if store == nil {
		return ExtensionsState{Error: "no project is open"}
	}
	if id <= 0 {
		return a.ExtensionsSnapshot("choose an entry to delete")
	}
	// R79 P50 — read the name before the row is gone so the Event log can name it.
	delName, delKind := "", ""
	if items, lerr := store.ListExtensions(); lerr == nil {
		for _, it := range items {
			if it.ID == id {
				delName, delKind = it.Name, it.Kind
			}
		}
	}
	if err := store.DeleteExtension(id); err != nil {
		return a.ExtensionsSnapshot(err.Error())
	}
	if a.engine != nil {
		if delName != "" {
			a.engine.logEvent("extension deleted: %s (%s)", delName, delKind)
		} else {
			a.engine.logEvent("extension deleted: #%d", id)
		}
	}
	a.reloadExt()
	return a.ExtensionsSnapshot("")
}

func (a *App) SetExtensionEnabled(id int64, enabled bool) ExtensionsState {
	store := a.agentStore()
	if store == nil {
		return ExtensionsState{Error: "no project is open"}
	}
	if err := store.SetExtensionEnabled(id, enabled); err != nil {
		return a.ExtensionsSnapshot(err.Error())
	}
	// Executable JSON checks are rows in the Scanner passive policy: keep the two in sync.
	if items, ierr := store.ListExtensions(); ierr == nil {
		for _, ext := range items {
			if ext.ID != id || ext.Kind != "check" || !strings.EqualFold(strings.TrimSpace(ext.Language), "json") {
				continue
			}
			if _, perr := ParseCustomCheck(ext.Name, ext.Body); perr != nil {
				continue
			}
			rid := fmt.Sprintf("custom-%d", id)
			rows, _ := store.scanRuleRows()
			row, ok := rows[rid]
			if !ok {
				row = scanRuleRow{Threshold: scanThresholdDefault, Strength: scanStrengthDefault}
			}
			row.Enabled = enabled
			_ = store.upsertScanRule(rid, row)
		}
	}
	a.reloadExt()
	return a.ExtensionsSnapshot("")
}

var errExtensionNotFound = errors.New("extension not found")

// extensionHooksWithStatus overlays the live hook statuses from the runtime onto the static list.
func extensionHooksWithStatus(st map[string]string) []ExtensionHook {
	hooks := extensionHooks()
	for i := range hooks {
		switch hooks[i].Name {
		case "onRequest", "onResponse", "scanCheck", "uiTab", "editorTab", "contextMenu", "sendRequest", "history", "settings":
			if v, ok := st[hooks[i].Name]; ok {
				hooks[i].Status = v
			}
		}
	}
	return hooks
}

// extHooksLabel renders the live hooks of a loaded extension for the Event log.
func extHooksLabel(hooks []string) string {
	if len(hooks) == 0 {
		return "no hooks registered"
	}
	return strings.Join(hooks, ", ")
}

// logExtensionLifecycle writes extension load / reload / unload / load-failure events to the Event
// log (R79 P50). before is the loaded set from the previous reload and after the set just built, so
// creating, enabling, disabling, deleting, editing or reloading an entry each produce one line —
// and nothing is logged while the set is unchanged.
func logExtensionLifecycle(logf func(string, ...any), before, after []ExtensionLoaded) {
	if logf == nil {
		return
	}
	prev := make(map[int64]ExtensionLoaded, len(before))
	for _, b := range before {
		prev[b.ID] = b
	}
	seen := make(map[int64]bool, len(after))
	for _, ex := range after {
		seen[ex.ID] = true
		old, had := prev[ex.ID]
		if ex.LoadError != "" {
			if !had || old.LoadError != ex.LoadError {
				logf("extension failed to load: %s — %s", ex.Name, ex.LoadError)
			}
			continue
		}
		switch {
		case !had:
			logf("extension loaded: %s (hooks: %s)", ex.Name, extHooksLabel(ex.Hooks))
		case old.Name != ex.Name || strings.Join(old.Hooks, ",") != strings.Join(ex.Hooks, ","):
			logf("extension reloaded: %s (hooks: %s)", ex.Name, extHooksLabel(ex.Hooks))
		}
	}
	for _, old := range before {
		if !seen[old.ID] {
			logf("extension unloaded: %s", old.Name)
		}
	}
}

// ReloadExtensions re-reads the enabled JavaScript extensions and runs their initialize(api)
// again — the manual reload button on Extensions → APIs.
func (a *App) ReloadExtensions() ExtensionsState {
	a.reloadExtLog(a.engine)
	if a.engine != nil && a.ext != nil {
		a.engine.logEvent("extensions reloaded: %d loaded", len(a.ext.Loaded()))
	}
	return a.ExtensionsSnapshot("")
}

// ExtensionTabs renders the tabs contributed by uiTab hooks (fresh HTML each call).
func (a *App) ExtensionTabs() []ExtensionTab {
	if a.ext == nil {
		return []ExtensionTab{}
	}
	return a.ext.Tabs()
}

// reloadExt is the internal refresh after any extension entry changes.
func (a *App) reloadExt() { a.reloadExtLog(a.engine) }

// reloadExtLog re-reads the extensions and records the load / unload / failure lines in the Event
// log (R79 P50). The engine is passed explicitly because project open reloads before a.engine is
// swapped in.
func (a *App) reloadExtLog(engine *ProxyEngine) {
	if a.ext == nil {
		return
	}
	before := a.ext.Loaded()
	a.ext.Reload()
	after := a.ext.Loaded()
	if engine != nil {
		logExtensionLifecycle(engine.logEvent, before, after)
	}
}
