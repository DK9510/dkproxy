# Known limitations

Open gaps and deliberate trade-offs in the current build.

- HTTP/1.1 only on the client side of the MITM (the TLS server advertises `http/1.1` ALPN);
  upstream HTTP/2 is handled by Go's transport. WebSocket upgrades are relayed directly at the
  HTTP/1.1 level (no HTTP/2 WebSockets).
- Responses with `Content-Encoding: gzip/br` are captured/forwarded raw; the Pretty/Render views
  do not transparently decompress them yet. Use targets without compression or enable the Raw/Hex
  views for now.
- TLS verification of upstream defaults to off (testing); opt-in in Settings. The CA is
  installed manually; no OS trust-store installer.
- **One CA for the whole install (R79 P80).** The certificate lives in `<config dir>/dkproxy/ca/`
  (`%APPDATA%\dkproxy\ca\`, `~/Library/Application Support/dkproxy/ca/`,
  `$XDG_CONFIG_HOME/dkproxy/ca/`) and every project signs with it, so the browser and Android imports
  are done once. Consequences: a legacy `<project>/ca/` CA is adopted on the first project open
  (the other projects' old per-project CAs are then unused and can be deleted); **Regenerate CA
  certificate…** replaces the CA for every project, and anything that trusted the previous
  certificate has to import the new one; `.dk` project bundles no longer contain a CA (their `ca/`
  entries from older bundles are ignored on open) — a bundle moved to another machine uses that
  machine's CA.
- Repeater cookie jar is in-memory for the app session (not persisted across restart).
- HTTP history filters (method/in-scope) apply client-side to the **loaded window** of proxy flows
  (newest 1,000 rows to start); search is server-side over URL/host/method/path/note/headers/bodies.
  **Paging (R79 P76):** the strip under the table reads `Showing newest N of M row(s)` and
  **Load older** fetches the next 1,000 rows from the project database (`GetFlowsBySource`
  offset paging; `store.listFlows` clamps one call to 2,000 rows). Everything in the database is
  reachable — nothing is dropped from the table for being old. Filters still apply to the rows
  loaded so far, so filter first or page back until the row shows.
- **HTTP history is Proxy-only** (source `proxy`); Repeater/Intruder traffic is in **Logger**.
  Flows are stored once, so deleting a flow removes it from history/Logger; Organizer keeps its
  own snapshot and is unaffected by flow deletion.
- **Logger** (rounds 2 + 21 + 27, paging R79 P76): HTTP mode loads the newest 1,000 flows from
  the shared DB — `Showing newest N of M row(s)` plus **Load older** reads the next 1,000 from the
  database, so a 33 000-flow project stays fully reachable — with client-side tool/method/
  hide-non-GET filters and server-side search; WebSocket mode loads the newest 1,000 captured WS
  messages the same way (own Load older) with direction filter/search/detail/read-only
  payload and an Open-in-WebSockets-history jump. **Columns…** hides/shows the 11 HTTP columns
  (persisted in project settings; WS columns are fixed); **Saved filter** presets persist mode,
  tool, method, search, hide-non-GET and WS direction (save/apply/delete); **Export CSV…/JSON…**
  exports the currently filtered rows selected by ID in display order (HTTP: id/time/source/
  method/url/status/mime/duration/in_scope/edited/note/error/request+response headers and bodies;
  WS: id/time/url/direction/opcode/length/edited/notes/payload_text/payload_base64; JSON has an
  envelope). Export uses a native save dialog and covers the rows loaded so far (Load older first to
  include older ones); CSV
  binary bodies are emitted as `[base64]…`. Logging on/off controls capture of *new* HTTP flows
  and WebSocket messages for all tools (does not delete existing rows). Memory-limit / per-item
  size limits shown in Burp are not enforced by the Go backend yet; "memory limit" text is
  informational. No editing of WS messages from Logger (use Proxy → WebSockets history for
  edit/drop/send); no opcode/edited WS filter; WS search is server-side over URL/payload/notes;
  Logging-off only stops new capture; Send message one-shot replays are not stored.
- **Target** (rounds 9 + 17): host → folder → endpoint path tree with the newest 2,000 captured
  flows, contents table/filters/Inspector, Scanner issue counts joined by host+pathname, and
  **Crawl paths** discovery from captured responses with optional fetching of unrequested
  same-origin paths (GET only, up to 25 per click, source `crawler`). Crawl limits: **no**
  headless browser/JS execution — only href/src/action/poster/data-url attributes, quoted
  `/paths` in HTML/JS/JSON/text (regex heuristic, capped 180 per response), and Location
  redirects are extracted; relative links resolve against the response URL; external origins
  are ignored; static files/query variants are listed as distinct paths; paths without a
  leading slash inside JS template strings/concatenations may be missed; responses >1 MB are
  skipped; max 500 paths per host; fetch always uses GET with no headers/body/cookies; no
  crawl config/scope filters beyond same-origin; crawler flows do not enter WebSocket history;
  no per-URL issue panels or URL-level comments. Issue join ignores port; query variants
  collapse to one endpoint in the tree. Scope uses full-URL globs only; changes do not
  retroactively reclassify existing flows.
- **Organizer** stores snapshots with collections/status/notes/highlight; collections are
  implicit (a collection exists once an item is saved into it); no drag/drop or bulk move yet.
- **Dashboard** records Intruder runs, passive scans and active scans (kind/status/detail/time).
  Live-crawl tasks and a capture-filter editor are not implemented yet; scan tasks open the
  Scanner → Issues view rather than a per-scan result set.
- **Scanner** is a lean 28-check scanner (14 passive + 14 active), not Burp Scanner parity: no
  crawling, JavaScript analysis/taint, OAST/collaborator, DOM scanning, plugins/BChecks or scan
  configuration profiles. Active probes cover only the first 3–5 query parameters, a fixed set
  of host-root file paths, and the target method/headers/body (typed URLs default to GET with no
  headers/body). SQLi is error-signature only; reflected HTML injection is a single benign tag
  probe; open redirect only checks common parameter names; CRLF findings depend on the server
  preserving injected headers. Signatures can have false positives (triage statuses exist for
  that reason); findings are not exploits. Issue dedupe uses fingerprint including evidence —
  unchanged re-scans dedupe, but changed evidence may create a new issue. The active-check
  checklist is in-memory only (resets to all 14 on reload/reopen; no saved scan profiles), and
  a running scan can be canceled but not paused/resumed. Cancel aborts the in-flight probe and
  skips remaining checks; requests-sent includes the canceled in-flight probe; partial issues
  and a `canceled` run/task are kept. Run deletion removes only the scan-run history row
  (issues and Dashboard tasks remain). CSV/HTML export honours the current Issues filters
  (severity/check/search); report formats are CSV/HTML only (no XML). Still no crawling,
  JavaScript analysis, OAST, anomaly/response-time checks, custom check definitions, scan
  scheduling or per-check default persistence; only the first 3–5 query parameters and fixed
  host-root file paths are probed.
- **Intruder** (rounds 3 + 13 + 18 + 25): saved attacks are persisted and can be exported/imported as
  versioned JSON; completed, stopped and error runs are persisted (newest 50) with results, a
  Run history selector loads any saved run and the newest run is restored automatically on
  reload. **Attack tabs** (round 25) give multiple in-memory attack workspaces (separate config +
  results, switch/rename/close); they are session-only (reload/project switch resets to one fresh
  tab, which can auto-restore the newest persisted run; saved attacks and run history persist).
  Closing a tab loses its unsaved config/results after confirm; loading a saved run shows its
  results only (does not restore its request template/options into the
  editor); history capped at 50 runs, UI shows the first 500 result rows; run target labels omit
  the port; imported files are structurally validated (host, attack type, payload-set types,
  payload positions) but not executed on import; export/import require native dialogs (not
  available in server-mode headless tests). Auto-pause is implemented for grep match and
  network-error/5xx only (no pause-on-miss, anomaly/response-time criteria, or auto-pause on
  selected status lists); with concurrency > 1 requests already past the pause gate finish
  before the attack holds. Manual Pause/Resume/Stop applies to the whole run (no per-worker
  state); a stopped run returns completed results only (skipped placeholders are filtered out)
  and the UI keeps the previous request template. Auto-pause options are saved with attacks.
  Store-request/response flags, redirection policy list, baseline request and grep-extract
  capture length are not implemented. Remaining screenshot payload generators
  are shown disabled. Resource-pool throttling is a simple fixed 1 s back-off after a listed
  status; random delay is 0..N ms; pool concurrency is capped at 64. Retries apply only to network
  errors, not HTTP status codes. Dates use UTC day steps; `unix`/`iso` formats supported.
- **Match & Replace** (rounds 2 + 14 + 20 + 28 + 29) covers HTTP first-line, header and body rules plus
  **request parameter name/value** (URL query + `application/x-www-form-urlencoded` request
  bodies; decoded match, changed components re-encoded, untouched raw preserved) and
  **request/response JSON name/value** rules (application/json or +json bodies; object keys and
  string values at any depth; arrays traversed; numbers/booleans/null preserved; bare array
  strings are not value-rewritten; only changed bodies are re-encoded compact with sorted
  keys, which can reorder keys and overwrite on key-name collisions). Rules can be exported to
  / imported from versioned JSON (import merges, skips exact duplicates; native dialogs only —
  headless server-mode tests cover the pure helpers + buttons). Regex patterns show inline
  validation errors but Save still allows invalid ones (skipped at runtime). **Not yet:**
  multipart/form-data parameter rules, response form/query parameter rules, parameter filters.
  **Cookie rules** (round 29): `Request cookie name` / `Request cookie value` rewrite pairs in
  each `Cookie` request header (raw names/values, no URL-decoding; pairs without `=` match name
  only; untouched pairs keep raw text; changed parts re-joined with `; `); `Response Set-Cookie
  name` / `Response Set-Cookie value` rewrite only the leading `name=value` pair of each
  `Set-Cookie` response header, preserving attributes after the first `;` verbatim and handling
  multiple headers independently; cookie rules run after header rules and before parameter/JSON/body
  rules (request: header → cookie → params → JSON → body; response: header → Set-Cookie → JSON →
  body), same regex/literal engine and in-scope-only behaviour. **WebSocket rules** (round 28): `WebSocket to server (text)` and
  `WebSocket to client (text)` kinds apply to **unfragmented text** messages in the chosen
  direction (literal/regex, capture refs, list order, in-scope-only against the WS URL);
  binary messages and fragmented messages are not rewritten; for intercepted messages the rule
  runs on the payload actually forwarded after the intercept edit/drop decision; rewritten
  payloads are re-framed, flagged Edited ✓ and captured/listed rewritten in WebSockets history
  and Logger. Rules execute in kind groups (HTTP kinds as before; WS kinds per message), preserving
  list order only within a kind. Empty-pattern rows are
  dropped on Save. Header rules match the whole `Name: value` line; replacement must be a valid
  header line (or empty to remove).
- **Repeater** (rounds 10 + 19 + 24): Cancel works for single and group in-flight requests (context
  cancellation; a canceled request is not persisted; parallel siblings that already finished
  stay sent); no per-request cancel selection in a group (Cancel affects all in-flight group
  members). Response history is session-only (newest 12 per tab; cleared on reload), not
  persisted; tab notes are persisted. Tab management: duplicate (copies request/group/notes),
  close tab, close other tabs, close tabs to the right, rename via double-click/context menu;
  group manager can rename (merges same-name groups) or clear a group across tabs. Round 24
  adds **Send group → single conn**: sequential requests over one persistent HTTP/1.1 TCP/TLS
  connection only when all group tabs share scheme/host/port; Match & Replace applies; no
  redirect following, cookie jar, cancellation or HTTP/2; server closing the connection marks
  remaining tabs HTTP 502 not sent (no reconnect); per-tab custom Host header overridden. Still
  no reopen-closed-tab history, no group colour picker (colour is a hash of the name), no group
  filter, no WebSocket Repeater; non-active tabs use saved request state; notes are plain text
  (no markdown).
- **Message editor** (rounds 11 + 22): find works in Pretty/Raw text (Hex/Render switch to
  Raw); no regex or whole-word search, no replace-in-message, one find bar per pane; selection
  is native textarea selection (no persistent highlight of all matches). Raw line numbers only
  (Pretty wraps, Hex/Render have no gutter); gutter can lag if a single logical line is very
  long. **Syntax highlighting** (round 22) covers the HTTP start line, header names/values and
  JSON bodies in Pretty/Raw; non-JSON bodies are plain, there is no HTML/XML/form highlighting,
  highlighting is an overlay (not a full code editor), textarea text is transparent while
  idle and switches to opaque plain text on focus/Find to keep editing and selection visible;
  token colors are light/dark themed. **Editable Hex** (round 23) edits UTF-8 text bytes only
  (byte pairs; invalid hex / non-UTF-8 / malformed HTTP rejected inline, draft unchanged); the
  editable view has no offset/ASCII column (read-only hex dump still does), supports Ctrl+F to
  Raw, and is not binary-safe for arbitrary non-UTF-8 payloads. Still no per-message Notes tab,
  non-HTML Render formatting, or automatic gzip/br Pretty decompression.
- **WebSockets**: interception/editing covers only **unfragmented** text/binary data messages;
  fragmented messages and control frames pass through un-intercepted. While a message is held
  its connection pauses (one in-flight per direction); held messages live in memory and are lost
  if the app closes; binary payloads are edited as Base64. **Send message…** is a one-shot
  replay on a fresh direct connection (not the captured socket; the exchange is not recorded);
  there is no interactive WebSocket Repeater, no reusable connection; WebSocket Match & Replace
  covers only unfragmented **text** messages (binary/fragmented untouched; rewritten payloads
  re-framed + Edited), and
  WebSocket messages are also listed read-only in Logger → WebSocket messages (direction filter/search/detail/jump to history); editing, interception and sending remain in WebSockets history. Control
  frames (ping/pong/close) are forwarded but not recorded; only text/binary data messages are
  captured. Fragment reassembly is supported; frames >64 MiB abort the relay. `permessage-deflate`
  is not negotiated (client extension offer is stripped), so compressed extension payloads are
  never produced; non-negotiated extensions are not supported. History keeps the newest 1,000
  messages, filters apply client-side; listener port recorded from the actual listener; no
  export/import.
- **Decoder** covers 21 text-friendly operations; gzip/deflate/zlib **encode** is limited to gzip
  (raw deflate/zlib only decode); binary results are shown as Base64 and cannot be fed directly
  into another op except by using the Base64/hex text representation. **Comparer** diff is
  LCS-based with a 1,500-item cap per side for lines/words (larger inputs return an explanatory
  error; Hex still works); Semantic mode just pretty-normalises JSON and compares lines — it
  does not ignore object key order or array ordering, and non-JSON falls back to lines. Hex mode
  shows byte lengths/offset/ranges and first 256 bytes; no inline hex editor.
- **Theme:** Light is the screenshot-matched default; Dark is a comfortable inversion covering the
  main surfaces (some less-used controls may still show light accents), and Follow OS follows the
  OS preference. Theme is stored per app (localStorage), not per project. **Quick Search** is a
  client-side fan-out over existing bindings (flows via backend query up to 80 hits, all saved
  Repeater tabs, Organizer items, saved attacks, local commands, decoder hints) — it is not a
  global index over flow bodies beyond the backend query, does not search scanner issues/WS
  messages, has no saved searches or custom search types, and command actions are a fixed set.
  **Command Palette** command list is fixed (no user-defined commands/hotkey editor yet).
- **Native desktop shell** (round 12): native menu is a fixed set of File/Edit/View/Actions/Help
  items without custom menu accelerators (the in-page Ctrl+K / Ctrl+Shift+K hotkeys remain);
  About is a UI alert rather than a native about box; only one window is supported (no
  multi-window/detachable tabs); there is no tray icon, title-bar action strip, window-opacity/
  always-on-top persistence or project backup/export/import yet. Window state (position, size,
  maximised) is app-level, debounced on move/resize and saved again on close; saved state on a
  removed monitor is sanitized back to centered/valid size. Native menu click routing was
  verified through the same Go event path (`DispatchMenuAction` → `dkproxy:menu`); physical
  OS-menu clicking was not UI-automated (CUA unavailable), while real native window move/
  resize/restart and single-instance launches were verified with Win32 window checks.
- **Cross-platform (round 26; refreshed round 30, P7 and redesign R1–R4): Linux amd64 validated
  in WSL2 (Kali Rolling, x86_64, Go 1.26.0, Node/npm, gcc, GTK 4.24.1, WebKitGTK 6.0 2.52.6,
  libsoup 3.8.1).** R4 refresh (2026-12-18) from the orange/white redesign source (stale
  Collaborator files removed from the WSL sync target): `go test ./...` → **74/74 pass** (Go
  source unchanged; cached valid), `go vet` clean; frontend Vite build (361.46 kB JS) +
  `go build -tags production` → `bin/linux-amd64/dkproxy-linux-amd64` (ELF 64-bit, **25,041,640
  bytes**, SHA-256 `18776e46…54492`) and `go build -tags server` → `dkproxy-server-linux-amd64`
  (**24,766,376 bytes**, SHA-256 `5f6dad6c…7e0145`). The Linux server-mode binary ran headless on
  `127.0.0.1:19246`: `GET /` → HTTP 200, `<title>dkproxy</title>`; the Windows host reached it via
  WSL localhost and Playwright `ui-desktop-repeater-tabs-smoke.cjs` passed all 9 steps against
  the **Linux** server. (R3: same sizes, hashes `f5af3104…`/`49c7535a…`; R2: 25,037,520 /
  24,762,280 B; P7: 76/76 tests, 25,649,080 / 24,802,592 B.) The Linux GUI binary started but
  **no native window was verified under WSLg** (GTK application registration / EGL Zink failures
  in this headless WSLg environment), so Linux GUI runtime, tray/menus and packaging remain
  unverified. macOS: the arm64 server build ran headless on an Apple-silicon Mac mini
  (macOS 27.0.1, M4 Pro) on 2026-12-31 — `--version`, `--help`, `--server 127.0.0.1:19247` →
  `GET /` 200 — and the desktop `.app` bundle ran on the same Mac on 2026-12-22 (see
  `docs/CROSS-PLATFORM.md`). Artifacts: `bin/linux-amd64/`,
  evidence logs/hashes/scripts: `../../report/linux-validation/`; see `docs/CROSS-PLATFORM.md`
  and the CI workflow template. Final delivery/objective checklist:
  `../../report/FINAL-DELIVERY.md`; redesign plan: `../../report/open-suite-ui-redesign-plan.md`.
