# dkproxy desktop (Wails v3 + Go)

A **desktop-only** interception workbench for **Windows, macOS and Linux**: Go backend, Wails
v3 native WebView shell (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux), and an
embedded HTML/CSS/JS workbench. There is **no web server / browser UI** in the shipped app and
no bundled Chromium: use your normal external browser with the dkproxy proxy listener.

This is the Go/Wails implementation requested after the Rust/Tauri plan. **Wails v3 is a Go
framework and does not host a Rust backend**, so per the user's decision the Phase-1 backend was
ported to Go. The earlier Rust web implementation in `..\..\dkproxy` remains untouched as
reference; the desktop app does not use it.

## Current status (2026-12-17)

**Phase 1 MVP + Phase 2 tabs (Logger, Organizer, Target site map/Scope, Dashboard) + depth slices
(HTTP Match & Replace; Repeater tab groups with sequence/parallel group send; Intruder payload
generators, saved attacks, resource pools, redirects/retries; Decoder and Comparer tabs ported
from the legacy toolset; WebSocket proxy capture + history + **interception/editing**; **Scanner tab with 28
checks, issues triage, reports and scan runs — per-check selection, cancel, run deletion, filtered export**; **Quick Search / Command Palette and
light/dark/system theme**; Target path-level site map with issue badges; **Crawl paths discovery + crawler fetch**; **Repeater cancel,
session history, tab notes, duplicate/close-others tab management, group manager and single-connection group send**; **Logger WebSocket messages mode + column chooser, saved filter presets and filtered CSV/JSON export**; **Open Suite UI redesign R1–R4 (2026-12-18, pass closed): orange-and-white palette, Open Suite-style title/menu row, white top-level tab strip that wraps on small windows (audited at 1100/800/620/460 px), 29 px status bar with memory meter, View/Help menus, Dashboard task cards + Summary/Issues/Event log tabs (stacked layout audited at 620 px), Target inner order Site map/Scope/Issues with issue definitions, Sequencer Live capture/Manual load/Sequencer settings tabs, Logger capture/view info strip, wrapping pill inner tabs; Collaborator and Discover removed** (earlier parity P1–P7 — Sequencer, Locator, engagement PoCs, New scan wizard/profiles — remains; see `report/open-suite-ui-redesign-plan.md`); message editor **Pretty/Raw syntax highlighting**, **editable Hex**, find bar + raw line numbers; **native app menu,
window geometry persistence and single-instance lock**; **Intruder auto-pause, Pause/Resume and
Stop, persisted run history + saved-attack import/export + attack tabs**; **Match & Replace request parameter-name/value + JSON key/value + cookie name/value rules, rule export/import and inline regex validation, WebSocket text Match & Replace**; **WebSocket Send message / one-shot replay**) — built, tested,
Windows executable verified; Linux amd64 build + native Go tests (57/57) validated in WSL2 and refreshed at round 30 (GUI runtime not yet verified); macOS not yet built. Final round-30 audit: 31/31 Playwright smokes, 57/57 Go tests; final delivery summary in `../../report/FINAL-DELIVERY.md`.** See
[implementation status](../../report/desktop-go-implementation-status.md) for full evidence and
gaps. Implemented:

- **Proxy** — HTTP forwarding and HTTPS `CONNECT` MITM with a local ECDSA CA; history capture to
  the project DB; request/response **Intercept** (edit, Forward, Drop, Forward all, Drop all);
  HTTP history table with method/scope filters, search, detail panes, Inspector, notes/highlight,
  context menu, Send to Repeater, Copy as curl. **Match and replace** subtab: ordered HTTP
  first-line / header / body rules for requests and responses (regex or literal, enabled,
  comment, move up/down, in-scope-only), plus **request parameter-name / parameter-value** rules
  for decoded URL query parameters and `application/x-www-form-urlencoded` request bodies
  (changed components re-encoded; untouched parameters keep raw encoding), applied to Proxy
  and Repeater/Intruder traffic.
  **Request cookie name / value** rules rewrite pairs in the `Cookie` request header (raw,
  no URL-decoding; untouched pairs keep original formatting); **Response Set-Cookie name / value**
  rules rewrite only the leading `name=value` pair of each `Set-Cookie` response header, preserving
  attributes (`Path`, `HttpOnly`, `Max-Age`, `SameSite`, …) and handling multiple headers
  independently.
  **Request / Response JSON name / value** rules rewrite object keys and string values at any
  depth in `application/json` / `+json` bodies (arrays traversed; numbers/booleans/null
  preserved; changed bodies re-encoded compact with sorted keys, untouched bodies stay raw).
  The rules table validates regex patterns inline (Go RE2 error shown; invalid rules still
  skipped at runtime); **Export…** writes non-empty rules + in-scope flag as versioned JSON and
  **Import…** validates, appends new rules, skips exact duplicates and keeps the existing
  in-scope flag when the file omits it.
- **Message editor** — Pretty / Raw / Hex / Render tabs; editable in Intercept/Repeater/Intruder
  raw+pretty views; Inspector side panel (request attributes, query params, cookies, request and
  response headers). **Find bar**: Find button in every message pane (or `Ctrl+F` inside a
  textarea) opens an in-message search with match counter (`1/7`), Next/Prev (`Enter` /
  `Shift+Enter`), **Aa** case toggle, `Esc` to close; finding from Hex/Render switches to Raw;
  matches are selected and scrolled into view; short selected text seeds the query. **Line
  numbers** in the Raw view (gutter syncs with vertical scroll, updates while editing; Pretty
  view intentionally has no gutter because wrapped lines would misalign).
  **Syntax highlighting** in Pretty/Raw panes (read-only and editable): a synced overlay colors
  the HTTP start line, header names/values, and JSON body keys/strings/numbers/booleans/null;
  the textarea shows normal opaque text while focused (or while Find is open) so editing,
  caret and selection stay visible, and the overlay returns when idle. Scroll sync (both axes)
  and dynamic right padding for vertical scrollbars keep wrapped Pretty lines aligned.
  **Editable Hex** in editable panes (Intercept/Repeater/Intruder): the Hex tab shows a
  textarea of UTF-8 byte pairs (16 per line, whitespace ignored) with a live status line;
  valid edits update the draft (visible in Pretty/Raw and used by Send); invalid hex, odd
  digits, non-UTF-8 bytes or malformed HTTP are reported inline and not applied; read-only
  panes keep the formatted hex dump with offsets/ASCII.
- **WebSockets** — `ws://` and `wss://` (through CONNECT MITM) proxying on the same listener:
  HTTP Upgrade relay, raw RFC 6455 frame forwarding both ways, fragmented text/binary message
  reassembly, ping/pong/close forwarded but not recorded; `permessage-deflate` is not negotiated
  (extension offer stripped) so captured text stays readable. Text and binary data messages are
  stored per project in `ws_messages`. **Proxy → WebSockets history** subtab: table (#, URL,
  Direction To server/To client, Edited, Length, Notes, Time, Listener port), live refresh,
  direction and search filters, Clear all, Delete; detail with **Pretty / Raw / Hex** payload
  viewer, JSON pretty-print, Inspector (message attributes, top-level JSON fields, notes), notes
  editing/copy payload. Capture honours the Logger on/off toggle. **WebSocket interception**:
  toolbar toggles **Intercept client→server** / **Intercept server→client** (saved per project).
  Unfragmented data messages in an intercepted direction are held before forwarding in a
  **Held WebSocket messages** panel: pending queue, payload editor (binary as Base64), Forward,
  Drop, Forward all, Drop all; the connection stalls until each message is resolved. Edited
  payloads are re-framed with correct masking and captured with **Edited ✓** and the new
  payload; dropped messages are neither forwarded nor recorded. Fragmented messages pass
  through un-intercepted. **Send message…** opens a one-shot replay dialog seeded from the
  selected captured message (URL, opcode, payload — binary as Base64), editable payload,
  timeout (200–10000 ms, default 1500) and max responses (1–50). The backend opens a fresh
  direct `ws`/`wss` connection (TLS honours VerifyUpstream, SNI = host), validates the
  Sec-WebSocket-Accept handshake, sends one masked message and collects data messages
  (fragmented responses reassembled; ping gets a pong; close ends reading), then closes.
  The dialog shows sent opcode/bytes, response count, duration, timed-out note and each
  response (#, opcode, bytes, time, text or Base64 payload); errors (bad URL, rejected
  handshake, TLS verify failure, invalid Base64) appear inline. The replay does not reuse the
  captured connection and is not appended to WebSocket history. **WebSocket Match & Replace**
  rules (WebSocket to server / to client text) rewrite unfragmented text messages both ways:
  changed payloads are re-framed with correct masking, flagged Edited ✓ and stored rewritten
  in WebSockets history/Logger; binary and fragmented messages are untouched; in-scope-only
  honours Target → Scope. No interactive WebSocket Repeater or replay-in-place yet.
- **Repeater** — tabs (persisted per project, optional **group** with colour dot), target
  scheme/host/port, Send, follow redirects, in-memory cookie jar, response display, Inspector.
  **Send group** runs all tabs in the current group in **sequence** or **parallel** (separate
  requests; connection reuse handled by Go's transport) and reports per-group success/errors.
  **Send group → single conn** sends all tabs in the group sequentially over **one persistent
  HTTP/1.1 connection** (raw Go client): every member must share scheme/host/port; Match &
  Replace still applies; each tab receives its own response, status, session history and a
  persisted `repeater` flow. Redirect following, the cookie jar, cancellation and HTTP/2 are
  not used; if the server closes the connection, remaining tabs are marked not sent (HTTP 502)
  without reconnecting; a per-tab custom Host header is overridden by the target.
   **Tab management**: toolbar **Duplicate** / **Close others**, and right-click a tab for
   **Duplicate tab / Rename tab… / Close tab / Close other tabs / Close tabs to the right**.
   **Groups…** opens a group manager listing each non-empty group with its auto colour dot and
   tab count; rename a group (merging into an existing same-name group) or clear it across all
   member tabs with immediate persistence.
  **Cancel** (button next to Send) aborts all in-flight Repeater requests via Go request
  context cancellation — a single send or a parallel group; canceled requests return promptly,
  are not saved to Logger and do not replace the tab's previous response. Each tab keeps a
  **session response history** (up to 12 responses, newest first): a History select in the
  toolbar switches the response pane/Inspector between current and old responses; history is
  not persisted across reload. **Tab notes** are editable in the toolbar and persisted with
  the tab (project DB `repeater_tabs.notes`). Ctrl/Cmd-style double-click still renames tabs;
  groups and colour dots are persisted.
- **Intruder** — Sniper, Battering ram, Pitchfork, Cluster bomb; payload sets of type Simple
  list, Runtime file, Numbers, **Case modification, Character frobber, Character blocks, Dates,
  Brute forcer, Null payloads** (Custom iterator / Character substitution / Recursive grep /
  Illegal Unicode / Username generator are listed disabled — not yet implemented); processing
  rules (prefix/suffix/replace/regex_replace/url_encode/base64_encode/upper/lower/trim);
  concurrency, delay, max requests, follow redirects, retries + retry delay, grep
  match/extract, record results as flows. **Saved attacks** (name, request, payload sets,
  processing, options) are persisted per project, reloadable from the toolbar and deletable.
   Saved attacks can be **exported** to a versioned `dkproxy-intruder-attack` JSON file and
   **imported** from JSON (validated; imported duplicates get a unique `(imported n)` name).
   **Run history**: every completed/stopped/error run is persisted per project (newest 50) with
   its results; a Run history selector loads any saved run, the newest run is restored
   automatically on reload, and starting a new attack clears restored rows before showing new
   results.
  **Attack tabs**: multiple attack workspaces in one Intruder view (in-memory) — each tab has
  its own request template, payloads/processing/options, saved-attack selection and results;
  `+ New attack` adds a blank default tab, clicking switches (capturing the current draft/config),
  double-click renames, `×` closes with confirmation (last tab cannot be closed); saved attacks
  and run history remain global/persisted.
  **Resource pools** (max concurrent, fixed/random delay, throttle status codes with 1 s
  back-off) are persisted per project, selectable per attack, editable/creatable in the UI and
  override concurrency/delay when selected. Task runs still recorded in Dashboard; results table
  as before. **Pause / Resume / Stop:** while an attack runs, Pause stops new requests (already
  in-flight requests finish), Resume continues, Stop skips unsent requests and returns only the
  completed results (`Stopped`, `Completed` fields; status e.g. `2/5 request(s) · stopped`).
  **Auto-pause on grep match** pauses when a result matches any Grep – match regex; **Auto-pause
  on error / 5xx** pauses on a network error or HTTP ≥ 500. The paused banner shows the reason
  (e.g. `grep match at request #2: PAUSE_HERE`), completed results can be reviewed, and both
  options are sent in the attack options and included in saved attacks. Requests are dispatched
  by an ordered worker pool (concurrency 1 = strict plan order; with higher concurrency some
  already in-flight requests may finish before the pause takes effect).
- **Sequencer** — test how random a sample of session tokens is. **Inner tabs (R3)**: **Live
  capture · Manual load · Sequencer settings** (Live capture default; tabs wrap when narrow).
  **Manual load**: paste tokens one per line (blank lines ignored); options to decode Base64 first (tolerant URL-safe/unpadded; invalid
  tokens stay text with a warning), ignore tokens deviating by ±N chars from the most common
  length, pad short tokens to the longest with a character or 2-digit hex byte; random demo sample
  (120 Base64 tokens); Copy report; Analyze now; Shortcut to Sequencer settings. **Live
  capture**: repeat one HTTP request (GET/POST/etc., optional headers/body, count ≤500, delay ms)
  directly — not via the proxy, not recorded in history — and extract a token from each response
  body with a regex (group 1 or whole match). On success it switches to Manual load, shows the
  capture status callout and runs the analysis automatically. **Sequencer settings**: same
  token-handling options plus the numbered 10-test battery with explanations and Open Settings →.
  **Report**: verdict (good / review / poor) + pass/review/fail/info counts; token count, lengths,
  usable bits (capped at 20,000), bytes, distinct bytes, Shannon entropy per byte (max, ratio),
  estimated bits/token + grade, reliability; **10 tests** — Shannon entropy, transitions, FIPS
  140-2 monobit / poker / runs (intervals applied to 18k–22k-bit samples) / long run, chi-square
  bit uniformity, lag-1 serial correlation, spectral FFT, gzip compression ratio — each with
  calculation detail; character-frequency bars. The test battery is fixed (all 10 always run on
  the prepared sample). Statistical tests can find patterns but cannot prove randomness; manual
  sample is in-memory only. Tabs are a pure frontend restructure — the Go analysis/capture
  bindings are unchanged.
- **Decoder** — 21 operations: URL/HTML encode-decode, Base64/Base64URL encode-decode (tolerant
  padding), hex encode/decode, gzip encode/decode, raw deflate/zlib decode, JWT decode
  (header/payload pretty, signature marked unverified), JSON pretty-print, SHA-256/SHA-512,
  upper/lower/reverse. Smart input hints (JWT/Base64/hex/URL/HTML) as clickable suggestions;
  binary outputs are shown as Base64; Ctrl+Enter apply; Output → Input, Clear, Copy; errors
  shown inline.
- **Comparer** — modes **Lines**, **Words**, **Semantic (JSON)** (pretty-normalises both sides
  before diffing; falls back to lines with note if not JSON) and **Hex** (byte length, differing
  byte count, first difference offset, up-to-50 differing ranges, first-256-byte hex previews).
  Lines/Semantic render a side-by-side row diff with add/delete highlighting; Words renders an
  inline token diff; summary shows added/removed/unchanged/difference counts. **Load A/B from
  captured responses** via selects populated from project flows; Swap, Clear, live re-run on
  mode change.
- **Projects** — new project, open existing folder (native dialog), recent-project menu,
  auto-save; every flow / Repeater tab / setting is stored in `<project>\dkproxy.db` (SQLite,
  pure-Go driver); CA in `<project>\ca\`. Reopening a project or the app restores the work.
- **Settings** — proxy host/port (listener restart), intercept toggles, scope globs, upstream TLS
  verify, CA path/PEM preview, Export CA certificate, external-browser setup hint.
- **Logger** — all-tools traffic log (Proxy / Repeater / Intruder / Crawler) with an **HTTP flows | WebSocket messages** switch. HTTP mode: tool, method and hide-non-GET/HEAD view filters; search; Logging on/off capture toggle; columns Time, Tool, Method, Host, Path, Query, Params, Status, Length, ms, Comment; Pretty/Raw/Hex/Render detail + Inspector; Send to Repeater/Organizer; Copy as curl. **WebSocket messages** mode lists the project's captured WS messages read-only (same store as Proxy → WebSockets history): #, time, direction, URL, opcode, length, edited, notes; direction filter (to server / to client), search, Logging toggle, Refresh; selecting a row shows direction/opcode/length/time/URL/notes and the payload (text, or binary UTF-8/Base64 note + Base64), Copy payload, and **Open in WebSockets history** (jumps to the same message there). **HTTP depth**: **Columns…** opens a chooser for the 11 HTTP columns (Time, Tool, Method, Host, Path, Query, Params, Status, Length, ms, Comment; at least one must stay visible; saved per project); **Saved filter** stores named presets of mode/tool/method/search/hide-non-GET/WS-direction, applies and deletes them from the toolbar; **Export CSV… / Export JSON…** export exactly the current filtered rows (HTTP flows or WS messages) as CSV (quoted cells with bodies/headers) or JSON envelope (`exportedAt`, `kind`, `count`, rows) through a native save dialog.  (R4: Open Suite-style capture/view info strip above the filters — capture state/tools and current tool/search/direction/non-GET view state.)
- **Organizer** — Inbox + custom collections; item statuses (New / In progress / Postponed /
  Done / Ignored); notes, highlight, search, status/collection filters; detail snapshot with
  message editor + Inspector; Send to Organizer from HTTP history/Logger/Target; Delete; Send to
  Repeater. Items and collections are stored in the project DB.
- **Target** — **Site map** with a **host → folder → endpoint path tree** (collapsible hosts/
  folders, per-node flow counts, method badges; clicking a folder shows all flows under its
  prefix, an endpoint shows exact-path flows; host row shows the whole host). Contents table
  adds an **Issues** column; filters Hide 4xx / static files / non-GET; selected row →
  request/response detail + Inspector. Scanner issues are joined by host+path: `!N` badges on
  host/folder/endpoint nodes and contents rows, summary count, and **"Issues !N" button** in the
  detail toolbar that jumps to Scanner → Issues filtered to that path. **Scope** sub-tab:
  editable include/exclude full-URL glob tables saved to project settings (applies to future
  capture/intercept scope). **Crawl paths** sub-tab: discovers same-origin paths from captured
  responses (HTML href/src/action/poster/data-url, quoted /paths in HTML/JS/JSON/text,
  Location redirects), marks each path requested/not by exact path+query, lets you **fetch
  unrequested** paths (up to 25 per click; GET direct, flow source `crawler`, discovers further
  paths from new responses), **Send to Repeater**, refresh; external origins ignored. HTTP
  history shows **Proxy-only** flows; Logger shows all tools including Crawler.
- **Scanner** — lean high-signal scanner ported from the legacy toolset: **14 passive checks +
  14 active probes** (28-check catalogue). Passive analyses all captured flows (HSTS/CSP/XCTO/
  frame/referrer/permissions headers, cookie flags, sensitive cache-control, stack/SQL error,
  server banners, directory listing, source maps, secret patterns, CORS wildcard). Active runs
  bounded probes (≤200 requests) only against an explicitly supplied target that passes scope:
  CORS origin reflection/null origin, forwarded-host reflection, exposed `.git`/`.env`/backup/
  API-doc files, reflected HTML injection, SQL error signatures, path traversal, CRLF header
  injection, open redirect, TRACE, OPTIONS risky methods. Sub-tabs **Scan** (passive button,
  target URL / load from captured flow, max requests, **active-check checklist** — 14 checks,
  Select all / Select none, at least one required, subset sent to the backend — **Cancel**
  for a running active scan, recent scan runs with **Delete**), **Issues** (severity/
  check/search filters, evidence/description/remediation/references detail, triage status
  New/Confirmed/False positive/Fixed, delete/clear, **filtered CSV & HTML report export** via
  native save dialog) and **Checks** (catalogue). Issues are deduplicated by fingerprint, persisted in the
  project DB and counted in the bottom dock ("All issues") and Dashboard card. Passive and
  active runs are recorded as scan tasks on Dashboard (canceled runs get status `canceled` and
  keep partial issues; run deletion keeps issues/tasks). Honest scope: no crawling, JS taint
  analysis, OAST/collaborator, plugins, or BChecks.
- **New scan wizard (profiles)** — Dashboard → **New scan** opens a 3-step modal: (1) target
  URL prefilled from the latest captured flow with clickable recent-capture chips; (2) profile
  cards — **Lightweight** (14 passive checks only, no target/requests), **Fast** (passive + 4
  quick active probes: CORS origin reflection, open redirect, HTTP methods, TRACE; max 40),
  **Balanced** (passive + 8; max 80, default), **Deep** (passive + all 14 active; max 160),
  **Custom** (14-check active checklist, Select all/none, passive always runs; zero active =
  passive-only, no target), Max active requests; (3) review (target, passive/active counts,
  active titles) → Start scan. Running view: spinner, elapsed seconds, Cancel scan (active
  checks). Result: verdict (finished/canceled/error), stats for new/passive/active issues,
  requests, flows, total; View issues → Scanner, Scan again, Close. Target validation returns to
  step 1; Esc/backdrop close when idle; tab change closes. Active plans require a valid http(s)
  target and respect the existing scope rules. A run records a passive scan + task and (when
  active) an active scan + task as before. Limits: fixed check subsets (not ZAP strength/
  threshold tuning), no per-check/live page progress, no pause, no Scanner-tab launcher.
- **Dashboard** — project/proxy/flows/issues/pending-intercept cards; persisted Tasks table
  (Intruder attacks, passive scans and active scans recorded automatically with kind, status,
  counts, timestamp); task filter, delete/clear, Open Intruder / Open Scanner; quick actions
  (New Intruder attack, New Repeater tab, Projects…).
- **Locator** — search the project's captured traffic (newest 2,000 flows) for **Text**
  (literal or Go RE2 regex, case-insensitive unless Match case, request headers/body and
  response headers/body parts, Invert returns flows with no match, In scope only, hit limit
  1–500 default 200) or extract **Comments** (HTML `<!-- -->` / block `/* */` / line `//` from
  responses), **Scripts** (external `<script src>` URLs + inline script bodies),
  **References** (href/src/action/formaction/poster/data-url, CSS `url(...)`, absolute URLs)
  and **Parameters** (query pairs, Cookie pairs, form-urlencoded fields, JSON keys/scalars;
  pattern optionally narrows extracted items). Results: per-flow hit count + first ≤20 match
  snippets, preview, flow metadata; select a hit to see all snippets and **Open flow →** in
  Proxy history (or Logger for non-proxy sources). Hits table + detail; empty/error states;
  state kept across tab switches. Limits: newest 2,000 flows, no live/watch/saved searches,
  2 MiB body inspection cap, regex-based extraction heuristics (no full HTML/JS parser), URL
  not searched in Text mode, no multipart/XML parameters; non-text matches capped at 20/flow.
- **Engagement PoCs** — right-click a flow in HTTP history (or use the detail buttons in HTTP
  history / Logger) for **CSRF PoC** or **Clickjacking PoC** in a modal. CSRF: GET and
  form-urlencoded/multipart POSTs become a self-submitting HTML form (query/body pairs as
  hidden inputs; multipart text fields; file parts noted as comments); other methods/bodies
  (JSON/XML/plain text/PUT/PATCH/DELETE) become a `fetch()` PoC (no-cors, credentials include,
  Content-Type, JS-safe body); Auto-submit toggle; Copy HTML / Save HTML… (native dialog).
  Clickjacking: target URL (prefilled from the flow), opacity 0–100, offset X/Y, decoy text →
  iframe overlay page (escaped, clamped) with framing note. Esc/close/tab change closes; mode
  label shows form-get/form-post/form-multipart/fetch/iframe overlay. Limits: PoC is a
  reproduction helper not a verdict (SameSite/CSRF tokens/Origin/CORS may block); no multipart
  file recreation, no custom fetch headers besides Content-Type, no open-in-browser button; only
  stored flows (history/Logger).
- **Shell (redesign R1)** — orange-and-white Open Suite-style flat desktop UI: 36 px
  title/menu row (orange mark, `Project: name`, `View`, `Help`, centred `dkproxy — project`,
  proxy state, Search, command palette, theme, settings), **white top-level tab strip** with
  natural-width tabs that **wrap onto extra rows when the window is narrow** (never hidden or
  clipped), selected tab page fill + 3 px orange underline, **29 px white status bar** with
  Event log / All issues / Flows links and Memory + orange memory meter; View/Help menus; min
  window 620×560. Tool tabs in order: Dashboard, Target, Proxy, Scanner, Intruder, Repeater,
  Sequencer, Decoder, Comparer, Logger, Organizer, Locator, Settings (Collaborator and Discover
  removed; Agents/Extensions not added — no backend; Settings stays a tab). Inner sub-tabs and
  Repeater/Intruder pill tabs also wrap; Dashboard is a split view: left Tasks pane (cards,
  `+ New scan`, filter/clear) and right selected-task view with **Summary / Issues / Event log**
  tabs (Issues table opens an issue in Scanner; Event log newest-first), plus task actions. Target
  tabs are **Site map / Scope / Issues / Crawl paths**; Issues lists the 28 check definitions
  with a live filter and Open Scanner → Issues. Design, licensing and assumptions:
  `report/open-suite-ui-redesign-plan.md`. **Quick Search (Ctrl+K, topbar box)** searches flows (backend full-text up to 80
  hits), Repeater tabs, Organizer items, saved Intruder attacks, commands and decoder suggestions
  (JWT/Base64/Base64URL/hex/URL/HTML); scope chips All / Flows / Repeater / Organizer / Saved
  attacks / Commands; keyboard ↑↓/Enter/Esc; clicking a result opens it in the matching view
  (proxy flow → HTTP history selected; other flow → Logger; Repeater tab → selected; Organizer
  item → selected; saved attack → loaded; decode hint → Decoder applied). **Command Palette
  (Ctrl+Shift+K, topbar ⌘)** runs navigation commands (all tabs, HTTP/WebSocket history,
  match/replace, issues), New Repeater tab, toggle request interception, toggle theme, run
  passive scan, and project menu. **Theme** Light (screenshot-matched default) / Dark / Follow
  OS, stored as a user preference (localStorage), selectable in Settings → User interface,
  cycled by the topbar ◐ button or palette command. **Native desktop shell** (Go): an OS
  application menu (**File** — project menu, settings, quit; **Edit** — undo/redo/cut/copy/paste/
  select-all roles; **View** — every main tab and Proxy sub-view; **Actions** — Quick Search,
  Command Palette, New Repeater tab, toggle request interception, run passive scan, toggle theme;
  **Help** — About dkproxy), routed through the `dkproxy:menu` Wails event to the same command
  implementations as the Command Palette (plus `ui:quicksearch` / `ui:palette` / `ui:about`).
  Window geometry (x, y, width, height, maximised, hasXY) is saved to
  `%APPDATA%\dkproxy\window-state.json` on move/resize/maximise/close (debounced; last normal
  bounds kept while maximised) and restored on next launch (centered if no valid state).
  A single-instance lock (`com.dkproxy.desktop.workbench`) makes a second launch exit and
  restore/focus the existing window.

**Next (depth / parity, not yet implemented):** Scanner depth (crawl, JS analysis, OAST, plugins);
Repeater reopen-closed-tab history, group colour picker/filter, per-tab settings; WebSocket
Repeater and fragmented-message interception; Intruder remaining payload
generators (Custom iterator, Character substitution, Recursive grep, Illegal Unicode, Username
generator) + store-request/response flags + redirection policy list + per-tab persistence;
Match & Replace multipart/form-data + response form/query parameter rules, parameter filters;
deeper crawl semantics (JS-rendered links, form/JS execution, crawl scope/config)
and per-URL issue panels, Dashboard live-crawl tasks; message-editor notes tab, response Pretty
decompression, HTML/XML/form-body highlighting, binary-safe hex; Organizer depth (drag/drop,
explicit collection delete, bulk move); Logger memory/size limits and opcode/edited WS filters;
native tray, multi-window, user-defined hotkeys; macOS build and Linux GUI runtime validation;
packaging/signing.

## Full-clone round 1 — full 16-tool set (2026-12-18)

User decisions: full Open Suite tab set · orange-and-white with exact Open Suite layout · pure Go
reimplementation in Wails · UI parity first, backend tool-by-tool. Plan, tool matrix and next
rounds: `../../report/open-suite-clone-parity-plan.md`.

- **17 tab entries** in Open Suite order: Dashboard, Target, Proxy, Scanner, Intruder, Repeater,
  **Collaborator**, Sequencer, Decoder, Comparer, Logger, Organizer, **Agents**, Locator,
  **Extensions**, **Discover**, Settings.
- **Collaborator restored** — frontend (listener card, payloads, interactions, detail, auto-poll)
  and Go backend (listener, token minting, SQLite interactions, Shutdown hook) + its 8-step
  smoke back in the suite.
- **Discover restored** — hero, 14 tool cards, getting started, and refreshed "In this build /
  Next / not yet cloned" roadmap.
- **Agents (new, working MCP server in pure Go)** — `agents.go`: loopback HTTP JSON-RPC 2.0 at
  `/mcp`; per-agent bearer tokens (hashed at rest, shown once), pause/all-paused, rotate/delete,
  server start/stop with port, connect config/curl snippets, call record. Tools:
  `dkproxy_status`, `dkproxy_list_flows`, `dkproxy_get_flow`, `dkproxy_list_issues`,
  `dkproxy_run_passive_scan`.
- **Extensions (new)** — `extensions.go`: project library of scripts, custom-check definitions
  and templates with enable/disable/edit/delete; five extension points (one available, four
  planned). Java jar extensions are not loaded in this pure Go app — stated in the UI.
- **Bindings** 115 methods / 72 models. **Go tests 79/79** (Windows + Linux). **Playwright
  38/38** smokes incl. new `ui-desktop-agents-extensions-smoke.cjs`. **74 PNG screenshots**.
- **Artifacts:** `bin\dkproxy.exe` 19,345,408 B, SHA-256
  `90d7122ed8b000d5b20e27a60558e4a03aa187a4b73f5b0cbee068ca1ad5fe4f`; Linux ELFs 25,827,728 /
  24,987,008 B; assets 409.34 kB JS / 101.04 kB CSS.

## Clone round 2 — Scanner rule policy (2026-12-18)

Open Suite's Scanner opens on two rule tables, not a scan launcher. Scanner now has four inner
tabs: **Passive rules · Active policy · Issues · Scan** (default **Passive rules**).

- **Passive rules (14):** Enabled checkbox, ID, Rule, Severity, Threshold select per row; filter
  + Clear; Enable all / Disable all / Threshold low / medium / high / default / Refresh;
  summary "N of 14 passive rules enabled"; disabled rows dimmed.
- **Active policy (14):** Enabled checkbox, ID, Rule, Severity, Strength, Threshold per row;
  filter + Clear; Enable all / Disable all / Reset defaults / Refresh; summary "N of 14 active
  rules enabled".
- **Policy is real Go backend state** (`scan_rules.go`): SQLite table `scan_rule_policy`;
  bindings `GetScanRulePolicy`, `SetScanRuleEnabled`, `SetScanRuleThreshold`,
  `SetScanRuleStrength`, `SetScanRulesEnabled`, `SetScanRulesThreshold`,
  `SetScanRulesStrength`, `ResetScanRulePolicy`. Thresholds DEFAULT/OFF/LOW/MEDIUM/HIGH (OFF or
  disabled = rule skipped; LOW/MEDIUM/HIGH = only findings at or above that severity reported).
  Strengths DEFAULT/LOW/MEDIUM/HIGH/INSANE scale the active probe budget (0.5× / 1× / 2× / 4×,
  cap 200 requests). Enabled policy is enforced in passive and active scans (disabled rules are
  never probed, even if ticked on the Scan tab). Changes persist with the project.
- **Tests:** 3 new Go tests (defaults/validation/persistence/bulk/reset, passive enforcement,
  active enforcement) → **82/82 Go tests**; new `ui-desktop-scanner-policy-smoke.cjs` (7 steps)
  → **39/39 Playwright smokes**. Scanner smokes updated to open Scan explicitly.
- **Artifacts:** exe **19,400,704 B**, SHA-256
  `ee40c10d5ade6704ed2aa64f2aa06b60628e98b9bb9309ee99097b6017c98787`; Linux ELFs 25,895,136 /
  25,052,704 B (`1f32c468…4b11` / `88999e1f…fcce`); assets 419.29 kB JS / 103.93 kB CSS; **77
  PNGs** (new `75-scanner-active-policy.png`, `76-scanner-active-policy-reset.png`,
  `77-scanner-policy-narrow.png`; `24-scanner-checks.png` refreshed).

## Clone round 3 — Extensions six tabs + Discover sub-tabs (2026-12-18)

**Extensions** now follows Open Suite's six sub-tabs: **Installed · Store · APIs · Custom scan
checks · Script library · Extensions settings** (default Installed; they wrap at 620 px).

- **Installed** — project library list/editor (name, kind, language, description, body), enable
  toggle, edit, delete, "+ New entry".
- **Store** — 9 bundled templates (4 custom checks, 3 scripts, 2 templates) with kind badge,
  description, language/version/author, code **Preview** and **Install**. Installing copies the
  entry into the library, marks it Installed and applies the current settings; duplicates are
  rejected; deleting an entry frees it in the Store again.
- **APIs** — "Extender APIs" docs + five extension points (Library entry available; onRequest,
  onResponse, scanCheck, uiTab planned).
- **Custom scan checks** — check-kind entries only; "+ New check" presets kind=check and the
  default language; notes the planned scanCheck → Scanner Passive rules link.
- **Script library** — script/template entries only; "+ New script" presets kind=script.
- **Extensions settings** — default language for new entries (javascript/go/text), "Enable new
  and installed entries automatically", pure-Go runtime note (no Java/Python/Ruby runtimes);
  persisted per project.
- **Backend:** `InstallExtensionTemplate`, `SaveExtensionSettings`; `GetExtensionsState` returns
  `store` + `settings` (bindings **125 methods / 76 models**); new `TestExtensionsStoreAndSettings`
  → **83/83 Go tests**; new `ui-desktop-extensions-tabs-smoke.cjs` (9 steps) → **40/40 Playwright
  smokes**. Agents/Extensions smoke updated for the tabs.
- **Discover:** two subtabs **Getting started | Roadmap** (default Getting started). Getting
  started keeps hero, 14 tool cards and steps; Roadmap shows "In this build" (incl. Scanner rule
  policy) vs "Next / not yet cloned". "Get started" always jumps back to the steps.
- **Artifacts:** exe **19,426,816 B**, SHA-256
  `95b5237cbc6f373161e05e86ccec0ce917e9f4aad06b87afef010d6a1f06e900`; Linux ELFs 25,925,896 /
  25,087,392 B (`b96dbce7…2af34` / `5653cc9d…0e65b`); assets 429.20 kB JS / 106.62 kB CSS; **80
  PNGs** (new `78-extensions-store.png`, `79-extensions-settings.png`, `80-discover-roadmap.png`).

## Clone round 4 — custom JSON scan checks execute (2026-12-18)

Extensions → Custom scan checks entries with language **json** are now match-rules evaluated by the
Go passive scanner on every captured response; findings appear in Scanner → Issues like built-in
checks (check id `custom-<extension id>`, family `custom`).

- **Rule format** (`custom_checks.go`): `{ "title", "severity", "confidence", "description",
  "remediation", "evidence"?, "match": {...} }`; all conditions in `match` are ANDed and at
  least one is required. Keys: status, method, urlContains, requestHeaderPresent/Missing,
  responseHeaderPresent/Missing, responseHeaderContains/Equals, contentTypeContains,
  bodyContains, bodyNotContains, bodyRegex. Unknown fields, bad JSON, invalid
  severity/confidence/regex and empty conditions are rejected with a clear error.
- **Bundled Store check templates are now working JSON rules:** missing nosniff, CORS wildcard
  with credentials, JWT `alg=none` in a response body, cacheable 200 JSON without Cache-Control.
  Install from Store → next "Run passive scan" runs them. JavaScript/Go check outlines still
  save as stored outlines and are not executed.
- **Execution:** custom checks run after the built-in passive checks; only enabled check entries
  are used; a broken rule is skipped so a scan never fails; issues receive the rule's
  title/severity/confidence/description/remediation and are deduped by fingerprint. Built-in
  checks and the R2 rule policy are unchanged; custom rules are not yet rows in Passive rules
  (their on/off switch is the Extensions enable toggle).
- **Save validation + UI:** saving an invalid JSON check shows the error, keeps the edited body
  in the editor and does not save; "json" is in the language choices; the Custom scan checks
  tab has a collapsible **JSON rule format** help block and shows the JSON rule in the detail
  preview.
- **Tests:** new `custom_checks_test.go` (3 tests) → **86/86 Go tests**; new
  `ui-desktop-custom-checks-smoke.cjs` (6 steps: Store install → rule help/preview → invalid JSON
  rejected with body preserved → capture CORS response through proxy → passive scan → custom
  finding in Issues + detail → reload persistence) → **41/41 Playwright smokes**.
- **Artifacts:** exe **19,445,760 B**, SHA-256
  `8d10f2d1b6bf34f4315a01fb706d4244508c6ea1de7e1debf102d2f5e1198834`; Linux ELFs 25,947,120 /
  25,107,952 B (`417ae7d2…301ac` / `9d3d055d…048d0`); assets 430.29 kB JS / 107.34 kB CSS; **82
  PNGs** (new `81-custom-check-rule.png`, `82-custom-check-issue.png`).

## Clone round 5 — Organizer parity + custom checks in the rule policy (2026-12-18)

**Organizer (Open Suite-style extras):**
- Collection search in the left pane; **Tool** filter (All tools / Proxy / Repeater / Intruder /
  Crawler); **Len** and **Time** columns added; combined filter summary shows collection,
  status, tool, search and item count.
- Empty collections now persist across reload: new `organizer_collections` table, store
  `AddOrganizerCollection`, App binding `CreateOrganizerCollection` (rejects blank / reserved
  names), and `GetOrganizerCollections` unions Inbox + item collections + created collections.
- New `TestOrganizerCollectionsPersist`; new `ui-desktop-organizer-parity-smoke.cjs` (5 steps).

**Custom JSON checks in Scanner → Passive rules:**
- Installed JSON checks now appear in Passive rules as `custom-<extension id>` rows with the
  rule's title/severity/confidence and family custom; summary counts them ("N of 15 passive
  rules enabled"), they can be filtered, toggled, given a threshold and are covered by the
  bulk Enable all / Disable all / Threshold buttons.
- The policy gate now controls custom findings too: disabled / OFF skips them, threshold
  LOW/MEDIUM/HIGH filters by the rule severity (e.g. HIGH suppresses a medium custom finding).
- The Passive-rules checkbox and the Extensions enable switch are kept in sync both ways; bulk
  passive enable/disable updates custom extensions; deleting an extension removes its row;
  JS/Go check outlines never join the policy. Opening Scanner policy tabs re-reads the policy.
- New `TestCustomRulesInScanRulePolicy`; `ui-desktop-custom-checks-smoke.cjs` extended with
  `customRuleInPolicy`; screenshot `84-scanner-custom-rule-policy.png`.

**Artifacts:** bindings 126 methods / 76 models; **88/88 Go tests**; **42/42 Playwright smokes**
(new organizer parity smoke); exe **19,456,000 B**, SHA-256
`15fb7fa661e46e2c63d1a8204c2e052864fbbc4d7163379fd72209c30f5e9bf0`; Linux ELFs 25,957,520 /
25,118,360 B (`fc959773…7671` / `10dea41b…bc60`); assets 432.25 kB JS / 107.62 kB CSS; **84 PNGs**
(new `83-organizer-parity.png`, `84-scanner-custom-rule-policy.png`). Audit log:
`report/clone-r5-smoke-audit.log`.

## Clone round 6 — Decoder Smart decode + Comparer masks (2026-12-18)

**Decoder — Smart decode (Open Suite button):**
- New **Smart decode** button next to Apply. Backend binding `SmartDecode` (`smart_decode.go`)
  detects and decodes one layer, in order: JWT (three base64url parts → `jwt_decode`), JSON
  (`json_pretty`), URL-encoding, HTML entities, hex (even length ≥8, readable text only), and
  Base64/Base64URL (decoded text only; sibling alphabet fallback).
- Plain prose, short words and binary hex digests are rejected with a clear error instead of
  producing garbage. The Operation select switches to the applied op and the note line says
  what was detected; manual input/op changes clear the note.
- New `smart_decode_test.go` (detection cases incl. Base64 padded/raw-URL, hex with spaces,
  URL, HTML, JSON, JWT; rejects blank/prose/password/deadbeef/SHA-256 hex/malformed tokens).
  Screenshot `85-decoder-smart.png`.

**Comparer — Masks… (Open Suite Comparer):**
- Collapsible `Masks…` panel: **Dates & times**, **UUIDs**, **long hex tokens**, **Numbers**.
  Masked values are replaced on both sides before comparing (`<date>`, `<time>`, `<uuid>`,
  `<hex>`, `<num>`; numbers become `0` in Semantic JSON mode so JSON stays valid). The summary
  lists active masks; Hex mode ignores masks.
- Verified with a before/after capture pair: Lines compare 2 differences → 0 with dates + UUIDs
  + numbers masked → 2 after unchecking; Semantic (JSON) mode 0 differences and valid JSON.
  Screenshot `86-comparer-masks.png`.
- New `ui-desktop-decoder-comparer-parity-smoke.cjs` (9 steps); existing decoder/comparer smoke
  still passes.

**Artifacts:** bindings 127 methods / 77 models; **90/90 Go tests**; **43/43 Playwright smokes**;
exe **19,469,824 B**, SHA-256 `2eb414947d757d49b38abc2ba520feae1a1dba9253149c851411897b901cc217`;
Linux ELFs 25,976,832 / 25,133,400 B (`f0b1a54c…72f6` / `c36e2319…2e02`); assets 436.08 kB JS
/ 108.10 kB CSS; **86 PNGs** (new `85-decoder-smart.png`, `86-comparer-masks.png`). Audit log:
`report/clone-r6-smoke-audit.log`.

## Clone round 7 — Locator Watch (2026-12-18)

Open Suite's Locator **Watch** mode: keep the current search running on new traffic and keep
what it finds.

- **Watch** button next to Search starts watching the current query (type, text, regex/case/
  invert, look-in parts, scope-only, limit). The watch bar shows the pattern, hit count,
  **new since start**, last check time, **Pause / Resume** and **Remove watch**.
- A background poll (~1.6 s throttle) re-runs `SearchLocator` even while another tool is open;
  new hits (not present when the watch started) get a **new** badge and are counted; selection is
  kept; transient errors keep watching. Pause stops checking new traffic, Resume catches up,
  Remove forgets the watch's findings; a manual Search, Clear, type change or reload stops it.
- New `ui-desktop-locator-watch-smoke.cjs` (6 steps: watchStarted, newHitWhileWatching, paused,
  resumed, watchWhileAway, removed); existing locator smoke unchanged → **44/44 Playwright
  smokes**. Go unchanged **90/90** (watch polls the existing binding). Screenshot
  `87-locator-watch.png`.
- **Artifacts:** exe **19,474,432 B**, SHA-256
  `6e34fa12dd508df7a1f734b4a951f26b0ae234506f752750613d7d4f7c3efe40`; Linux ELFs 25,980,968 /
  25,137,496 B (`7f54152e…e5e4e` / `4455de23…c0ac`); assets 439.84 kB JS / 109.01 kB CSS; **87
  PNGs**. Audit log: `report/clone-r7-smoke-audit.log`.

## Clone round 8 — Comparer item shelf (2026-12-18)

Open Suite's Comparer works from a shelf of items, not just two text boxes. A new **Items** shelf
sits above A/B:

- **Add A / Add B** add the text currently in the textarea; **Paste** adds the clipboard;
  **Load file…** reads a text file via the File API; **Clear items** empties the shelf. Adding
  empty text is refused with a toast; clipboard failures show a fallback toast (paste into A/B
  and use Add A / Add B).
- **Item list:** each row shows `#id`, a name/preview (`A: {"user":"alice"…`, `File: sample.txt`,
  `Clipboard 3: …`), the char count and **Use as A** / **Use as B** / **Remove** buttons;
  clicking a row selects it. Using an item fills that side and re-runs a visible compare.
- The shelf survives tab switches (page state, max 50 items); **Clear items** leaves A/B text
  alone. Textareas, load-from-flow, Lines / Words / Semantic / Hex modes and the Masks… panel
  are unchanged.
- New `ui-desktop-comparer-shelf-smoke.cjs` (8 steps: addFromAB, clearKeepsShelf, useAsAB,
  pasteItem, loadFile, shelfSurvivesTabs, removeAndClear, emptyAddRefused) → **45/45 Playwright
  smokes**. Go unchanged **90/90** (shelf is frontend state; diff stays Go). Screenshot
  `88-comparer-shelf.png`.
- **Artifacts:** exe **19,480,576 B**, SHA-256
  `bf6dfc72046c1bef7908a78f5a8eb1d403e85e5bd44dba616a98f57d14b1affc`; Linux ELFs 25,989,144 /
  25,141,608 B (`5d50c306…89f2` / `5decb5f1…9808`); assets 444.67 kB JS / 110.26 kB CSS; **88
  PNGs**. Audit log: `report/clone-r8-smoke-audit.log`.

## Clone round 9 — Comparer shelf persistence (2026-12-18)

The round-8 Comparer item shelf now lives in SQLite with the project instead of page memory:

- New table `comparer_items(id, name, text, created_at)`; Store list/count/insert/delete/clear in
  `comparer_store.go`; App bindings `GetComparerItems`, `AddComparerItem(name, text)`,
  `DeleteComparerItem(id)`, `ClearComparerItems` → **131 methods / 78 models**.
- Validation: whitespace-only text refused, 2 MB max, **50-item cap**, blank name falls back
  to "Item", name at most 160 chars, id 0 delete refused; ids keep growing after Clear.
- Frontend loads the shelf when Comparer opens (`ensureComparerItems(true)`); Add A / Add B /
  Paste / Load file… append rows returned by the DB; Remove and Clear items call the bindings;
  Use as A/B remains local. Shelf items survive **reload and project switches**, and a cleared
  shelf stays cleared.
- New `comparer_store_test.go` (2 tests) → **92/92 Go tests**; shelf smoke now **10 steps**
  (`shelfSurvivesReload`, `clearPersists`) → **45/45 Playwright smokes**.
- **Artifacts:** exe **19,491,328 B**, SHA-256
  `b3657501184fbc5131db76a444f0542a932139cc884890eb7e967cb6071dad82`; Linux ELFs 26,001,048 /
  25,156,896 B (`a3c88c71…64c1` / `4134c029…6c41`); assets 445.58 kB JS / 110.26 kB CSS; **88
  PNGs**. Audit log: `report/clone-r9-smoke-audit.log`.

## Clone round 10 — Logger HAR export (2026-12-18)

Open Suite's Logger "Export log" offers CSV or **HAR**; dkproxy now exports HAR 1.2 too.

- **`logger_export_har.go`:** `buildFlowsHAR(flows)` — HAR 1.2 with `log.version 1.2`, creator
  `dkproxy`/`0.2.0-go`, one entry per flow: RFC3339 `startedDateTime`, `time` = duration,
  `timings.wait`, `cache {}`; request method/url/httpVersion, headers, cookies parsed from
  Cookie, queryString (sorted, repeated keys kept), **postData** {mimeType from Content-Type or
  octet-stream, text from BodyText or base64}, sizes; response status/statusText, headers,
  cookies from Set-Cookie (attributes skipped), **content** {size, mimeType, text, `encoding:
  "base64"` for binary bodies}, redirectURL from Location, sizes; flow note + error become the
  entry `comment`; empty URLs derived from scheme/host/port/path; no-response → status 0.
- **Wiring:** `buildFlowsExport(..., "har")`; `ExportLogger(..., "har")` with `*.har` save
  filter; WebSocket + HAR is refused ("HAR export is only available for HTTP flows"). Logger
  toolbar gets **Export HAR…** (`#lg-export-har`) in HTTP mode only; CSV / JSON unchanged.
- **Tests:** new `logger_export_har_test.go` (2 tests: full fields for query/cookies/postData/
  JSON body/Set-Cookie attrs skipped, derived URL/no-response, redirect, binary base64, error
  comment; empty HAR, dispatch, WS rejection) → **94/94 Go tests**. Logger depth smoke asserts
  the HAR button → **45/45 Playwright smokes**. No new screenshot.
- **Artifacts:** exe **19,506,176 B**, SHA-256
  `e0d23140856e1c0a1c08c323c566b76faa5e3bb3d5bfd250b47a05bfa924a91a`; Linux ELFs 26,021,592 /
  25,177,544 B (`2d09a333…b089` / `29d706d1…2785`); assets 445.82 kB JS / 110.26 kB CSS; **88
  PNGs**. Audit log: `report/clone-r10-smoke-audit.log`.

## Clone round 11 — Cross-tool Send to Intruder / Send to Comparer (2026-12-18)

Open Suite routes traffic between tools; dkproxy now has Send to Intruder and Send to Comparer
next to Send to Repeater / Send to Organizer.

- **Send to Comparer** (`sendFlowToComparer`): adds the flow payload as a persisted Comparer
  shelf item (`AddComparerItem`) and switches to Comparer, with the new item selected and
  ready for Use as A/B. Pick order: response body → request body → response headers text →
  request line + headers. Item name: `flow #<id> <METHOD> <path> · <kind>`.
- **Send to Intruder** (`sendFlowToIntruder`): opens a new Intruder attack tab (Attack N)
  holding the flow request — scheme/host/port/method/path (with query), headers minus
  Host/Content-Length, body — switches to Intruder and makes it active. No position markers are
  added (mark `§…§` to run); refused while an attack is busy.
- **Places wired:** HTTP history detail, Logger detail, Organizer detail, Target site-map
  detail (two buttons each) plus the history right-click context menu (two actions).
- New `ui-desktop-send-to-smoke.cjs` (7 steps: historyButtons, historyToComparer,
  historyToIntruder, contextMenu, loggerToComparer, organizerToComparer, targetButtons) →
  **46/46 Playwright smokes**; Go unchanged **94/94** (frontend orchestration on existing
  bindings). Screenshots `89-send-to-comparer.png`, `90-send-to-intruder.png`.
- **Artifacts:** exe **19,509,248 B**, SHA-256
  `eae9f0aa481eb0017f9d8d0ecc76a8d3db08426c62f88a866c8b1be386a95077`; Linux ELFs 26,025,696 /
  25,181,648 B (`7714d043…648b` / `b849474b…5e7c`); assets 449.22 kB JS / 110.26 kB CSS; **90
  PNGs**. Audit log: `report/clone-r11-smoke-audit.log`.

## Clone round 12 — Locator watch persistence (2026-12-18)

The Locator Watch added in round 7 lived in page memory only; it is now stored with the
project and restored after reload / project switch.

- **Backend:** single-row `locator_watch(id=1, state JSON, updated_at)` table + `locator_watch.go`
  (Store get/save/delete); App bindings `GetLocatorWatch`, `SaveLocatorWatch`,
  `DeleteLocatorWatch` → **134 methods / 79 models**. `LocatorWatchState` holds active, paused,
  params, initialIds, hits, newCount, sig, startedAt, lastCheck. Validation: type check, text
  watch needs a pattern, limit clamped 1..500, max 2,000 hits, 8 MB cap; newCount is recomputed
  from initialIds; active=false clears.
- **Frontend:** `persistLocatorWatch()` after start, on new hits and on Pause/Resume;
  `forgetLocatorWatch()` on Search, Clear, type change and Remove; `ensureLocatorWatchLoaded()`
  when Locator opens restores the query form, hits (isNew recomputed from initialIds), new
  count, paused flag and sig, then polling resumes. `watchLoaded` / `watchEpoch` race guards;
  project reload resets them.
- New `locator_watch_test.go` (2 tests) → **96/96 Go tests**; locator watch smoke now **8 steps**
  (`watchSurvivesReload`, `removalPersists`) → **46/46 Playwright smokes**.
- **Artifacts:** exe **19,520,000 B**, SHA-256
  `8534c6762642cfe683f7c251ebf4a921c9dc8f0ca64a3082d024dd1815b19ccd`; Linux ELFs 26,039,856 /
  25,192,136 B (`eccb5396…41a4` / `a7105d0a…d001`); assets 452.43 kB JS / 110.26 kB CSS; **90
  PNGs**. Audit log: `report/clone-r12-smoke-audit.log`.

## Clone round 13 — Send-to extras: Repeater + Scanner issues (2026-12-18)

R11 added Send to Intruder / Comparer on flow details; R13 closes two more routes.

- **Repeater toolbar:** `#rp-send-intruder` opens a new Intruder attack tab with the current
  edited draft (`repeaterSendFlow` snapshots scheme/host/port/method/path+query, headers, body;
  works even before the first Send, no position markers); `#rp-send-comparer` adds the response
  being viewed (or the tab's latest response; else request body/headers) as a persisted
  Comparer shelf item and opens Comparer.
- **Scanner issue detail:** issues with a linked flow get **Send to Repeater**, **Send to
  Intruder** and **Send to Comparer** (`#sc-issue-repeater`, `#sc-issue-intruder`,
  `#sc-issue-comparer`); they load the flow via `App.GetFlow(issue.flowId)` and reuse the R11
  helpers. Issues without a flow show no buttons.
- New `ui-desktop-send-to-extra-smoke.cjs` (7 steps: repeaterSend, repeaterToComparer,
  repeaterToIntruder, issueButtons, issueToComparer, issueToRepeater, issueToIntruder) →
  **47/47 Playwright smokes**; Go unchanged **96/96** (frontend orchestration on existing
  bindings). Screenshots `91-repeater-send-to-comparer.png`, `92-scanner-issue-send-to.png`.
- **Artifacts:** exe **19,521,536 B**, SHA-256
  `9eb9143aeba36423140b0c4245c37e4468017af90d4cfd5d23c3736f73509f64`; Linux ELFs 26,039,840 /
  25,196,224 B (`c61a0ea7…786f` / `70d9ae41…d2fe`); assets 454.27 kB JS / 110.26 kB CSS; **92
  PNGs**. Audit log: `report/clone-r13-smoke-audit.log`.

## Clone round 14 — Intruder result rows send-to (2026-12-18)

Intruder attack results are no longer a dead end: recorded results can be routed to the other
tools from the results table.

- **Send to column:** new column between Grep and Body preview. When a result has a recorded
  flow id (`Record results as flows` in Attack options before the run), each row gets
  **Repeater**, **Intruder** and **Comparer** buttons (`.it-row-send[data-dest]`, `data-idx` =
  result index). They load the recorded flow with `App.GetFlow(r.flowId)` and reuse
  `sendFlowToRepeater` / `sendFlowToIntruder` / `sendFlowToComparer` — the actual
  request/response of that result (with its payload), not the template.
- **Without recorded flows:** the column shows “—” and the results header hints “Enable
  ‘Record results as flows’ in Attack options to send results to other tools.” — no dead
  buttons.
- New `ui-desktop-intruder-send-to-smoke.cjs` (5 steps: rowButtons — 8-column header, 6 buttons
  for 2 rows; rowToComparer — `flow #1 GET /it-send/one · response body`, A = actual response;
  rowToRepeater — new tab with `GET /it-send/two`; rowToIntruder — Attack 2 with
  `GET /it-send/one`, no markers; noFlowHint — 0 buttons + hint) → **48/48 Playwright smokes**.
  Existing 4 Intruder smokes pass unchanged. Go unchanged **96/96** (frontend orchestration on
  existing bindings). Screenshot `93-intruder-send-to-comparer.png`.
- **Artifacts:** exe **19,523,584 B**, SHA-256
  `9a2e1e903df6d09a0d02d56154cd6e9116257a334137e5d65b57a19b670e63fe`; Linux ELFs 26,039,840 /
  25,196,224 B (`ccf607e0…a825` / `ad64f58d…83dd`); assets 455.82 kB JS / 110.26 kB CSS; **93
  PNGs**. Audit log: `report/clone-r14-smoke-audit.log`.

## Clone round 15 — Five more Agents MCP tools (2026-12-18)

The Agents MCP server now exposes **10 tools** (was 5), still pure Go over loopback JSON-RPC
with the pause check and call record on every call:

- `dkproxy_search_flows` {text, regex?, matchCase?, limit?} — Locator search over request/
  response headers and bodies → count, scanned, hits (flowId, preview, matches).
- `dkproxy_get_issue` {id} — full issue (description, remediation, evidence, URL, flowId,
  references, status) via new Store `GetIssue`.
- `dkproxy_get_scan_policy` — project scan rule policy (passive/active rules + totals) and the
  check catalogue.
- `dkproxy_decode` {input, op?} — smart decode when op is omitted/“smart”, or an explicit
  operation (base64_decode, url_decode, hex_decode, jwt_decode, json_pretty, …); output capped
  at 50 kB.
- `dkproxy_send_repeater` {url, method?, headers?, body?, followRedirects?} — one real send
  through the Repeater engine (records a flow); returns flowId, status, url, durationMs,
  mime, response headers and a capped body excerpt. Non-http(s) URLs are refused.
- Validation failures come back as MCP `isError` results. New `agents_tools_test.go` covers all
  five over real JSON-RPC HTTP → **97/97 Go tests**; `agents_test.go` counts 5 → 10;
  `ui-desktop-agents-extensions-smoke.cjs` expects 10 tools + calls `dkproxy_decode` →
  **48/48 Playwright smokes**. Agents UI copy updated.
- **Artifacts:** exe **19,547,136 B**, SHA-256
  `192608b8d1b10bca9968d79c11ce4083fd1947701e067734303dd088c5f9ef4e`; Linux ELFs 26,065,328 /
  25,226,472 B (`d3cb673d…f7a4` / `1a2765d5…918d`); assets 455.92 kB JS / 110.26 kB CSS; **93
  PNGs**. Audit log: `report/clone-r15-smoke-audit.log`.

## Clone round 16 — Per-agent MCP tool permissions (2026-12-18)

Each MCP agent can now be limited to a subset of the 10 tools.

- **Backend:** `agents.tools` JSON allow-list column (additive migration for existing
  projects; empty = unrestricted); `AgentInfo.Tools`; Store `parseAgentTools` / `SetAgentTools`;
  App binding **`SetAgentTools(id, tools)`** → **135 methods / 79 models**. Unknown names are
  dropped, duplicates removed, catalogue order kept; invalid-only lists are refused without
  changing the stored list; unknown agent ids error.
- **Enforcement:** `tools/list` returns only the allowed tools. A `tools/call` for a disallowed
  tool returns an MCP `isError` result (“Tool X is not permitted for this agent. Ask the
  operator to enable it in Agents → Tool permissions.”) and is recorded as a failed call
  (`ok=false`, error `tool not permitted for this agent`). Pause / all-paused still wins
  first; the allow-list is loaded on the token lookup every request uses.
- **UI:** the Agents detail’s read-only tool list is now **Tool permissions** — “Allow all
  tools (including future tools)” checkbox plus 10 per-tool checkboxes, a summary
  (“9 of 10 allowed” / “all tools allowed”) and a hint. Toggling saves via `SetAgentTools` and
  re-renders; unchecking the last allowed tool is refused with a toast.
- New `agent_permissions_test.go` → **98/98 Go tests**; `ui-desktop-agents-extensions-smoke.cjs`
  unchecks `dkproxy_decode` in the UI, verifies 9 tools + denial over real MCP, then Allow all
  restores 10 → **48/48 Playwright smokes**. Screenshot `73-agents-mcp.png` regenerated.
- **Artifacts:** exe **19,557,376 B**, SHA-256
  `fe38bade7135f53ef1d64e975d234b5c8793996f27697ce7fbede532810a962b`; Linux ELFs 26,079,864 /
  25,237,216 B (`1cf900ed…ee84` / `dd636ad7…ab74`); assets 457.39 kB JS / 110.50 kB CSS; **93
  PNGs**. Audit log: `report/clone-r16-smoke-audit.log`.

## Clone round 17 — MCP approval prompts (2026-12-18)

Every allowed MCP tool call can now be gated by an operator approval.

- **Backend:** `agents.approval` flag (+ migration), `agent_approvals(id, agent_id, tool, args,
  status pending|approved|denied|timeout, at, decided_at)` table, `AgentApprovalInfo`,
  `AgentInfo.Approval`, `AgentsState.Approvals`; bindings **`SetAgentApproval(id, require)`**,
  **`GetAgentApprovals()`**, **`DecideAgentApproval(id, approve)`** → **138 methods / 80
  models**; timeout `agentApprovalWait` = 30 s.
- **MCP gate:** with approval on, `tools/call` inserts a pending request and waits (40 ms DB
  poll; stops if the server shuts down). Approved → the tool runs as usual. Denied → MCP
  `isError` “Tool call X was denied by the operator.” + failed call record `denied by
  operator`. Timeout → `isError` “not approved in time — the request timed out.” + `approval
  timed out`. Decisions are single-shot; deciding twice / unknown ids error.
- **UI:** Agents detail gets **Approval prompts** (“Ask before each tool call”); a **Pending
  tool-call approvals** banner lists agent, tool, args, time with **Approve** / **Deny**.
  The Agents tab polls `GetAgentApprovals` every ~900 ms while open and re-renders only when
  the pending signature changes.
- New `agent_approval_test.go` → **99/99 Go tests**; Agents smoke adds `approvalPrompts`
  (background MCP call → banner → Approve → success; second call → Deny → isError) →
  **48/48 Playwright smokes**. Screenshot `73-agents-mcp.png` regenerated.
- **Artifacts:** exe **19,581,440 B**, SHA-256
  `dfdf92a57ee68008711c913511e8f12b97983032d4a5b92018cb557eae65ee12`; Linux ELFs 26,108,776 /
  25,270,784 B (`f6cb3276…3cb6` / `a6e91d4a…af79`); assets 460.59 kB JS / 111.26 kB CSS; **93
  PNGs**. Audit log: `report/clone-r17-smoke-audit.log`.

## Clone round 18 — Named saved Locator searches (2026-12-18)

Locator keeps a library of reusable named queries alongside the persisted Watch.

- **Backend (`locator_saved.go`):** `locator_saved(id, name UNIQUE, params JSON, created_at)`
  table; Store list (case-insensitive name order), case-insensitive upsert (existing row
  updated in place, id/createdAt kept), delete; App bindings **`GetLocatorSaved`**,
  **`SaveLocatorSaved(name, params)`**, **`DeleteLocatorSaved(id)`** → **141 methods / 81
  models**. Validation: name required (trimmed, ≤80 chars), type must be valid, text searches
  need a pattern, limit clamped 1..500 (0 → 200); refused saves leave the list untouched.
- **UI:** Locator gets a **Saved searches** row — select, **Load** (restores all params into the
  form, re-renders, runs the search), name input + **Save search** (same name in another case
  updates in place), **Delete**; list loaded from the DB on open and refreshed after
  save/delete; blank name refused with a toast. Saved searches survive reload/project switch.
- New `locator_saved_test.go` → **100/100 Go tests**; new 5-step
  `ui-desktop-locator-saved-smoke.cjs` (savedTwo, loadSaved, savedPersist, updateByName,
  deletePersists) → **49/49 Playwright smokes**. Screenshot
  `94-locator-saved-searches.png`.
- **Artifacts:** exe **19,595,264 B**, SHA-256
  `5ba0ef2b22045bda4edb575c451fe6d7f12160fe1d1f37511418dd5fee143728`; Linux ELFs 26,128,168 /
  25,285,704 B (`bd1b6876…2a0b` / `c1392e65…3374`); assets 464.23 kB JS / 111.46 kB CSS; **94
  PNGs**. Audit log: `report/clone-r18-smoke-audit.log`.

## Clone round 19 — Comparer draft persistence + Organizer collection rename/delete (2026-12-18)

Polish round closing two visible gaps from earlier rounds.

- **Comparer draft (`comparer_draft.go`):** single-row `comparer_draft(id=1, left_text,
  right_text, mode, masks JSON, updated_at)`; bindings **`GetComparerDraft`**,
  **`SaveComparerDraft(draft)`**, **`ClearComparerDraft()`** → **146 methods / 82 models**.
  Validation: mode lines|words|semantic|hex (empty → lines), 2 MiB per side, masks normalised
  to dates/uuids/hex/numbers; refused saves leave the stored draft alone. The Comparer restores
  the draft when it opens, and every edit (A/B text, mode, any mask, Swap, Clear,
  load-from-flow) schedules a debounced (350 ms) save; Clear empties the text but keeps
  mode/masks; switching to a new project starts clean.
- **Organizer collections:** Store transactional `RenameOrganizerCollection` /
  `DeleteOrganizerCollection` + App bindings of the same names. Renaming moves the items with
  the collection (case-insensitive conflicts refused); deleting moves its items to Inbox;
  Inbox / All items are immutable; reserved names, blank/too-long names and unknown collections
  are refused. UI: user collections get hover **✎** rename and **×** delete buttons.
- New `comparer_draft_test.go` + `organizer_collections_edit_test.go` → **102/102 Go tests**.
  New `ui-desktop-comparer-draft-smoke.cjs` (3 steps) and
  `ui-desktop-organizer-collection-edit-smoke.cjs` (6 steps); organizer-parity and phase2
  smokes now read `.org-col-name` → **51/51 Playwright smokes**. Screenshots 95, 96 new.
  The stale Agents limits text in the plan now reflects R15–R17.
- **Artifacts:** exe **19,617,280 B**, SHA-256
  `5259e6f9077ed62e39ac1ea51a4ecef22c294c0c42bf3be4072cb072f1b9d4d1`; Linux ELFs 26,154,744 /
  25,307,752 B (`8796a3c7…9c3c` / `50c1b2d7…f51d`); assets 466.79 kB JS / 111.89 kB CSS; **96
  PNGs**. Audit log: `report/clone-r19-smoke-audit.log`.

## Clone round 20 — Final verification and hand-off (2026-12-18)

Final round: no feature work — clean full regression, rebuild, artifact verification and a doc
reread.

- Clean `%APPDATA%\dkproxy` → rebuilt `-tags server` harness on `127.0.0.1:19245` → **51/51
  Playwright smokes pass** (`report/clone-r20-smoke-audit.log`).
- `go test -count=1` → **102/102** (`ok dkproxy 4.678s`); `go vet` clean.
- `wails3 build` → `bin\dkproxy.exe` **19,617,280 B**, SHA-256
  `5259e6f9077ed62e39ac1ea51a4ecef22c294c0c42bf3be4072cb072f1b9d4d1` (identical bytes to R19 —
  no source change in R20); launch verified (window `dkproxy`, responding, 127.0.0.1:8080);
  stopped; data cleaned.
- Linux refresh: 102/102 (`ok dkproxy (cached)`), ELFs **26,154,744 / 25,307,752 B**
  (`8796a3c7…9c3c` / `50c1b2d7…f51d`), Linux server smoke 9/9.
- **96 PNGs**, 0 failure; links 0 missing; no app data or leftover processes.
- End-state snapshot and final evidence are in `report/FINAL-DELIVERY.md`; the full round log is
  in `report/open-suite-clone-parity-plan.md` (§3a–§3t, §5 honest limits).
- **Scope outcome:** 17 tabs (16 tools + Settings), pure-Go backends across all tools, 146
  bindings / 82 models, 102 Go tests, 51 Playwright smokes, Windows exe rebuilds, Linux refresh,
  delivery docs updated each round. Residual gaps: plan §5 (ZAP-grade crawl/audit, JS
  runtime/hooks, HTTP/2 proxy, SSE/resources MCP, packaging, macOS/Linux GUI).

## UI parity pass R21 — live Open Suite reference, vision audits, shell + Proxy Intercept, Open browser (2026-12-18)

Continuing after the 20 clone rounds: instead of guessing, the installed Open Suite Windows build was
launched (temporary project), every top-level tab was clicked with foreground system clicks and 15
reference shots at 1280×860 were saved to `analysis/reference/open-suite-shots/`. Three
**deepseek-v4.1-flash** subagents (vision-capable) opened the reference and our `r21-before` shots
with `read_image` and wrote the gap audits in `report/vision-gap-audit-core.md`,
`-analysis.md`, `-other.md`.

Shipped this pass:

- **Shell:** `.nav-tab` padding/font tightened (10 px / 12 px) → all **17 tabs fit one row at
  1280×860** (no orphan Settings row).
- **Proxy › Intercept:** Burp/Open Suite-style empty state — inline SVG illustration, larger
  heading, centred copy, `Learn more` (→ Discover) / `Turn intercept on` / **Open browser**
  (primary); the empty Intercept-queue rail is hidden while nothing is held; toolbar has a
  clickable eye-toggle pill `#ic-pill` (“Intercept off/on”), Forward / Drop / Forward all / Drop
  all, request/response checkboxes, `Open browser`.
- **Open browser (`browser.go`):** new binding `OpenProxyBrowser` → **147 methods / 83 models**.
  Finds Edge / Chrome / Chromium, starts it with a dedicated profile (`%APPDATA%\dkproxy\browser-profile`),
  `--proxy-server=http://<proxy addr>`, `--ignore-certificate-errors`, `--no-first-run`,
  `--new-window`, start URL `http://example.com/`; falls back to the system default browser
  when no Chromium is found. Ordinary browser profiles are never touched. `browser_test.go`.
- **Verification:** Go **103/103** (Windows `4.698s`, Linux `5.018s`), vet clean; **51/51
  Playwright smokes** from an isolated clean APPDATA; exe **19,629,568 B** SHA-256
  `ef4387f5702c6ab9430a5bca1d0ddfee130f0259850b3406939a0ad63e88a8e0`; Linux ELFs **26,164,664 /
  25,322,184 B** (`d855b4e3…f28c` / `ab3d6654…afb7`); assets 469.22 kB JS / 113.05 kB CSS;
  top-level 96 PNGs + 56 tour frames (`r21-before/`, `r21-after/`) + 15 reference shots;
  `report/clone-r21-smoke-audit.log`; links 0 missing.
- **Next (R22+):** work the audits' top items — Dashboard live tasks/task detail, Target Issues
  pane + Contents chrome, Intruder Positions row / rail / counts, Repeater toolbar + search/Diff
  + Inspector rail, then the remaining tabs and severity-colour/chrome polish.

## UI parity pass R22 — Target workspace (2026-12-18)

From the vision audit (`report/vision-gap-audit-core.md`).

- **Target sub-tabs:** Site map · Scope · Issues (3); under Site map a **URL view / Crawl paths view**
  switch replaces the old Crawl paths tab.
- **Contents:** title + search/clear header; columns **Host · Method · URL · Params · Status code ·
  Length · MIME type · Title · Notes · Time requested**; table header always rendered (empty state
  is one row inside it).
- **Persistent right-hand Issues pane:** host issues grouped by check (severity dot, title,
  occurrence count); clicking a finding shows an advisory (severity/confidence/status/checkId, URL,
  evidence, description, remediation) with **Open in Scanner**, and selects the finding’s flow
  when present. The old Issues column moved into this pane.
- **Tree fix:** `.tn-caret.empty` collided with the global `.empty { padding: 28px 20px }` rule,
  making endpoint rows 63 px tall → renamed to `tn-caret tn-caret-none` (rows now 21 px); tree
  width 240 px to fit the three-column workspace.
- **Tests updated:** crawl smoke (`#tg-view-crawl` / `#tg-view-url`), open-suite-ui smoke (3
  sub-tabs + view switch), target-tree smoke (issues pane rows/findings). No Go changes.
- **Verified:** 51/51 Playwright smokes (isolated clean APPDATA), Go 103/103 (Windows `4.572s`,
  Linux `8.176s`), vet clean; exe **19,637,248 B** SHA-256
  `3fe4288fb96ea9cdc3dbade48356f6f4e6198b217af7173e944c021b2e384e51`; Linux ELFs **26,172,872 /
  25,330,408 B** (`eca1a128…6f93` / `6ffe03d2…38e9`), Linux server smoke 9/9; assets 473.91 kB JS
  / 115.62 kB CSS; 96 top-level PNGs + 56 tour frames + 15 reference shots; `report/clone-r22-smoke-audit.log`.
- **Next (R23+):** Dashboard live tasks + selected-task detail; Intruder Positions row / payload
  rail / counts; Repeater toolbar + search/Diff + Inspector rail; then the remaining tabs.
  **Launch note:** the dkproxy instance started at 13:50 holds the single-instance lock, so the new
  exe exits 0 after hand-off until that instance is closed; `bin\dkproxy.exe~` stays locked until then.

## UI parity pass R23 — Dashboard live tasks + selected-task summary (2026-12-18)

From the vision audit (`report/vision-gap-audit-core.md`).

- **Live tasks (Go):** `live_tasks.go` — `Store.SyncLiveTasks()` (called from `App.GetTasks`) keeps
  two `kind="live"` tasks in step with project state: **Live audit from Proxy (all traffic)** and
  **Live passive crawl from Proxy (all traffic)** with `N request(s) · M issue(s)`; only writes when
  the detail changed; stable IDs; `ClearTasks` restores just the two live tasks. New
  `live_tasks_test.go` (create / update / poll stability / scan coexistence / recreate).
- **Tasks rail:** `New scan` (primary) + `New live task`; numbered cards with title, Capturing /
  finished status, detail, orange progress bar, kind badge, updated time and `Open →` (live audit →
  Scanner → Issues, live crawl → Target URL view, scan → Scanner, intruder → Intruder).
- **Selected-task summary:** two columns — *Most serious vulnerabilities found (live)* (Issue type ·
  Host · Time, severity dots, top 8, click → Scanner issue, View all → Issues tab) and *Task
  configuration* / *Task progress* / *Task log*; compact 4-card project strip (Project, Proxy
  listener, Captured flows, Issues) replaces the six-card KPI hero. Tabs: Summary / Issues / Event log.
- **Tests updated:** scan-wizard smoke selects a scan task card before asserting the selected-task
  title.
- **Verified:** 51/51 Playwright smokes (isolated clean APPDATA), Go **104/104** (Windows `4.589s`,
  Linux `5.001s`), vet clean; exe **19,646,976 B** SHA-256
  `d2bd492fdec26d7d8ffb082a2314ce9270def1a812b47bd97ce5dc8a601ffaa3`; Linux ELFs **26,182,184 /
  25,343,576 B** (`62d707d8…947c` / `36816bcc…3591`), Linux server smoke 9/9; assets 477.38 kB JS /
  118.40 kB CSS; 96 top-level PNGs + 56 tour frames + 15 reference shots; `report/clone-r23-smoke-audit.log`.
- **Next (R24+):** Intruder Positions row / payload rail / counts; Repeater toolbar collapse +
  search/Diff + Inspector rail; then the remaining tabs.

## UI parity pass R24 — Intruder workspace (2026-12-18)

From the vision audit (`report/vision-gap-audit-core.md`, Intruder section).

- **Positions bar** above the request template: `Add ~` (wrap selected text in the template, or insert `~` at
  the cursor), `Clear ~` (strip every marker), `Auto ~` (mark query-string, URL-encoded form and JSON body
  values). Live counts `N payload positions · N highlights · Length: N` (with unclosed-~ warning).
- **Template preview** strip below the editor: the full template with each `~…~` range rendered as a pink
  `<mark>`, updated on every edit. The payload-position marker is `~` (it was `§` until 2026-12-20 —
  see "Intruder insertion marker `~`" at the end of this file). The MessageEditor “Forward / Send” footer is hidden in Intruder.
- **Payloads pane:** summary rows *Payload position*, *Payload type*, *Payload count: N*,
  *Request count: N* (estimated per attack type, live-updating); `Payload position 1…N` set cards with
  **Paste · Load… · Remove · Clear · Deduplicate** plus **Enter a new item + Add** (Enter works); payload
  processing DSL kept.
- **Activity rail:** vertical `Payloads` · `Resource pool` · `Settings`; scroll-jumps the pane to the
  section with active tracking + click lock. `Attack options` renamed Settings; top rows compacted; `▶ Start attack`;
  results default 32%.
- **Mojibake fixed:** real mojibake lived in `style.css` `content` values (`â–¾`, `â–¸`, `â€”`, `â†’`) →
  `▾`, `▸`, `—`, `→`, `←`; JS strings were already clean UTF-8. Fixes `.ipanel` headings app-wide.
- **Verified:** ad-hoc Playwright check of Auto § / Clear § / selection Add § / Deduplicate / Clear / Add item /
  rail; 51/51 smokes (isolated APPDATA), Go **104/104** (Windows `4.807s`, Linux `4.960s`), vet clean; exe
  **19,659,776 B** SHA-256 `6628181e6136fa3d18991f523cb9779f9553004575f06332ba90ba19769abcdb`; Linux ELFs
  **26,194,456 / 25,355,856 B** (`83858936…95fa` / `4ae79c71…2eaa`), Linux server smoke 9/9;
  assets 488.05 kB JS / 120.60 kB CSS; `report/clone-r24-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r24/`.
- **Next (R25+):** Repeater toolbar collapse + bottom search/Diff + Inspector rail; then Logger / Locator /
  Organizer / Sequencer / Comparer / Decoder / Extensions / Discover / Agents / Collaborator / Settings.

## UI parity pass R25 — Repeater (2026-12-18)

From the vision audit (`report/vision-gap-audit-core.md`, Repeater section).

- **One primary toolbar row:** larger orange `Send`, dimmed idle `Cancel`, `Target:` + scheme/host/port,
  right-aligned `History` select and `#rp-status`. Everything else moved to a collapsible **Tab tools** strip
  below the editors (`<details id="rp-tools" open>`): Group input, three group-send buttons, Groups…, Follow
  redirects, Use cookie jar, Send to Intruder, Send to Comparer, Duplicate, Close others, Notes. All original
  IDs preserved → every Repeater smoke passes unchanged (open 84 px, collapsed 22 px).
- **Inspector rail:** vertical `Inspector · Notes · Custom actions` (30 px) beside a 332 px inspector.
  Empty state: illustration, Inspector heading, reference explanation, `Learn more` help toggle. Notes: multi-line
  editor synced both ways with the toolbar Notes input, persisted with the tab. Custom actions: Copy request as
  curl, Send to Intruder, Send to Comparer, Duplicate tab.
- **Tabs:** the add button is now a compact `+` (`#rtab-add`) instead of a second “+ New tab” tab.
- **Verified:** ad-hoc Playwright (rail switching, notes sync, actions, help toggle, tools collapse, + adds tab);
  51/51 smokes (isolated APPDATA), Go **104/104** (Windows `4.610s`, Linux cached ok), vet clean; exe
  **19,667,968 B** SHA-256 `c43d09ef4f371b7d1bd83b9821db2335de3e72a6936729ca9cff148be621b718`; Linux ELFs
  **26,202,624 / 25,364,008 B** (`4faffb21…dd78` / `b80b7945…c92a`), Linux server smoke 9/9;
  assets 492.98 kB JS / 123.55 kB CSS; `report/clone-r25-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r25/`.
- **Not done yet:** always-visible bottom search/highlight bar per editor, Response **Diff**, `‹ ▾ › ▾` history
  arrows (History select + Find bar cover these).
- **Next (R26+):** Logger / Locator / Organizer / Sequencer / Comparer / Decoder / Extensions / Discover /
  Agents / Collaborator / Settings; severity colours and quieter chrome.

## UI parity pass R26 — cross-tab polish (2026-12-18)

From the analysis + other vision audits.

- **Settings:** checkbox/hint collisions fixed (`.settings-card .field > label.inline:first-child` no longer forced to
  150 px; hints shrink/wrap). Playwright geometry check: label right 414 px vs hint left 421 px. Settings/Discover scroll
  areas get 46 px bottom padding; Settings scrolls to the last control.
- **Severity colours:** High red `#b42318`, Medium orange `#c2410c`, Low blue `#2563a8` (was brown), Info slate `#4f6b8a`
  (was grey) for `.sev-badge-*` and the Target/Dashboard dots.
- **Chrome diet:** title/description/pill intro blocks removed from Decoder, Comparer, Locator, Sequencer (wrappers start at
  8 px top padding); `seq-chip` pills neutralised.
- **Logger:** duplicated `lg-info-strip` band removed (2 filter rows + table); `Params → Param count`,
  `Status → Status code`, `ms → Start response timer` (header + Columns modal; keys/11-column contract unchanged).
- **Organizer:** `Code → Status code`, `Len → Length`; explanatory rail paragraph removed.
- **Comparer copy:** brand-leak shelf sentence replaced with “A shelf of items — add text, paste, or load files, then
  use items as A and B.”
- **Tests updated:** logger-depth expected columns; locator/sequencer heading checks use workspace/active tab; organizer
  header labels. **51/51 smokes** (isolated APPDATA; one transient sequencer waitForFunction timeout earlier — passed on
  rerun and in the clean pass), Go **104/104** (Windows `4.600s`, Linux cached ok), vet clean; exe **19,666,432 B**
  SHA-256 `54f739a69b19c404bd283b69edca3587f083eb6e0d6b06799abccbd2417a1046`; Linux ELFs **26,202,616 / 25,364,016 B**
  (`fe2a68e2…587f` / `b2d5b45c…5287`), Linux server smoke 9/9; assets 490.97 kB JS / 124.30 kB CSS;
  `report/clone-r26-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r26/`.
- **Next (R27+):** Locator three-region rebuild, Sequencer live-capture table + token-location radios, Organizer empty
  state + wider rail, Comparer two-shelf model, Decoder ops rail, Extensions inventory, Discover hub, Agents empty state,
  Collaborator toolbar, Scanner CTA; Repeater bottom search bars + Response Diff.

## UI parity pass R27 — Organizer (2026-12-18)

From the analysis vision audit (Organizer section).

- **Empty state:** when the selected collection has no items and no filters, the filter bar, table and split detail are
  hidden; the main pane shows one centred composition — own-drawn inbox/tray illustration, **“Organizer inbox is empty”**
  (custom collections: `“Name” is empty`), guidance (“To begin, select a flow in Logger or HTTP history and click Send to
  Organizer…”) and **Learn more** (toggles a help block). Filtered-empty keeps the filter bar with “No items match these
  filters”.
- **Collections rail:** 292 px (was 195) on `#faf9f8`; 16 px semibold **Collections** heading with inbox glyph; 72×26
  `+ New`; full-width Search + magnifier; 32 px rows with grid (All items) / inbox-tray icons; accent active row.
- **Smokes:** collection-edit + phase2 unchanged; parity now selects Inbox before its status-filter step (empty
  Follow-up collection has no filter bar). **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.630s`,
  Linux cached ok), vet clean; exe **19,672,064 B** SHA-256
  `cb7298e5122f70f4fb303880f8fcf378e10eb9a65f1c9cf843adf8d2f5fc362b`; Linux ELFs **26,206,736 / 25,368,088 B**
  (`b430e82f…26e0` / `a97bd13f…d57a`), Linux server smoke 9/9; assets 494.34 kB JS / 126.25 kB CSS;
  `report/clone-r27-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r27/`.
- **Next (R28+):** Locator three-region rebuild, Sequencer live-capture table + token-location radios, Comparer two-shelf
  model, Decoder ops rail, Extensions inventory, Discover hub, Agents empty state, Collaborator toolbar, Scanner CTA;
  Repeater bottom search bars + Response Diff.

## UI parity pass R28 — Agents empty state + Scanner New scan action (2026-12-18)

From the other-tabs vision audit (Agents, Scanner).

- **Agents:** page header is h1 + one-line lead only (the orange `MCP · JSON-RPC 2.0 over loopback HTTP`
  pill is gone). The empty state fills the canvas (`.agents-empty-full` 673 px of the 756 px view) with an
  own-drawn hub-and-agents illustration, the single title **Agents**, a reference-length paragraph,
  **Connect MCP agent** primary CTA and, while stopped, “The MCP server is stopped — start it below so agents
  can connect.” The **MCP server strip is folded into the empty state** (status dot, stopped/running address,
  Port, Start server, All agents paused disabled with no agents). Populated cards/tokens/permissions/approvals
  are unchanged.
- **Scanner:** `+ New scan…` orange primary button (92 px) at the right of the sub-tab strip on every sub-tab
  (Passive rules / Active policy / Issues / Scan) → opens the existing New scan wizard (`#sw-root`).
- **Smokes:** agents-extensions unchanged; scanner, scanner-depth, scan-wizard pass. **51/51 smokes** (isolated
  APPDATA), Go **104/104** (Windows `4.622s`, Linux cached ok), vet clean; exe **19,675,136 B** SHA-256
  `468e93900e9baa1ad8fc53a8fc62586331f2de085d724f7053f4fbfaee180b4f`; Linux ELFs **26,210,864 / 25,372,216 B** (`a67de9e8…d49a` / `f7a9e857…c646`),
  Linux server smoke 9/9; assets 496.54 kB JS / 127.23 kB CSS; `report/clone-r28-smoke-audit.log`; shots
  `report/desktop-go-mvp-screenshots/r28/`.
- **Judgement call:** Connect MCP agent stays clickable while the server is stopped (create agent + token first,
  start the server after); the stopped-state helper makes the dependency explicit.
- **Next (R29+):** Locator three-region rebuild, Sequencer live-capture table + token-location radios, Comparer
  two-shelf model, Decoder ops rail, Extensions inventory, Discover resource tiles + hub, Collaborator toolbar
  + single empty state; Repeater bottom search bars + Response Diff; Scanner policy disclosure/threshold select.

## UI parity pass R29 — Collaborator (2026-12-18)

From the other-tabs vision audit (Collaborator).

- **Interactions toolbar:** protocol filter chips `All | HTTP` and a **Search interactions…** field (matches token,
  method, path, query, body, remote addr, status, time) beside `Poll automatically`, **Poll now** (was Refresh) and
  Clear all. The count shows `N interactions` and `· showing M` while a filter is active.
- **Guidance:** one-line lead; the orange `seq-chip` became a quiet `HTTP only · self-hosted listener` note; the
  four-sentence callout is collapsed behind **How it works** (with a one-line helper above it).
- **Single empty state:** one larger centred block — inbox/tray illustration, **“Your interactions will appear
  here”**, one helper line; the second detail placeholder is removed; filter no-match has its own message.
- **Verified:** collaborator smoke unchanged (listener → 3 payloads → 3 auto-polled interactions → detail → copy →
  stop → reload → delete/clear); ad-hoc check of search/chips/help/empty; **51/51 smokes** (isolated APPDATA), Go
  **104/104** (Windows `4.589s`, Linux cached ok), vet clean; exe **19,677,696 B** SHA-256
  `8c512b44a024a28093fc3b643d66e81fc2d32b9ead5a44b90b4372c0cbcc9a7d`; Linux ELFs **26,214,968 / 25,372,216 B** (`e5f4e387…daff` / `35108c85…73e2`),
  Linux server smoke 9/9; assets 498.44 kB JS / 128.10 kB CSS; `report/clone-r29-smoke-audit.log`; shots
  `report/desktop-go-mvp-screenshots/r29/`.
- **Still open:** Listener panel still beside Payloads (not collapsed into “Listener settings”); mint toolbar keeps
  “How many / Generate & copy / payload base” rather than the reference’s count spinner + Include server location +
  Copy to clipboard cluster.
- **Next (R30+):** Locator three-region rebuild, Sequencer live-capture table + token-location radios, Comparer
  two-shelf model, Decoder ops rail, Extensions inventory, Discover resource tiles + hub; Repeater bottom search
  bars + Response Diff; Scanner policy disclosure/threshold select.

## UI parity pass R30 — Discover hub (2026-12-18)

From the other-tabs vision audit (Discover).

- **Explore row:** five resource tiles directly under the hero, each with a line icon, title and subtitle —
  **Documentation** (scrolls to Getting started), **Roadmap** (→ Roadmap tab), **Issues** (→ Scanner • Issues),
  **Releases** (Roadmap + scroll), **Contributing** (scrolls to the footer note).
- **Discover more:** four feature cards with mini visuals — **Command palette** (`Ctrl K` mock; button opens the
  palette overlay), **Scripts & custom checks** (`report("Missing nosniff", "low");` → Extensions), **MCP agents**
  (`dkproxy_search_flows({"query":"token"})` → Agents), **Inspector** (Method/Path/Status mock → Target).
- **Tool directory demoted:** the 14-card “What is inside” grid is renamed **All tools** and moved below Getting
  started (order: hero → Explore → Discover more → Getting started → All tools → Roadmap). Discover sub-tabs and
  hero are unchanged.
- **Verified:** agents-extensions, extensions-tabs and open-suite-ui smokes unchanged; **51/51 smokes** (isolated
  APPDATA), Go **104/104** (Windows `4.610s`, Linux cached ok), vet clean; exe **19,685,376 B** SHA-256
  `302a4d1180ddad7905ae41c6f99269179967f20598cd5282f19cab94107c6e58`; Linux ELFs **26,219,040 / 25,380,408 B** (`0455335e…21e0` / `1e7cf17d…8198`),
  Linux server smoke 9/9; assets 504.26 kB JS / 130.36 kB CSS; `report/clone-r30-smoke-audit.log`; shots
  `report/desktop-go-mvp-screenshots/r30/`.
- **Honest limit:** resource tiles are in-app shortcuts (scroll / sub-tab / tool switch); there is no external docs
  site or local markdown viewer to open.
- **Next (R31+):** Locator three-region rebuild, Sequencer live-capture table + token-location radios, Comparer
  two-shelf model, Decoder ops rail, Extensions inventory; Repeater bottom search bars + Response Diff; Scanner
  policy disclosure/threshold select.

## UI parity pass R31 — Sequencer live capture (2026-12-18)

From the analysis vision audit (Sequencer).

- **Select live capture request** section at the top of Live capture (collapsible `<details id="seq-pick" open>`):
  table of the 12 newest captured flows — `# | Host | Method | Request | Time | Use` — loaded from `App.GetFlows`.
  **Use** fills the capture form from that flow (URL incl. scheme/port, method, `Name: value` headers, body; the
  Headers-and-body section opens automatically), marks the row and shows “Using captured flow #N — METHOD URL ·
  Clear”. Empty state explains to capture traffic first.
- **Token location within response** radios: **Cookie** / **Form field** / **Custom regex**. Cookie/Form take a name and
  build the extraction regex (`sessionid` → `sessionid=([^;\s]+)`, `token` → `token=([^&\s]+)`) shown in a live
  `Regex:` hint and synced into Token regex; Custom (default) keeps the editable regex and hides the name input.
- **“No analysis yet” moved to Manual load** — Live capture / Settings show no stale placeholder before a capture.
- **Smoke updated:** live tab asserts no `.seq-empty` and checks `#seq-pick` + the three location radios; Manual load
  still asserts the empty block. **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.699s`, Linux cached
  ok), vet clean; exe **19,691,520 B** SHA-256 `c82ef271baa3e73365fdcd1e4ac876ce4863afc90c6a89d6796de72ae1977187`; Linux ELFs **26,227,264 / 25,388,632 B**
  (`4b64501f…175b` / `2706559a…1a6c`), Linux server smoke 9/9; assets 508.90 kB JS / 131.45 kB CSS;
  `report/clone-r31-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r31/`.
- **Honest limits:** picker selection is not persisted; Cookie/Form regexes are simple single-value patterns — JSON
  tokens, multi-value cookies or quoted attributes need Custom regex.
- **Next (R32+):** Locator three-region rebuild, Comparer two-shelf model, Decoder ops rail, Extensions inventory;
  Repeater bottom search bars + Response Diff; Scanner policy disclosure/threshold select.

## UI parity pass R32 — Decoder operations rail (2026-12-18)

From the analysis vision audit (Decoder).

- **Operations rail (right, 228 px):** all 21 operations in their native families — `Encode / decode` (URL, HTML, Base64,
  Base64URL, Hex; decode + encode), `Compression` (Gzip decode/encode, Deflate decode, Zlib decode), `Structured`
  (JWT decode, JSON pretty print), `Hash` (SHA-256, SHA-512), `Transform` (Upper, Lower, Reverse). Click an op → it is
  selected (syncs `#dec-op`), highlighted and run; changing the dropdown re-highlights the rail. Sticky, scrolls on its
  own, stacks below the editor under 900 px.
- **Full-width stacked editor:** Input textarea 992 px wide (was ~590), then hints, then Output + error — everything
  inside `.dec-main`. Output → Input chaining unchanged.
- **Controls demoted:** one compact row — Operation select, Smart decode, Apply (primary), Output → Input, Clear, with
  Copy output pushed to the right.
- **Verified:** 5 rail groups / 21 ops; `aGVsbG8gcmFpbA==` + Base64 decode rail click → `hello rail`; select change syncs
  rail; Base64 encode → `YUdWc2JHOGdjbUZwYkE9PQ==`; both decoder smokes pass unchanged. **51/51 smokes** (isolated APPDATA),
  Go **104/104** (Windows `4.580s`, Linux cached ok), vet clean; exe **19,693,568 B** SHA-256
  `893e8c43c6e1f6387029df4d14e97b4dc5d63c8ed17a3a0a9315e8af5335378f`; Linux ELFs **26,227,264 / 25,388,632 B** (`c825cfa8…5044` / `d1718587…a2e0`),
  Linux server smoke 9/9; assets 509.78 kB JS / 132.90 kB CSS; `report/clone-r32-smoke-audit.log`; shots
  `report/desktop-go-mvp-screenshots/r32/`.
- **Honest limit:** dkproxy has no encrypt/decrypt operations, so the rail has five native families rather than the
  reference’s Decode/Encode/Hash/Crypto; the `<select>` stays as the keyboard/AT-accessible control.
- **Next (R33+):** Locator three-region rebuild, Comparer two-shelf model, Extensions inventory; Repeater bottom search
  bars + Response Diff; Scanner policy disclosure/threshold select.

## UI parity pass R33 — Scanner policy (2026-12-18)

From the other-tabs vision audit (Scanner).

- **Policy help collapsed:** the thresholds/disabled-rules paragraph is a `<details id="sc-rule-help">` disclosure
  (“▸ How thresholds and disabled rules work”) above the toolbar on Passive rules, and `#sc-active-rule-help` on
  Active policy; opening shows the same text (`#sc-rule-note` / `#sc-active-rule-note`).
- **Bulk threshold select:** `Set all thresholds [Choose a level… ▾]` — Low (weaker evidence, more false positives),
  Medium (balanced), High (strong evidence only), Default (every rule’s own) — replaces the four `Threshold …`
  buttons. Choosing a level calls `SetScanRulesThreshold("passive", …)`; the per-row Threshold column and persistence
  are unchanged.
- **Smoke strengthened:** `ui-desktop-scanner-policy-smoke.cjs` asserts the help starts collapsed, expands to the note
  text, old threshold buttons are gone, and drives bulk LOW/DEFAULT through `#sc-rule-set-all` (`policyHelp` step).
- **Verified:** **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.675s`, Linux cached ok), vet clean;
  exe **19,694,592 B** SHA-256 `f422af1c18f229ff42d0904c1f85dc991647e4881293a9d93d3e15b26310a6fe`; Linux ELFs **26,231,360 / 25,388,632 B**
  (`2c3b14e2…8aec` / `ad774e66…90ca`), Linux server smoke 9/9; assets 509.91 kB JS / 133.29 kB CSS;
  `report/clone-r33-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r33/`.
- **Honest limits:** beyond set-all thresholds, rules are still edited one row at a time; Active policy strength has no
  bulk select yet.
- **Next (R34+):** Locator three-region rebuild, Comparer two-shelf model, Extensions inventory; Repeater bottom search
  bars + Response Diff; Collaborator listener settings.

## UI parity pass R34 — Comparer actions (2026-12-18)

From the analysis vision audit (Comparer).

- **Words / Bytes top-level actions:** `#cmp-words` and `#cmp-bytes` beside Compare set Mode to Words / Hex and run the
  diff immediately (Mode select stays in sync). Verified: Words → `Words compare · 4 difference(s) — +3 added, −1
  removed, 27 unchanged`; Bytes → `Hex compare · A 59 bytes · B 62 bytes · 46 differing byte(s)`.
- **Masks… in the action row:** `#cmp-masks` is now an inline `<details>` popover beside Compare · Words · Bytes · Swap
  A/B · Clear; opening it shows Dates & times / UUIDs / Long hex tokens / Numbers + explanation over the shelf. The
  `#cmp-mask-*` ids and handlers are unchanged; removing the old full-width Masks row moves the shelf/editors up.
- **Verified:** all four comparer smokes pass unchanged (`decoder-comparer`, `decoder-comparer-parity` incl. masks,
  `comparer-shelf`, `comparer-draft`); **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.667s`, Linux
  cached ok), vet clean; exe **19,695,616 B** SHA-256 `3911ac915094f581bb311bb19b8d8a10f9174b5892731ad0bd79041994cf60c8`; Linux ELFs **26,231,360 / 25,392,728 B**
  (`e982ed46…2c08` / `5a918227…e2f7`), Linux server smoke 9/9; assets 510.29 kB JS / 134.15 kB CSS;
  `report/clone-r34-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r34/`.
- **Honest limit:** the two-shelf model (stacked `Select item 1 / item 2` tables with per-shelf Paste/Load/Remove/Clear)
  is not rebuilt — the A/B textareas, Items strip, Mode select and Swap remain.
- **Next (R35+):** Locator three-region rebuild, Extensions inventory; Repeater bottom search bars + Response Diff;
  Collaborator listener settings collapsible + mint toolbar; Comparer two-shelf model.

## UI parity pass R35 — Collaborator Listener settings (2026-12-18)

From the other-tabs vision audit (Collaborator).

- **Listener settings disclosure:** the Listener panel is now status + `Start listener` / `Stop` + the LAN hint, then
  `<details id="collab-listener">` “▸ Listener settings `bind:port`” holding Bind host, Port and Base URL
  (`#collab-bind`, `#collab-port`, `#collab-base` unchanged). It is open while the listener is stopped (port editable
  before starting), collapses automatically once running, and reopens on Stop; the summary shows the current
  `host:port`.
- **Smoke strengthened:** `ui-desktop-collaborator-smoke.cjs` asserts the disclosure is closed after Start and open
  again after Stop; all existing steps pass.
- **Verified:** **51/51 smokes** (isolated clean APPDATA; a first pass hit one transient `ui-desktop-sequencer-smoke`
  liveCapture timeout that passed alone on rerun — the clean full pass is recorded, and its `67-sequencer-failure.png`
  was removed), Go **104/104** (Windows `4.625s`, Linux cached ok), vet clean; exe **19,696,640 B** SHA-256
  `53e936d8661c9c65ba2fa45f128f9ff8a763e367a343e5ecff9537c2d10dd29a`; Linux ELFs **26,231,352 / 25,392,736 B** (`30f8e33d…739c` / `7832eeb2…3594`), Linux server
  smoke 9/9; assets 510.57 kB JS / 134.78 kB CSS; `report/clone-r35-smoke-audit.log`; shots
  `report/desktop-go-mvp-screenshots/r35/`.
- **Honest limit:** mint toolbar stays “How many / Generate & copy / payload base” (no count spinner, Include server
  location or Copy-to-clipboard cluster); changing bind/port/base while running needs the disclosure opened first,
  then Restart listener.
- **Next (R36+):** Locator three-region rebuild, Extensions inventory; Repeater bottom search bars + Response Diff;
  Comparer two-shelf model.

## UI parity pass R36 — Locator empty state (2026-12-18)

From the analysis vision audit (Locator).

- **One empty state:** before the first search the hits pane shows a centred block — magnifier illustration, **“Search
  captured traffic”**, one helper paragraph — and `#loc-detail` is left empty (the second dashed placeholder is gone).
- **Contracts kept:** `.collab-empty` stays inside `#loc-hits`; “No matches” and error states unchanged; all three
  locator smokes pass unchanged.
- **Verified:** **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.559s`, Linux cached ok), vet clean;
  exe **19,696,640 B** SHA-256 `223e78cbd0b2dd6b2d881545697d7c67421f25fafa29e2d4313bc1781ad09db4`; Linux ELFs **26,231,352 / 25,392,728 B**
  (`111d035a…5e03` / `a58f53ed…27b4`), Linux server smoke 9/9; assets 510.90 kB JS / 134.90 kB CSS;
  `report/clone-r36-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r36/`.
- **Honest limit:** empty-state consolidation only — the three-region rebuild (Watches rail, results columns,
  Request/Response detail) is still not done.
- **Next (R37+):** Locator three-region rebuild; Extensions inventory; Repeater bottom bars + Diff; Collaborator mint
  toolbar; Comparer two-shelf model.

## UI parity pass R37 — Extensions header + search (2026-12-18)

From the other-tabs vision audit (Extensions).

- **Compact header:** one-line lead and a quiet `6 tabs · script & check library` note on the right (the orange pill
  is gone); `.ext-head h1` still “Extensions”.
- **Library search** (`#ext-search`) in the Installed / Custom scan checks / Script library toolbar: filters by name,
  description, language, kind and body; count appends `· showing N`; “No entries match” empty state; clearing restores
  the list; switching tabs resets the query. Verified: 2 entries → “cookie” → 1 row; “zzz-no” → no-match; cleared → 2.
- **Verified:** **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.624s`, Linux cached ok), vet clean;
  exe **19,698,176 B** SHA-256 `bce5d961c562e0ec757aa2139c5a62df673118b6027bdcaf7a59a00280894b8a`; Linux ELFs **26,231,352 / 25,392,736 B**
  (`a1d4ee1a…d09a` / `c14de2c9…e1cd`), Linux server smoke 9/9; assets 511.48 kB JS / 135.14 kB CSS;
  `report/clone-r37-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r37/`.
- **Honest limits:** the card-list inventory stays (no `Loaded | Type | Name | System impact | Auto-reload` table,
  no Add/Remove/Up/Down command stack), there is no Details | Output | Errors diagnostics pane and no system-impact
  meter — header density + search only.
- **Next (R38+):** Extensions inventory/diagnostics; Locator three-region rebuild; Repeater bottom bars + Diff;
  Comparer two-shelf model; Collaborator mint toolbar.

## UI parity pass R38 — Active policy bulk strength (2026-12-18)

Follow-up to R33 (its honest limit: no bulk strength select).

- **Set all strengths** select (`#sc-active-set-strength`) in the Active policy toolbar after Reset defaults:
  Choose a level… / DEFAULT / LOW / MEDIUM / HIGH / INSANE → `App.SetScanRulesStrength("active", …)`; every active
  rule’s Strength select updates, per-row overrides still work and persist across reload.
- **Smoke extended:** `ui-desktop-scanner-policy-smoke.cjs` adds `bulkStrength` — LOW sets all 14, override `http-trace`
  HIGH, reload keeps HIGH and `cors-origin-reflection` disabled. Fresh-project check: HIGH → 14/14.
- **Verified:** **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.651s`, Linux cached ok), vet clean;
  exe **19,698,176 B** SHA-256 `831bdb83e512fb242217d7f9782fbb68af02d3c208e2c13565ff0fd3dce8553d`; Linux ELFs **26,235,448 / 25,392,728 B**
  (`faf8f348…3f77` / `a12256fe…e56d`), Linux server smoke 9/9; assets 511.95 kB JS / 135.14 kB CSS;
  `report/clone-r38-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r38/`.
- **Honest limits:** no bulk threshold select on Active policy (bulk threshold is passive-only); the strength select is a
  one-shot command (resets to “Choose a level…” after apply).
- **Next (R39+):** Extensions inventory/diagnostics; Locator three-region rebuild; Repeater bottom search bars + Diff;
  Comparer two-shelf model; Collaborator mint toolbar.

## UI parity pass R39 — Repeater history arrows (2026-12-18)

From the core vision audit (Repeater).

- **History arrows** beside the History select in the Repeater primary toolbar: `#rp-hist-prev` (‹ Older response) and
  `#rp-hist-next` (› Newer response). They step through stored responses (oldest → newer → back to Current) by setting
  `tab.viewHistory` and re-rendering, so the “viewing old response” status, response pane and request view stay in
  sync. Disabled at the ends; shown only when the tab has history.
- **Smoke extended:** `ui-desktop-repeater-depth-smoke.cjs` adds `historyArrows` (oldest: ‹ disabled, › enabled → newer
  index 1 `second-1` → Current clears old-view status → ‹ back → select `0` shows `fast-1`).
- **Verified:** **51/51 smokes** (isolated APPDATA), Go **104/104** (Windows `4.794s`, Linux cached ok), vet clean;
  exe **19,699,200 B** SHA-256 `533ee8249c756dbbe2159108ac8d01082119bec05cf4a815887e5d5d61494bf9`; Linux ELFs **26,235,464 / 25,396,824 B**
  (`5d4e4990…9ad6` / `871ebbbf…ba47`), Linux server smoke 9/9; assets 512.56 kB JS / 135.27 kB CSS;
  `report/clone-r39-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r39/`.
- **Honest limits:** history is in-memory per tab; the dropdown remains the labelled control; no diff between two stored
  responses (Compare remains via Send to Comparer).
- **Next (R40):** final wrap-up — remaining audit gaps stay documented (Extensions inventory/diagnostics, Locator
  three-region layout, Comparer two-shelf, Collaborator mint toolbar, Repeater response diff).

## Intruder result viewer + side-panel Save (post-goal user request, 2026-12-18)

From the user request + Burp screenshots (Repeater `Request | Response` two-pane; Settings side panel with Save attack first).

- **Request | Response viewer for the selected result:** the Attack results section (46% of the view) is a results table
  (max 42%, scrolls) plus a detail pane: `Result #N · payload · status · ms · bytes`, then the same side-by-side
  `MessageEditor` panes as Repeater — **Request** | **Response**, Pretty/Raw/Hex/Render tabs, Find, read-only. Clicking a
  row selects + highlights it and switches the viewer; the first result is auto-selected after a run and on restored
  runs; flows are fetched with `App.GetFlow` and cached per run (spinner while loading).
- **Record results as flows is ON by default** (state + new-tab default, like Burp’s default Store requests/responses), so
  every result has its request/response and Send-to buttons. Turn it off: Send-to shows `—` and the viewer shows “This
  result has no stored request/response. Turn on Record results as flows in Settings…”.
- **Run history row removed** (`#it-run-history` / `#it-run-info` gone); persisted runs still restore the latest run after
  reload; tab-close / Discover copy no longer mention run history.
- **Saved attacks in the side panel:** “Saved attacks” is the first block of the Settings panel in `#it-right` — select,
  **Save attack** (primary), Delete, Export…, Import…, hint; the old saved-attack toolbar row is gone; the active-pool
  hint moved into the Resource pool panel.
- **Tests:** `ui-desktop-intruder-history-smoke.cjs` rewritten for the new layout (no Run history row; saved controls in
  the side panel; latest run auto-restored with Request | Response panes); `ui-desktop-intruder-send-to-smoke.cjs` adds a
  `resultViewer` step (2 panes, row click switches to result #2 + highlight) and the no-flow placeholder check. Depth,
  tabs, pause smokes pass unchanged. **51/51 smokes**, Go **104/104** (Windows `4.744s`), vet clean; exe **19,702,784 B**
  SHA-256 `5d6ed48b38882eed3eb41e891354e1d269cae0f95676829ffa74fbf8c5c6716f`; Linux ELFs **26,239,560 / 25,396,848 B** (`27020708…e6f6` / `d77f2dc1…1bea`),
  Linux server smoke 9/9; assets 515.07 kB JS / 136.44 kB CSS; `report/clone-r42-smoke-audit.log`; shots
  `report/desktop-go-mvp-screenshots/r42/`.
- **Honest limits:** Body preview column kept (existing smokes assert it); no separate Store requests / Store responses
  toggles; no results column chooser.

## Intruder results popup + Dashboard task Delete (post-goal user request, 2026-12-18)

From the user request: “There is not delete option from the dashboard to delete also the intruder result table should be on
popum new tab and after closing it can attached to dashboard and can view from there.”

- **Results are a popup window:** the inline results section is removed from the Intruder view; after an attack finishes
  the modal **Attack results popup** (`#it-result-popup`) opens automatically — header “▤ Attack results — <attack tab>”,
  `run #N · attached to the Dashboard task`, Close ×; results table on top + selected result's **Request | Response**
  viewer below (same MessageEditor as Repeater: Pretty/Raw/Hex/Render + Find; row click highlights + switches; first row
  auto-selected). Toolbar **`▤ Results (N)`** (`#it-open-results`) re-opens it; Esc, backdrop, Close, switching tools or
  attack tabs close it; Send-to Repeater/Intruder/Comparer closes it and switches tools.
- **Attached to the Dashboard:** `Task.RefID` (`tasks.ref_id` column + migration) stores the run id for each attack. The
  Dashboard Intruder task shows **“Open results →”**; clicking it loads `App.GetIntruderRun(task.refId)` and opens the same
  popup over the Dashboard (header `run #N · opened from Dashboard`). Tasks without refId fall back to target/title
  matching. Closing the popup from Intruder toasts that the run stays attached to its Dashboard task.
- **Dashboard Delete:** every task card has a **Delete** button (`data-act="delete"`, confirms first → `App.DeleteTask(id)`
  → list + selection refreshed). Live tasks are soft-hidden (`hidden=1`) and `SyncLiveTasks` skips hidden rows so they stay
  deleted; **New live task** calls `App.RestoreLiveTasks` and restores both live tasks. Clear now deletes non-live tasks
  and hides live ones.
- **Go/bindings:** Task.RefID; task schema/migrations; DeleteTask/ClearTasks/RestoreLiveTasks; SyncLiveTasks hidden;
  task created after the run with RefID; Wails bindings regenerated (148 methods / 83 models); `live_tasks_test.go`
  updated for hidden/restore/refId/per-task delete.
- **Tests:** intruder-history smoke extended (popup auto-open; reload → Results (1) re-opens; Dashboard task Open results →
  popup with 1 row + 2 panes; Delete task; live delete stays + New live restores); send-to smoke (popup + resultViewer +
  no-flow placeholder); tabs, depth, pause, phase2 and `ui-desktop-smoke` adapted to close/re-open the popup.
  **51/51 smokes**, Go tests pass (`4.768s`), vet clean; exe **19,711,488 B** SHA-256 `6449feead71780a7bb91142b9eff380a56c59b3abf1c50c44517e8f4fe5a3dbe`; Linux ELFs
  **26,248,672 / 25,406,184 B** (`df501553…3163` / `160cb0a4…5e33`), Linux server smoke 9/9; assets 519.54 kB JS /
  137.41 kB CSS; `report/clone-r43-smoke-audit.log`; shots `report/desktop-go-mvp-screenshots/r43/`.
- **Honest limits:** the popup is an in-app modal window (not an OS/browser window); deleting a task does not delete the
  persisted run or its flows; older tasks without refId rely on best-effort matching.

## Intruder results table columns (post-goal follow-up, 2026-12-18)

User request: “Remove body previvew from the intruder results as we already have request/response also instead add response time,
content length and if we include something in the grap that should be in that table above the request/response”.

- `renderIntruderResults` in `frontend/src/main.js`: **Body preview column removed** from `#intruder-table` (the Request | Response
  viewer below already shows the response body; result errors now appear as a badge under Status).
- **Response time** (`td.it-rt`, e.g. `3 ms`) and **Content length** (`td.it-cl`, e.g. `56 B`) are explicit column headers,
  replacing the terse `ms` / `Length`; viewer meta reads `status 200 · response time 3 ms · content length 56 bytes`.
- **Grep match** / **Grep extract** are their own columns in the table above the Request | Response viewer when the run's grep
  produced values (`hasGrep` → 8 columns; otherwise 6). Columns: `# | Payloads | Status | Response time | Content length |
  [Grep match | Grep extract] | Send to`.
- Smokes updated: `ui-desktop-smoke` checks the new header (no Body preview), grep match/extract values in the table and the
  response body in Request|Response; `intruder-history` checks headers + row-click viewer swap; `intruder-tabs` checks headers and
  viewer content per tab/restore; `intruder-depth` checks brute-forcer/redirect/pitchfork bodies via the viewer (selects row `aa`);
  `intruder-send-to` checks new headers and payload-only rows; `intruder-pause` still sees its grep match.
- **Verified:** 51/51 smokes isolated clean APPDATA (`report/clone-r44-smoke-audit.log`); Go tests pass (`4.700s`), vet clean
  (no Go changes this round); exe **19,711,488 B** SHA-256 `c7aa2fa932aa2785dfdc82123dd696ac714392875b2b4dbcf6e5d8822c657622`; Linux ELFs **26,248,672 / 25,406,184 B**
  (`8647f93d…b412` / `59cf0ce0…4f91`), Linux server smoke 9/9; assets `index-DtWeaM0y.js` 519,966 B + `index-DTugaYvZ.css`
  137,405 B; shots `report/desktop-go-mvp-screenshots/r44/` (2); plan §3ap.
- **Honest limits:** grep columns only appear when a result row has a grep match/extract value; `bodyPreview` stays in the Go
  `IntruderResult` model/JSON for compatibility.

## MCP server listen host option + Collaborator Interactsh client (post-goal, 2026-12-18)

User request: “in mcp server instead of localhost put option to listen on 0.0.0.0 so whole network can access, also in the
collaborator tab add interactsh client with option to choose the domain and other configs with custom poll interval set and
render and filter for http/https/dns/smtp/ldap/ interactions”.

- **MCP server bind option:** the Agents tab server bar has `#ag-bind` — `localhost (127.0.0.1)` (default) or `all interfaces
  (0.0.0.0) — network` (disabled while running). Go: `StartAgentServer(port, bindHost)` (empty = saved bind),
  `normalizeAgentBind` (refuses anything but 127.0.0.1/0.0.0.0 aliases), `agentLANAddrs`, `AgentsState.Bind` / `LANAddrs`,
  `agent_meta.bind` persistence; reported address for 0.0.0.0 is `0.0.0.0:<port>`. While on 0.0.0.0 the UI shows “MCP server
  listening on all interfaces at http://0.0.0.0:<port>/mcp — network URL http://<lan>:<port>/mcp” and the endpoint/JSON
  snippet/curl use the LAN URL. Agents still need their bearer tokens. Tests: `agent_bind_test.go`; agents smoke step
  `networkBind`.
- **Collaborator → Interactsh client panel** (new `interactsh.go`, no external dependencies): Server domain select with presets
  `oast.pro` (default), `oast.live`, `oast.site`, `oast.online`, `oast.fun`, `oast.me`, `interact.sh` + **Custom server URL…**
  (self-hosted e.g. `http://127.0.0.1:8443`); optional **Auth token** (`Authorization: <token>`); **Poll interval** in seconds
  (1–3600, default 5); Connect / Reconnect / Disconnect; payloads `<correlationID><13-char nonce>.<domain>` hosts and
  `http://<host>` URLs with Copy URL / Copy host; status (`Connected · <serverURL> · correlation <id>`), errors and last poll
  error. Config persisted per project in `agent_meta` (`interactsh.domain`, `interactsh.token`, `interactsh.pollInterval`).
  Protocol: `POST /register` `{public-key (base64 PEM PKIX), secret-key, correlation-id}`, `GET /poll?id=&secret=`,
  `POST /deregister`; RSA-OAEP-SHA256-wrapped AES-256 key + AES-CTR (PKCS1v15 + AES-CFB fallback for older servers),
  plaintext extra/tlddata, batched arrays tolerated; https→http retry once. Bindings: `GetInteractshState`, `StartInteractsh`,
  `StopInteractsh`, `SaveInteractshConfig`, `MintInteractshPayloads`, `PollInteractsh`.
- **Polling:** “Poll now” polls the Interactsh server when connected; “Poll automatically” polls every *Poll interval* seconds
  while the Collaborator tab is open and connected (plus the 1.2 s local refresh); polls are serialised and replayed rows are
  deduplicated (source=interactsh AND raw_text).
- **Protocol-aware interactions table:** new **Proto** badge column (`collab-proto-*`), filter chips **All · HTTP · HTTPS ·
  DNS · SMTP · LDAP** (was All/HTTP), search covers protocol/host/source too; detail pane adds Protocol, Source and a
  “Raw interaction” block for Interactsh rows (HTTP(S) also parsed Headers/Body). Mapping: HTTP/HTTPS → parsed method/path/
  query/headers/body; DNS → method DNS, path q-type; SMTP → method SMTP, path smtp-from; LDAP → LDAP; token = short payload
  label. Store: `collaborator_interactions` adds `protocol`, `source`, `raw_text` (+ additive migration) and
  `InsertInteractshInteraction`.
- **Tests:** `interactsh_test.go` (`TestInteractshNormalizeAndDefaults`, `TestInteractshClientFlow`, `TestInteractshLegacyCryptoAndPollErrors`), `agent_bind_test.go`; new `ui-desktop-collaborator-interactsh-smoke.cjs` (11 steps with a mock Interactsh server speaking real RSA-OAEP/AES-CTR: presets, custom URL, wrong-token auth error, connect, payloads/clipboard/Copy host, Poll now → 5 protocol rows, each filter chip, DNS/HTTP raw detail, auto-poll at 1 s, reload persistence, disconnect/deregister, `oast.fun` preset persisted); collaborator smoke now checks 6 chips + Proto header + HTTP badge on local rows; agents smoke step `networkBind`.
- **Verified:** **52/52 smokes** isolated clean APPDATA (`report/clone-r45-smoke-audit.log`); Go tests pass (`5.221s`, 108 tests),
  vet clean; exe **19,837,952 B** SHA-256 `b429f5a0d9fdf168f402a46b0dc90868e57681f6cd4a19614bfd4780b64a7247`; Linux ELFs **26,407,648 / 25,570,000 B**
  (`df8f9244…9dc6` / `fefa087d…3239`), Linux server smoke 9/9; assets `index-DwOInRAu.js` 536,436 B + `index-DtucIHhI.css`
  139,291 B; bindings 154 methods / 86 models; 96 top-level PNGs (0 failure) + `r43/` 3 + `r44/` 2 + `r45/` 3; plan §3aq.
- **Honest limits:** Interactsh needs outbound HTTPS to the chosen server; session/payloads are app-memory only (config +
  interactions persist; an app restart needs Connect again); auto-polling runs while the Collaborator tab is open;
  non-listed protocols (SMB/FTP…) appear under All; the built-in MCP server has no TLS — 0.0.0.0 mode relies on the per-agent
  bearer tokens.

## Hotkeys — Open Suite–style rebindable shortcuts (post-goal, 2026-12-18)

User request: “Implement the Hotkeys same as Opensuite for different shortcuts”.

- **Action registry (`frontend/src/main.js`, `HOTKEY_ACTIONS`):** 50 actions in 11 categories — Switch tab 21, Tab 2, Open 5, Intercept 5, Repeater 1, Create 1, Send 3, Export 2, Edit 8, Scan 1, View 1 — each with `name`, `category`, default binding and a `run` callback. Defaults follow Open Suite where dkproxy has the same action: Go to Proxy `Ctrl+Shift+P`, Go to Repeater `Ctrl+Shift+R`, Go to Logger `Ctrl+Shift+L`, Go to Organizer `Ctrl+Shift+O`, Go to Intruder `Ctrl+Shift+1`, Go to next tab `Ctrl+Equals`, Go to previous tab `Ctrl+Minus`, Base64-encode `Ctrl+B`, Base64-decode `Ctrl+Shift+B`, URL-encode key characters `Ctrl+U`, URL-decode `Ctrl+Shift+U`, Delete line `Ctrl+D`, Search in editor `Ctrl+S`, Next/Previous search result in editor `Ctrl+Period`/`Ctrl+Comma`, Toggle interception on/off `Ctrl+T`, Forward intercepted message `Ctrl+F` (only in Proxy → Intercept with held messages and no text field focused), Send Repeater request `Ctrl+Space` (`Ctrl+Enter` on Mac), Send to Repeater `Ctrl+R`, Send to Intruder `Ctrl+I`, Send to Organizer `Ctrl+O` (selected flow in Proxy → HTTP history). Everything else is unbound and assignable.
- **Dispatcher (`initHotkeys()`):** one capture-phase `document` keydown listener; requires Ctrl or Cmd (+ optional Shift/Alt); key names mirror Open Suite (`Equals`, `Minus`, `Period`, `Comma`, `Space`, letters/digits, arrows, F-keys…); modifier-only presses and auto-repeat are ignored; events inside the edit dialog / open Quick Search overlay are left alone (Search & Palette shortcuts still toggle); an action whose context does not apply returns `false` and the key is not consumed (e.g. Ctrl+F in a message editor still opens Find, Forward fires only in the intercept view). Edit actions (`hotkeyTransform`, `hotkeyDeleteLine`) act on the selected text in a focused textarea/input/contenteditable and dispatch `input` so MessageEditor drafts, highlighting and gutter update; Search/next/prev use `root.__msgEditor` to open/step the focused editor’s find bar. Go-to actions reuse the Command Palette/native-menu command implementations; `Send Repeater request` calls `sendCurrentRepeater()`; `Send to …` call `sendFlowToRepeater/Intruder/Organizer`; `Forward intercepted message` calls `interceptAction("resume", false)`. The old hard-coded Ctrl+K branch in `bindShellEvents` was removed.
- **Settings → Hotkeys page:** Settings side nav gains a clickable **Hotkeys** entry (`settingsSideNavHtml`, `bindSettingsSideNav`); switching to Settings from elsewhere resets to the general Proxy page (`switchTab`). The page (`renderHotkeysSettingsView`) has heading, description, filter `#hk-search` (action / category / current binding), count `N of 50 actions · M custom`, `Reset all to defaults`, the Open Suite note (“Double-click an action to give it a different hotkey. Every hotkey must include the Control key (the Command key on a Mac) and may add modifiers such as Shift.”), and `#hotkeys-table` (Action | Category | Hotkey; scrollable, sticky header, mono pill, `—` unbound, `custom` tag; rows focusable, double-click / Enter edits). Edit dialog `#hk-edit-overlay`: title + category pill, “Press the new hotkey for “<Action>”:”, read-only capture field `#hk-capture`, problem line `#hk-problem`, default hint, Reset to default / Clear / Save / Cancel / Close / backdrop / Escape; no-Control presses show “A hotkey must use the Control key.” and are not captured; conflicts show `Already assigned to “<Other>”, which will be unassigned.`; saving clears other actions bound to the combo, stores an override (or deletes it when equal to the default / when unchanged), refreshes the table & menu labels, toasts. Clear stores `""`; Reset all wipes overrides (`{}` in `localStorage`).
- **Persistence:** `localStorage` key `dkproxy.hotkeys.v1` → JSON map `{ actionName: "Ctrl+…" }` (only overrides); loaded in `init()` before the first render, saved on every change. No Go API or Wails bindings change (154 methods / 86 models).
- **Entry points:** Help menu → `Hotkeys…` (opens Settings → Hotkeys); Command Palette → `Go to Settings → Hotkeys`; View/Help menus show live kbd labels for Quick Search / Command Palette / Open hotkeys settings via `hotkeyMenuKbd`.
- **Tests:** `scripts/ui-desktop-hotkeys-smoke.cjs` — 17 steps: open shortcuts (Ctrl+K / Ctrl+Shift+K), tab hotkeys (Ctrl+Shift+P/R/L/O/1, Ctrl+Equals/Ctrl+Minus, unbound Ctrl+Shift+8), Ctrl+T toggle interception verified on the Intercept pill, Send to Repeater Ctrl+R from a seeded history flow, text-edit hotkeys in the Repeater editor (Base64 round-trip, URL round-trip, Delete line, Ctrl+S find, Ctrl+Period/Ctrl+Comma counts, Escape), Ctrl+Space send verified at a local origin (edited request delivered, response shown), Send to Intruder Ctrl+I, Send to Organizer Ctrl+O, Hotkeys page structure/defaults, filter, rebind Go to Decoder → Ctrl+Shift+9 + use, plain key rejected, conflict unassign + use, reset to default, clear + key dead, Escape cancel, reload persistence, Reset all, Help → Hotkeys… + live kbd labels + return to Proxy settings. Shots `r46/r46-hotkeys-settings.png`, `r46/r46-hotkeys-conflict.png`.
- **Verified:** full isolated-appdata audit **53/53 PASS** (`clone-r46-smoke-audit.log`); Go tests 108 pass (`5.208s` Windows, `5.882s` Linux), `go vet` clean; `wails3 build` → `bin\dkproxy.exe` **19,857,920 B** SHA-256 `b9c38a9876048c867728aea7830306212e3101c6385cf71b5acc7acd8d4786ec`; embedded assets `index-sE33AxwK.js` 554,113 B + `index-CTedY6cL.css` 141,817 B; Linux ELFs **26,428,080 B** (`de1f21e2…0962`) / **25,590,472 B** (`78588318…ff64`), Linux server repeater-tabs smoke 9/9, hotkeys smoke against the Linux-hosted server passed the pre-network steps before the Windows-only origin seed.
- **Deviations / limits:** dkproxy keeps `Ctrl+K` Quick Search and `Ctrl+Shift+K` Command Palette (Open Suite default palette is Ctrl+K); editors keep `Ctrl+F` Find alongside `Ctrl+S` Search in editor; native clipboard/undo/redo/caret actions and Open Suite actions without a dkproxy equivalent are not listed; overrides are per-user in the WebView profile, not per project or synced; native OS menu labels are static.

## Host header in raw requests + Repeater SNI override + HTTP/2 engine (post-goal, 2026-12-18)

User request: “The raw request in any where intruder repeater proxy does not contain the Host header also add the feature of SNI override in repeater tab ALso implement the engine to support http/2 protocol sending to server same as burpsuite”.

- **Host header in raw requests (frontend, `frontend/src/main.js`):** captured flows strip `Host` (stored on `flow.host/port`), so request drafts now carry `scheme`/`host`/`port` (`draftFromFlowRequest`, `draftFromRequest`, Intruder draft) and `rawTextOf` uses `requestHeadersWithHost(headers, host, port, scheme)` to prepend `Host: host[:port]` (default port omitted) whenever the headers lack a non-empty Host. Covers Proxy → Intercept editor, Proxy → HTTP history detail (Pretty/Raw/Hex), Logger/Target/Locator detail, Repeater, Intruder template + preview + results viewer, and `flowComparerPayload` for Send to Comparer. `parseRawMessage` normalises `HTTP/2.0`→`HTTP/2`; `MessageEditor.sync()` parses the raw `Host` back into `draft.host` and `draft.port` (explicit port only; port-less Host keeps the configured port), never duplicating Host. Repeater raw Host edits ↔ `#rp-host`/`#rp-port`; `refreshRequestEditorHost` rewrites the raw Host line when target inputs/scheme change. Proxy intercept `onChange` syncs `flow.host`/`port`/`url`, so forwarding after a Host edit routes to the new target. Intruder templated Host headers (`Host: §p§.vhost.test`) keep the dial target and are rendered into the outgoing Host/`:authority` via `upstreamOptions.HostHeader` in the Go engine.
- **Repeater SNI override:** `#rp-sni` input in Tab tools (`req.sni`, persisted in the tab request JSON, restored on reload; duplicated with the tab). Go `RepeaterRequest.SNI` + `normalizeSNIOverride` (bare hostname; rejects scheme/path/port/whitespace with `invalid SNI override …`); `transportForSend` builds a cached transport with `tls.Config.ServerName = override` (TLS SNI + certificate hostname when verification is on) while TCP-dialling the target host:port; empty = target host (Go omits SNI for IP targets); plaintext http ignores it.
- **HTTP/2 sending engine (`proxy.go`):** `RepeaterRequest.Protocol` / `IntruderRequest.Protocol` = `auto` (default) | `http1.1` | `http2`; `normalizeHTTPProtocol` also accepts `HTTP/2`, `h2`, `h2c`, `HTTP/1.1`, etc. `doUpstreamOpts` + `transportForSend` use Go’s `http.Protocols`: `auto` = TLS ALPN h2+http/1.1 (h2 when offered, else HTTP/1.1; plaintext = HTTP/1.1; shared transports reused when no SNI override); `http1.1` = `SetHTTP1` only (forced HTTP/1.1 even against h2 servers); `http2` = `SetHTTP2` only over TLS (ALPN h2) or `SetUnencryptedHTTP2` for plaintext http → **h2c prior knowledge**. Cached per scheme|protocol|SNI|verify so h2 connections are reused. Response version normalised (`HTTP/2.0`→`HTTP/2`) so raw responses start `HTTP/2 200 OK`; forced h2 against an HTTP/1.1-only TLS server returns `HTTP/2 was requested, but the server did not negotiate h2 via TLS ALPN (it may only support HTTP/1.1): …` (flow status 502 + error body); invalid protocol → `unsupported HTTP protocol …` (SendRepeater APIs return an error; Intruder errors before planning). Outgoing Host uses the first non-empty request `Host` header when present (`upstreamOptions.HostHeader`), else target `host[:port]`.
- **UI/model:** Repeater toolbar gains `#rp-protocol` (`Auto` / `HTTP/1.1` / `HTTP/2`); Intruder toolbar gains `#it-protocol`. Changing a select rewrites the raw request-line version (`setEditorRequestVersion`); editing the raw start line version updates the select (`protocolFromVersion` → `http2`/`http1.1`) while `auto` keeps its display. `sendFlowToRepeater`/`sendFlowToIntruder` preserve a captured flow’s protocol (`flowProtocol`: HTTP/2 response → `http2`, HTTP/1.x → `http1.1`); new Repeater tabs & Intruder tabs default `auto`. `sendRepeaterTab` sends `protocol` + `sni`; `buildIntruderPayload` sends `request.protocol`; `renderIntruderRequest` + intruder worker pass it into the shared `RepeaterRequest`; `applyIntruderConfig` reads it; `intruder_io.go` normalises imported protocols and rejects invalid ones. Bindings regenerated (154 methods / 86 models; `models.js` adds `protocol`/`sni`).
- **Tests:** `http2_sni_test.go` (5): normalisation; TLS h2 origin (forced h2 + SNI `virtual.test` + Host override `override.example:8443`; auto→h2; forced HTTP/1.1 with SNI; auto fallback on h1-only TLS; forced h2→h1-only ALPN error; invalid protocol/SNI); h2c prior-knowledge origin; Intruder battering-ram h2c attack with `Host: §p§.vhost.test` payload; tab/attack persistence + import validation. `scripts/ui-desktop-host-h2-sni-smoke.cjs` (9 steps): `rawHostProxyLogger`, `repeaterRawHost`, `repeaterH2TlsSni`, `repeaterProtocolSwitch`, `repeaterPersistence`, `repeaterH2C`, `proxyInterceptHost`, `intruderHttp2`, `intruderHostPayload`; Node `http2.createSecureServer` (allowHTTP1, SNICallback) + `http2.createServer` h2c origins with an embedded self-signed cert; shots `r47/r47-repeater-h2-sni.png`, `r47/r47-http2-intruder.png`, `r47/r47-proxy-intercept-host.png`.
- **Verified:** full isolated-appdata audit **54/54 PASS** (`clone-r47-smoke-audit.log`); Go tests **113 pass** (Windows `4.990s`, Linux `5.270s`), `go vet` clean both; `wails3 build` → `bin\dkproxy.exe` **19,874,304 B** SHA-256 `28df1b4d50073e69a8d9e18eb04356115018e10e676b3fee98e266308d91dd59`; assets `index-C1JIyphB.js` 560,346 B + `index-BVHeepLP.css` 141,974 B; Linux ELFs **26,451,952 B** (`051b8d9e…9f2e`) / **25,605,760 B** (`152a9482…2fb4`); Linux repeater-tabs smoke 9/9.
- **Deviations/limits:** Host synthesis is display/edit-layer (Go stored flow headers still exclude Host/Content-Length; outbound requests always carry Host; port-less raw Host keeps the configured port). HTTP/2 is shown in Burp-style HTTP/1 syntax (`GET / HTTP/2` + `Host`); pseudo-headers are not directly editable, Go canonicalises header order/case; no trailers/push/extended CONNECT; h2c is prior-knowledge only; no HTTP/3; forced h2 vs non-h2 server errors without downgrade; proxy MITM client side stays HTTP/1.1 (upstream auto can use h2). SNI override is Repeater-only; Intruder has the protocol selector and Host-header payloads. Packaged exe not interactively launched (server harness + headless Chromium used).

## Repeater layout + request context menus + Settings workspace & Network tabs (post-goal R48, 2026-12-18/19)

- **Repeater layout:** `.rp-tools` (`#rp-tools`) moved above `.repeater-body` — Group/group sends/Groups…, Follow redirects `#rp-follow`, Use cookie jar `#rp-cookiejar`, SNI override `#rp-sni`, Send to Intruder `#rp-send-intruder`, Send to Comparer `#rp-send-comparer`, Duplicate, Close others, Notes now sit between the toolbar and request/response panes; `#rp-protocol` remains in the toolbar.
- **Context menus:** right-click a Repeater request/response editor, workspace/tools, or tab; or any read-only request editor (Proxy history detail, Logger, Target/Locator, Intruder result viewer). Shared items: Convert GET to POST / Convert POST to GET, Convert JSON body to XML / Convert XML body to JSON, Copy URL, Copy as curl command, Send to Repeater (read-only), Send to Intruder, Send to Comparer, Send to Organizer, CSRF PoC…, Clickjacking PoC…. Repeater tab menu adds Duplicate/Rename/Close/Close others/Close right. Conversions run in `convertRepeaterMethodTo`/`convertRepeaterBody`; read-only requests use `reqFromDraft`+`flowFromRequest`; CSRF PoC from raw requests uses Go `App.GenerateCsrfPocFromRequest`, Clickjacking uses `GenerateClickjackPoc` with a target URL only. `copyAsCurl` now includes header names (previous bug) and non-default Host overrides.
- **Settings workspace:** grouped side nav — Tools (Proxy, Repeater, Intruder), Network (Connections, DNS, TLS, HTTP), User interface (Appearance, Hotkeys), Project (Certificate authority, Project); Appearance is the landing page with `#set-theme`; breadcrumbs and per-page Save; CA export/copy unchanged; new Repeater/Intruder defaults pages.
- **Network backend:** new Settings fields in `models.go` (`connectTimeoutSec`, `responseTimeoutSec`, `upstreamProxyRules`, `dnsOverrides`, `tlsMinVersion`, `httpDefaultProtocol`, `repeaterFollowRedirects`, `repeaterUseCookieJar`, `intruderConcurrency`, `intruderFollowRedirects`) and `UpstreamProxyRule`/`DNSOverride`; `normalizeSettings` cleans/defaults them; `proxy.go` applies upstream proxy rules (`proxyForURL`, first enabled destination-host glob match, `*`=all, Basic `Proxy-Authorization`), DNS overrides in `dialContext` (exact / `*.suffix` / `.suffix`), TLS `MinVersion`, connect/response-header timeouts, and rebuilds transports in `UpdateSettings`. New Repeater/Intruder tabs take defaults from `state.settings`. Bindings regenerated 155 methods / 88 models.
- **Tests/verification:** `settings_network_test.go` (6: normalisation, upstream proxy routing, DNS override routing, TLS minimum, timeouts, request-based CSRF PoC) → Go **119 pass**, vet clean; `scripts/ui-desktop-repeater-context-settings-smoke.cjs` (11 steps) → audit **55/55 PASS** (`report/clone-r48-smoke-audit.log`); exe **19,914,752 bytes** SHA-256 `295d81d8f03e35b24ed2bb44cd5757c34480f86e9aa6934b091fece5f22f2bb4`, assets `index-Bbn0IsdZ.js` 586,057 B + `index-BWgWBw3X.css` 143,205 B; Linux ELFs **26,493,760 / 25,655,688 B** (`c676675f…ccf5` / `e654dde8…6c03`), Linux repeater-tabs smoke 9/9; screenshots `report/desktop-go-mvp-screenshots/r48/`.
- **Limits:** Burp UI was not driven because Computer Use approval timed out; Settings implements a focused subset of the Burp screenshots (no SOCKS proxy/Platform authentication/match-and-replace/interception-rule editors/TLS client certs/sessions/REST API/updates/performance/extensions/AI); conversions GET↔POST and JSON↔XML only; read-only global menu covers request editors only.

## Burp-driven request menu, tab group menu and Project Scope/Logging pages (post-goal R49, 2026-12-19)

- **Burp observation (CUA + OCR):** with Computer Use approval granted, Burp Suite Professional v2026.12.4 project "Att hackerone" was driven via CUA window automation; the Repeater request-editor context menu (34 entries incl. submenu rows), Repeater tab group menu (Edit group, ungroup tabs, Close all tabs in group, Tab view settings), Burp app menu and Settings tree were read by OCR of the Burp window and popup bounds. Popup menus are separate Swing windows that CUA will not click (foreground check), so they were OCR'd while open; the synthetic request pasted into the active Repeater tab was never sent and the tab was restored (the user also interacted with the window).
- **Request context menu:** `requestContextItems(req, editable, hasSelection)` now groups items under Send to / Change request / Convert selection / Copy / Engagement tools. New actions: `send-repeater` (new tab; also editable menus), `send-decoder` (`sendRequestTextToDecoder`; selected text or whole request → Decoder input), `toggle-method` (Change request method, GET↔POST via `convertRepeaterMethodTo`), `paste-url` (`pasteUrlAsRepeaterRequest`: clipboard URL → `GET path HTTP/1.1` + `Host:` and sets scheme/host/port; raw request text pasted verbatim), `sel-*` ×8 (URL/HTML/Base64/Hex encode+decode via `transformEditorSelectionText`, disabled without a selection), `copy-pretty` (copy current request text), `copy-links` (`responseLinks`: absolute URLs + href/action/src attributes), `open-browser` (`App.OpenExternalURL`, Go `browser.go`, http/https only).
- **Tab group menu:** grouped tabs get Edit group… (Groups modal), Ungroup tabs (`clearRepeaterGroup`), Close all tabs in group (`closeRepeaterTabsByIds`).
- **Settings:** Project group = Scope · Logging · Certificate authority · Project; scope include/exclude rules moved to Project → Scope; logging toggle moved to Project → Logging; Proxy page notes where they live.
- **Tests/verification:** `open_external_test.go` (invalid URLs rejected) → Go **120 pass** (Windows `5.233s`, Linux `5.395s`), vet clean; `scripts/ui-desktop-request-menu-r49-smoke.cjs` (10 steps) → audit **56/56 PASS** (`report/clone-r49-smoke-audit.log`); R48 smoke updated; bindings 156 methods / 88 models; exe **19,922,944 bytes** SHA-256 `e7c5dd884b2b2a048993900e02b4231b4606c28b034b78d788d7fc3bd6dc4e3b`, assets `index-D2CukSpP.js` 593,961 B + `index-BWgWBw3X.css` 143,205 B; Linux ELFs **26,502,144 / 25,664,296 B** (`144c9dc2…49bb` / `25eaf8c3…e884`), Linux repeater-tabs smoke 9/9; screenshots `report/desktop-go-mvp-screenshots/r49/`.
- **Limits:** observable comparison only (popup menus not clickable via CUA); not implemented: Scan selected message, Add to task, Send to Sequencer, Send to Burp AT/Insert Collaborator payload/Request in browser, Record an issue, Extensions/Locate, Cut/Copy/Paste/Save text/Paste from history/URL-encode as you type, Change body encoding, extra Convert-selection formats, Save entire history, Save item, Add to site map; Settings still lacks Side panel/Message editor/Display/Sequencer/Comparer/Burp's-browser/Collaborator/Tasks/Automatic backup/Sessions/Suite/Extensions/Configuration library pages.

## Resizable Request | Response splitter + Burp tab survey (post-goal R50, 2026-12-19)

- **Generic splitter:** `ensureMsgGridSplitter` / `applyMsgGridSplit` / `scheduleMsgGridSplitter` in `frontend/src/main.js`; the `MessageEditor` constructor calls `scheduleMsgGridSplitter(parent)` so a `.msg-splitter` handle is inserted between the two `.msg-pane` children of every `.msg-grid` (Repeater `#rp-grid`, Proxy intercept `#ic-grid`, Proxy history detail `#hd-grid`, Intruder results `#it-result-grid`, Logger `#lg-grid`, Organizer `#org-grid`, Target `#tg-grid`). Pointer-capture drag with 12–88% clamp (first pane fixed px, second fills), `‹›` arrow grip, hover/drag highlight, `col-resize` cursor; double-click resets 50/50; keyboard ←/→ ±2% (Shift ±5%); ARIA `separator` + tooltip. Ratio stored per grid in `localStorage` `dkproxy.split.<gridId>`; restored after reload; `ResizeObserver` keeps it on window/grid resize; `MutationObserver` re-creates the handle and re-binds listeners after grid re-renders. CSS `.msg-splitter` + dark theme + `body.msg-splitter-dragging`.
- **Burp survey:** all top-level Burp tabs clicked and OCR'd (Dashboard, Target, Intruder, Sequencer, Decoder, Comparer, Logger, Organizer, Collaborator, Agents — PortSwigger login required, excluded — Locator, Extensions); OCR text saved under `analysis/tmp/burp-survey/`. Gaps noted for future rounds: Sequencer live-capture token-location picker, Decoder recipe library / Apply from library, Comparer Requests/Responses/Files/Other filter, Organizer named collections, Extensions BApp store, Agents.
- **Tests/verification:** `scripts/ui-desktop-resizable-split-smoke.cjs` (7 steps) → audit **57/57 PASS** (`report/clone-r50-smoke-audit.log`); Go 120 pass; exe **19,927,552 bytes** SHA-256 `e57502f2e118f77e78ad64cb4daecdf40e2b41cc1c313469239e934f78eeabdc`, assets `index-DXV0AlQu.js` 596,998 B + `index-CvzhtJSb.css` 144,697 B; Linux not rebuilt in R50 (Windows-first; R49 ELFs untouched); screenshots `report/desktop-go-mvp-screenshots/r50/`.
- **Limits:** per-user localStorage preference (not saved in the project DB); horizontal split only; no splitter on single-pane grids; Burp survey is OCR tab-level (popup menus remain unclickable through CUA; no exhaustive button clicks).

## Deep-dive parity wave R52–R64 + final R65 build (post-goal, 2026-12-19)

- **P0 complete (10/10):** Add to scope · Settings Save / Load / Restore defaults · Message editor pt2 (highlight, search-case) · HTTP history filter parity · Repeater redirect modes + Follow redirection + redirect cookies · Send to Sequencer · Intruder grep upgrades (Grep–Payloads, case, exclude headers, multi-extract) · Decoder multi-step recipes (byte-accurate Go `DecodeRecipe`, library, reorder/disable, localStorage) · Repeater response diff (previous/first, LCS line diff) · Display settings (theme, menu/UI font size 11–14 px, table zebra).
- **P1 subset:** Proxy response modification rules (9 opt-in HTML/Set-Cookie rewrites in `respmod.go`, applied in `forward()`) · Cookie jar manager (full-attribute in-memory project jar + `GetCookieJar`/`SaveCookieJarEntry`/`DeleteCookieJarEntry`/`ClearCookieJar` bindings + Cookies… modal) · Sequencer per-test toggles + Redo analysis + live capture Threads/Throttle.
- **Not implemented (documented):** conditional interception rules, TLS pass-through, mTLS, Target/Organizer/Logger/Intruder row context menus + history extras, change body encoding, Comparer source filter, streaming/SSE, automatic backup, configuration library, Intruder payload lists, remaining small Settings pages.
- **Final verification:** Go 133 tests pass, vet clean; 71/71 UI smokes pass in clean appdata (`report/clone-r65-smoke-audit.log`); exe 20,047,872 B SHA-256 `186ce6a2a4ee4773b9430555e45f4b781a0a619719103f9d9421d5a37ca7cb8c`; assets `index-CtOHOVcg.js` 647,948 B + `index-B8rpxGNR.css` 150,972 B; Linux ELFs rebuilt via WSL.
- Docs: plan §3ax–§3bj, status §2cn–§2cz, FINAL-DELIVERY "Final wrap-up round (R65)".

## Toolchain (validated on this Windows host)

| Requirement | Notes |
|---|---|
| **Go 1.27.5** (Wails v3 needs ≥ 1.26) | installed locally at `C:\Users\DK\tools\go1.27.5`. **Measure it, don't guess:** this host has a second Go at `C:\Program Files\Go` (go1.26.0) that a bare `go` resolves to in a plain shell. Only the pinned 1.27.5 toolchain builds the shipped binary; `scripts\env.ps1` now throws rather than silently falling back to the other one, and `scripts\build.ps1` prints the measured toolchain, the `go.mod` floor and the resulting exe hash. |
| **Wails v3 CLI 3.1.0** | `C:\Users\DK\go\bin\wails3.exe`; installed with `go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0` |
| **Node.js / npm** | Vite 8 + `@wailsio/runtime` for building the embedded frontend (present: Node at `C:\Program Files\nodejs`) |
| **WebView2 Runtime** | present (159.0.4402.55); ships with Windows 11 / Tauri-style bootstrapper for older PCs |
| **w64devkit** (only for Wails tasks) | its `sh`, `uname`, `tail` are used by the generated Wails `Taskfile`; add `C:\Users\DK\tools\w64devkit\w64devkit\bin` to PATH |
| **MSVC** | **not needed** — Wails builds with `CGO_ENABLED=0`; no `cl.exe` or VS Build Tools were required |
| macOS | Xcode command-line tools (Wails WKWebView build) — **not yet verified here** |
| Linux | GTK4 + WebKitGTK 6.0 + libsoup 3 dev packages (`libgtk-4-dev libwebkitgtk-6.0-dev libsoup-3.0-dev`) — **Linux amd64 build + 74/74 native Go tests validated in WSL2 Kali (refreshed at redesign R1; 76/76 at P7); GUI window under WSLg not validated** |

Use `scripts\env.ps1` in PowerShell to put Go 1.27.5, Wails, w64devkit and Node on PATH for the
current session:

```powershell
. .\scripts\env.ps1
wails3 build                 # -> bin\dkproxy.exe  (frontend embedded, production)
go test ./...                # Go backend tests
.\bin\dkproxy.exe            # launch the desktop app
```

Wails' generated `Taskfile.yml` is still used by `wails3 build`. The first build also runs
`go mod tidy`, `npm install` in `frontend/`, `wails3 generate bindings` and Vite.

### Headless test harness (test only — not shipped)

Wails v3 can build the same frontend + Go bindings as a temporary HTTP server with `-tags
server`:

```powershell
cd frontend; npm run build; cd ..
go build -tags server -o bin\dkproxy-server.exe .
$env:WAILS_SERVER_PORT = "19245"; $env:WAILS_SERVER_HOST = "127.0.0.1"
.\bin\dkproxy-server.exe
```

Then run Playwright against `http://127.0.0.1:19245`:

```powershell
node scripts\ui-desktop-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-phase2-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-matchreplace-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-repeater-groups-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-intruder-depth-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-decoder-comparer-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-websocket-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-scanner-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-quicksearch-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-wsintercept-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-target-tree-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-repeater-depth-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-message-editor-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-native-menu-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-intruder-pause-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-matchreplace-params-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-ws-send-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-scanner-depth-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-crawl-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-intruder-history-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-repeater-tabs-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-matchreplace-json-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-logger-ws-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-logger-depth-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-ws-matchreplace-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-matchreplace-cookie-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-open-suite-ui-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-sequencer-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-locator-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-poc-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-scan-wizard-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-editor-highlight-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-editor-hex-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-repeater-single-conn-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-intruder-tabs-smoke.cjs http://127.0.0.1:19245
node scripts\ui-desktop-projects-smoke.cjs http://127.0.0.1:19245
```

The shipped `bin\dkproxy.exe` (built with `wails3 build`, no `server` tag) is desktop-only; it
does **not** serve HTTP.

## Layout

```
dkproxy-desktop/dkproxy/
  main.go            Wails v3 application + embedded frontend/dist; window 1440x900
  app.go             Wails-bound App service: projects, settings, flows, intercept, Repeater, Intruder
  models.go          shared JSON/Wails models + helpers
  store.go           SQLite project store (modernc.org/sqlite, pure Go) + recent-project registry
  ca.go              local ECDSA CA + per-host leaf certificates
  proxy.go           HTTP proxy, HTTPS CONNECT MITM, intercept broker, upstream sender
  intruder.go        Intruder planning + concurrent execution
  backend_test.go    Go tests (proxy, MITM, intercept, CA, Intruder, store, cookie jar)
  frontend/          index.html, src/main.js, src/style.css; dist/ embedded at build
  bindings/          generated JS bindings (do not edit)
  build/             Wails-generated platform assets (Windows/macOS/Linux, icons, packaging)
  scripts/           env.ps1 + Playwright UI smokes
  bin/               built executables (dkproxy.exe is the deliverable)
```

## Projects & data

- A **project is a folder**. dkproxy writes `dkproxy.db` (SQLite WAL), `dkproxy.db-wal`/`-shm`,
  and `ca/dkproxy-ca.pem` + `ca/dkproxy-ca-key.pem` there. New projects default to
  `<UserConfigDir>\dkproxy\projects\<name>` (Windows: `%APPDATA%\dkproxy\projects\<name>`).
- `projects.json` in `<UserConfigDir>\dkproxy\` stores recent projects. The app opens the most
  recent existing project at startup, or creates `default` on first launch.
- **Auto-save:** every captured flow, Repeater tab and settings change is written immediately;
  there is no separate Save button for the project.
- **Open existing:** project button (top-left) → recent list, or “Open existing project folder…”
  (native folder dialog). “New project” creates a new folder.
- **CA:** each project has its own CA. Settings → Certificate authority shows its path/PEM and
  Export CA certificate opens a native save dialog. The private key is `0600` and never sent to
  the frontend.
- **External browser:** set your normal browser's HTTP + HTTPS proxy to the address shown in the
  top bar (default `127.0.0.1:8080`; if 8080/8081 is busy the app automatically falls back to
  `18080`–`18083` and persists the port). Install/trust the exported CA for HTTPS interception.
  No Chromium is bundled.

## Known limitations (Phase 1 + Phase 2 MVP)

- HTTP/1.1 only on the client side of the MITM (the TLS server advertises `http/1.1` ALPN);
  upstream HTTP/2 is handled by Go's transport. WebSocket upgrades are relayed directly at the
  HTTP/1.1 level (no HTTP/2 WebSockets).
- Responses with `Content-Encoding: gzip/br` are captured/forwarded raw; the Pretty/Render views
  do not transparently decompress them yet. Use targets without compression or enable the Raw/Hex
  views for now.
- TLS verification of upstream defaults to off (testing); opt-in in Settings. The CA is
  installed manually; no OS trust-store installer.
- Repeater cookie jar is in-memory for the app session (not persisted across restart).
- HTTP history filters (method/in-scope) apply client-side to the newest 1,000 proxy flows; search
  is server-side over URL/host/method/path/note/headers/bodies. No pagination UI yet.
- **HTTP history is Proxy-only** (source `proxy`); Repeater/Intruder traffic is in **Logger**.
  Flows are stored once, so deleting a flow removes it from history/Logger; Organizer keeps its
  own snapshot and is unaffected by flow deletion.
- **Logger** (rounds 2 + 21 + 27): HTTP mode shows the newest 1,000 flows from the shared DB
  with client-side tool/method/hide-non-GET filters and server-side search; WebSocket mode
  shows the newest 1,000 captured WS messages with direction filter/search/detail/read-only
  payload and an Open-in-WebSockets-history jump. **Columns…** hides/shows the 11 HTTP columns
  (persisted in project settings; WS columns are fixed); **Saved filter** presets persist mode,
  tool, method, search, hide-non-GET and WS direction (save/apply/delete); **Export CSV…/JSON…**
  exports the currently filtered rows selected by ID in display order (HTTP: id/time/source/
  method/url/status/mime/duration/in_scope/edited/note/error/request+response headers and bodies;
  WS: id/time/url/direction/opcode/length/edited/notes/payload_text/payload_base64; JSON has an
  envelope). Export uses a native save dialog and is limited to the 1,000 loaded rows; CSV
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
  unverified; **macOS has not been built/run** (no Mac host). Artifacts: `bin/linux-amd64/`,
  evidence logs/hashes/scripts: `../../report/linux-validation/`; see `docs/CROSS-PLATFORM.md`
  and the CI workflow template. Final delivery/objective checklist:
  `../../report/FINAL-DELIVERY.md`; redesign plan: `../../report/open-suite-ui-redesign-plan.md`.

## Verification (last run 2026-12-17)

- `go test ./...` — **74/74 pass** (HTTP proxy capture + Repeater, intercept edit/resume/drop,
  HTTPS MITM verified with the local CA, CA/leaf cert, Intruder attack types + processing + grep,
  store save/reopen, JSON binding shape, Repeater cookie jar, Logging toggle + source filters,
  Organizer/Task persistence, HTTP Match & Replace proxy/Repeater + disabled/in-scope rules,
  Repeater group persistence, Intruder payload generators, attack-config/resource-pool persistence
  + pool/redirect execution, Decoder operations, Comparer lines/words/semantic/hex, **WebSocket
  plain + WSS MITM capture (frame reassembly, directions, URL/meta, search/notes/persistence),
  rejected handshake**, **Scanner: 14 passive checks, issue persistence/dedupe/triage/reports,
  active 14-probe set + out-of-scope guard + selected-check subset**, **WebSocket interception:
  edit client→server and server→client, Edited flags, unedited forward, drop, re-framing/masking**,
  **Repeater cancelable send + in-flight cancel + not persisted, tab notes persistence, Flow
  canceled JSON shape**, **window-state save/load round-trip, missing/malformed fallback,
  sanitize off-screen/invalid dimensions**, **Intruder auto-pause on grep match + resume,
  auto-pause on 5xx + stop, manual pause/resume, auto-pause disabled, ordered worker pool**,
  **parameter-rule decoding/encoding/regex/disabled/invalid-escape unit cases, Repeater +
  direct-flow query/form rewrite, JSON body untouched, in-scope-only, request-only**,
  **WebSocket replay: text echo + multi-response, timeout partial collection, wss + verify
  setting, binary Base64, bad URL/handshake/Base64 errors**, **Scanner depth: canceled active
  scan partial/status/task/no-more-probes, run delete keeps issues, subset scan + filtered
  CSV/HTML reports by check/severity/query**, **crawler fetch: crawler-source flow persisted
  with path/response, ListFlowsBySource("crawler"), host-required error**, **Intruder run
  persistence (summary/list, full results, ordering, stopped/paused/error round-trip, newest-50
  trim, missing-run error) and saved-attack export/import validation (envelope, raw object,
  invalid format/version/host/attack type/payload set/positions, unique names)**, **JSON
  name/value rule unit + end-to-end request/response rewrite (nested keys/values, arrays,
  numbers/bools, content-type gating, no-match byte-identical, invalid JSON unchanged,
  in-scope-only), rule validation messages, export/import merge/dedupe/bare forms/error cases**,
  **Repeater single-connection group: 3 sequential POST/GET requests over 1 TCP connection
  (server ConnState=1, same RemoteAddr), Match & Replace applied, persisted flows; mixed target
  rejected before dial; server `Connection: close` → remaining tabs 502 not sent, no
  reconnect; dial error; TLS single connection**, **Logger exports: CSV quoting/newlines/
  commas round-trip, JSON envelopes, binary `[base64]`, empty sets, WS CSV/JSON, bad format**,
  **WebSocket Match & Replace: rule unit tests (literal/regex/captures/chained/direction
  isolation/binary untouched/no-match/nil), proxied session rewriting both directions
  (`secret`→`[redacted]`, `hi bob`→`hello bob`, replies→`ECHO[...]`), captured payloads
  rewritten + Edited flags, and in-scope-only skipping out-of-scope WS URLs**, **cookie rules:
  request Cookie name/value rewrite with raw formatting preserved, multiple Set-Cookie headers
  with attributes preserved, regex name rules, no-match/empty/disabled/kind-isolation, proxied
  request+response rewriting and in-scope-only skip**, **memory helper: working set > 0 and plausible, total > 0 on Windows/Linux, app <= total**, **Sequencer: validation, random sample all 10 tests pass, poor sample 5 failures, Base64/length/padding handling, capture GET/POST + errors**, **Locator: text/case/regex/invert/parts/scope/limit, comments/scripts/references/parameters extraction, binding**, **PoCs: CSRF form GET/POST/multipart/fetch escaping, clickjacking clamps/escaping/errors, bindings**, **scan profiles/wizard: profile counts/subsets, resolve/filter/clamp, passive-only, Fast combined passive+active, Custom subset, Deep**; **R1: Collaborator tests + schema removed; window-state min 620×560 sanitize**).
- `go vet ./...` — clean.
- `scripts/ui-desktop-smoke.cjs` — **PASS** 11 steps (shell, intercept on, proxy request queued,
  edit via Pretty/Raw/Hex tabs, forward, history + Inspector, Send to Repeater, Repeater send,
  reload persistence, Intruder run with 4 results, Settings/CA).
- `scripts/ui-desktop-phase2-smoke.cjs` — **PASS** 12 steps: new project, Logger (all tools),
  Logging off/on capture gating, Target site map + Hide 4xx/static filters, Scope save, Send to
  Organizer, Organizer status/note/highlight + new collection + move, Intruder with recorded
  flows, Dashboard task card/table, Logger includes Intruder flows, reload persistence of
  scope/organizer/dashboard and proxy-only history (5 rows).
- `scripts/ui-desktop-projects-smoke.cjs` — **PASS** (create new project, empty history, capture
  a flow, reload reopens project, open existing default project with its flows, switch back).
- `scripts/ui-desktop-matchreplace-smoke.cjs` — **PASS**: 6 rules added via UI and saved; reload
  persisted 6 rules; proxy request rewritten end-to-end (method/path/header/body/status/response
  header/body); history reflects `PATCH /changed?x=1`, `X-Test: new`, status 201; disabling the
  response-body rule stops only that rule. Screenshots `13-match-replace.png`,
  `14-match-replace-history.png`.
- `scripts/ui-desktop-repeater-groups-smoke.cjs` — **PASS**: 3 tabs in groups Alpha ×2 / Beta ×1
  with colour dots; group sequence sent `/group/a` then `/group/b` (756 ms); parallel sent both
  (385 ms); reload persisted tabs/groups. Screenshot `15-repeater-groups.png`.
- `scripts/ui-desktop-intruder-depth-smoke.cjs` — **PASS — 9 steps**: payload-type list shows 9
  implemented generators + 5 disabled not-yet types; Brute forcer (`ab`, len 1..2) produced 6
  results incl. `aa`/`bb`; resource pool `Polite` (2 conc, 40 ms + 0–10 ms random, throttle
  429,503) created and selected; follow-redirects run → 2 results `redirect final`; saved
  `Redirect check`; configured Pitchfork with Case modification + List + `prefix:pre_` + options
  (retries 1, extract regex, follow) saved as `Login chain`; reload → loaded attack restored
  request/payload types/processing/options/pool; running it produced `pre_ALICE`/`pre_p1` and
  `pre_BOB`/`pre_p2` results with extracted path; delete removed it from saved list. Screenshots
  `16-intruder-generators.png`, `17-intruder-resource-pool.png`, `18-intruder-saved-attack.png`.
- `scripts/ui-desktop-decoder-comparer-smoke.cjs` — **PASS — 6 steps**: Decoder Base64/URL/hex/
  SHA-256/JWT/JSON-pretty round-trips, inline error for invalid Base64, clickable Base64 hint;
  Comparer Lines (1 added/1 removed), Words inline diff, Semantic formatting-only diff → 0
  differences and value change detected, Hex (1 differing byte at offset 2, `63` vs `58` ranges),
  Load A/B from two captured proxy responses `/a` and `/b` → semantic diff with 4 differences.
  Screenshots `19-decoder.png`, `20-comparer-lines.png`, `21-comparer-hex.png`.
- `scripts/ui-desktop-websocket-smoke.cjs` — **PASS — 7 steps**: raw `ws://` through the proxy
  (hello/world → echo:hello, echo:world, server-done); WebSockets history shows 5 rows with URL
  `ws://127.0.0.1:19308/ws?src=smoke`, To server/To client directions and listener port; Pretty/
  Raw/Hex (`73 65 72 76 65 72 2d 64 6f 6e 65`) + Inspector; note saved → reload preserved 5 rows
  and note; direction filter To server → 2 rows; search `echo:world` → 1 row; Clear all → empty
  state. Screenshot `22-websocket-history.png`.
- `scripts/ui-desktop-scanner-smoke.cjs` — **PASS — 8 steps**: capture weak `/page` flow; passive
  scan → 13 issues (CSP/cookies/secret/stack trace/etc.), runs table 1; Issues table/detail/
  Confirmed triage; catalogue 28 checks (14 passive + 14 active); active scan
  `http://127.0.0.1:19309/search?q=test&next=home` → 13 new issues, **20 requests sent**; active
  findings in table (CORS origin reflection, SQL injection, Reflected HTML injection, Exposed
  .git); Dashboard shows Passive + Active scan tasks and Issues card; reload persisted 2 runs,
  26 issues and Confirmed status. Screenshots `23-scanner-issues.png`, `24-scanner-checks.png`,
  `25-scanner-active-scan.png`.
- `scripts/ui-desktop-quicksearch-smoke.cjs` — **PASS — 11 steps**: Ctrl+K flow search → selected
  flow opens in HTTP history; Repeater tab search → tab selected; Organizer note search → item
  selected; saved attack search → loaded in Intruder; Base64 hint → Decoder output `hello`;
  ↑↓/scope chips/Esc/topbar button; Ctrl+Shift+K Command Palette in Commands scope → "Toggle
  theme" activates dark (`data-theme=dark`, localStorage dark); navigation command "http
  history" works; Settings theme select back to light; topbar ◐ cycles dark → system(light) →
  light. Screenshots `26-quick-search.png`, `27-command-palette.png`, `28-theme-dark.png`.
- `scripts/ui-desktop-wsintercept-smoke.cjs` — **PASS — 8 steps**: enable both interception
  directions; client "hello" held → edit to `edited-hello` → Forward (toast "forwarded
  (edited)"); server echo held → edit to `edited-echo` → Forward → client receives
  `edited-echo`; unedited second message + server-done forwarded both ways; **drop** discards
  "dropme" (origin never receives, not recorded, client gets nothing); **Forward all** passes
  `after-drop` and its echo; history shows Edited ✓ rows for both edited messages and no
  dropme; reload persists toggles, 7 rows and Edited flags; disabling interception passes
  `plain` through with no holds. Screenshots `29-ws-intercept-held.png`,
  `30-ws-intercept-edited-history.png`.
- `scripts/ui-desktop-target-tree-smoke.cjs` — **PASS — 9 steps**: 8 seeded flows (root, /api
  users/orders/login POST, /static, weak /page, /missing) + passive scan 8 issues; host → path
  tree 10 nodes with `!8` host badge; folder `/api` → 4 rows; endpoint `/api/users` → 1
  (query variant); `/api/users/42` → 1; collapse/expand caret; host row resets to 8;
  `/page` node badge `!7`, row badge, "Issues !7" → Scanner with query `/page`, 7 rows incl.
  CSP + cookie findings; reload rebuilds 10 nodes/8 rows/`!7`. Screenshots
  `31-target-path-tree.png`, `32-target-issues-selected.png`; phase2 smoke refreshed
  `10-target-sitemap.png` with the new tree.
- `scripts/ui-desktop-repeater-depth-smoke.cjs` — **PASS — 5 steps**: `/slow` (2.5 s) send
  canceled in **70 ms** → status `Canceled`, no response/history; `/fast` → `fast-1` + history
  1; `/second` → history 2, selecting old history shows `fast-1` + "viewing old response",
  Current shows `second-1`; notes "Check session rotation" saved; parallel group (`Slow tab`
  `/slow` + `GET /fast-group`) → fast sends `fast-group-1`, Cancel → toast "Group “SlowGroup”:
  1 canceled · 1/2 sent", slow tab `Canceled`; reload → notes/group persisted (tabs `Slow tab`,
  `GET /fast-group`), session history absent. Screenshots `33-repeater-history-notes.png`,
  `34-repeater-canceled.png`.
- `scripts/ui-desktop-message-editor-smoke.cjs` — **PASS — 5 steps**: raw response 55 lines with
  gutter 1..55 and scroll sync (`ta=72`, `gut=72`); Pretty has no gutter; Find `needle` →
  1/7 → next 2/7 (first `Needle` header-name, second `needle` value) → prev 1/7 → Aa 1/4 →
  Enter 2/4 → Aa off 1/7 → Esc closes; Ctrl+F in request textarea `GET /find` → 1/1 selected;
  Find from Hex switches to Raw → 1/7; editable Repeater raw gutter 4 → 6 lines after typing.
  Screenshot `35-message-editor-find.png`.
- `scripts/ui-desktop-native-menu-smoke.cjs` — **PASS — 7 steps**: backend `dkproxy:menu` event →
  commands: repeater nav + New Repeater tab (1→2 tabs), HTTP history (1 flow), WebSockets/
  Match-and-replace subviews, Quick Search + Command Palette (Commands scope) open/Esc,
  theme cycle light→dark→system→light, Run passive scan (`7 new issue(s)`, dock All issues 7),
  intercept on→off, About dialog, project menu open/Esc, unknown action toasted, Scanner →
  Issues 7 rows. Screenshot `36-native-menu-actions.png`.
- **Native shell (Win32-verified on the production exe):** moved/resized window to
  `140,110 1360×880` → state file saved `x=140,y=110,width=1360,height=880`; close kept the
  position; relaunch restored `140,110 1360×880`. Maximise → state `maximised:true` with normal
  bounds kept; relaunch `IsZoomed=True`. Second launch exited with code 0, process count stayed 1,
  first window restored/focused. Final quick launch: window `dkproxy`, responding, bound
  `127.0.0.1:8080` (earlier run with 8080 occupied by an unrelated app used and verified the
  18080 fallback). State/data cleaned afterwards.
- `scripts/ui-desktop-intruder-pause-smoke.cjs` — **PASS — 4 steps**: concurrency 1, payload
  `a,hit,b,c,d`, grep `PAUSE_HERE`, Auto-pause on grep match → pauses after `[a,hit]`
  (`Paused — grep match at request #2: PAUSE_HERE`), no new requests for 650 ms; Resume →
  5 rows, `paused during run`, grep shown; error/5xx test (`ok1,err1,ok2,ok3,ok4`) → pauses
  `HTTP 500` after 2, Stop → `2/5 request(s) · stopped`, 2 rows only, no further requests;
  manual slow test → Pause `Paused by user`, no new requests, Resume → 4 rows / 4 requests.
  Screenshot `37-intruder-autopause.png`.
- `scripts/ui-desktop-matchreplace-params-smoke.cjs` — **PASS — 4 steps**: add rule 1
  `Request parameter name` literal `q`→`query` and rule 2 `Request parameter value` regex
  `old`→`new`, save; POST `/search?q=old+value&keep=a%20b` with form body
  `token=oldsecret&keep=2` → origin received `/search?query=new+value&keep=a%20b` +
  `token=newsecret&keep=2`; HTTP history row/request/response reflect the rewritten echo;
  reload persists both new kinds + patterns. Screenshot `38-matchreplace-params.png`.
- `scripts/ui-desktop-ws-send-smoke.cjs` — **PASS — 4 steps**: capture `hello` via proxy (2
  rows); select To-server message → Send dialog prefilled URL/payload/opcode → Send → summary
  `Sent text 5 byte(s) · 1 response(s)` with `echo:hello`; edited payload `multi` + max 2 →
  `2 response(s)` (`echo:multi`, `push:multi`), no timeout; binary opcode + Base64 `AAEC` →
  `Sent binary 3 byte(s)` → response Base64 `ZWNobzoAAQI=`; HTTP URL → inline error
  `URL must be a ws:// or wss:// URL...`; server saw replay frames, history stayed 2 rows.
  Screenshot `39-ws-message-send.png`.
- `scripts/ui-desktop-scanner-depth-smoke.cjs` — **PASS — 4 steps**: active checks 14/14;
  Select none → 0/14 → Start shows guard toast, no run; select only `cors-origin-reflection` +
  `http-trace` (2/14) → scan → 2 new issues / 2 requests / 2 rows in Issues (no unselected
  findings); select all → `/slow` target → Cancel after 1 probe hit → outcome
  `active scan canceled — 0 new issue(s) … 1 request(s) sent before cancel`, hits stay 1 after
  800 ms, run row `canceled 0 1`; Delete canceled run via confirm → only finished run remains.
  Screenshot `40-scanner-selected-checks.png`.
- `scripts/ui-desktop-crawl-smoke.cjs` — **PASS — 7 steps**: `/page` captured → crawl discovers
  6 same-origin paths (`/about`, `/relative-link`, `/static/app.js`, `/search?q=hello`,
  `/from-data`, `/api/items?limit=2`), external link ignored, nothing fetched; first Fetch
  fetches 6 → reveals `/api/from-js` (from JS) and `/deep-link` (from `/about`), summary
  `8 discovered · 6 requested · 2 not requested`; second Fetch → 8/8 requested, button
  disabled; site map includes crawled paths; Send to Repeater prefills `GET /api/from-js`;
  Logger → Crawler filter shows 8 flows with crawler badge; reload retains 8/8 requested.
  Screenshot `41-target-crawl-paths.png`.
- `scripts/ui-desktop-intruder-history-smoke.cjs` — **PASS — 5 steps**: run #1 (alpha/hit/beta)
  persisted with option `#1 · sniper · GET 127.0.0.1/run/§x§ · 3/3 · finished`; run #2
  (second) → `1/1`, 3 history options; selecting run #1 loads its 3 rows (`Saved run #1 …`);
  save attack `history-attack` works; reload auto-restores latest run #2 (`1/1`, `Saved run #2`),
  history still 3 options, saved attack present, selecting run #1 again loads 3 rows.
  Export/Import attack buttons present (native dialogs exercised only via Go helper tests).
  Screenshot `42-intruder-run-history.png`.
- `scripts/ui-desktop-repeater-tabs-smoke.cjs` — **PASS — 9 steps**: create Alpha/Beta (auth),
  Gamma (billing), Delta (ungrouped) → 3 colour dots; toolbar Duplicate copies request/group
  (`Alpha copy`); Groups… shows auth 3 / billing 1, rename auth→authentication updates 3 tabs
  + active group field; reload keeps 5 tabs, groups, active group; context-menu Close tab
  (Delta), Close other tabs (Gamma), Duplicate → close copy via ×, add Tail1/Tail2 →
  Close tabs to the right (Gamma only), Rename tab → `Gamma renamed`; final reload keeps
  `Gamma renamed` in group billing. Screenshot `43-repeater-groups-manager.png`.
- `scripts/ui-desktop-matchreplace-json-smoke.cjs` — **PASS — 5 steps**: add 5 JSON rules
  (request key/value, response key/value) + invalid regex row → inline warning
  `invalid regex — skipped at runtime: error parsing regexp: missing closing ): "("`; fix regex
  + save 6 rules; proxy POST JSON → origin got `{"count":3,"list":[{"name":"newvalue"},
  "oldvalue"],"nested":{"role":"user"},"username":"newvalue"}`, response
  `{"answer":"newvalue","count":3,"user":"admin"}`; history detail shows rewritten JSON both
  ways; reload keeps JSON kinds + regex modes. Screenshot `44-matchreplace-json.png`.
- `scripts/ui-desktop-logger-ws-smoke.cjs` — **PASS — 6 steps**: capture 3 WS frames via proxy
  (text ×2 + binary) → 6 messages; Logger → WebSocket messages shows 6 rows + summary; binary row
  detail shows `[binary 9 bytes — Base64] ZWNobzoAAQL/`; direction filters 3 To server / 3 To
  client; search `logger-hello` → 2 rows, To client → 1, detail `echo:logger-hello`; Open in
  WebSockets history jumps to Proxy → WebSockets with 6 rows and same message selected; reload
  keeps 6 messages in WS mode. Screenshot `45-logger-websocket-log.png`.
- `scripts/ui-desktop-editor-highlight-smoke.cjs` — **PASS — 5 steps**: JSON response Pretty
  overlay has 1 start-line, 5 header-name/value, 111 key, 30 string, 53 number, 27 boolean/null
  and 116 punctuation tokens; overlay text equals textarea text; idle textarea color
  transparent, focused `rgb(23, 27, 32)` with opaque background, blur transparent again; scroll
  sync `taTop=hlTop=120`; request Pretty tokens (4 keys, null) + header + start line; Raw view
  111 keys, 8 lines/gutter, scroll sync; editable Repeater overlay updates after typing and
  sent JSON reaches origin with response highlighted. Screenshot
  `46-editor-syntax-highlight.png`.
- `scripts/ui-desktop-editor-hex-smoke.cjs` — **PASS — 6 steps**: Repeater Hex shows editable
  `.hex-textarea` of 78 bytes (`Valid — 78 byte(s).`), initial bytes match UTF-8 message;
  change `41 42 43`→`78 79 7a` → status applied → Raw shows `body=xyz123`; `ff fe fd` rejected
  `not valid UTF-8`, Raw unchanged; odd nibble / non-hex rejected; header-colon-removed hex
  rejected `Not a valid HTTP message`, Raw unchanged; final `123`→`456` edit sent → origin
  received `body=xyz456`, response echo `received:body=xyz456`. Screenshot
  `47-editor-editable-hex.png`.
- `scripts/ui-desktop-repeater-single-conn-smoke.cjs` — **PASS — 4 steps**: tabs One/Two/Three
  in group `single`; Send group → single conn → server saw `/one,/two,/three` all on
  connection 1 (`X-Conn: 1`, `serverConnections=1`); each tab shows `conn=1 path=…`, 200 status,
  history option; mixed-target port change → toast `same scheme/host/port`, no new requests;
  Logger shows 3 repeater flows. Screenshot `48-repeater-single-connection.png`.
- `scripts/ui-desktop-intruder-tabs-smoke.cjs` — **PASS — 5 steps**: initial `Attack 1`; tab 1
  `/attack/§x§` with payloads `a,b` → 2 rows `hit a/hit b`, renamed `First attack`; `+ New
  attack` creates blank `Attack 2` (default host example.com, no inherited rows) → `/second/§x§`
  with `x,y,z` → 3 rows `second x/y/z`, renamed `Second attack`; switching back restores
  template/host/payloads/results/status for each tab; closing non-active tab 2 (confirm) leaves
  tab 1 intact; closing the last tab is refused with toast `At least one attack tab is
  required`. Screenshot `49-intruder-attack-tabs.png`.
- `scripts/ui-desktop-logger-depth-smoke.cjs` — **PASS — 5 steps**: 3 captured flows with 11
  default columns; Columns… hides query, params, host, comment → 7 visible (`Time, Tool,
  Method, Path, Status, Length, ms`), 7 cells per row, modal hint `Hidden: host, query,
  params, comment · visible: 7/11`; Method POST → 1 row beta → save preset `posts-only`;
  Method GET → 2 rows → apply preset → POST/1 row; second preset `alpha-search` (search alpha)
  applies, delete removes it; reload keeps 7 columns + `posts-only`, applying it yields 1 row.
  Screenshot `50-logger-columns-filters.png`.
- `scripts/ui-desktop-ws-matchreplace-smoke.cjs` — **PASS — 3 steps**: add 3 WS rules
  (to_server literal `secret`→`[redacted]`, to_server regex `^hi (.+)$`→`hello $1`, to_client
  regex `^echo:(.*)$`→`ECHO[$1]`) via UI; proxied text `secret`, `hi bob` → server received
  `["[redacted]","hello bob"]`, client received `["ECHO[[redacted]]","ECHO[hello bob]"]`;
  WebSockets history has 4 rows all Edited ✓ with rewritten payloads and no unrewritten ones.
  Screenshots `51-ws-matchreplace-rules.png`, `52-ws-matchreplace-applied.png`.
- `scripts/ui-desktop-matchreplace-cookie-smoke.cjs` — **PASS — 4 steps**: add 5 cookie rules
  (request cookie name `theme`→`mode`, request value `old`→`new`; response Set-Cookie name
  regex `^sid$`→`sessionid`, response value `old`→`fresh`, name regex `^pref$`→`pref2`); proxy
  GET with `Cookie: session=old; theme=dark; keep=a=b` → origin saw
  `session=new; mode=dark; keep=a=b`, response `Set-Cookie` became
  `sessionid=fresh; Path=/; HttpOnly` and `pref2=fresh; Max-Age=3600`, body echoed rewritten
  cookie, non-cookie headers untouched; history detail shows rewritten request Cookie and
  response Set-Cookie; reload keeps all 5 kinds + regex modes. Screenshot
  `53-matchreplace-cookie-rules.png`.
- `scripts/ui-desktop-open-suite-ui-smoke.cjs` — **R3 PASS — 9 steps**: orange/white tokens
  (`#e87722` accent, warm-white page/36 px title row, white tab strip, orange brand), exact
  13-tab Open Suite order with no Collaborator/Discover, 3 px orange active underline + flat
  orange primary button; status bar memory readout + orange meter; View menu lists all tools,
  opens Locator; Help/About + Esc; Target inner tabs Site map/Scope/Issues/Crawl paths, 28
  issue definitions, filter "xss" → 1–3 visible + count, Open Scanner → Issues; seeded Proxy
  history → `65-open-suite-orange.png`; 620 px
  viewport → all 13 tabs visible/wrapped to 2 rows (73 px strip), no horizontal overflow, last
  tab Settings clickable → `66-open-suite-narrow.png`; 460 px → main tabs still unclipped and
  Proxy’s 5 inner sub-tabs wrap to 2 rows with no overflow; **responsiveSweep at 1100 / 800 / 620 px → rows 1 / 2 / 2, strip 39 / 77 /
  73 px, no clipped tabs, no horizontal overflow**; dark toggle orange accent `#f59a4b` and back.
  No console/page errors.
- `scripts/ui-desktop-sequencer-smoke.cjs` — **R3 PASS — 6 steps**: layout — 3 inner tabs (Live
  capture / Manual load / Sequencer settings), Live capture default, settings lists 10 tests,
  empty state; empty validation error; poor sample (20×`aaaaaaaa`) → verdict "Poor randomness
  signals", 10 tests, 5 fails, char `a` 100.0%; random demo sample (120 Base64 tokens) → 10
  tests, 0 fails, verdict "No obvious randomness anomalies", monobit detail readable; Live
  capture 80 tokens from 80 requests → auto-switch to Manual load + analysis, 0 fails,
  `80 tokens · 1,920 characters`; copy report 5,808 chars incl. monobit. Screenshots
  `56-sequencer.png`, `57-sequencer-capture.png` (tabbed layout), `69-sequencer-live.png`,
  `70-sequencer-settings.png`.
- `scripts/ui-desktop-locator-smoke.cjs` — **PASS — 5 steps**: text "needle" → 2 hits
  (`2 hits · 3 flows scanned · 3 loaded · 0 ms`), login detail with comment + body snippets;
  Match case → 0 hits, regex `UNIQUE_BODY_NEEDLE_\d+` → 1, invalid regex error panel, Invert
  "hello" → 2 rows excluding `/public/hello`; Comments/Scripts/References/Parameters extraction
  (external `/assets/app.js`, inline script, 4 references, `token=tok_9f2a`, `sid=alpha`,
  `role=admin`); Open flow → Proxy history selected `/api/login…`, Locator state restored on
  return. Screenshots `59-locator.png`, `60-locator-parameters.png`.
- `scripts/ui-desktop-poc-smoke.cjs` — **PASS — 4 steps**: CSRF form POST → form action,
  hidden fields (decoded/escaped), auto-submit; toggle off removes onload; Copy HTML matches
  preview; JSON POST → fetch() PoC with escaped `</script>` (single closing tag); clickjacking
  prefilled target, opacity 0.4, offsets 30/-12, decoy escaped; context menu opens CSRF modal;
  Esc closes. Screenshots `61-poc-csrf.png`, `62-poc-clickjack.png`.
- `scripts/ui-desktop-scan-wizard-smoke.cjs` — **PASS — 5 steps**: target prefill + recent
  chip, 5 profile labels/order, default Balanced (14 passive + 8 active = 22, max 80), Custom
  checklist 14/14 → 0/14 → 1/14, Fast selected max 40, review, Fast run → stats new 6 =
  passive 5 + active 1, 3 requests, 1 flow, total 6; View issues → 6 issue rows + Dashboard
  Passive/Active scan tasks; Custom with empty target + no active checks → passive only, 0
  requests; Fast without target → inline validation error, back at step 1. Dashboard now shows
  task cards + right tabs: Summary, Issues (≥2 rows, `68-open-suite-dashboard-issues.png`), Event
  log (≥1 line); **R4: at 620 px Dashboard stacks (column), 3 tabs + 6 cards fit with no
  horizontal overflow → `71-open-suite-dashboard-narrow.png`**; also `67-open-suite-dashboard.png`,
  `63-scan-wizard.png`, `64-scan-wizard-result.png`.
- `wails3 build` — exit 0; **final `bin\dkproxy.exe` 18,697,728 bytes** (redesign R4 final; SHA-256
  `f5769850…e1da1`); launched: window `dkproxy`, responding, bound `127.0.0.1:8080`; test data
  cleaned.
- Redesign R4 final audit (2026-12-18; pass closed): clean `%APPDATA%\dkproxy` → **36/36
  Playwright smokes**, Go **74/74** (`ok dkproxy 3.680s`), `go vet` clean; Linux refreshed (74/74,
  25,041,640 / 24,766,376 B ELFs, repeater-tabs 9/9); final `wails3 build` → 18,697,728 bytes,
  SHA-256 `f5769850…e1da1`, launched/verified; **71 PNG screenshots** (0 failure); report links 0
  missing. New: Logger capture/view info strip; 620 px stacked-Dashboard audit
  (`71-open-suite-dashboard-narrow.png`). Remaining: Agents/Extensions (need real backends),
  deeper tool pane rewrites beyond chrome, native title bar, macOS/Linux GUI, packaging.
- Screenshots from the Playwright run: `D:\dkproxy\report\desktop-go-mvp-screenshots\`.

## P1-9 Comparer source filters, flow pickers and sync scroll (R75, 2026-12-19)

- Comparer shelf items now persist a source: **request | response | file | other**. The shelf has All / Requests / Responses / Files / Other filter chips with counts, an item search box, coloured source badges and a clear no-match state. Send to Comparer classifies response items as Responses and request items as Requests; Add A/B and Paste are Other; Load file… is Files. Legacy shelf rows are classified from their old names.
- The A and B captured-item pickers now list **Responses (body)** first and **Requests (raw full request)** second. A **Sync scroll** checkbox proportionally links the two text panes; its value persists with the draft across reload and resets for a new project.
- Backend: new binding `AddComparerShelfItem(name, text, source)` (old `AddComparerItem` still works, as Other); SQLite migrations for `comparer_items.source` and `comparer_draft.sync_scroll`; source/validation and sync-scroll persistence tests in `comparer_source_test.go`.
- Verified by `scripts/ui-desktop-comparer-source-filter-smoke.cjs` (7/7 steps) plus targeted Comparer/Send-to smokes 7/7 PASS. Windows milestone built (20,125,184 B; see `report/burp-deep-dive-r75-plan.md` for hashes and the remaining P1/UI polish plan). No Linux build in this pre-production phase.

## Intruder insertion marker `~` (R79 P4, 2026-12-20)

WAFs fingerprint Burp's `§` payload-position marker and block the request outright, so dkproxy no
longer wraps positions in `§`: the marker is now a plain ASCII `~` (`GET /api/users/~position~`).

- One definition on the Go side (`const marker = "~"` in `intruder.go`, used by `markerSpans` /
  template splitting, so path, header values, body and the `Host:` SNI payload all follow it) and
  the matching literals in the Positions code of `frontend/src/main.js`.
- UI follows the marker: the Positions bar reads **Add ~ · Clear ~ · Auto ~**, the counts line
  warns about an `unclosed ~`, the template preview renders each `~…~` range as a pink `<mark>`,
  and the Intruder hints / send-to-Intruder toast say `mark positions with ~…~`.
- Error messages that tell the user what to do now name `~…~`
  (`intruder.go`, `intruder_io.go` import validation).
- Attack tabs saved before this round still carry `§` markers — re-mark them (Clear ~ then Add ~ /
  Auto ~), they will not be detected as positions.
- Tests: the 6 Go test files and the 14 marker-dependent Playwright smokes (intruder-tabs,
  intruder-send-to, intruder-depth, intruder-grep-upgrade, intruder-history, intruder-pause,
  intruder-payloads, host-h2-sni, phase2, quicksearch, send-to, send-to-extra, smoke, vsplit) were
  moved to `~`. `go vet .` + `go vet -tags "server,chromiumhost,production" .` clean,
  `go test -count=1 .` → `ok dkproxy 16.370s`; full audit `clone-r79k` **101 PASS / 0 FAIL**
  (2026-12-20 11:50, harness `127.0.0.1:19245`, `report/clone-r79k-smoke-audit.log`).

## Scanner tab gone, Repeater history stored, Burp Send menu (R79 P5, 2026-12-20)

**Scanner tab removed from the navigation (UI only).** The scan engine, passive scanning and the
Issues store are unchanged — only the Scanner workspace is gone. `TABS` has no `scanner` entry
(16 tabs), `switchTab("scanner")` maps onto **Target → Issues**, and every old entry point follows:
status-bar *All issues*, the site-map `Issues !N` jump, dashboard task/issue "Open", the scan
wizard's *View issues*, quick command `go-issues` (was "Go to Scanner → Issues"), the *Issues*
hotkey, the native View-menu item (`Scanner` removed, `Scanner → Issues` → `Issues`) and the
Discover tool card/roadmap text. **Target → Issues** now hosts the findings list itself (severity /
check / search filters, Export CSV / HTML, Clear all, the issue detail with Send to Repeater /
Intruder / Comparer and status, Delete) instead of the issue-definition catalogue. The four
Scanner-only smokes (`scanner-smoke`, `scanner-depth`, `scanner-policy`, `scan-pause`) were deleted
with the screens they drove; the engine keeps its Go tests.

**Send-to buttons removed** from the Repeater Tab tools row (`rp-send-intruder`, `rp-send-comparer`,
`rp-send-comparer-req`), the Logger detail toolbar (`lg-send-repeater`, `lg-send-intruder`,
`lg-send-comparer`, `lg-send-comparer-req`, `lg-organizer`) and the Organizer detail toolbar
(`org-send-repeater`, `org-send-intruder`, `org-send-comparer`). The flow row context menu (Proxy
history, Logger, Target, Repeater tab menu) and the Ctrl+R / Ctrl+I / Ctrl+O hotkeys remain the way
to send across tools.

**Repeater history is stored per tab (Burp's numbered history).** Each send records the request
draft that was sent plus the response flow it produced:
- Go: `RepeaterHistoryEntry` (`models.go`), a `repeater_history` table created in `migrate()` so
  existing projects get it too, `ListRepeaterHistory` / `AddRepeaterHistory` /
  `ClearRepeaterHistory` (`store.go` + `app.go` bindings), capped at 50 entries per tab and deleted
  with the tab. Bindings regenerated (213 methods / 113 models).
- UI: the toolbar's `‹ ▾ ›` control opens a numbered list (`2. http://host/second`,
  `1. http://host/first/~x~`). Picking an entry restores **that request into the editor and its
  response into the response pane**; `‹`/`›` step older/newer; the list, the arrows and the panes
  survive a reload (loaded from the project DB when the tab is opened).

**Burp's Send ▾ menu replaces the Groups controls.** `Send` is a split button: the caret opens
*Group send options* with `Send (current tab) · Ctrl+Space` (checked), `Send group in sequence
(single connection)`, `Send group in sequence (separate connections)`, `Send group in parallel
(single-packet attack)`; the group items enable only when the tab is in a group, and the Send
button runs the mode picked last. The Tab tools row lost the Group field, the three *Send group …*
buttons and the *Groups…* modal. Tabs are grouped from the **tab context menu** (Burp's way):
*Add to group "…"*, *Add to a new group…*, *Rename group…*, *Remove from group*, *Close all tabs in
group*.
- Tests: `repeater_history_test.go` (3 Go tests: round-trip, per-tab + prune cap, clear/tab delete);
  new `scripts/ui-desktop-repeater-history-smoke.cjs` (10 steps: scanner tab gone, Target → Issues,
  toolbar, numbered history with URLs, entry restores request+response, arrows, persistence across
  reload, Send menu items/disabled state, tab-context grouping, group send hitting both tabs).
  Adapted: `repeater-groups`, `repeater-single-conn`, `repeater-tabs`, `repeater-depth`,
  `repeater-response-diff`, `request-menu-r49`, `repeater-context-settings`, `send-to`,
  `send-to-extra`, `open-suite-ui`, `native-menu`, `scan-wizard`, `crawl-and-issues`,
  `target-tree`, `custom-checks`, `extensions-js`, `extensions-tabs`, `smoke` (98 smokes now).
- Verified: `gofmt` clean, `go vet .` + `go vet -tags "server,chromiumhost,production" .` silent,
  `go test -count=1 .` → `ok dkproxy 17.421s` (3 new Repeater-history tests included); full audit
  `clone-r79r` **98 PASS / 0 FAIL** (2026-12-20 12:51, harness `127.0.0.1:19245`,
  `report/clone-r79r-smoke-audit.log`).
- Rebuilt: `bin/dkproxy.exe` 27,760,128 B sha256 `56eec52af8bc45b371901e6bb7babb0f61cf361050c27c649f7abc2a8798374e`;
  installer 11,064,791 B sha256 `403cdeef4a655a2a8a23f102de4d56c5e30be9b262c5a5f14b9c51c135565a8b`;
  server harness 27,721,216 B sha256 `82f62200d49c226293076c678dd0968db412809d45ed84c0f4c12ef9903abca7`.

## Repeater tab menu as Burp draws it, Dashboard task menu (R79 P6, 2026-12-20)

**Repeater tab context menu (right-click a tab)** is now Burp's tab-only menu (image_174351); the
request actions stay on the message editors: `Rename tab`, `Duplicate tab`, `Close tab`,
`Close other tabs`, `Close tabs to the left`, `Close tabs to the right`, `—`, `Add tab to group ▸`,
`Reopen closed tab`.
- `Add tab to group ▸` is a flyout (opens on hover and on click, flips left at the right edge):
  `New tab group…`, then every existing group with the tab's own group ticked (`✓`), then
  `Remove from group`, `Rename group…`, `Close all tabs in group` when the tab is in a group.
- `Close tabs to the left` and `Reopen closed tab` are new actions here (`Reopen` is disabled while
  nothing has been closed this session).
- Burp's "Tab view settings" is deliberately not in the menu: dkproxy has no per-tab view settings
  pane, and no placeholder control is shipped.

**Dashboard task kebab (⋮)** — every task card carries Burp's "⋮" button (image_20fb02) that opens
`Delete` / `Rename task`; right-clicking a card opens the same menu. `Rename task` prompts for the
name (pre-filled), calls the new `App.RenameTask(id, title)` (trimmed, empty refused, capped at 200
chars) and the new title shows on the card, in the right pane, in a toast and survives a reload.
Live tasks are now matched by a new `tasks.live_key` column (`audit` / `crawl`, additive migration)
instead of their title, so `SyncLiveTasks` keeps a renamed live task's title while still refreshing
its detail. Burp's third item "Open in new window" is not implemented — dkproxy is single-window;
the card's `Open →` button still opens the task's results. The inline Delete button on the card is
gone.

Also fixed in this slice: `scripts/build.ps1` called
`wails3 generate bindings -f '… -ldflags="-w -s -H windowsgui"'`, which wails3 v3.1.0 rejects
(`flag provided but not defined: -s`) and the old `2>&1 | Out-Null` hid, so the bindings could stay
silently stale (the new `App.RenameTask` would have been missing). It now runs
`-f '-tags production'` and throws when the generator fails.
- Tests: Go `TestRenameDashboardTask` (live-task rename survives the sync, ordinary task rename,
  empty/unknown id refused, 200-char cap); new smoke `ui-desktop-dashboard-task-menu-smoke.cjs`
  (kebab on every card → menu items `Delete` / `Rename task` → rename → reload persistence → guards
  → right-click → delete); adapted `repeater-groups`, `repeater-depth`, `repeater-tabs`,
  `repeater-single-conn`, `repeater-history`, `request-menu-r49`, `repeater-context-settings`,
  `intruder-history` to the flyout and the kebab (99 smokes now).
- Verified: `gofmt` clean, `go vet .` + `go vet -tags "server,chromiumhost,production" .` silent,
  `go test -count=1 .` → `ok dkproxy 17.274s`; full audit `clone-r79t` **99 PASS / 0 FAIL**
  (2026-12-20 13:35, harness `127.0.0.1:19245`, `report/clone-r79t-smoke-audit.log`).
- Rebuilt: `bin/dkproxy.exe` 27,766,784 B sha256 `0ae96f0e6c730c096234701123fefca2914fe8e7328ffd19a1fdbec2d162802f`;
  installer 11,066,861 B sha256 `def5273a896097648aa13e2d221c0424a4892ce1638dbaec393a351878852494`;
  server harness 27,727,360 B sha256 `cd8c1a6c689da86be237efb6a8161d656d45101c236aeeaa62288b48fb25c85d`.

## Repeater tab groups: nested menu, coloured chip, Edit group dialog, numeric tab names (R79 P7, 2026-12-20)

**"Add tab to group" is a nested context menu, not a sidebar.** The submenu now renders in its own
fixed element (`#ctx-menu-sub`, opened from `#ctx-tab-group-open`) beside the row it belongs to and
flips left at the right edge. It used to be a child of `#ctx-menu`, which scrolls
(`overflow-y: auto`), so the panel was clipped into a strip. Items: `New tab group…`, every group
(the tab's own group ticked `✓`), then — when the tab is in a group — `Edit group…`,
`Remove from group`, `Close all tabs in group`. Hovering another top-level item closes it.

**Group chip + tinted tabs (image_174351).** Each group shows one coloured chip in front of its
tabs: group icon, name, member-count badge and a caret that collapses/expands the group's tabs.
Grouped tabs are tinted with the group colour (`--g-bg/--g-bd/--g-fg`); ungrouped tabs keep the
plain style. Colours are Burp-like pastels (9 in `GROUP_COLORS`); a group with no colour picked yet
derives a stable colour from its name.

**Edit group dialog (image_9deb49)** opens from the chip (or the nested menu's `Edit group…`):
`Group name:` field, `Add tabs to group:` with a `Select all` link and a checkbox per Repeater tab
(its members ticked), the pastel colour swatches, and `Cancel` / `Save`. Save renames the group,
adds/removes tabs (ticked tabs from another group move in), recolours every member and persists —
the group + colour survive a reload. `Esc`, the overlay and `×` cancel. Tabs are now saved when
they join a group, so a never-sent tab no longer loses its group on reload.

**Default Repeater tab names are numbers.** A new tab is named `1`, `2`, `3`, … (the first free
number, like Burp); the old auto-rename to `GET /path` on send is gone, and a tab keeps its number
until the user renames it (double-click the tab title). Clearing the rename prompt keeps the
current name.

Go: `RepeaterTab.GroupColor` + `repeater_tabs.group_color` (additive migration), persisted through
Save/List; `TestRepeaterTabGroupColorPersists` covers save → rename/recolour → ungroup.
- Tests: new smoke `ui-desktop-repeater-groups-ui-smoke.cjs` (8 steps: numeric names, nested menu
  geometry + items, chip + tint, Edit group dialog incl. Select all / colour / Save, Cancel,
  collapse/expand, reload persistence, ungroup → chip disappears); `repeater-tabs` now drives the
  dialog and asserts the chips; adapted `repeater-history`, `repeater-groups`, `repeater-depth`,
  `repeater-single-conn`, `request-menu-r49` to the nested menu (100 smokes now).
- Verified: `go test -count=1 .` ok (16.4 s); full desktop audit `clone-r79v-smoke-audit.log`
  **100/100 PASS, 0 FAIL** (2026-12-20 14:38) on a fresh harness appdata. The run before it
  (`clone-r79u`) was 99/1 and caught two real defects that are fixed here: clicking a tab that was
  already active re-rendered it between the two clicks of a double-click (rename never fired), and
  a short numeric tab put its centre on the `×` so clicking tab `1` closed it (`repeater-redirect`).

## R79 P8 — Inspector "Selection" panel and Repeater tab settings

**Selection → auto-decode → Apply changes.** Selecting text in a Repeater request/response editor
now shows Burp's *Selection* panel at the top of the Inspector: the selected text, its length as
`N (0xNN)`, `Decoded from:` with the auto-detected decoder (URL encoding when the text carries
`%XX`, HTML when it has entities, Hex when it is all-hex and decodes to text, Base64 when it
decodes to text, else None), the decoded value in an editable field, and `Cancel` /
`Apply changes`. **Apply changes** re-encodes the edited value with the chosen decoder and writes
it back over the selection in the request pane (the request is re-parsed, so `tab.request` and the
syntax highlighting follow immediately):

`/%2f%53%65%72%76%69%63%65%73%2f%55%73%65%72%52%65%67%69%73%74%72%61%74%69%6f%6e`
→ decoded `/Services/UserRegistration` (78 (0x4e)) → edit to `/Services/Other` → Apply →
`/%2FServices%2FOther`. A response-pane selection is read-only (`Apply changes` disabled). Cancel
collapses the caret rather than re-selecting, otherwise the `select` event would reopen the panel.

**"Repeater settings for this tab"** lives in the Send ▾ menu below *Group send options* — the menu
stays open while toggling, and *Restore global defaults* (top right of the section) puts the tab
back on the global set. Rows, in Burp's order: `Update Content-Length`, `Unpack compressed
responses`, `Follow redirects ▸` (Never / On-site only / In-scope only / Always, in the nested
`#ctx-menu-sub`), `Process cookies in redirects`, `Normalize HTTP/1 line endings`, `Enable HTTP/1
connection reuse`, `Enable HTTP/2 connection reuse`.

**Every toggle is real on the wire** (`repeater_settings.go`):

| Setting | On | Off |
|---|---|---|
| Update Content-Length | body length derived by the transport | the request's own `Content-Length` header is sent **verbatim** over a raw HTTP/1.1 connection (`sendRepeaterVerbatim`) — a `POST` with `Content-Length: 5` and an 11-byte body reaches the origin as `5` |
| Unpack compressed responses | gzip/deflate/br/zstd response body stored decoded, `Content-Encoding` dropped, `Content-Length` updated | compressed bytes kept as-is |
| Follow redirects ▸ | the tab's redirect mode (same field the Tab tools selector writes) | `Never` |
| Process cookies in redirects | a `Set-Cookie` on a 3xx hop is sent on the next hop | the redirect chain gets no cookie jar |
| Normalize HTTP/1 line endings | an HTTP/1 body pasted with bare LF is sent as CRLF | body bytes verbatim |
| Enable HTTP/1 / HTTP/2 connection reuse | keep-alive (default) | `Transport.DisableKeepAlives` → a fresh connection per request (Go honours it for HTTP/2 too) |

Burp's `Enforce protocol choice on cross-domain redirects`, `Strip Connection header over HTTP/2`,
`Allow HTTP/2 ALPN override` and `Streaming response timeout` have no equivalent in dkproxy's Go
transport, so they are **deliberately absent** rather than shipped as dead checkboxes.

**Global defaults** are Settings → Tools → Repeater → *Repeater tab setting defaults* (`*bool` in
`Settings`, nil normalizes to Burp's true so a stored `false` is a real choice). A tab with no set
of its own inherits them; changing one toggle stores the whole set on the tab
(`RepeaterRequest.Settings`, inside `repeater_tabs.request_json`, so it survives a reload), and
duplicating a tab copies it.

Verification: new smoke `ui-desktop-repeater-inspector-settings-smoke.cjs` (8 steps — Auto-decode
`78 (0x4e)` → `/Services/UserRegistration`, Apply re-encodes over the selection, Cancel clears,
settings rows/order/defaults, `Content-Length` 11 when on and 5 when off on the wire, override
survives a reload + Restore, global defaults inherit), and Go tests
`TestRepeaterVerbatimContentLength`, `TestRepeaterNormalizeLineEndings`,
`TestRepeaterUnpackCompressedResponses`, `TestRepeaterConnectionReuseToggle`,
`TestRepeaterTabSettingsOverride`, `TestRepeaterTabSettingsPersist`.
- Verified: full desktop audit `clone-r79w-smoke-audit.log` — **101/101 PASS, 0 FAIL** (2026-12-20
  on a fresh harness appdata, `127.0.0.1:19245`); `go test -count=1 .` ok 16.3 s; `go vet` clean on
  both tag sets; `bin\dkproxy.exe` 27,809,792 B `a967491c…2e100e`, installer 11,075,130 B
  `d324fd84…c49a9b`.

## R79 P9 — darker control borders across dkproxy

Burp's controls carry a mid-grey edge on a light-grey fill; dkproxy's buttons, fields and dropdowns
used the same pale tone as the panel separators (`--border: #e8ddd5`), so they read as hairlines.
Two new tokens drive every control, in both themes:

| token | light | dark |
|---|---|---|
| `--ctl-border` (resting control edge) | `#94857a` | `#8c7a6b` |
| `--ctl-border-hover` (hover) | `#6d5f54` | `#b09a86` |
| `--btn-bg` / `--btn-bg-hover` (secondary button fill) | `#eee8e2` / `#e2d9d1` | `#463d35` / `#55493f` |

Applied to: `.btn` (and `.danger`, `.ic-toggle`), `input[type=text|number|password|date|search]`,
`select`, `textarea`, `.rtab` tab chips, `.quick-search-box`, `.ctx-menu`, `#ctx-menu-sub`,
`.rp-dropdown`, `.project-menu`, `.qs-modal`, the Inspector Selection fields, and a 1 px ring on
checkboxes/radios. `--border` itself moved a step darker (`#d3c4b8`, light) so panel and table boxes
follow. The primary Send button now has a dark label on orange (`#1f1309`, 6.1:1) with an
`--accent-dark` edge, matching Burp's Send and the dark theme. Placeholders use `#6a5f57` (light) /
`#a1938a` (dark) instead of the browser default.

Measured by the new smoke `ui-desktop-control-contrast-smoke.cjs`, which turns computed colours into
contrast ratios and fails below threshold: light control edge **3.42:1** against its panel, dark
**3.5:1**, Send label **6.14:1** (light) / **8.06:1** (dark), button fill 1.17:1 (light) / 1.35:1
(dark) so a button no longer sits on an identical background. It also walks Proxy, Intruder, Logger
and Settings and fails if any enabled `.btn`, `<select>`, `<textarea>` or `<input>` still carries a
pale (`rgb > 200`) border.
The audit `clone-r79y` came back 101/102: the one failure was `open-suite-ui`, which asserted the
old white Send label (`rgb(255, 255, 255)`) — its assertion now expects the dark ink `rgb(31, 19, 9)`
on the flat orange fill, and it passes in `clone-r79q`.

## R79 P10 — Burp-style in-app dialogs (no browser prompt / confirm / alert)

Every `window.prompt`, `window.confirm` and `window.alert` in dkproxy is gone (30 call sites). They
rendered as the browser's own "127.0.0.1:59270 says …" box, which reads like an injected XSS alert
rather than part of the app. In their place: one dialog module (`appDialog` / `appPrompt` /
`appConfirm` / `appAlert` in `main.js`) drawing Burp's "Rename task" card —
`#app-dialog-overlay` > `.app-dialog` with a title bar, the message, an optional labelled text
field, and a footer with `Cancel` + the action's own button label:

| where | title | button |
|---|---|---|
| Repeater tab rename | `Rename tab` (pre-filled with the current title) | `Rename` |
| Repeater tab group / New collection / Rename collection | `Set tab group` / `New collection` / `Rename collection` | `Set group` / `OK` / `Confirm` |
| Dashboard task rename | `Rename task` — "Enter a new name for task N" | `Confirm` |
| Intruder attack tab, Save attack as, Save Logger filter as | `Rename attack tab` / `Save attack as` / `Save Logger filter as` | `Rename` / `Save` / `Save` |
| Clear HTTP / WebSocket history, Clear cookie jar, Clear issues, Clear tasks, Clear collaborator interactions | the action's name | `Clear` |
| Delete flow / message / collection / Organizer item / task / scan run / issue / saved attack / saved filter / backup / agent / extension / close attack tab | the action's name | `Delete` / `Close tab` |
| Rotate agent token, Restore default settings | the action's name | `Rotate` / `Restore` |
| About (`Help → About`) | `About dkproxy` | `Close` (no Cancel) |

Escape = cancel, Enter = confirm, click on the scrim = cancel, focus goes to the field (text
selected) or to the button; destructive dialogs name the object in the message ("Delete collection
"X"? Items in it move to Inbox."), and the dismiss path is always the safe one. `handleMenuAction`,
`renameIntruderAttackTab` and `closeIntruderAttackTab` became async to await the card.

Smoke side: Playwright's `page.on('dialog')` hooks are dead (no native dialog fires), so
`scripts/lib/app-dialog.cjs` answers the card instead — `install(page)` once (auto-accepts by
default, `null` = drive it yourself), `plan(page, {accept, value})` like `page.once('dialog')`,
`setDefault(page, …)` like `page.on`, plus `text/waitOpen/waitClosed/pause/resume`. The plan queue
lives in Node (asked by a browser-side ticker through `page.exposeFunction`) so a plan registered
before `page.goto()` still applies. 32 smokes were converted to it.

New smoke `ui-desktop-app-dialogs-smoke.cjs` (8 steps): the rename card's title/label/pre-filled
value/buttons and centring, Cancel leaves the tab name alone, Enter confirms the typed value,
Escape cancels, the Clear HTTP history confirm has no text field and Cancel is a no-op while its
`Clear` button clears (toast `Flows cleared`), the About alert shows one `Close`, and **zero native
dialogs fire** on any of these paths.

## R79 P11 — SOCKS5 upstream proxy, custom DNS servers, dark-theme contrast

**SOCKS5 upstream proxy.** `UpstreamProxyRule` gained `Protocol` (`""`/`"http"` = the existing HTTP
proxy, `"socks5"` = SOCKS5), and Settings → Network → Connections has a **Type** column beside each
rule. A SOCKS5 rule sends the hostname to the proxy (socks5h semantics, RFC 1928 + RFC 1929
username/password when the rule carries credentials) so names that only resolve on the proxy's side
work. Normal sends ride Go's `http.Transport` (`proxyForURL` returns a `socks5h://` URL); the raw
paths do not go through the transport at all, so `ProxyEngine.dialOrigin` (in `socks5.go`) now opens
them: Repeater's verbatim sender, Repeater group sends over one connection, the two WebSocket dials
and the TLS-passthrough tunnel. One enabled rule with destination `*` therefore covers every path
dkproxy uses. A destination glob still scopes a rule to specific hosts.

**Custom DNS servers.** Settings → Network → DNS now has *Use custom DNS servers instead of the
system resolvers* plus a server list (`dnsCustomServers`, `dnsServers`; IP with an optional `:port`,
53 by default, deduped, capped at 8, invalid rows dropped and the toggle switches itself off when no
server survives). With it on, `net.Dialer.Resolver` is a `net.Resolver` whose `Dial` talks to those
servers (UDP, TCP for truncation), so transport sends, the raw paths and the WebSocket/TLS dials all
resolve through them. Per-host overrides in the same page still win, and a SOCKS5 rule resolves on
the proxy side.

**Dark-theme contrast.** Measured first, then fixed: a sweep of every visible text element in the
dark theme (11 views, effective background resolved through the ancestor chain with alpha and
opacity blended, WCAG AA bar — 4.5:1 body, 3.0:1 large) reported **57 failing elements** before the
change and **0** after, with the lowest ratio at **4.59:1** over 1,288 checked strings. The causes
were light-theme rules carrying their own dark hex colours (`#453c34`, `#50453c`, `#6b6158`, …) with
no dark override — headings, labels, crumbs, hint strips, the Target/Content headers, Inspect
section headings, the Intruder position bar — plus a few surfaces that kept their light background
(`.target-contents-head`, `.intercept-toolbar`, `.msg-hint`, `.it-saved-block`, `.it-pos-preview`,
the vertical rails) and white-on-accent marks (`.brand-mark`, `.target-vbtn.active`) that now take
Burp's dark ink. `--text` #ece8e4 → **#f4f1ee** and `--muted` #b0a49a → **#c6bab0**; disabled buttons
dim the fill instead of the label (`.btn:disabled` opacity 1 with a readable label) so Pause/Stop/
Cancel stay legible; `.hl-tag`, `.hl-attr`, `.hl-comment` got the dark token colours they never had.

Go tests (`socks5_test.go`, 6): a fake SOCKS5 server (records the CONNECT target, can demand
credentials) proves a `*` rule carries a transport send, that username/password auth succeeds and a
wrong password is refused, that `dialOrigin` (the raw path) tunnels and the origin sees the request,
that a rule scoped to another host does not capture traffic; a fake UDP DNS server proves the
custom-DNS path resolves a name the system resolver does not know and that switching the toggle off
makes the same send fail; the normaliser keeps valid servers/protocols and drops junk.

New smokes: `ui-desktop-upstream-socks-dns-smoke.cjs` (6 steps — Type column HTTP/SOCKS5 and its
persistence, a UI-saved SOCKS5 rule carrying a Repeater send that the in-test proxy records, the
disabled rule going direct, DNS toggle + server list persisting, a custom-DNS-only name resolving
through the fake DNS server, and the same name failing with the toggle off) and
`ui-desktop-dark-contrast-smoke.cjs` (15 steps — Dashboard, Repeater, Proxy, Intruder, Logger,
Organizer, Target, four Settings pages and, since R79 P12, the attack window's Results and
Positions tabs: 13 view sweeps, 1,717 text elements, lowest ratio 4.59:1 — fails on any element
below AA). The attack-window sweeps caught its own dark-mode defects (the window, title bar and
Request | Response strip kept light backgrounds, 1.08:1, and the selected row's muted text sat at
4.41:1), which are fixed in the same style block.

## R79 P12 — Intruder attack window: Results | Positions tabs and Burp's resizable results grid

**Two tabs, Burp's order.** The attack window (`#it-result-popup`) now carries **Results** and
**Positions** as its 1st and 2nd tab, like Burp's Intruder window. The Positions tab holds the attack
type, the target, the `Add ~` / `Clear ~` / `Auto ~` toolbar, the request template editor with its
`~…~` payload markers highlighted, the live template preview and a `▶ Start attack` button. It edits
the *same* `state.intruder.request` as the main Intruder view — `intruderRequestDraft()` /
`intruderEditorChanged()` are shared, so the two editors cannot drift apart, and closing the window
re-renders the main view when positions changed. (The marker stays `~` — the user's rule: Burp's `§`
is a WAF signature.)

**Burp's results columns.** The grid now shows Burp's columns in Burp's order: `#` (request number),
`Payload`, `Status code`, `Time of day`, `Response received`, `Response completed`, `Error`,
`Timeout`, `Length`, `Comment` — plus dkproxy's `Grep match` / `Grep extract` / `Grep payloads`
(when the run produced values) and the `Send to` actions. Every column has a picker checkbox
(`.it-col-toggle`, `data-col` = `payloads`, `status`, `timeOfDay`, `responseReceived`,
`responseCompleted`, `error`, `timeout`, `length`, `comment`, `grep`).

The new values are measured, not derived on the client: `Flow` gained `ResponseReceivedMs` (send →
response headers) and `ResponseCompletedMs` (send → body fully read), filled inside `doUpstreamOpts`
and on the verbatim path, plus `TimedOut` (from the upstream error via `isTimeoutError`, covering
`context.DeadlineExceeded`, `net.Error.Timeout()` and the timeout wordings) and `StartedAt` for
Time of day. `IntruderResult` carries them onward together with `Comment`.

**Draggable column widths.** The table renders `table-layout: fixed` with an explicit `<colgroup>`
and every `<th>` carries an 8px `.it-col-resize` grab handle: dragging it left compresses the column,
dragging right expands it (min 24 px), the table width follows the sum so nothing else squashes, and
double-clicking resets that column to its default width. Widths live in
`state.intruder.resultColWidths` (per attack tab, survives re-renders).

**Sorting by header click.** `Status code`, `Time of day`, `Response received`, `Response completed`
and `Length` headers are sortable: clicking sorts ascending with an arrow next to the label, clicking
the active header again reverses it, and the sort select stays in sync.

**Comment column.** Each row's Comment cell is an in-place `<input class="it-cmt">`; the value is
stored on the result and, for a saved run, persisted through the new
`App.SetIntruderResultComment(runId, index, comment)` → `Store.SetIntruderResultComment`, which
rewrites the run's `results_json` row in place and errors on an unknown run or row.

Go tests (`intruder_timing_test.go`, 4): a slow origin that flushes headers then sleeps 250 ms proves
`Response received` stays far below `Response completed` and that `StartedAt` is the wall-clock start;
a fast origin reports both ordered and small; `isTimeoutError` recognises every timeout shape and
rejects ordinary failures; the Comment round-trips through the store untouched on other rows and
errors on unknown row/run ids.

New smoke `ui-desktop-intruder-results-columns-smoke.cjs` (7 steps): tabs are Results then Positions;
the column labels and order are Burp's; row cells carry the clock time, split timings (slow row
completed ≥ 200 ms), byte length and an editable Comment; dragging the Time of day handle expands it
by ~70 px, narrows it by ~100 px, and a double-click restores 104 px; a header click sorts with the
arrow and a second click reverses; the Positions tab shows the template with `~p~`, 1 payload
position, the target and Start attack, and `Add ~` moves it to 2; a comment typed into a cell survives
a page reload and reappears in the reopened run.

## R79 P13 — Intruder side panels: Payloads / Resource pool / Settings, hide-unhide, live edits

**Burp's panels, one at a time.** The right column of the Intruder view is Burp's side-panel stack:
the rail (`#it-rail .it-rail-btn[data-itrail]`) switches between **Payloads**, **Resource pool** and
**Settings**; the active tab toggles the whole column off and each panel's `✕` (`[data-pane-close]`)
hides it — the rail stays, so the panel comes back with one click. The attack window carries the same
rail (`#it-win-rail`) and panels (`#it-win-right`, panes `[data-itpane]`), sharing
`state.intruder.rightPane` with the main view and editing the same attack state.

**Payloads panel.** Burp's labels: `Payload position:` (All payload positions / per position),
`Payload type:`, `Payload count:` / `Request count:`, **Payload configuration** (a per-set value list
with `Paste` / `Load…` / `Remove` / `Clear` / `Deduplicate`, `Add` and the `Enter a new item` box),
**Payload processing** and **Payload encoding** (`URL-encode these characters:` with Burp's default
character set `/\=<>?+&*;:"{}|^#`). The URL-encode setting is per attack tab (`urlEncode`,
`urlEncodeChars`) and is applied *after* the processing rules; measured on the wire, `a/b` reaches the
origin as `a%2Fb`.

**Resource pool panel.** Burp's radio table — `Use existing resource pool` with the `Default options`
row plus every saved pool (`Sel / Resource pool / Concurrent / Delay / Random / Incr. / Throttle`),
`+ New pool`, `Edit selected pool`, and `Create new resource pool` with name, maximum concurrent
requests, delay (fixed / random variations / increase in increments of *N* ms) and auto-throttle on
429 / 503 / other codes. `resource_pools` gained `delay_increment_ms` (schema + `ALTER TABLE`
migration + SELECT/Scan/UPDATE/INSERT) with the 1000 ms default, pinned by
`TestResourcePoolDelayIncrementRoundTrip` and `TestResourcePoolDelayIncrementMigratesOldDB`.

**Editing while the attack runs.** The run loop keeps its pool in an atomic `intruderLivePool`:
concurrency, delay, random delay, delay increment and throttle codes can be changed mid-run through
`App.AdjustIntruderPool`, and the supervisor spawns more workers immediately (the smoke measures
`peakInFlight: 5` and 676 ms for a workload that would take 1120 ms serially). The attack window polls
`App.GetIntruderLiveResults` so rows stream into the grid while the attack runs, and the same
`payloadSets`/`processing`/pool state backs both panels — a payload-list edit in the window is
mirrored into the Intruder tab's panel (and vice versa) without stealing the caret.

New smoke `ui-desktop-intruder-side-panels-smoke.cjs` (6 steps): sideTabs, payloadsPanel,
urlEncodeOnTheWire (`/enc/a%2Fb`), resourcePoolPanel (`Polite 2 30 5 500 Yes`, selected), live edit
during a running attack, and the shared payload list between the two panels.

## R79 P14 — Burp's payload processing rules: table + type-aware rule dialog

**The rules table.** Burp's **Payload processing** section is now a table (`#it-proc-table`, columns
`Enabled` / `Rule`) with the `Add` / `Edit` / `Remove` / `Up` / `Down` toolbar, in both the Intruder
tab's Payloads panel and the attack window's. A row shows the rule in Burp's phrasing
(`Add prefix: "p_"`, `Match / replace: "(\\d+)" → "[$1]"`, `Skip if matches regex: "^skip"`,
`Hash: SHA-256`, …); its checkbox toggles the rule on and off and the row's order is the execution
order. Selecting a row and double-clicking it edits it. The old `prefix:…`-per-line textarea
(`#it-processing`) is gone.

**The rule dialog.** `Add` / `Edit` open **Add payload processing rule** (`#proc-dialog`, the
in-app dialog card): a rule-type dropdown (`#proc-kind`) listing Burp's rule types, and a field set
that is rebuilt from the chosen type:

| Rule type | Fields |
| --- | --- |
| Add prefix / Add suffix | `Prefix:` / `Suffix:` |
| Match / replace | `Regex:`, `Replace with:` (`$1` group references work) |
| Substring | `Start offset:`, `Length:` (0 = to the end) |
| Reverse substring | `End offset:` (counted back from the end), `Length:` |
| Modify case | `To upper case` / `To lower case` / `To capitalize` / `Invert case` |
| Encode | URL / HTML / Base64 / ASCII hex |
| Decode | URL / HTML / Base64 / ASCII hex |
| Hash | SHA-1 / SHA-256 / SHA-512 / MD5 (lower-case hex) |
| Add raw payload | `Before the current processed value` / `After …` |
| Skip if matches regex | `Regex:` — a matching payload is dropped from the attack |

Enter saves, Escape cancels, and an invalid regex is refused with an inline error
(`#proc-error`) instead of being stored. Burp's *Invoke Burp extension*, *Replace placeholder with
collaborator payload* and *Replace placeholder with base value* are not offered: dkproxy has no
Intruder payload-processor extension API, no Collaborator integration in the attack path, and the
base value is a per-position value the per-set processing pass does not carry — they are recorded
here as gaps rather than shipped as dead controls.

**Engine.** `ProcessingRule` gained `enabled` (nil = on, so pre-P14 saved attacks keep working),
`start`, `length`, `mode`, `scheme`, `algorithm`; the legacy kinds (`prefix`, `suffix`, `replace`,
`regex_replace`, `url_encode`, `base64_encode`, `upper`, `lower`, `trim`) stay accepted.
`applyProcessing(raw, rules) (string, bool, error)` now returns a skip flag and receives the raw
payload for *Add raw payload*; `planIntruder` drops skipped payloads before the attack is expanded.

Go tests (`intruder_processing_test.go`, 5): every rule kind against a literal expectation (33
cases, including the legacy kinds, a disabled rule and a `prefix → base64 → md5` sequence checked
against a recomputed digest), skip-if-matches-regex, the error surfaces (bad regex, unknown
kind/scheme/algorithm/mode, invalid base64/hex), and `planIntruder` honouring a disabled rule's
neighbour while dropping skipped payloads.

New smoke `ui-desktop-intruder-processing-smoke.cjs` (8 steps): the dialog's dropdown lists the
11 rule types and Add prefix asks for `Prefix:`; the field set changes with every type (labels and
select options recorded); an invalid regex is refused and Cancel adds nothing; three rules added
through the dialog run on the wire (`/proc/p_a_s`, `/proc/p_b_s`, with `skip1` dropped);
the attack window shows the same rules and adding one there updates the Intruder tab's table;
unchecking the skip rule and moving `Modify case` before the suffix changes the wire result to
`/proc/P_SKIP1_s`; `Remove` deletes the selected rule. Two older smokes that typed into the removed
textarea now add their prefix rule through the dialog (`ui-desktop-smoke.cjs`,
`ui-desktop-intruder-depth-smoke.cjs`).

## R79 P15 — a run keeps its own payload sets; Add ~ works

**Payload sets belong to the run, not to the config.** Every Intruder run now records the payload
sets it actually submitted — expanded and processed, with any `Skip if matches regex` payload
dropped — and persists them with the run:

- `IntruderRunSets{Type, Values}` rides on `IntruderResponse.PayloadSets` (filled in
  `runIntruderOnce` from the plan's expanded lists; `recursive_grep` rounds merge by union) and on
  `IntruderRun.PayloadSets`, stored in the new `intruder_runs.payloadsets_json` column (schema,
  `ALTER TABLE` migration, INSERT, `GetIntruderRun`; `ListIntruderRuns` stays light).
- The attack window's **Payloads** pane leads with a read-only **“Payloads used by this run”**
  block (`#itw-run-sets`): `Payload set:` (a selector when the run used several sets), `Payload type:`,
  `Payload count:` / `Request count:`, the payload list (`#itw-run-values`, read-only) and a note
  naming the run. Below it, under `Next attack — payloads for the next run`, the editable config
  stays exactly as it was, so mid-attack edits still work.
- Past runs (Dashboard task → Open results) show **their own** payload sets while the live config
  keeps the latest run's; the snapshot survives a reload because it lives in the run row.

**`Add ~` is fixed.** The Positions toolbar bound `intruderAddPosition` directly as the click
handler, so the function received the `PointerEvent` as its `gridSel` argument and
`$(event)` threw `Failed to execute 'querySelector' on 'Document': '[object PointerEvent]' is not a
valid selector` — the click looked dead. The handler now passes no argument, `intruderAddPosition`
ignores non-string arguments, and the selection is wrapped (`abc` → `~abc~`) in both the Intruder
template and the attack window's Positions tab.

Go tests (`intruder_run_sets_test.go`, 3): the recorded sets follow processing and skip rules; two
runs with different sets each read back their own (and `ListIntruderRuns` omits them); a
pre-column database gains the column and still reads its old rows.

New smoke `ui-desktop-intruder-run-sets-smoke.cjs` (7 steps): run #1 shows `one\ntwo`; run #2 shows
`three`; the past run #1 re-opened from its Dashboard task shows `one\ntwo` while the live config
still holds `three`; after a reload the stored run still shows `one\ntwo`; a pitchfork run exposes
`Payload set 1|Payload set 2` and switching shows `alice\nbob` / `1\n2`; Add ~ wraps a selected
`abc` into `x=~abc~` and a second selection into `/~plain~`; the attack window's Positions tab Add ~
wraps its selection too.

## R79 P16 — the dkproxy logo: app icon, installer icon, favicon, in-app brand mark

The shield artwork picked from the candidates (`design/logo-candidates/`, source copied to
`build/icons/logo-source.png`: a navy shield `#2e3a49` with an orange `#ff6a00` slash and the "dk"
wordmark, transparent background) is now the product's identity everywhere it appears. One script
builds every artefact from that one source:

```
python scripts/make-icon.py
```

- It finds the shield band above the wordmark and crops it (the wordmark is dropped — it is
  unreadable at icon sizes), then:
- **`build/windows/icon.ico`** — 256 / 128 / 64 px carry the detailed artwork; **48 / 32 / 24 / 16 px
  carry a simplified mark** (solid navy silhouette with a single thick orange slash) because the
  inner keylines and circuit dots turn to noise below 48 px. The `.ico` is written as 32-bit BMP
  entries (every Windows version and NSIS read those; no PNG-in-ICO). `scripts/build.ps1` regenerates
  the `.syso` from it, so the **exe icon** and the NSIS `MUI_ICON` **installer icon** both take it.
- **`build/appicon.png`** — 1024 px master (detailed mark on a white rounded tile).
- **`frontend/src/logo-mark.png`** — 64 px tile; the top bar's `.brand-mark` is now this image
  (`background: #fff url("./logo-mark.png") center/contain no-repeat`, 22×22, both themes) instead
  of the orange "d" letter square. `frontend/index.html`'s `<link rel="icon">` is rewritten by the
  script with the same tile as a PNG data URI — the Chromium app window takes its taskbar/title icon
  from the page favicon, so this is what Windows shows while dkproxy runs.
- The white rounded tile is deliberate: the shield is navy, and on a dark taskbar a bare transparent
  icon would disappear.

Verified: `Get-Item bin/dkproxy.exe | Icon.ExtractAssociatedIcon` (and the same on the installer)
returns the shield/slash icon, not the Wails "W" template; new smoke
`ui-desktop-brand-logo-smoke.cjs` (3 steps) asserts the 22 px mark is the white tile PNG (64×64
decodes), that the old letter is gone, the favicon data URI decodes, and the mark survives the dark
theme; `ui-desktop-open-suite-ui-smoke.cjs`'s brand token now expects the white tile.

Not rebuilt: the Android/iOS/macOS template icons under `build/android`, `build/ios`, `build/darwin`
(those targets are not built — see docs/RELEASING.md).

## R79 P17 — Collaborator client tabs + Burp Collaborator payloads (public server)

The Collaborator view is now a Burp-style client:

- **Tab strip** — the main **Settings** tab (OAST server settings: the local HTTP listener, the
  Interactsh server, and the Burp Collaborator server) followed by numbered **payload tabs**
  (1, 2, …; `+` adds one, `×` closes it). Payload tabs and their payloads are stored per project
  in the `collab_tabs` table.
- **Each payload tab** keeps the payloads generated in it and lists only their interactions:
  - toolbar: *Payloads to generate: [n]* · **Interactsh payload** · **Burp Collaborator payload** ·
    *Copy to clipboard* · ☑ *Include Collaborator server location* · *Poll now* · ☑ *Poll
    automatically*
  - payload chips (provider badge + host, or the bare payload id when *Include Collaborator server
    location* is off)
  - interactions table `# · Time · Type · Payload · Source IP address · Comment` (Comment is
    editable and saved per row), protocol filter chips (All/HTTP/HTTPS/DNS/SMTP/LDAP) and search
  - detail pane with `Description · Request to Collaborator · Response from Collaborator` and
    `Pretty · Raw` for HTTP requests
- **Burp Collaborator client (public server)** — `burpcollab.go` implements the protocol Burp Suite
  2026.12 uses, read out of its decompiled classes (`burp.Zmca` / `Zvyl` / `Zie` / `Zkbn` / `Zfqy`
  / `Zar4`, `net.portswigger.Zl_` / `Zln` / `Ztk` / `Z_x`):
  - a 32-byte session secret per project, its base64 is the poll key (`biid`)
  - `keyHash` = base36(SHA1(secret)) first 20 chars with a check char after each 10-char half;
    `plaintext` = `keyHash + "1g" + hex(counter) + "y" + "z"`; the payload id is the plaintext
    masked with a 2-char random pad (`out[i] = alphabet[(idx(plain[i]) + idx(state[i%2])) % 36]`,
    state updates), prefixed by pad + check char → `<id>.oastify.com` (30-char id)
  - poll: `GET https://polling.oastify.com/burpresults?biid=<urlencoded base64 secret>` with
    `Accept: application/json`; the JSON `responses` array (DNS/HTTP/SMTP interactions with
    `interactionString`, `client`, `time`, base64 `request`/`response` or `subDomain`/`type`) is
    mapped onto `CollaboratorInteraction` rows with source `burpcollab` and de-duplicated (the
    server replays every interaction on each poll)
  - settings: server location (default `oastify.com`), polling host (default
    `polling.oastify.com`), poll interval (default 5 s), and **New session key** (new biid; earlier
    payloads stop polling). All persisted in the project via agent meta.
  - The payload generator works offline — no registration call is needed for the public server.
- New Go tests `burpcollab_test.go` (6): pinned payload-id vectors (fixed secret → `keyHash
  unhzdwu2mz0o3nkrdbh203`, ids for pad `ab`/`z9`/`cd`), mint/decode round trip, sample poll JSON
  mapping (DNS + HTTP), poll dedupe against an `httptest` stand-in (2 polls → 2 rows once), tab
  store CRUD + auto numbering (closing tab 1 frees "1" again), the Comment column.
- Smokes: `ui-desktop-collaborator-tabs-smoke.cjs` (new, 10 steps — tab strip, the two generator
  buttons, Burp payload format, include-server-location toggle, tab isolation, a live HTTP hit on
  a generated payload polled back from `polling.oastify.com`, detail tabs, comment, config
  persistence, New session key, closing tabs) and the rewritten `ui-desktop-collaborator-smoke.cjs`
  (11 steps) + `ui-desktop-collaborator-interactsh-smoke.cjs` (11 steps) for the tabbed layout.

Not implemented: changing the Collaborator domain to a private server that needs its own
registration/keys is not covered beyond the plain `<id>.<domain>` + `polling.<domain>` convention
the client builds from the configured host; the table shows DNS/HTTP/SMTP as the server reports
them (no per-row response bodies for DNS).

## R79 P18 — the MCP server covers the whole app (36 tools)

The Agents MCP server (`/mcp`, loopback JSON-RPC 2.0, per-agent bearer tokens, per-agent tool
permissions, approval gates — all unchanged) now exposes **36 `dkproxy_*` tools**: the original ten
(status, flows list/get, issues, passive scan, text search, scan policy, decode, Repeater send) plus
the 26 in `agents_tools_ext.go`:

| Area | Tools |
| --- | --- |
| History / code | `dkproxy_get_flow_body` (full request/response body with `offset`/`limit`, `binary` flag for base64 bodies), `dkproxy_list_organizer` |
| Global search | `dkproxy_global_search` — flows, Repeater tabs, Organizer items, saved Intruder attacks and issues in one call (mirrors the UI's Ctrl+K quick search) |
| Repeater | `dkproxy_list_repeater_tabs`, `dkproxy_get_repeater_tab`, `dkproxy_save_repeater_tab` (create or update a tab from url/method/headers/body), `dkproxy_repeater_history`; `dkproxy_send_repeater` gained an optional `tabId` so an agent's send lands in that tab's history |
| Intruder | `dkproxy_list_intruder_attacks`, `dkproxy_get_intruder_attack` (full config + computed plan: positions, request count, expanded payload sets), `dkproxy_save_intruder_attack` (request template with `~` markers + `options`: attack type, payload sets, payload processing rules, grep, resource pool, …), `dkproxy_delete_intruder_attack`, `dkproxy_run_intruder` (saved attack by id or inline; returns a `runKey` immediately, `waitMs` to wait), `dkproxy_intruder_status`, `dkproxy_intruder_control` (pause/resume/stop), `dkproxy_list_intruder_runs`, `dkproxy_get_intruder_run` (result view: the run's payload sets + rows with index/payloads/status/length/duration/grep/comment; filters `status`, `statusClass`, `grep`, `onlyErrors`; `sort index|status|length|duration`; `limit`/`offset`), `dkproxy_set_intruder_comment` |
| Collaborator / OAST | `dkproxy_collab_status`, `dkproxy_collab_list_tabs`, `dkproxy_collab_create_tab`, `dkproxy_collab_close_tab`, `dkproxy_collab_generate` (provider `burpcollab` \| `interactsh` \| `local`, count, tab), `dkproxy_collab_poll`, `dkproxy_collab_interactions` (filters: tab, provider, protocol, text), `dkproxy_collab_comment` |
| Discover | `dkproxy_start_crawl` (same-host link crawl with `maxDepth`/`maxUrls`/`crossHost`) |

Validation is real: `dkproxy_save_intruder_attack` runs `planIntruder` before saving, so a bad attack
type, a missing payload set or a template without `~` markers comes back as an MCP `isError` result
with the reason, and the plan (positions + expanded sets after payload processing and skip rules)
comes back with every save/get/run. Tools that send traffic keep the "authorised targets only"
wording; `agentToolDefsAll()` is what `tools/list`, the per-agent permission list and the UI's
"N of M allowed" summary all read, so the permission grid and the approval gate cover the new tools
too.

Verified: `agents_tools_ext_test.go` — the catalog (36 unique names, original ten intact) and an
end-to-end run over the real MCP loopback: full-body read, Organizer list, Repeater save/list/get/
history/send-with-tab, global search hitting flow + tab + Organizer, an Intruder attack saved with a
`add_suffix` processing rule and run against a local target (plan 2 requests → rows `/a-sfx` 200 and
`/zz-sfx` 404, payload sets stored with the run, `status`/`statusClass`/`grep` filters, paging,
comment), Collaborator tab + 2 Burp Collaborator payloads + a stored interaction filtered by
tab/provider/protocol/text + comment, and a crawl that discovers `/a` and `/b`. Tool-count assertions
in `agents_test.go` / `agents_tools_test.go` / `agent_permissions_test.go` now compare against
`len(agentToolDefsAll())` instead of a literal 10, and
`ui-desktop-agents-extensions-smoke.cjs` passes with the 36-tool catalog (permissions "35 of 36
allowed" → allow-all restores 36 over real `tools/list`).

## R79 P19 — old Intruder runs rebuild their own payload list

A run's payload sets are stored with the run (R79 P15), but runs saved **before** that change carry
`payloadsets_json = []`. Opening one of those result tables left the "Payloads used by this run"
block out of the Payloads pane entirely, so the only payloads on screen were the editable
next-attack config — which holds whatever was typed since, i.e. the newest run's list. That is what
made an old result table look like its payloads were overwritten by the latest attack.

- **Store backfill** (`store.go` `GetIntruderRun` + `deriveRunPayloadSets`): when a run has no stored
  payload sets but has result rows, the list is rebuilt from the payloads recorded on those rows.
  A single-position run keeps every row's payload in order (duplicates included — it is exactly
  what was submitted); a multi-position run (pitchfork / cluster bomb) cannot tell a repeated
  payload from a second occurrence, so each position column is de-duplicated in first-use order.
  Sets from a run that has them are never touched, and a run with no rows at all stays empty — no
  invented sets. `IntruderRun.PayloadSetsDerived` (`payloadSetsDerived` in JSON) marks a rebuilt list.
- **UI** (`main.js` `renderIntruderWinPanes`): a rebuilt list says so — payload type
  `Simple list (rebuilt from this run's results)`, note "rebuilt from the payloads recorded on its
  result rows, because this run was saved before dkproxy kept a payload set per run". A run with no
  payload records now shows "This run recorded no payloads" instead of silently showing the config,
  and the "Next attack — payloads for the next run" divider appears whenever a run is on screen.
- **Legacy task cards**: `openIntruderTaskResults` matched a run by title from `GetIntruderRuns`,
  which is the light list view (no rows, no payload sets) — it now re-fetches the full run by id.

Verified: `TestGetIntruderRunRebuildsLegacyPayloadSets` (legacy sniper 3 rows incl. a duplicate →
one set in order; legacy 2-position run → two de-duplicated sets; stored sets win and are not
flagged; error run with no rows stays empty). `ui-desktop-intruder-run-sets-smoke.cjs` gained a
`legacyRunRebuilt` step: it clears `payloadsets_json` of run #1 in the project DB (node:sqlite),
reloads, opens the old task card and asserts the run block shows `one\ntwo` rebuilt from the rows
with the rebuilt labels while the editable block still holds the config. Also checked on a copy of
the reported project: run #13 (payloads `test, this, health, …`) shows its own list while run #15 is
the latest, and after clearing its `payloadsets_json` the same list comes back rebuilt from its rows.

## R79 P20 — Intruder request cap raised, attack progress %, Logger Clear log

- **Max requests**: the "attack has more than max_requests (1000)" error came from the Intruder
  config's own **Max requests** field — visible in Intruder → Settings (`#it-max`) and in the attack
  window (`#itw-max`) — which defaulted to **1,000**. Its default is now **2,000,000** in the
  frontend (`state.intruder.maxRequests`, the saved-attack config and the attack-window field), in
  the backend `planIntruder` fallback when `MaxRequests <= 0` (`intruder.go`, was 10,000) and in the
  saved-attack importer (`intruder_io.go`, default and clamp, was 1,000 / 100,000). A value typed in
  the field still wins, and the error still names the limit you set.
- **Attack progress**: `IntruderRunStatus` now carries `total`, `completed` and `percent` (the run
  state counts finished rows — results and rows skipped after Stop — and floors the percentage).
  While an attack runs the Intruder toolbar shows `Running attack… 4/12 (33%)` plus a fill bar
  (`#it-prog` / `#it-prog-fill` / `#it-prog-label`, tooltip "4 of 12 requests finished — 33%"),
  the live results table carries the plan total instead of 0, and finished/stopped and saved-run
  status lines end in the percentage (`sniper · 1 position(s) · 1200 request(s) · 100%`,
  `Saved run #13 · sniper · 9/9 request(s) · 100% · finished`).
- **Logger → Clear log…** (`#lg-clear`): clears the log for the current Logger mode — HTTP flows
  (the same store as Proxy → HTTP history) or, in WebSocket mode, the captured WebSocket messages.
  An in-app dialog asks how many newest entries to keep (`0` clears everything), then
  `App.ClearLogger(kind, keep)` prunes the older rows, runs `VACUUM` + a WAL truncate checkpoint and
  reports deleted / remaining rows and the database footprint before → after (toast:
  `Cleared 4 log entries · 2 left · database 212.0 kB → 188.0 kB`). Cancel leaves the log untouched.

Verified: `TestIntruderDefaultMaxRequestsIs2Million` (15k sniper plans with the default cap, an
explicit cap of 100 still errors with `max_requests (100)`, importer default + clamp = 2,000,000),
`TestIntruderRunStatusProgress` (0/2/8 → 25% → 100%, capped at 100, unknown key idle),
`TestClearLoggerPrunesAndCompacts` (40 flows + 5 ws messages: keep 10 → 30 deleted and the newest
kept, keep 0 empties both tables, VACUUM shrinks the footprint). Smokes:
`ui-desktop-intruder-progress-smoke.cjs` (default field 2000000; running 4/12 (33%) + bar 33%;
finished 12 request(s) · 100% + bar 100%; `#it-max` 5 → `max_requests (5)`; 1,200 requests run to
completion with the default cap, 1,200 real hits) and `ui-desktop-logger-clear-smoke.cjs`
(6 rows → keep 2 → `Cleared 4 log entries · 2 left · database 212.0 kB → 188.0 kB` → clear all →
0 rows; Cancel keeps 3 rows; WS mode shows the WebSocket dialog).

R79 P20 follow-up — WebSocket capture order: `forwardWSDataMessage` now records a message
(`captureWSMessageFlag`) **before** writing the frame to the peer. Capturing after the write let a
fast reply on the other relay direction take a higher history id than the message that caused it,
so the newest WebSocket history row could be the client's request instead of the server's last
push (`ui-desktop-websocket-smoke.cjs` failed once on exactly that: newest row `world`, expected
`server-done`). Re-run 3× after the fix: 7/7 steps each time.

## R79 P21 — attack-window Attack ▾ / Save ▾ menus, and the Dashboard Intruder task view

**Attack window header** (also shown docked in the Dashboard task view): the header now carries
Burp's two menus next to Close — `Attack ▾` and `Save ▾` — plus a state/progress bar at the bottom.

- `Attack ▾` → **Pause** / **Resume** (one item whose label follows the run: `Pause` while running,
  `Resume` while paused) and **Stop**. Both are disabled when no attack is running (title
  "No attack is running"); they drive the same `PauseIntruder` / `ResumeIntruder` / `StopIntruder`
  calls the Intruder toolbar uses, so the toolbar and the window can never disagree.
- `Save ▾` → **Results table as CSV…** and **Run as JSON…** (`App.ExportIntruderRun(runID, format)`).
  Desktop build: native save dialog. Server/headless build and tests: written to
  `<project>/exports/dkproxy-intruder-run-<id>.<csv|json>` and the toast shows the path. Disabled
  while the run is in flight (title: results are saved when the attack finishes). CSV columns:
  Request #, Payload, Status code, Time of day, Response received (ms), Response completed (ms),
  Timeout, Error, Length, Comment, Grep match, Grep extract, Grep payloads; JSON is the stored run.
- Bottom status bar `#it-win-status`: `Running 4/12` → `Paused — reason` → `Finished — 12/12`, with
  the fill bar (`#it-win-prog-fill`) and percentage (`#it-win-pct`); `Stopped — n/N` and `Error` for
  the other outcomes.

**Dashboard → Intruder task view**: selecting an Intruder task (or its **Open results →** button)
now opens Burp's docked task view — the task list stays on the left and the attack window is
mounted inline in the detail pane (`#it-result-popup.it-popup-inline` inside `#dash-right-body`)
instead of floating. It is the same DOM, so inside it work unchanged: `Attack ▾` / `Save ▾`,
`Results | Positions` tabs (Positions edits the template and can re-run), the results table with
the Burp columns, the Request | Response viewer below it (row click loads the recorded flow),
the Payloads / Resource pool / Settings rail (the run's own payload sets), and the status bar.
Close returns to the ordinary Dashboard summary for that task; selecting the card again (or
leaving and returning to the Dashboard) reopens the task view. Non-Intruder tasks keep
Summary | Issues | Event log. Runs opened from the Intruder tab still float as before.

Verified: `TestExportIntruderRun` (CSV header + 3 rows, comma in a payload and quotes in a comment
survive CSV quoting, error/timeout row, JSON round-trip, unknown format and missing run error).
Smokes: `ui-desktop-intruder-attack-menu-smoke.cjs` 5/5 — header `Attack ▾` / `Save ▾`, status bar
`Running 3/12`, menu `Pause`+`Stop` enabled while running, Pause → `Paused — Paused by user` and the
item becomes `Resume`, Resume continues, finish → `Finished — 12/12` / `100%` / fill 100%, menu
items disabled when idle, Save CSV (12 rows, header `Request #,Payload,Status code,…`) and JSON
(12 results) written to disk and read back; `ui-desktop-dashboard-intruder-inline-smoke.cjs` 6/6 —
docked window inside `#dash-right-body` with the Dashboard head/tabs hidden and task list visible,
Table columns `Payload, Status code, Time of day, Response received, Response completed, Error,
Timeout, Length`, row click shows `GET /thing?msisdn=750001001` + `RESP-BODY 750001001`, Positions
tab, Payloads rail shows the run's 4 payloads, Close restores the summary, re-select reopens,
leaving the Dashboard closes it and returning restores it with 4 rows.

**Dark theme**: the new status bar and its state colours were on light-theme values and failed the
`ui-desktop-dark-contrast-smoke.cjs` WCAG sweep (`#it-win-pct` 2.74, `#it-win-state` 3.08 on the
dark panel) — they now use the dark tokens (`--panel-2` bar, `--text` label, `--ok`/`--warn`/
`--danger` states, `--accent`/`--ok`/`--danger` bar fill), all ≥ 5.4 against `#2e2926`.

## R79 P22 — the docked Dashboard task view fills the detail pane; Dashboard summary hidden

Two defects in the P21 Dashboard task view, fixed:

- **Empty pane under the results table**: the detail pane was a block scroller, so `#dash-right-body`
  grew to its content height (1,248 px in a 796 px pane) and the docked window ended mid-pane with a
  blank area under the status bar. `.dash-right` now becomes a bounded flex column while the task
  view is open (`.dash-right-intruder`, padding 0, `overflow: hidden`), so the window fills the pane
  edge to edge and the `Finished — n/N` bar sits on its bottom edge.
- **Dashboard summary sections removed from the view**: `#dash-right-body` kept the
  `.dash-summary-grid` from the previous render alongside the docked window — "Most serious
  vulnerabilities found (live)", "Task configuration", "Task progress" and "Task log" stayed in the
  DOM above it. While the results table is on screen every child of `#dash-right-body` except
  `#it-result-popup` is hidden (`display: none`); closing the task view brings the summary back
  (measured 448 px, 4 section titles).

Verified (`ui-desktop-dashboard-intruder-inline-smoke.cjs` 7/7): `fillsDetailPane` — `popH` 896 =
`bodyH` 896, status-bar bottom 971 = pane bottom 971, `summaryH` 0, `secTitles` `[]`, only
`it-popup-overlay it-popup-inline` visible; `closeAndReopen` — summary back at 448 px with 4
section titles. `dark-contrast`, `attack-menu`, `run-sets`, `dashboard-task-menu` and the hardened
`ui-desktop-intruder-send-to-smoke.cjs` (4 consecutive passes) all pass on the P22 build.

## R79 P23 — new logo, crawl and audit tasks removed

**Logo**: `design/logo-candidates/png/Logo_candidate.png` (the interlocked black + cyan "DK"
monogram with the "dk" wordmark below) is now the shipped art — copied to
`build/icons/logo-source.png` and re-run through `python scripts/make-icon.py`:

- `find_mark` crops the mark band above the wordmark; the crop box is now taken **relative to the
  band** (it was relative to the full canvas, which silently kept ~10% blank rows above the mark
  once the band no longer started at y=0 — the tile rendered the mark in its lower third, margins
  T658/B263 → now T262/B263, left/right 133/134).
- `simplify()` is rewritten for this art: it works at 512 px (fast morphology), closes the gaps,
  fills the interior, paints an **ink** silhouette (`#14171c`) and lays the thickened **cyan**
  strokes (`#01e1fc`) back on top — used for the 48/32/24/16 px `.ico` entries and the 64 px
  `logo-mark.png` / favicon.
- Outputs regenerated: `build/windows/icon.ico` (372,526 B, 256/128/64 detailed + 48/32/24/16
  simplified), `build/appicon.png` (1024 px tile), `frontend/src/logo-mark.png` and the favicon
  data URI in `frontend/index.html`.

**Crawl and audit tasks removed from the product** (dashboard + engine + MCP):

- Deleted the crawler engine (`crawler.go`, `crawl_test.go`, `crawler_test.go`), `ProxyEngine.FetchCrawl`,
  `App.StartCrawl` / `App.CancelCrawl` / `App.FetchCrawlPath`, the `crawlCancels` map.
- Deleted the two live Dashboard tasks (`live_tasks.go`, `live_tasks_test.go`: "Live audit from
  Proxy (all traffic)" and "Live passive crawl from Proxy (all traffic)"), `App.RestoreLiveTasks`,
  `Store.SyncLiveTasks` / `Store.RestoreLiveTasks`; `migrate()` now drops any `kind='live'` task
  rows older builds wrote, so a project opened by this build shows none of them. `DeleteTask` /
  `ClearTasks` are plain deletes again.
- Frontend: the Site map URL/Crawl-paths switch and the whole Crawl paths view (response-body link
  extraction, `App.StartCrawl` run + cancel, Fetch paths, Send to Repeater) are gone, the
  Dashboard's **New live task** button is gone, task cards drop the live-card status/progress
  branch, the Logger/Organizer tool filters drop the `Crawler` option, and the task type label no
  longer knows live audit/crawl.
- MCP: `dkproxy_start_crawl` removed — the catalog is **35 tools** (was 36).

Verification on `bin/dkproxy-dev24.exe` (harness `19273`): `go test .` ok; `ui-desktop-brand-logo-smoke.cjs`,
`dashboard-task-menu` (rewritten: two passive scans now create the two cards — the live tasks are
gone), `open-suite-ui` (asserts no crawl view switch), `organizer-parity` (tool options without
Crawler), `agents-extensions` (35 tools, "34 of 35 allowed"), `intruder-history` (live-task block
removed), `settings-io`, `quicksearch`, `native-dialog`, `target-tree`, `dashboard-intruder-inline`,
`phase2` all pass. Deleted smokes: `ui-desktop-crawl-smoke.cjs`,
`ui-desktop-crawl-and-issues-smoke.cjs` (115 → 113 smokes).

## R79 P23b — Target → Scope rebuilt as Burp's advanced scope page

The Scope sub-tab is no longer a glob textarea card; it is Burp's page:

- **Target scope** heading + help badge, the description line, and **Use advanced scope control**
  (persisted as `Settings.ScopeAdvanced`).
- **Include in scope** and **Exclude from scope** sections, each with the button column on the left
  (**Add**, **Edit**, **Remove**, **Paste URL**, **Load …**) and the table on the right with Burp's
  columns **Enabled | Protocol | Host / IP range | Port | File**. Edit/Remove stay disabled until a
  row is selected; the Enabled checkbox toggles in place.
- **Add URL to include in scope** dialog (`#scope-dialog`): Protocol (Any / HTTP / HTTPS), **Host or
  IP range** (`Enter regex, IP range or leave blank`), **Port** / **File** (`Enter regex or leave
  blank`), its own **Paste URL**, **OK**, **Cancel**; invalid regexes are refused in place with the
  field named.
- **Paste URL** parses the URL into the dialog (protocol, escaped host, port, path?query) so the
  operator can adjust before OK; **Load …** reads rules from a text file (one URL, or tab-separated
  protocol, host, port, file per line; `#` comments) through the native file dialog on the desktop
  build and a path prompt in the headless harness (`App.NativeDialogs()` gates the picker).
- **Save scope** persists `scopeAdvanced`, `scopeIncludeRules`, `scopeExcludeRules`; **Revert
  changes** reloads from the saved settings. Ticking the switch with empty tables seeds them from
  the legacy glob patterns (`App.ScopeGlobSeeds()`) so the project's existing scope is kept.

Go: `scope_rules.go` — `ScopeRule{Enabled,Protocol,Host,Port,File}`, `matches()` (protocol; host as
regex, CIDR `10.0.0.0/24` or range `10.0.0.5-10.0.0.9`; port regex over the effective port with
443/80 defaults; file regex over path+query), `advancedScopeAllows` (exclude wins, enabled include
rules decide, no enabled include rule → fall back to the glob lists), `scopeGlobToRule` /
`globToRegex` for seeding, `scopeRuleValid` for the dialog check. `scopeAllows` in `proxy.go` checks
the advanced tables first when `ScopeAdvanced` is on — with the switch off nothing changes.
`scope_rules_io.go` — `App.ScopeGlobSeeds`, `App.PickScopeRulesFile`, `App.LoadScopeRules`,
`App.NativeDialogs`.

Tests: `TestScopeRuleMatches` (18 cases incl. CIDR, IP range, default ports, query matching,
combined rules), `TestScopeAllowsAdvancedRules` (exclude wins, disabled rows fall back to globs,
switch off ignores rules), `TestScopeGlobToRule`, `TestScopeGlobSeedsAndLoadScopeRules`
(file parsing, settings round trip). `go test .` ok.

Smoke: `ui-desktop-target-scope-smoke.cjs` 8/8 on `bin/dkproxy-dev28.exe` (harness 19277) —
`scopePageShape` (heading, checkbox, sections, columns, buttons, Edit/Remove disabled),
`addDialog` (title, help text, protocol options, placeholders, buttons), `invalidRegexRefused`,
`editRule`, `pasteURL`, `loadFromFile` (2 rules from a temp file), `toggleAndRemove`, `persisted`
(advanced + 2 include + 1 exclude rule across a reload). `ui-desktop-phase2-smoke.cjs` updated to
drive the new page (12/12); `dark-contrast`, `control-contrast`, `settings-io`, `add-to-scope`,
`open-suite-ui` all pass on the same build.

## R79 P24 — Param Miner (embedded port of burpsuite/param-miner)

`param_miner.go` + `param_miner_words.go` + `param_miner_test.go`: a native dkproxy extension that
guesses hidden, unlinked parameters the way Param Miner does.

- **Menu**: any flow row (Proxy history, Logger, Organizer, Repeater history) → right-click →
  **Param Miner** → **Guess params** / **Guess cookies** / **Guess headers** / **Guess all**.
- **Engine** (`App.ParamMineFlow(flowID, kinds)`, `App.ParamMineAll`, `App.ParamMineMany`):
  1. baseline request through `ProxyEngine.sendRepeaterFlow` (so upstream proxy, DNS map, SOCKS5,
     TLS and Repeater settings apply), recording status / body length / body hash;
  2. one probe per candidate with a random `dk…` value — **params** appended to the query string,
     **cookies** appended to the existing `Cookie` header (or a new one), **headers** added (an
     existing header of the same name is replaced);
  3. candidates = embedded wordlists (≈200 param names, ≈70 cookie names, ≈95 header names incl.
     `X-Forwarded-*` / override / cache headers) **plus every param, cookie and header name
     harvested from the project's last 200 captured flows**;
  4. a hit = status, body length or body hash differs from the baseline, **confirmed by a second
     identical probe** (same difference direction both times — Param Miner's noise rule); the
     confirmed probe is stored as a flow (`source: "param-miner"`) so it can be opened later;
  5. confirmed names become **Issues** in Target → Issues: checkId `param-miner-<kind>`, title
     `Param Miner: hidden <kind> “<name>”`, severity info / confidence firm, evidence
     `… <name>=<random>: baseline 200 4 B → probe 200 87 B (body hash … → …)`, fingerprint-deduped
     across runs.
- **Result card** (`#pm-result`): tested count, kinds, baseline, harvested words, the hit table
  (kind | name | confirmed | evidence) and the new-issue count; OK/Esc closes it.
- **Extensions store**: built-in catalog entry **“Param Miner (embedded)”** (Kind script, Language
  go) whose body documents the menu, the App methods, the MCP tool and the limits.
- **MCP**: `dkproxy_param_mine { flowId, kinds }` — catalog back to **36 tools** (35 → 36; the
  `agents*_test.go` pins and the agents-extensions smoke now expect 36 / “35 of 36 allowed”).

Tests: `TestParamMinerFindsHiddenNames` (fixture origin that only reacts to query `debug`, cookie
`admin` and header `X-Forwarded-Host`: finds exactly those 3, all confirmed, probe flows stored,
3 issues created, 3 issues listed, a params-only rerun finds `debug` and creates 0 new issues),
`TestParamMinerRequestBuilding` (query append with/without existing `?`, cookie append/add, header
add/replace, name escaping, differ predicate), `TestParamMinerKindsCandidatesAndHarvest` (kind
normalisation, candidate dedupe, wordlist sizes, harvest from traffic). `go test .` ok.

Smoke `ui-desktop-param-miner-smoke.cjs` 4/4 on `bin/dkproxy-dev29.exe` (harness 19277):
`flowMenu` (heading + 4 Guess items), `guessAll` (428 tested, 3 hits: param `debug`, cookie
`admin`, header `X-Forwarded-Host`, all confirmed, 3 new issues), `issuesInTarget` (3 Param Miner
issues in Target → Issues), `paramsOnlyRerun` (1 hit, 0 new issues). agents-extensions (36 tools),
extensions-js, extensions-tabs, row-context-menus, request-menu-r49 and scan-wizard all pass.

Deliberate limits (documented, not faked): the upstream binary-search trick that encodes ~65,000
names into one request is not implemented (one probe per candidate), there is no auto-mine mode or
bulk multi-flow UI yet (`App.ParamMineMany` exists for one-call batches), and the cache-poisoning /
cache-entanglement specific probes need a cache model dkproxy does not have.

## R79 P24b — Param Miner logging + Repeater entry point

Two gaps closed after the first P24 drop: extension-sent probes were invisible in the Logger, and
Param Miner could only be started from a stored flow.

- **Every probe is logged.** `paramMineRun` now persists each probe with `source: "param-miner"`
  and a Comment (`Param Miner probe — <kind> <name>`, and `Param Miner HIT — <kind> <name> changed
  the response` for confirmed hits), so a run shows up in Logger as Tool **Param Miner** — the
  badge is `tool-param-miner` (light `#5b4a8a` / dark `#4b3d75`, white text) and the Logger and
  Organizer **Tool** filters offer `Param Miner`. The baseline request and the confirmation re-test
  are not persisted (they would duplicate traffic); the confirmed hit's probe flow id is what the
  result card and the issue refer to.
- **Body params and everything.** `paramMinerKinds` now understands `bodyparams` (aliases `body`,
  `form`, `body_params`…) and `everything`; `everything` = `params, bodyparams, cookies, headers`
  and is the default. Body-param probes append `<name>=<nonce>` to the form body (an absent body
  becomes `application/x-www-form-urlencoded` and a GET is promoted to POST); a JSON / multipart
  body is **never** probed (skipped, not faked).
- **Repeater entry point.** `App.ParamMineRequest(req RepeaterRequest, kinds)` runs the same engine
  against a live request (no stored flow: `flowId` 0, URL from the request). Any request editor's
  right-click menu now has Burp's path **Extensions → Param Miner → Guess headers / Guess query
  params / Guess cookies / Guess body params / Guess everything!** (`#ctx-ext-open` row,
  `#ctx-menu-sub`, submenu headings supported by `openCtxSubmenu`), and the flow-row menu offers
  the same five entries. Issues from a Repeater run carry the request URL.
- **MCP**: `dkproxy_param_mine` unchanged in shape; `kinds` accepts the new names.

Tests: `TestParamMinerBodyParams` (form POST whose only hidden body param is `action`, plus a JSON
body that must produce 0 probes), `TestParamMinerRequestEntry` (Repeater path, `everything`,
issue with the request URL, hostless request refused), `TestParamMinerKindsEverything`, and the
P24 test now asserts every probe is logged with source `param-miner` + a note and that a hit is
annotated `Param Miner HIT — param debug`. `go test .` ok.

Smoke `ui-desktop-param-miner-smoke.cjs` 8/8 on `bin/dkproxy-dev30.exe` (harness `19279`):
`flowMenu` (5 entries), `guessEverything` (677 candidates, 3 confirmed hits, 3 issues),
`issuesInTarget`, `loggerRows` (678 Logger rows, 677 with the Param Miner badge, filter option
`param-miner` and 677 filtered rows, probe comments present), `repeaterSubmenu` (Extensions →
Param Miner → 5 items), `repeaterRun` (679 candidates, 3 hits, 0 duplicate issues),
`repeaterProbesLogged` (the Repeater run's probes land in the Logger; view caps at 1,000 rows),
`paramsOnlyRerun`. Regression: organizer-parity (tool filter now includes Param Miner),
logger-clear/depth/flow-limit/ws, row-context-menus, request-menu-r49, dark+control contrast,
organizer collection/dragdrop/comparer — all pass. Repo: `main.js` (Param Miner submenu helpers),
`style.css` (`.badge.tool-param-miner`), `param_miner.go`, `param_miner_test.go`, smoke + parity
smoke.

## R79 P24c — the rest of the Param Miner menu

`param_miner_actions.go` + `param_miner_actions_test.go`: the eleven non-guess actions Burp's
Param Miner exposes, ported from the upstream source (github.com/portswigger/param-miner, commit
`e43e3b1` — `UnkeyedParamScan`, `FatGet`, `InputTransformationParamScan`, `NormalisedParamScan`,
`NormalisedPathScan`, `RailsUtmScan`, `PortDOS`, `HeaderMutationGuesser` + `HeaderMutator`,
`TimeInjector`, `Lenscrack`, `Lensmine`).

Entry points: `App.ParamMineFlowAction(flowID, action)`, `App.ParamMineRequestAction(req, action)`,
`App.ParamMinerActions()` (registry). UI: the flow-row **Param Miner** block and the Repeater
**Extensions → Param Miner** submenu now list all sixteen entries — the five Guess actions, a
separator, then:

| Menu label | Slug | What it does |
|---|---|---|
| Unkeyed param | `unkeyed-param` | GET only: poison a parameter (`akz…`), send 5×, victim request with the same then a new cache buster → "Query string unkeyed?" or "Query param blacklist" |
| fat GET | `fat-get` | GET only: GET with a form body + `Content-Length` + `X-HTTP-Method-Override/X-HTTP-Method/X-Method-Override: POST`, then the same request with the body removed → "Web Cache Poisoning via Fat GET" |
| input transformation | `input-transformation` | Overlong UTF-8 (2–4 byte), Unicode overflow (`F4 90 80 8x`) and circled alphanumerics — raw **and** %-escaped — a hit when the plain canary comes back ("Overlong-encoded parameter", "Unicode-overflow parameter", "Unicode-normalised parameter") |
| normalised param | `normalised-param` | value `kkvjq%61mdk` then a victim with `kkvjqamdk` → "URL-decoded parameter" |
| normalised path | `normalised-path` | the query separator sent as `%3f`; status change + sticky victim → "Web Cache Poisoning: URL-decoded path" |
| rails param cloaking scan | `rails-param-cloaking` | GET: value `<orig>&utm_content=x;<name>=<canary>` → "Web Cache Poisoning: Parameter Cloaking" |
| port-DoS | `port-dos` | `Host: <host>:41810` in the cache → "Web Cache Poisoning: unkeyed port" |
| identify header smuggling mutations | `header-smuggling` | the 36 `HeaderMutator` mutations applied to `Content-Length: z` vs `Content-Length: 0` (decompiled from `bulkScan-all.jar`); the front-end error / no-error responses frame which mutations sneak through → "Header mutation found" |
| Detect server-side injection | `server-side-injection` | `TimeInjector`'s five payload pairs (`\u0061`/`\v0061`, `x"\yz`/`x\"z`, `x'\z`/`x\'z`, `x''z`/`x'z'z`, `&amp;`/`&amx;`), 6 alternating rounds each → "Status: …" or "Time: …" |
| Detect scoped-SSRF | `scoped-ssrf-detect` | Host-header routing: `Host: <canary>.invalid` + a 63-char-label variant against the baseline Host; a difference means the front-end routes by Host |
| Exploit scoped-SSRF | `scoped-ssrf-exploit` | with routing, `Host: localhost / 127.0.0.1 / 169.254.169.254 / metadata.google.internal / 169.254.169.253 / 0.0.0.0` — any non-error answer that differs from the unroutable-host answer is reported with a 160-byte body excerpt |

Mechanics shared with the guesses: every probe is sent as source `param-miner` and persisted with a
note (`Param Miner probe — port-DoS Host: …`), the Logger lists the run under Tool **Param Miner**,
confirmed findings become Issues (`checkId` `param-miner-<slug>`, info/firm, fingerprint-deduped)
and the result card shows the action name, probe count, findings (with the issue title) and any
"nothing to report" reason (`res.skipped`).

A raw HTTP/1.1 sender (`ProxyEngine.pmSendRaw`, modelled on `sendRepeaterVerbatim`) is used for the
probes that need bytes Go's transport would rewrite or refuse: the Host header (dropped by
`doUpstreamOpts`), header names carrying `\r`/`\n`/`\t`/`\0`/no-space colons, and raw overlong /
unicode-overflow path bytes.

Documented differences from upstream: scoped-SSRF upstream mines proxyable destinations inside
the target's own domain via DNS wildcard probing (`Lenscrack`/`Lensmine` + subdomain wordlists);
dkproxy has no wildcard-DNS resolver, so the port detects Host routing by baseline comparison and
exploits it against localhost/link-local metadata hosts. The cache checks probe the request's own
parameters (≤6) rather than every Burp scanner insertion point, and the timing differential uses 6
rounds per pair instead of the up-to-100-iteration sampler.

Tests (`param_miner_actions_test.go`, all passing): action registry; unkeyed param both flavours
(query-string-unkeyed and blacklisted param fixtures); fat GET (plus POST → skipped); input
transformation against a normalising origin (all three encoder families) and a plain echo origin
(no hits); normalised param; normalised path; rails cloaking; port-DoS; header smuggling against a
raw TCP front-end/back-end fixture (exactly the `nospace` mutation) and a `pmMutateHeaderLine`
unit test (36 mutations); server-side injection (timing differential on the XML-entity pair);
scoped-SSRF detect + exploit (routed fixture reports localhost/127.0.0.1/169.254.169.254, a
Host-ignoring fixture reports "nothing to SSRF here"); flow entry point + Logger logging + the
`param-miner-port-dos` issue. `go test .` ok (20.9 s).

Smoke `ui-desktop-param-miner-smoke.cjs` 10/10 on `bin/dkproxy-dev32.exe` (harness `19282`):
`flowMenu` (5 guesses + 11 `pmx-*` actions), `guessEverything` (677 tested / 3 confirmed / 3
issues), `issuesInTarget`, `loggerRows`, `repeaterSubmenu` (Param Miner heading, 5 guesses, 11
actions in Burp's order), `repeaterRun`, `repeaterProbesLogged`, `portDosFromRepeater`
(`Param Miner — port-DoS — http://127.0.0.1:19632/pd?x=1`, 7 probes, 1 finding
"Web Cache Poisoning: unkeyed port", 1 issue, name `127.0.0.1:41810`),
`normalisedPathFromFlowMenu` (2 probes, 0 findings, card opens), `paramsOnlyRerun`.

## R79 P25 — Extender APIs: JavaScript extensions with real hooks

`extension_api.go` + `extension_api_test.go` — dkproxy's counterpart to Burp's Extender
(`BurpExtension.initialize(MontoyaApi api)`). A library entry of **kind `script`** + **language
`javascript`** is an extension: when it is enabled and the project opens, its body runs in a
sandboxed goja VM and `initialize(api)` receives the API:

```js
function initialize(api) {
  api.log(...args);                              // Extensions → APIs → Output / Loaded extensions
  api.issue(title, severity, detail);            // an issue (from onResponse / scanCheck)
  api.onRequest(function (request) {             // before the send: Proxy + Repeater/Intruder
    return { method: "GET", path: "/x", headers: {...}, body: "..." };   // optional rewrite
  });
  api.onResponse(function (request, response) {  // after the flow is stored
    if (response.status >= 500) api.issue("Server error", "medium", request.url);
  });
  api.scanCheck(function (request, response) {   // inside the passive scan
    api.issue("...", "low", "...");
  });
  api.uiTab("My tab", function () { return "<b>hello</b>"; });  // rendered in Extensions → APIs
  api.version; api.name;
}
```

Hooks are live, not placeholders:

| Hook | Where it fires | Effect |
|---|---|---|
| `onRequest` | `ProxyEngine.forward()` (proxy) and `sendRepeaterFlowCtx()` (Repeater/Intruder) before the upstream send | returning `{method, path, headers, body}` rewrites the request; the flow is marked `Edited` |
| `onResponse` | after `persistFlow` in both paths | `api.issue(...)` becomes a stored Issue (`checkId` `ext-<slug>`, kind `extension`, fingerprint-deduped), tied to the flow id |
| `scanCheck` | `scanPassive(store, flows, label, ext)` | issues join the scan run's issue list (and honour the scan policy) |
| `uiTab` | `ExtRuntime.Tabs()` | `{title, html}` rendered in a sandboxed iframe under Extensions → APIs |
| `log` | anywhere | per-extension output ring (last 100 lines) |

Extension points on Extensions → **APIs** now read `available · N registered` (the "planned"
wording is gone), the page documents `initialize(api)` with a worked example, lists every loaded
extension (hooks, call counters `onRequest / onRequest.changed / onResponse / scanCheck / uiTab`,
errors, output tail) and has a **Reload extensions** button (`App.ReloadExtensions`).

Safety: each extension has its own VM guarded by a mutex; every hook call is bounded by the JS
sandbox caps (2 s wall clock, 256 MiB heap growth, 200 output lines, 50 issues, 1 MiB body, 1024
frame stack). A hook that throws, spins or blows the heap is recorded on the run (errors ring,
"timed out after N ms") and never propagates into the proxy or the scan. Script entries are
syntax-checked at save time (`validateExtensionRule`: kind `script` + javascript → `goja.Compile`),
so a broken body is refused when it is stored. Java jar extensions still cannot load (pure Go
build); the API is the flat `api` object above rather than Montoya's namespaces.

Store: the bundled catalogue gains **Example extension (JavaScript API)** (`script-api-example`)
which registers all four hooks — install it from Extensions → Store, send a request and watch
`X-Dkproxy-Ext: example-ext` reach the origin, a 5xx become an issue, an end-of-life `Server:
Apache/2.2` header be reported by the passive scan, and its tab appear in Extensions → APIs.

Journal: `flow.Edited` marks rewritten requests; `flow.Source` still `proxy` / `repeater` /
`param-miner`, so a hook's rewrite is visible in the Logger with the new header/body and the
`onRequest`/`onResponse` counters stay per extension.

Tests (`extension_api_test.go`, all pass, `go test .` 21.1 s): load + hook registration + tab +
hook statuses + disable stops everything; `onRequest` header reaching a fixture origin and the
flow marked edited with counters; `onResponse` issue (deduped on re-run, flow-tied, severity/kind/
family checked); `scanCheck` inside `scanPassive` (and no extension issues without the runtime);
error isolation (a throwing extension and an infinite loop: proxy still returns 200, timeout
recorded, whole thing under 5 s); snapshot (`loaded`/`tabs`/hooks) + save-time syntax rejection +
delete unloads.

Smoke `ui-desktop-extension-api-smoke.cjs` **6/6** on `bin/dkproxy-dev39.exe` (harness 19290):
`apisPageHooks` (5 points all `available · 0 registered`), `extensionLoaded` (installed from the
Store: 4 hook badges, `uiTab` iframe renders "Example extension tab Rendered by a uiTab hook."),
`onRequestOnTheWire` (`{"originSawHeader":"example-ext"}`), `onResponseIssue`
(`Extension example: server error on /boom`, `ext-example-extension-javascript-api`),
`scanCheckIssue` (command-palette "Run passive scan" → `Passive scan: 4 new issue(s), 5 total`,
`end-of-life Apache detected`), `reloadAndCounters` (`onRequest=2 · onResponse=2 · scanCheck=2`,
`available · 1 registered`). Regressions on the same harness: extensions-js, agents-extensions,
custom-checks, param-miner, port-fallback pass; `extensions-tabs` updated to assert the live APIs
page (no "planned" anywhere).

Audit note: the two headless audits of the 18:22 build (`clone-r79p24c-smoke-audit.log`, 77/115)
are **invalid** — they ran the release exe (`server,chromiumhost,production`), whose native save
dialog cancelled the Intruder CSV export and whose window/chromium host died mid-run on a
headless session; Burp Suite holding 127.0.0.1:8081 also broke `port-fallback`. Audits run a
`-tags server` build (dev), and `port-fallback` now continues when the configured port is held by
a foreign listener.

## R79 P26 — Headless server mode: `dkproxy --server 0.0.0.0 --port 19521`

The whole workbench runs without a window. `--server [addr]` turns on Wails' HTTP platform app
(builds made with `-tags server`, which includes the Windows shipping build
`server,chromiumhost,production`); the embedded UI is served over plain HTTP and the browser drives
the same backend — bindings, proxy engine, store, extensions. Nothing about starting work happens on
the desktop: the URL carries `?startup=1`, so the browser lands on the project chooser
(**Temporary project in memory** · **New project on disk (Location)** · **Open existing project**),
and `New project on disk` writes `dkproxy.db` + `ca/` where the user points it.

```
dkproxy --server                       # 127.0.0.1:19521
dkproxy --server 0.0.0.0 --port 19521  # all interfaces, port 19521
dkproxy --listen 0.0.0.0:19521         # same, one flag
dkproxy --server --port 8081           # loopback, another port
```

`servermode.go` parses the command line (`parseServerArgs`: `--server [addr]`, `--host`, `--port`,
`-p`, `--listen host:port`, `=`-forms; an invalid or missing port exits 2 with a message and
nothing is opened). `servermode_serve.go` prints the banner and runs the server:

```
dkproxy 0.2.0 — headless server mode
listening on 0.0.0.0:19521
open http://127.0.0.1:19521/?startup=1
warning: bound to 0.0.0.0 — the UI has no authentication; anyone who can reach this port controls this proxy and its projects
press Ctrl+C to stop
```

Server mode also skips the `.dk` file association, the window state file and the single-instance
lock, and the Go log goes to stdout **and** `<config dir>/dkproxy/server.log` (a GUI-subsystem Windows
exe has no console when started from a terminal, so a `failed to listen on …` error would otherwise
vanish). `serverModeActive` makes `App.NativeDialogs()` false there — the Chromium-host build would
otherwise offer *Browse…* buttons whose click fails with "file dialogs not available in server
mode". `supportsServerMode` is a build-tag constant so a WebView2 build refuses `--server` instead of
silently opening a window.

Stop with Ctrl+C (SIGINT/SIGTERM → graceful shutdown). Several browser tabs share the one process
and the one project. There is **no authentication**: bind `127.0.0.1` unless you mean to expose it,
and the banner says so when you don't.

Smoke `ui-desktop-server-mode-smoke.cjs` launches a server-mode binary itself on a free port with
its own APPDATA and asserts: `/health` 200 and the banner naming `open http://127.0.0.1:<port>/?startup=1`
(and no Chromium window), the startup chooser offers all three options, picking *New project on
disk* creates `dkproxy.db` at the chosen folder and lands on the 16-tab shell with the proxy
listening, a request through that proxy is served by a local origin **and** appears in the browser's
Proxy history, and a second browser tab sees the same project. Go tests (`servermode_test.go`):
argument parsing (9 forms + 6 rejections), `Exposed()` for the warning, and `NativeDialogs()` off in
server mode.

## R79 P27 — TLS fingerprint (Settings → Network › TLS)

WAFs fingerprint the TLS ClientHello (JA3/JA4, or just "13 ciphers, 11 extensions, Go order") and
recognise crypto/tls — so dkproxy, like Burp, is blocked before the first HTTP byte. Settings →
Network › TLS → **TLS fingerprint (ClientHello)** now selects the ClientHello every upstream
handshake uses. Profiles (Go table `tlsFingerprintProfiles`, offered to the UI by the bound
`App.TLSFingerprints()` so the list cannot drift):

| id | preset | offered hello |
|---|---|---|
| `default` | — (native crypto/tls) | Go's own hello: 13 ciphers, 11 extensions, no GREASE |
| `chrome` | `utls.HelloChrome_Auto` (Chrome 133) | 16 ciphers, 17 extensions, GREASE, X25519MLKEM768 |
| `firefox` | `utls.HelloFirefox_Auto` (Firefox 120) | 17 ciphers, 14 extensions |
| `safari` | `utls.HelloSafari_Auto` (Safari 16) | 21 ciphers, 15 extensions, GREASE |
| `edge` | `utls.HelloEdge_Auto` (Edge 85) | Chromium-style hello |
| `ios` | `utls.HelloIOS_Auto` (iOS 14) | Apple cipher order |
| `android` | `utls.HelloAndroid_11_OkHttp` | narrow cipher set, ALPN http/1.1 |

`utls.HelloRandomizedALPN` is deliberately absent: it draws curves from the whole uTLS table,
including ones real servers reject (`tls: CurvePreferences includes unsupported curve`), so a
randomised profile fails handshakes at random.

Where it applies (`tlsprint.go`, `ProxyEngine.attachFingerprintDialer` +
`ProxyEngine.tlsClientConnUpstream`):

- **Proxy transports** — the shared insecure/verified transports and every per-config
  Repeater/Intruder send transport get `DialTLSContext` with the uTLS dialer (and it is removed
  again when the profile goes back to Default, so the native path — including Go's own CONNECT
  handling — is untouched by default). `clientCertTransport` re-attaches it so an mTLS rule's cloned
  config keeps the profile and its client certificate.
- **Raw senders** — Repeater verbatim sends, Repeater group sends, the interactive WebSocket dial
  and Param Miner's raw probes wrap their TLS in `tlsClientConnUpstream` (uTLS when a profile is
  selected, `crypto/tls` otherwise).
- **Upstream proxy rules** — a custom TLS dialer replaces Go's proxy handling for HTTPS targets, so
  `dialTLSUnderlay` builds the tunnel itself (HTTP CONNECT with optional Basic auth, or the SOCKS5
  rule via `socks5Connect`) and then applies the profile inside it. Upstream proxies keep working
  with a fingerprint on.

Two details that are easy to get wrong and are pinned by tests:

1. **`*utls.UConn` is not a `crypto/tls` connection as far as `net/http` is concerned** —
   `utls.ConnectionState` is a different type, so `uconn.ConnectionState()` does not satisfy
   net/http's `ConnectionState() tls.ConnectionState` interface. Without the adapter
   (`utlsClientConn`, which converts the state and deliberately does not expose
   `HandshakeContext`) the transport concludes it got an unencrypted conn and speaks HTTP/1.1 while
   the origin negotiated h2. With it, `TestTLSFingerprintTransportStillSpeaksHTTP` shows the same
   request over the Chrome profile returning **HTTP/2** (as the default profile does).
2. **ALPN is pinned to the transport's protocols** (`helloSpecFor` rewrites the preset's ALPN
   extension with `cfg.NextProtos`): a Chrome preset would otherwise negotiate h2 on a transport
   that was told to speak HTTP/1.1 only.

Measured wire evidence (`go test -run TestTLSFingerprint -v`): the origin's ClientHello parser
records JA3 `31b56a51c70fb8cd7ce7baccf7b13aea` for Default (Go) and browser-specific JA3s for the
presets (Chrome/Safari GREASE, Firefox differs by cipher count and extension order), each profile
completes a real handshake, and the ALPN seen is the transport's. `TestTLSFingerprintSettingRebuildsTransports`
pins that selecting a profile rebuilds the transports (dialer present) and Default removes it, plus
that a settings row without the field normalizes to `default`.

Smoke `ui-desktop-tls-fingerprint-smoke.cjs` measures it **through the proxy**: a raw TCP origin
records the JA3 of the first TLS record it sees; the smoke CONNECTs through the proxy, speaks TLS to
the MITM listener and sends a request, so the proxy performs the upstream handshake. With Default
(Go) the origin records `31b56a51…` (13 ciphers, 11 extensions); after selecting **Chrome 133** and
saving (the value survives a Settings page reload) the same request records a Chrome JA3
(16 ciphers, 17 extensions, GREASE) — then the smoke restores Default. The option list, the
`#set-tls-fp-detail` explanation and the `#set-tls-fp` select are on the Network › TLS page;
`saveSettingsFromForm` owns the write (a page-local listener would race it).

Known limits, stated rather than hidden: the fingerprint is global (no per-target profile), it
covers TLS only (HTTP/2 frame settings and header order are Go's), and QUIC/HTTP-3 is not spoken.

## R79 P28 — Start work from anywhere: typed paths without OS dialogs, two recents, a chosen project folder

Three fixes to the project chooser and the Project menu, all of them in `frontend/src/main.js`
(no Go change: the bindings were already there — `OpenProject`, `OpenProjectWithTrust`,
`OpenProjectBundle`, `SaveProjectBundle`, `NewProjectAt`, `NativeDialogs`).

**Server mode could not open an existing project.** Every route into an existing project went
through an OS picker (`PickProjectLocation`, `PickProjectBundle`, `OpenProjectDialog`,
`SaveProjectBundleDialog`, `OpenProjectBundleDialog`), and in `--server` those answer "file dialogs
not available in server mode" — the click produced that error and there was nowhere to type a path.
Now:

- The **Open existing project** block of the chooser has a **Path** field (`#startup-existing-path`):
  type or paste a project folder (the one holding `dkproxy.db`) or a `.dk` file; a `.dk` suffix
  routes to `OpenProjectBundle`, anything else to `OpenProjectWithTrust`, and Next opens it.
- Every picker button checks `App.NativeDialogs()` first. With dialogs (the desktop app) the OS
  picker opens exactly as before; without them (`--server`, the browser harness) an in-app prompt
  (`#app-dialog-overlay`, `askPathInApp`) asks for the path. That covers the chooser's
  **Browse…**, **Open project folder…**, **Open project file (.dk)…** and the Project menu's
  **Open existing project folder…**, **Save project as .dk…**, **Open .dk file…** — so saving a
  `.dk` from a headless session now writes the file instead of failing with a Wails 422.

**The recent list showed every project.** `loadRegistry` keeps up to 20 entries and both the chooser
and the Project menu rendered all of them. They now render `RECENT_PROJECTS_SHOWN = 2`
(`recentProjects(list)`), newest first, and when more exist a note says so: *"Showing the 2 most
recent of N project(s) — type a folder path or open a .dk file for another one."* The registry
itself is unchanged, so no project is forgotten — it is just not listed.

**Creating a project had no way to pick the folder in the menu, and no default in the chooser.**
The chooser's **New project on disk** Location field now starts with a real default
(`defaultNewProjectLocation(projectsRoot)` → `<projects root>/project-<yyyymmdd-hhmm>`), stays fully
editable in both modes, and its hint says the folder is created if missing and that `--server` has
no picker. The Project menu's **New project** row gained an optional **Save to folder…** field
(`#new-project-location`): empty keeps the old behaviour (`NewProject(name)` under the projects
root); filled calls `NewProjectAt(folder)` so the project lands wherever the user chose. Name or
folder — one of them is required.

Smokes: `ui-desktop-server-mode-smoke.cjs` now creates three projects through the chooser, checks
the recent list is exactly two rows with the note, opens a project **by typing its path**
(`#startup-existing-path`), drives **Browse…** through the in-app prompt, and switches project from
the menu by answering its path prompt (`projectMenuInServerMode: {"recentRows":2,"opened":"p2"}`).
`ui-desktop-project-startup-smoke.cjs` replaces its "the save dialog cannot be driven headless"
step with the real thing: plan the prompt, click **Save project as .dk…**, and read the written
`.dk` back (`saveBundleInApp: {bytes: 7212}`). `ui-desktop-projects-smoke.cjs` passes unchanged
(recent list capped at 2 still contains both projects it switches between).

## R79 P29 — Intruder: one payload set per position, Burp's built-in payload lists, Ctrl+E markers

Three Burp-parity gaps in the Intruder payload editor, closed in `frontend/src/main.js` (+ a new Go
side for the wordlists).

**Payload sets follow the positions (Burp's model).** The Payloads pane used to render every payload
set stacked in one column behind a dead "Payload position: [All payload positions]" select, with a
"+ Add payload set" button to invent sets by hand. Now:

- A **Payload set:** dropdown lists one set per `~…~` payload position and names the value it
  replaces (`1 — p1val`, `2 — p2val`, …, for cluster bomb/pitchfork; sniper and battering ram use a
  single set, as in Burp). Picking one renders **only that set** — `Payload set 1 of 4` in the block
  header, one payload type select, one list editor.
- The set count is derived from the template and attack type (`intruderPayloadSetCount` /
  `syncIntruderPayloadSets`): adding or removing a `~…~` marker adds or removes a set, in the
  Intruder tab, the attack window and when a saved attack is loaded. `+ Add payload set` and the
  dead `All payload positions` select are gone, and the attack window's selector reads
  `Payload set:` too.
- `Payload count:` is the selected set's payload count (Burp shows the selected set, not the sum);
  `Request count:` still estimates the whole attack.
- Each position keeps its own list: position 1's `test / testq2424 / test235rt324r / test325` and
  position 2's list are separate, and a cluster bomb run sends every combination (smoke proves
  2×3 = 6 requests on the wire).

**Burp's built-in payload lists** (`intruder_wordlists.go`, `intruder_wordlists/*.txt`).
`Add from list…` now sits under the payload list (both panes) and fills from 33 lists extracted
byte-exact from **Burp Suite Pro 2026.12.4** (`resources/PayloadStrings/*.pay` inside the installed
`burpsuite.jar`): Burp's 14 dropdown entries in Burp's order — Fuzzing - quick (39), Fuzzing - full
(169), Usernames (8894), Passwords (3424), Short words (27771), a-z (26), A-Z (26), 0-9 (10),
Directories - short (372), Directories - long (1808), Filenames - short (230), Filenames - long
(1470), Extensions - short (86), Extensions - long (1106) — plus every other Burp list ≤ 25 KB in a
second group (CGI scripts, Form field names/values, Format strings, Fuzzing - SQL injection / XSS /
template injection / out-of-band / JSON_XML / email splitting, HTTP headers, HTTP verbs, IIS files
and directories, Local files - Java/Linux/Windows, SSRF targets, Server-side variable names, 3 letter
words). 433,671 bytes embedded, `App.IntruderWordlists()` + `App.IntruderWordlistValues(id)` on the
Go side (`intruder_wordlists_test.go`: registry, counts, known contents, split rules).

Gaps, stated: the 15 biggest Burp lists are **not** embedded (4–12 letter words ≈ 2.9 MB, Fuzzing -
path traversal + single-file variant, Interesting files and directories, User agents - short/long,
Form field names - long); two payloads of Fuzzing - SQL injection are deliberately invalid UTF-8
(overlong `\xc0\xa7` / `\xc0\xa2`) and are dropped because a JS string cannot carry them through
JSON — so that list holds 164 payloads, not 166.

**Ctrl+E adds a payload position from the selection** in the Intruder request template (both the
Positions pane and the attack window's Positions tab). `MessageEditor` gained an `onKey` hook; the
Intruder passes `intruderTemplateKey`, so **Ctrl+E / Cmd+E** wraps the selected text in `~…~`,
leaves the caret after the closing marker, dispatches the normal input event (positions, payload
set count and counts update), and toasts `Added payload position around “foo” (N positions)`. With
nothing selected it drops an empty `~` pair at the caret. The toolbar's **Add ~** button now runs
the same `intruderWrapSelection` path.

Smoke: `scripts/ui-desktop-intruder-payload-sets-smoke.cjs` (6 steps — payload sets follow
positions, per-position lists, Add from list appends `a-z`, Ctrl+E wraps + pitchfork set count
follows, cluster bomb sends 2×3 combos on the wire, attack-window selector):
`payloadSetsFollowPositions: {"options":["1 — p1val","2 — p2val","3 — p3val","4 — p4val"], "sets":1,
"sub":"Payload set 1 of 4"}`, `perPositionPayloadLists: {"set1":4,"set2":3,"count1":"4","count2":"3"}`,
`addFromBurpList: {"appended":26,"total":29,"toast":"Added 26 payload(s) from “a-z”"}`,
`ctrlEWrapsSelection: {"line":"GET /a?x=~foo~&y=~y~ HTTP/1.1","pitchforkSets":["1 — foo","2 — y"]}`,
`clusterBombPerPositionPayloads: {"requests":6}`, `attackWindowPayloadSets: {"opts":["1 — a","2 — b"],
"values":3}`.

## R79 P30 — Intruder Grep – Extract: fetch the live response, select the text, both definitions fill themselves

Burp's `Define extract grep item` dialog, in `frontend/src/main.js` (+ `intruder_grep_extract.go`,
`intruder_grep_extract_test.go`, model field `IntruderOptions.GrepExtractItems`).

**The settings section is an item list now.** The single `Grep – extract (one regex per line)`
textarea is gone. Settings → **Grep – Extract** is Burp's shape: a checkbox (turns extraction off
without discarding items), an `N items` counter, **Add / Edit / Remove** and a two-column table
(`Extract` / `Definition`) whose rows read like `Extract 1 · Regex group: token=([a-z]+)` or
`Extract 2 · Start after: >\n — End delimiter: \n<meta`. Click a row to select it, double-click to
edit. `state.intruder.grepExtractItems` / `grepExtractOn` travel with the tab config
(`INTRUDER_TAB_FIELDS`) and with saved attacks; saved attacks written before P30 carry plain regex
strings and are converted to regex items on load, so nothing is lost.

**Add fetches the live response for the base request.** `App.IntruderProbeFetch(req)` sends the
Intruder request (payload markers replaced by their default text) through the same
`sendRepeaterFlow` path the attack uses — unrecorded, so the probe never pollutes proxy history —
and returns `{raw, statusLine, status, headers, body, durationMs}`. The dialog opens with that
response in a line-numbered read-only pane (first line is the status line, e.g. `HTTP/1.1 404 Not
Found`), a status strip (`HTTP/1.1 404 Not Found · 3 ms · 476 chars`) and a **Refetch response**
button that fetches again.

**Selecting text fills both definitions** (`App.SuggestGrepExtract(response, selection, offset)`):
the shortest unique anchor before the selection becomes **Start after expression**, the shortest
unique anchor after it becomes **End delimiter**, and `(?s)` + `re.QuoteMeta(start)` + `(.+?)` +
`re.QuoteMeta(end)` becomes the **Extract from regex group** — boundary-aligned anchors
(`>`, newline, quote, `;`, `)`, …) are preferred over a shorter stray character, so a title line
suggests `"utf-8" />\n` / `\n<meta name="d` rather than `r `. A candidate only counts when
extracting with it returns exactly the selection, and anchors keep extending until that holds, so a
selection that is not unique in the page still yields a correct pair. Both fields are single-line
inputs, so newlines are shown Burp-style escaped (`\n`, `\t`, `\\`) and unescaped when the item is
saved — an `<input>` would otherwise silently drop them. Ticking **Extract from regex group** keeps
that derived regex; the two checkboxes are mutually exclusive, and the sub-fields disable per mode.

**Preview runs the real matcher.** `App.PreviewGrepExtract(items, response)` applies the same
extraction code the attack uses and the dialog prints `Extracted value: <title>Page Not Found
</title>` (or `No match in the fetched response.`). An invalid pattern comes back as an error
(`invalid regular expression: …`) rather than a blank preview — validated in Go, because the derived
`(?s)…` prefix is RE2 syntax that JS `RegExp` cannot parse.

**The engine applies items, not just patterns.** `GrepExtractItem{Kind: "start_end"|"regex",
StartAfter, EndDelimiter, Regex, CaseSensitive, ExcludeHeaders, Label}`: `start_end` extracts the
text between the anchors (empty start = from the top, empty end = to the bottom, a missing anchor
extracts nothing), `regex` uses capture group 1 (group 0 when the pattern has no group), and
`ExcludeHeaders` limits that item to the body. `extractRulesFromOptions` lets items win over the
legacy `GrepExtractAll` / `GrepExtract` fields, which still work as regex items — a pre-P30 saved
attack extracts exactly as before (`TestRunIntruderAppliesGrepExtractItems` proves items, legacy
strings and the precedence). **Exclude HTTP headers** in the dialog is per item; the results table's
`Grep extract` column shows every captured value, in item order.

Gaps, stated: Burp's *Start at offset* / *End at fixed length* alternatives and the dialog's search
box / `1 highlight` counter are not implemented (the fields Burp showed next to them are absent, not
dead controls).

Smoke: `scripts/ui-desktop-intruder-grep-extract-smoke.cjs` (9 steps — section, live 404 fetch,
selection fills both modes, regex-mode preview, item added, two items, attack records both captures
per row, edit + remove + tab round-trip, Exclude HTTP headers). Helpers in
`scripts/lib/grep-extract.cjs`; `ui-desktop-smoke.cjs`, `ui-desktop-intruder-depth-smoke.cjs` and
`ui-desktop-intruder-grep-upgrade-smoke.cjs` now add items through the dialog instead of filling the
removed textarea.

## R79 P31 — Intruder results grid: every column sorts, headers drag sideways, and Burp's "Intruder view filter"

`frontend/src/main.js` (the results renderer + `showIntruderViewFilterDialog`), `frontend/src/style.css`,
`models.go` (`IntruderViewFilter`, `IntruderOptions.ResultColumnOrder` / `ResultViewFilter`).

**Every column sorts, both ways.** Sorting used to cover Status / Time / timings / Timeout / Length.
Now `#`, Payload, Status code, Time of day, Response received, Response completed, Error, Timeout,
Length, Comment, Grep match, **Grep extract** and Grep payloads all carry a `sort` accessor and
`it-sortable`: click a header to sort ascending (arrow `▴`), click it again to reverse (`▾`). Numbers
compare numerically; text compares with a numeric-aware case-insensitive `localeCompare` so `"2"`
sorts before `"10"`; ties fall back to the request number so the order never wobbles between renders.
The `#it-result-order` select is generated from the visible columns, so it offers exactly the same
keys and stays in sync with the header clicks.

**Drag a header sideways to move the column.** `mousedown` on a header (not on the resize handle),
drag past 5 px and an orange drop marker shows whether the column will land before or after the header
under the pointer; `mouseup` moves it. Holding the pointer within 26 px of the results wrapper's left
or right edge auto-scrolls the grid (`requestAnimationFrame`), so a column that is off-screen with
many columns can still be reached — the grid is wider than the window once the Grep columns are on.
The order is stored on `IntruderOptions.ResultColumnOrder` (full column universe, so a column hidden
by the column toggles keeps its place), survives re-renders, column toggles and tab switches, and
round-trips through a saved attack (`intruder_payloads_test.go` asserts the round trip). A drag
swallows the click that would otherwise sort the column it started on.

**Burp's "Intruder view filter".** The results header carries Burp's link — `View filter: Showing all
items` — and it reads `View filter: Showing 2 of 4 items` once a filter is applied. Clicking it opens
`#intruder-view-filter` with Burp's dialog, label for label: **Filter by search term** with the input
and *Regex* / *Case sensitive* / *Negative search*; **Filter by status code** with `2xx [success]`,
`3xx [redirection]`, `4xx [request error]`, `5xx [server error]`; **Filter by annotation** with *Show
only items with notes*; and the footer **Show all**, **Hide all**, **Revert changes**, **Cancel**,
**Apply**. The search term looks at the payloads, the comment, the error, the body preview, the grep
columns and the status code; a row with no status code (transport error / timeout) has no class, so it
survives while at least one class is ticked — unticking all four therefore hides everything, which is
what *Hide all* means. Show all / Hide all / Revert changes only move the dialog's own checkboxes;
*Apply* commits (an invalid regex is refused with `Invalid regular expression: …`), *Cancel* throws
the edits away, and the filter is stored on `IntruderOptions.ResultViewFilter` so it travels with the
saved attack and the tab. Filtering happens before sorting and before the 500-row cap, and the row
count reads `2 of 4 rows`. *Show only highlighted items* is present but **disabled**: an
`IntruderResult` has no highlight field, and a checkbox that could never match is not shipped as
working.

Gaps, stated: results rows cannot be highlighted (hence the disabled checkbox), the filter does not
apply while an attack is running in the popup's live-refresh path (it applies on each re-render, which
includes every live refresh), and Burp's "Capture filter" line is not implemented — only the view
filter.

Screenshots: `report/desktop-go-mvp-screenshots/r79-p31-view-filter-dialog.png`,
`r79-p31-results-filtered.png`. Smoke: `scripts/ui-desktop-intruder-results-view-smoke.cjs` (11 steps:
attack with 200/302/404/500 + a Grep – Extract capture, all 12 columns sortable asc/desc with the
arrow, payload order, sort select, three column drags including auto-scroll, dialog labels,
status-class filter, plain/regex/case-sensitive/negative search, Show all / Hide all / Revert / Cancel,
notes-only filter, sorting inside a filtered view).

## R79 P32 — Burp's "HTTP history filter" dialog replaces the inline filter bar

`frontend/src/main.js` (`renderHistoryView`, `historyFilter*`, `showHistoryFilterDialog`,
`historyScriptFromSettings`), `frontend/src/style.css`. No Go change: the filter is still applied to
the flows already loaded in the tab.

**The bar is Burp's now.** Proxy → HTTP history shows `Filter settings: <summary>` (a link that opens
the dialog), the search box, the `Filter on` master switch and Columns… / Refresh / Clear all. The
inline Method / MIME / status selects and the scope / params / has-response / annotated /
regex / case / negate checkboxes are gone — those controls live in the dialog. The summary reads in
Burp's vocabulary: `showing all items`, `filter off`, `hiding out of scope items; hiding items without
responses; showing only parameterized requests`, `hiding POST, PUT, PATCH, DELETE, HEAD, OPTIONS and
Other requests`, `hiding 2xx and 3xx responses`, `hiding specific extensions`, `showing only listener
port 8081`, `custom filter script`.

**The dialog is Burp's, label for label.** `HTTP history filter` with `Settings mode` / `Script mode`
tabs and every section from the screenshot: *Filter by request type* (Show only in-scope items, Hide
items without responses, Show only parameterized requests); *Filter by method* (GET, POST, PUT, PATCH,
DELETE, HEAD, OPTIONS, Other); *Filter by MIME type* (HTML, Script, XML, CSS, Other text, Images,
Flash, Other binary — Burp's classes, so JSON counts as Other text); *Filter by status code*
(2xx [success], 3xx [redirection], 4xx [request error], 5xx [server error]); *Filter by search term*
(Regex, Case sensitive, Negative search); *Filter by file extension* (`Show only:` prefilled
`asp,aspx,jsp,php`, `Hide:` prefilled `png,ico,css,woff,woff2,ttf,svg`); *Filter by annotation* (Show
only items with notes, Show only highlighted items); *Filter by listener* (`Port`); and the footer
**Show all**, **Hide all**, **Revert changes**, **Convert to script**, **Cancel**, **Apply**,
**Apply & close**. Every box means "shown when ticked", so the all-ticked state shows everything; a
flow with no response has no status class, so it survives while any class is ticked and disappears
when none is (which is what Hide all is for). `Apply` commits and keeps the dialog open, `Apply &
close` commits and closes, `Revert changes` discards the dialog's uncommitted edits, `Cancel` closes
without applying them, and an invalid regex or script is refused with the reason in the dialog.

**Script mode is real, and Convert to script is real.** Script mode runs your JS predicate per row
(`flow` is the captured item, `h` the helpers: `h.mimeClass(flow)`, `h.hasParams(flow)`,
`h.ext(flow)`, `h.search(flow)`), and `Convert to script` renders the current settings as that
predicate (`const mime = h.mimeClass(flow); … if ([2,3].includes(cls)) return false; return true;`) so
you can start from the checkboxes and keep editing by hand.

**The search box in the bar and the dialog's search term are one value** (both write the same
setting), and the filter persists in `localStorage` under `dkproxy.historyFilter.v2` (a `v1` payload
from the old bar migrates once: the single method/MIME/status selects become the only ticked boxes,
and the search term and its toggles carry over).

Gaps, stated: *Filter by listener → Port* matches the flow's **target** port, because a `Flow` carries
no separate listener port (the dialog says so next to the field); and Burp's `?` help and gear icons
next to the mode tabs are not drawn.

Screenshots: `report/desktop-go-mvp-screenshots/r79-p32-history-filter-dialog.png`,
`r55-history-filter-empty.png`. Smoke: `ui-desktop-history-filter-parity-smoke.cjs` rewritten for the
dialog (15 steps: bar shape with the ten inline controls gone, dialog label-for-label, method / MIME /
status / request-type / extension / annotation / port filters with their summaries, shared search term
with literal + case-sensitive + regex + negative, Apply / Apply & close / Revert / Cancel / Show all /
Hide all, the Filter on switch, localStorage v2 persistence across a reload, Script mode +
Convert to script + a refused invalid script, and Clear filters from the empty state);
`ui-desktop-phase-d-chrome-smoke.cjs` now asserts the new bar shape.

## R79 P33 — Target scope: auto-save, a live in-scope answer for the history filter, and what the Proxy does with out-of-scope traffic

`frontend/src/main.js` (`scopeAllowsURL`/`flowInScope`, `scopeAutosave`, `showScopeLoggingPrompt`,
`renderTargetScope`), `frontend/src/style.css`, `store.go` (`RecomputeFlowScope`), `scope_rules.go`
(`scopeFieldsChanged`), `proxy.go` (the policy in `forward` and `persistFlow`), `models.go` /
`app.go` (`Settings.ScopeOOSPolicy`).

**The scope saves itself.** The *Save scope* button is gone. Every change to the page — *Use advanced
scope control*, a row's *Enabled* box, *Add* / *Edit* / *Remove* / *Paste URL* / *Load …*, and the
out-of-scope policy — writes the settings immediately (`App.SaveSettings`) and the status line reads
`Saved HH:MM:SS`. *Revert changes* reloads the page from what is already stored.

**"Show only in-scope items" now uses the scope on screen.** The bug: a flow's `inScope` flag was
frozen when the flow was captured, so a scope set *after* the traffic was captured left every
out-of-scope flow marked in scope and the history filter showed it anyway. Three fixes, in layers:
  · the history filter (and script mode's new `h.inScope(flow)` helper) evaluates the URL against the
    **current** settings — `scopeAllowsURL()` in JS mirrors `proxy.go`'s `scopeAllows` (advanced
    component rules with Protocol / Host-or-IP-range / Port / File, CIDR and `a.b.c.d-e.f.g.h` ranges,
    then the legacy glob lists when advanced control is off);
  · `App.SaveSettings` recomputes the stored `in_scope` flag of every captured flow whenever anything
    that decides scope changes (`Store.RecomputeFlowScope`), so the Logger's scope filter, Match &
    Replace's "in scope only", interception and the scanner stops all agree with the scope too;
  · a scope change that narrows the scope pops Burp's **Proxy history logging** prompt.

**Out-of-scope traffic at the proxy — a real three-way choice** (`Settings.scopeOOSPolicy`, on the
Target scope page under the two tables):
  · `log` (default, and what every project saved before this field existed normalizes to) — forward it
    upstream and record it in Proxy history;
  · `ignore` — forward it upstream, do **not** record it (Burp's *"stop sending out-of-scope items to
    history and other tools"*, which is what the prompt's **Yes** sets);
  · `block` — answer **403** locally with `dkproxy: request blocked — out of scope: <url>` and never
    forward the request; the blocked flow is recorded, marked `blocked: out of scope`.
The prompt itself is Burp's: title *Proxy history logging*, the ⚠ and *"dkproxy Proxy should stop
sending out-of-scope items to history and other tools to avoid accumulating unwanted project data in a
large project. Do you want to update your settings?"* with **Yes** (policy becomes `ignore`) and
**No** (keep logging). It appears once per narrowing change and never nags once the policy is `ignore`.

Go tests (`scope_flow_policy_test.go`): *log* forwards+records, *ignore* forwards and records nothing,
*block* returns 403 with zero upstream hits and records the blocked flow, an in-scope request is
untouched by every policy, and a scope save flips the stored `in_scope` flags of existing flows both
ways (widening restores them); an empty or unknown policy normalizes to `log`.

Gaps, stated: the policy only sees traffic the Proxy actually decodes — a **TLS pass-through** target
(Settings → TLS → pass-through rules, R67) is relayed raw without decryption, so it is neither
recorded nor blockable; and **Repeater / Intruder** sends record their own flows and are not subject to
the Proxy's out-of-scope policy. The JS scope mirror resolves CIDR and IP ranges for IPv4 only (an IPv6
CIDR falls through to the regex path, which is what Go does for a range but not for a CIDR).

Screenshots: `report/desktop-go-mvp-screenshots/r79-p33-logging-prompt.png`, `r79-p33-scope-page.png`,
`r79-p33-in-scope-only.png`. Smokes: `ui-desktop-target-scope-smoke.cjs` (9 steps — three sections,
no Save button, auto-save status, the prompt on every narrowing change, `Yes` → `ignore` persisting
across a reload, `Block`/`Log` radios persisting); `ui-desktop-history-filter-parity-smoke.cjs`
(16 steps — the new last one sets the scope *after* capturing 9 flows and proves *Show only in-scope
items* leaves exactly the 3 in-scope rows); `ui-desktop-phase2-smoke.cjs` updated for the prompt.

## R79 P34 — Settings save themselves: the Save settings buttons are gone

`frontend/src/main.js`, `scripts/lib/settings-autosave.cjs` (new), 27 smokes updated +
`scripts/ui-desktop-settings-autosave-smoke.cjs` (new).

**What changed.** Four Save buttons disappeared and the surfaces behind them now write as the change
happens:

| surface | before | now |
| --- | --- | --- |
| Settings workspace — all 20 pages | `#btn-save-settings` *Save settings* | no button; `#settings-save-status` reads *Changes are saved automatically* → *Saving…* → *Saved HH:MM:SS* |
| Proxy → Match and replace | `#mr-save` *Save rules* | no button; `#mr-status` shows *Saved HH:MM:SS*; *Revert changes* stays |
| Extensions → Settings | `#ext-set-save` *Save settings* | no button; `#ext-set-status` shows the result |
| Collaborator → Burp Collaborator server | `#bc-save` *Save settings* | no button; the three fields save on change |

**How the workspace autosave works.** One delegated listener per rendered `.settings-card`
(`bindSettingsAutosave`): `change` saves after 60 ms, text `input` saves after 350 ms idle, and the
rule-table buttons that mutate the DOM rather than an input (`.ir-add/.ir-remove/.ir-up/.ir-down`,
`.tpt-add/.tpt-remove`, `.cc-add/.cc-remove`, `.np-remove/.nd-remove/.nds-remove`, `#net-proxy-add`,
`#net-dns-add`, `#net-dns-servers-add`) save too. `queueSettingsAutosave` / `flushSettingsAutosave`
coalesce (one save in flight, one pending) and call the same `saveSettingsFromForm()` the button used
to call, now with `{auto: true}` so an autosave is silent (the status line is the feedback, not a
toast per keystroke) and a failure is reported in the bar instead of only as a toast. Match &
replace, Extensions settings and the Collaborator panel do the same through `queueMrAutosave` /
`saveMatchReplaceRules`, `saveExtSettings` and `queueBcAutosave`.

**Answering "did it save?" — for tests and for the user.** A change sets
`document.body.dataset.settingsDirty = "1"` **synchronously** (in the same task as the event) and a
landed save clears it and bumps `dataset.settingsSeq`; Match & replace / Extensions / Collaborator
carry `mrDirty`+`mrSeq`, `extSettingsDirty`+`extSettingsSeq`, `bcSettingsDirty`+`bcSettingsSeq`.
`scripts/lib/settings-autosave.cjs` exposes `saved(page)` / `mrSaved(page)` / `extSaved(page)` /
`bcSaved(page)` which wait for "not dirty" — race-free, because the flag is set by the event itself
and only cleared when `App.SaveSettings` has returned, so a smoke that read the flag after its own
`fill()` can never sample a value from before the write. All 27 smokes that used to click a Save
button now await that helper instead.

**Left alone on purpose** (not page-level settings saves): dialog OK buttons (payload pool, cookie
jar), per-item saves (Repeater tab, Intruder saved attack, Organizer item, Locator saved search,
Logger preset, config-library entry) and *Save settings to file…* on the Save / load settings page,
which is an export, not a write of the live settings.

Go tests: unchanged — `App.SaveSettings`, `SaveExtensionSettings` and `SaveBurpCollabConfig` are the
same bindings the buttons called; the Go suite runs green (`go test .`). Smokes: the new
`ui-desktop-settings-autosave-smoke.cjs` (7 steps) walks all 20 settings pages asserting no Save
settings control remains, proves four pages (`display`, `project-logging`, `repeater-tools`,
`display`)'s values persist across a reload with no save click, and does the same for Match &
replace, Extensions → Settings and the Collaborator poll interval.

Gaps, stated: a value that is only set programmatically (never dispatched as an `input`/`change`
event) does not trigger an autosave — that is the price of listening to the DOM instead of a form
submit, and every control on these pages is user-driven; the Settings → Proxy rule tables'
`Add` button saves the moment it is clicked, so an empty half-typed row that is then abandoned is
ignored by the Go-side filter (`readSettingsProxyRules` drops rows without host + port) rather than
being reported.

## R79 P35 — Dashboard Scan button removed, Param Miner issues carry both request/response pairs, and Param Miner's Attack config (with a real backend)

`frontend/src/main.js`, `frontend/src/style.css`, `param_miner.go`, `param_miner_engine.go` (new),
`param_miner_config.go` (new), `param_miner_config_test.go` (new), `models.go`, `store.go`, `app.go`.

**1. The Dashboard's *New scan* button is gone** (`#dash-new-scan`). The scan wizard is still reached
from Target → Issues → *New scan* (`#sc-issues-new-scan`) and from the command palette (*Open new scan
launcher*); the empty task pane names that path now instead of the removed button.

**2. A Param Miner finding now carries both sides of the change** (the Burp issue viewer's
Request 1 / Response 1 / Request 2 / Response 2 strip). New table `issue_messages`
(`issue_id, label, caption, request, response, ordinal`, created in `migrate()` so existing projects
get it on next open, deleted with the issue by `DeleteIssue` / `ClearIssues`), new model
`IssueMessage`, new binding `App.GetIssueMessages(issueId)`. Every confirmed Param Miner hit records:

| pair | what it is |
| --- | --- |
| `Request 1` / `Response 1` | the **baseline** — the request without the hidden parameter and the response it got |
| `Request 2` / `Response 2` | the same request **with** the parameter (caption names the value sent, e.g. `debug=dkmncanary-dk1e41…`) and the changed response |

The raw text is rendered from the probe's own `RepeaterRequest` and the stored probe `Flow`
(`paramMineRawRequest` / `paramMineRawResponse`), so Request 1 is byte-for-byte what the engine sent,
not a reconstructed guess. The issue detail (Target → Issues) shows the strip above *Description*,
with the caption line saying which is which. The strip is `#sc-issue-msg-tabs` (`.im-tab[data-im="req-0"|
"resp-0"|"req-1"|"resp-1"]`), the caption `#sc-issue-msg-caption`, the body `#sc-issue-msg-body`. Issues
that have no pairs say so instead of drawing an empty viewer.

**3. Param Miner's Attack config** (Burp: Extensions → Param Miner → Attack config) — a real dialog
whose settings really drive the engine. Reachable from the flow-row menu (`Attack config…`) and from
the request editor's Extensions → Param Miner submenu; `#pm-config-dialog` renders Burp's labels in
Burp's order with Burp's defaults (51 controls), `Reset Visible Settings` fills the form from Go's
defaults without saving, `OK` writes through `App.SaveParamMinerConfig`, `Cancel`/Esc discard.

Stored as `Settings.ParamMiner` (`ParamMinerConfig`), normalised and clamped on load
(`normalizeParamMinerConfig`: thread pool ≤ 64, confirmations ≤ 50, baseline ≤ 20, max param length
≤ 256, …; an empty canary becomes `dkmncanary`; a project saved before this field existed takes the
defaults, while an explicit all-off config is kept as-is). What each option does on the wire:

- **pacing** — `per-thread throttle` (ms pause per worker), `thread pool size` (worker pool over the
  candidate list; probes still go through `sendRepeaterFlow` so SOCKS5 / DNS / TLS settings apply).
- **which requests are probed** — `filter` (URL regex), `mimetype-filter` (baseline Content-Type
  regex), `resp-filter` (baseline body regex), `filter HTTP` (skip https). A skip says why in
  `ParamMineResult.Skipped` and sends nothing.
- **host bookkeeping** — `skip vulnerable hosts` (host already has a Param Miner issue),
  `skip flagged hosts` (… an issue marked *Confirmed*).
- **evidence** — `confirmations` (identical re-tests a hit must survive, 5 by default),
  `require consistent evidence` (each re-test must differ in the same direction), `baseline size`
  (baseline samples, majority wins), `quantile factor` + `quantitative diff keys: time` + `quantitative
  confirmations` (sample the baseline duration N times, keep the median, a probe is a timing hit when
  it is ≥ factor × median **and** ≥ 50 ms slower), `response-headers` / `response-body` / `request`
  (a reflected probe value), and `use key` with its `key method/path/status/content-type/server/input
  name/header names` switches — the key options are additive: they add the cache-key components to the
  comparison rather than turning anything off.
- **cachebusters** — `include query-param / origin / path / via in cachebusters`, `misc header
  cachebusters` (`X-Cache-Buster`), `custom header cachebuster`, added to **every** request of the run
  (baseline included, so the cache key stays comparable): `?cb=<canary>`, `Origin: https://<canary>.invalid`,
  `/…` path prefix, `Via: 1.1 <canary>`.
- **wordlists** — `use basic wordlist` (the embedded lists), `use bonus wordlist` (names harvested
  from this project's own traffic — on by default in dkproxy), `use custom wordlist` + `custom
  wordlist path` (one name per line, `#` comments; unreadable → run skipped with the reason),
  `skip boring words` (drop names the request already carries), `max param length`, `only report
  unique params`.
- **caching** — `skip uncacheable` (skip a baseline with no cache indicators), `try cache poison`
  (a confirmed hit reports whether the changed response is cacheable — `hit.cacheable`).
- **limits / value / transport** — `max one per host`, `max one per host+status`, `name in issue`
  (off ⇒ the issue title carries no parameter name), `canary` + `force canary` (exact value),
  `rotation interval` / `rotation increment` (rotate the canary string every N probes),
  `lowercase headers`, `include Hyphenated-Pascal-Case headers`, `tunnelling retry count` +
  `abort on tunnel failure` (retry a failed send, then stop the run).

**Not in this build** (named in the dialog footnote and here, rather than shipped as switches that do
nothing): infinite scan, live scan, flag new domains, report to organizer, learn observed words, use
assetnote params, bruteforce, dynamic keyload, probe identified params, probe header transformations,
scan identified params, fuzz detect, carpet bomb, twitchy cache poison, identify smuggle mutations,
try `_` bypass, force bucketsize, max bucketsize, poison only. They belong to Burp's auto-mine /
binary-search / cache-key-learning machinery, which dkproxy's Param Miner deliberately does not
have (`references/param-miner.md` → documented gaps).

Go tests (`param_miner_config_test.go`): both pairs land on the issue with the right captions and
content and are deleted with it; every filter skips with a reason and sends nothing; wordlist
switches (basic / bonus / custom / unreadable custom / skip boring / max length); cachebusters reach
the origin on every request while the unselected ones do not, canary + force canary values; request
counts at the origin for baseline size + confirmations + timing samples; skip vulnerable / skip
flagged / max one per host; save round-trip with clamping, all-off preserved, and `name in issue` off.
Smoke `ui-desktop-param-miner-smoke.cjs` (14 steps) adds the issue viewer (tabs, captions, Request 1
without the parameter, Request 2 with it, Response 2 changed) and the dialog (51 controls, Burp's
defaults, save → reopen shows the saved values, `max param length 2` → 0 hits, Reset → `debug` found
again). `ui-desktop-scan-wizard-smoke.cjs` / `ui-desktop-open-suite-ui-smoke.cjs` adapted to the
removed Dashboard button.

Gaps, stated: the 21 options listed above are absent; only Param Miner guesses record the two pairs
(the eleven cache/SSRF *actions* still record evidence text only, because their probes are raw-socket
sends whose request text is not kept); `use key` is an additive comparison switch, not Burp's cache-key
learning.

## R79 P37 — dkproxy carries its own browser (Chrome for Testing), the way Burp does

`browser_payload.go` (new), `browser_payload_default.go` (new), `browser_payload_embed.go` (new),
`browser_payload_test.go` (new), `chromium_host.go`, `browser.go`, `main.go`,
`scripts/fetch-chromium.py` (new), `scripts/build.ps1`, `scripts/package-linux-amd64.sh`,
`scripts/package-macos-arm64.sh`, `scripts/release.sh`, `scripts/verify-bundled-browser.cjs` (new).

**No system browser is needed any more.** Every shipped package now carries an official **Chrome for
Testing** build (the `chrome-for-testing` channel Google publishes for exactly this purpose), and
dkproxy uses it for both jobs the browser has:

- the **app window** (the Chromium app window that hosts dkproxy's own UI, `chromium_host.go`), and
- **"Open browser"** on Proxy → Intercept (`browser.go`): the bundled Chrome starts on the dkproxy
  proxy with its own profile, `--proxy-server=http://127.0.0.1:<proxy>`,
  `--proxy-bypass-list=<-loopback>` and `--ignore-certificate-errors`, so HTTPS interception works
  without touching the user's real browser or the OS proxy settings.

### How the browser is found

`browserChoice()` / `bundledBrowser()` resolve in this order, and `dkproxy --browser` prints the
result plus where it came from:

| # | source | where |
| --- | --- | --- |
| 1 | `DKPROXY_CHROMIUM` | an explicit path (tests, power users) |
| 2 | `DKPROXY_BROWSER_DIR` | a Chrome for Testing tree (tests) |
| 3 | **bundled** | the payload inside the package — see the table below |
| 4 | system | a Chromium / Google Chrome / Edge installed on the machine (the old behaviour) |

| package | where the browser lives | measured |
| --- | --- | --- |
| Windows `dkproxy.exe` (`-EmbedBrowser`) | compiled **into the exe** (`//go:embed build/browser/payload.zip`, tag `embedbrowser`); first run unpacks it to `%LOCALAPPDATA%\dkproxy\browser\<version>\` with a `.dkproxy-browser-ok` marker, later runs reuse it | payload Chrome for Testing **159.0.8154.112** win64, 218,390,088 B zip → 455 MB unpacked; unpack measured **4.6–5.3 s** on first run, **0.1 s** afterwards; exe **248,951,296 B**, NSIS installer **230,512,309 B** |
| macOS `dkproxy.app` | inside the bundle: `dkproxy.app/Contents/Resources/browser/chrome-mac-arm64/Google Chrome for Testing.app` | 387 MB; zip **209,874,247 B** |
| Linux `dkproxy-server`/`.deb` | `/usr/lib/dkproxy/chromium/chrome-linux64/chrome` (+ the usual Chrome runtime libs added to `Depends`) | 414 MB; deb **166,442,540 B** |

`scripts/fetch-chromium.py --platform win64|mac-arm64|linux64 --out <zip>` downloads and caches the
zip (version pinned in the script, `--version latest` to move it; the pin and the SHA-256 land in
`<zip>.json`). `scripts/build.ps1 -EmbedBrowser` runs it for win64, copies it to
`build/browser/payload.zip` and builds with `-tags server,chromiumhost,production,embedbrowser`.
`build/browser/` is gitignored — the tree stays small, the payload is fetched at build time.

`dkproxy --browser` is a new diagnostic that prints the resolved browser and its source and exits
before any window, store or proxy listener is opened, e.g.

```
dkproxy browser: D:\...\Local\dkproxy\browser\159.0.8154.112\chrome-win64\chrome.exe [bundled]
dkproxy browser: /usr/lib/dkproxy/chromium/chrome-linux64/chrome [bundled]
dkproxy browser: /Users/dk/.../dkproxy.app/Contents/Resources/browser/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing [bundled]
dkproxy browser: C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe [system: Microsoft Edge]   # plain dev build
```

### Evidence (measured, 2026-12-22)

Windows (embedded build `bin/dkproxy.exe`, 248,951,296 B, `--version` → `dkproxy 0.2.0`):

```
$ ./bin/dkproxy.exe --browser                       # clean LOCALAPPDATA, first run
dkproxy browser: D:\...\p37b-localappdata\dkproxy\browser\159.0.8154.112\chrome-win64\chrome.exe [bundled]   (5.3 s)
$ WAILS_SERVER_PORT=19290 ./bin/dkproxy.exe
chromium-host.log: hosting the UI in ...\chrome-win64\chrome.exe [bundled] (pid 46972) at http://127.0.0.1:19290/?startup=1
"Open browser" (Proxy > Intercept) toast: Opened dkproxy bundled Chrome for Testing 159.0.8154.112 through proxy 127.0.0.1:8080
process: chrome.exe --proxy-server=http://127.0.0.1:8080 --proxy-bypass-list=<-loopback> \
         --user-data-dir=...\dkproxy\browser-profile --ignore-certificate-errors --no-first-run ... http://example.com/
```

macOS (new `dist/dkproxy-0.2.0-macos-arm64.zip` unzipped on dk's Mac, macOS 27.0.1 / M4 Pro — which
has **no** Chrome or Chromium in `/Applications`):

```
$ ./dkproxy.app/Contents/MacOS/dkproxy --browser
dkproxy browser: /Users/dk/dkproxy-p37/dkproxy.app/Contents/Resources/browser/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing [bundled]
$ WAILS_SERVER_PORT=19284 ./dkproxy.app/Contents/MacOS/dkproxy
chromium-host.log: hosting the UI in .../Contents/Resources/browser/.../Google Chrome for Testing [bundled] (pid 15407) at http://127.0.0.1:19284/?startup=1
UI http 200, proxy listener 127.0.0.1:18080
```

Linux (the `.deb` installed in WSL kali as root, then removed):

```
$ /usr/bin/dkproxy --browser
dkproxy browser: /usr/lib/dkproxy/chromium/chrome-linux64/chrome [bundled]
$ /usr/lib/dkproxy/chromium/chrome-linux64/chrome --version
Google Chrome for Testing 159.0.8154.112
```

Go tests (`browser_payload_test.go`): `bundledBrowser()` finds a payload directory and returns
nothing for an empty one; `ensureEmbeddedBrowser()` unpacks a zip payload once (marker file, exec
bit, content), and afterwards `bundledBrowser()` finds it without the zip; `unzipBrowser()` refuses a
`../` entry and writes nothing; `proxyBrowserCandidates()` lists the bundled browser first and drops
it when there is no payload. `scripts/verify-bundled-browser.cjs` is the repro for the button path
(not part of the audit glob — it launches a real browser window on purpose).

Gaps stated: a first run of the Windows exe spends ~5 s unpacking 455 MB into the user cache (logged
to `chromium-host.log` when it exceeds 2 s); the payload is not shared between versions, so a Chrome
version bump leaves one old directory behind; `dkproxy-server` (the headless build) does not embed
the browser — it has no window to host, and "Open browser" there falls back to a system browser; the
macOS bundle is still unsigned and not notarised, and the bundled Chrome for Testing is Google's
signed build, so the outer app's adhoc signature is unchanged; the Linux GUI binary is still the
GTK4/WebKitGTK build (the browser is bundled for "Open browser" and for the server build's
proxy-browser, not to replace the Wails window on Linux).

## R79 P38 — the bundled browser is Google Chrome (stable), no Chrome for Testing banner, dkproxy's CA in the browser

`scripts/fetch-chrome.py` (new, replaces `scripts/fetch-chromium.py`), `browser_payload.go`,
`browser_payload_embed.go`, `browser_payload_default.go`, `browser_payload_test.go`,
`browser_ca.go` (new), `browser_ca_test.go` (new), `browser.go`, `browser_test.go`, `ca.go`,
`chromium_host.go`, `main.go`, `frontend/src/main.js`, `scripts/build.ps1`,
`scripts/package-linux-amd64.sh`, `scripts/package-macos-arm64.sh`, `scripts/release.sh`,
`scripts/verify-bundled-browser.cjs`.

**P37 shipped Chrome for Testing, which paints an infobar across the window**: "Chrome for Testing
v159.0.8154.112 is only for automated testing. For regular browsing, use a standard version of
Chrome that updates automatically." That string lives in the binary (`chrome.dll`: 1 hit for
`only for automated testing`, 4 for `Chrome for Testing`), it is a CfT-only build flag and Google
closed the request for a switch (issue #56). The payload therefore moved to **Google Chrome stable**:

| platform | source | payload zip | unpacked | Chrome |
| --- | --- | --- | --- | --- |
| win64 | `googlechromestandaloneenterprise64.msi` (MSI → `Binary.GoogleChromeInstaller` → `updater.7z` → `<ver>_chrome_installer.exe` → `chrome.7z` → `Chrome-bin/`) | **259,017,595 B**, 264 files, `2c3c0c098de6f3ad…f9fbbc` | 511 MB | 159.0.8154.113 |
| mac-arm64 | `googlechrome.dmg` (must run on macOS: `hdiutil`, 7-Zip on Windows drops the framework symlinks) | **379,900,341 B**, 385 files, `7f1154deb9c8d0b2…113e4dd` | — | 159.0.8154.113 |
| linux64 | `google-chrome-stable_current_amd64.deb` (pure-python ar + tar.xz) | **214,685,715 B**, 253 files, `1992cfbf8fbb9c14…0e681f0b` | — | 159.0.8154.112 |

`fetch-chrome.py` caches on the installer's ETag + Content-Length (`--force` rebuilds,
`--installer <path>` reuses a download), keeps unix modes and symlinks in the zip, and writes
version/url/etag/sha256 to `<zip>.json`. `browser_payload.go` now looks up
`chrome-mac-arm64/Google Chrome.app/Contents/MacOS/Google Chrome` on macOS, `chrome-win64/chrome.exe`,
`chrome-linux64/chrome`, and the bundled browser is named `dkproxy bundled Chrome <version>`.
`package-linux-amd64.sh` sets `chrome-sandbox` to root:root 4755 inside the `.deb`.

**dkproxy's CA now goes into the browser** (`browser_ca.go`): the blanket
`--ignore-certificate-errors` is gone. "Open browser" passes
`--ignore-certificate-errors-spki-list=<base64 sha256 of the CA's SubjectPublicKeyInfo>` (computed
from the project CA, `CertificateAuthority.CertDER()`) and tries to write Chrome's per-user
`CACertificates` policy (base64 DER) — `HKCU\Software\Policies\Google\Chrome\CACertificates` on
Windows, `defaults write com.google.Chrome CACertificates -array` on macOS. On Windows
`HKCU\Software\Policies` grants the signed-in user **ReadKey only** (Administrators/SYSTEM own it),
so `reg add` returns *Access is denied*: the policy cannot be written unelevated and the CA is
carried by the per-launch pin instead (the toast says `· dkproxy CA pinned for this browser`, or
`· dkproxy CA installed in Chrome` where the policy was written). `dkproxy --untrust-ca` deletes the
policy entry.

### Evidence (measured, 2026-12-23, Windows)

```
bin/dkproxy.exe (scripts/build.ps1 -EmbedBrowser): 289,584,128 B
  sha256 9ecad6e00739028beba86788783019616717018df2c9173fe557c30e91502306
  payload build/browser/payload.zip: 259,017,595 B  Chrome 159.0.8154.113

$ ./bin/dkproxy.exe --browser            # clean LOCALAPPDATA, first run 4.863 s -> 511 MB
dkproxy browser: ...\p38-localappdata\dkproxy\browser\159.0.8154.113\chrome-win64\chrome.exe [bundled]
$ ./bin/dkproxy.exe --browser            # second run 0.098 s
$ "$LOCALAPPDATA/dkproxy/browser/159.0.8154.113/chrome-win64/chrome.exe" --product-version
159.0.8154.113
chromium-host.log: hosting the UI in ...\chrome-win64\chrome.exe [bundled] (pid 31252) at http://127.0.0.1:19293/?startup=1
window capture (analysis\tmp\p38-win3.png): dkproxy 0.2.0 rendered — title bar, Project/Intruder/Repeater
  toolbar, Target..Settings tabs, Proxy > Intercept — NO browser warning banner at the top

banner strings: CfT 159.0.8154.112 chrome.dll -> "only for automated testing" x1, "Chrome for Testing" x4
                stable 159.0.8154.113 chrome.dll -> x0, x0

scripts/verify-bundled-browser.cjs (harness 19294, fresh r79p38b-appdata):
  toast: Opened dkproxy bundled Chrome 159.0.8154.113 through proxy 127.0.0.1:8080 · dkproxy CA pinned for this browser
  chrome.exe --proxy-server=http://127.0.0.1:8080 --proxy-bypass-list=<-loopback>
    --user-data-dir=...\browser-profile --ignore-certificate-errors-spki-list=ssMUnwDsv1D3M1Yx4EgyFANZPuSvvUldS9TRlUhhgjg=
    --no-first-run --no-default-browser-check --new-window http://example.com/
  browser pinned the project CA: true     RESULT toast=true proc=true ca=true policy=false

CA-scoped TLS test (bundled Chrome -> dkproxy proxy -> https://example.com/):
  A_pinned        {"ok":true,"status":200,"title":"Example Domain","issuer":"dkproxy CA (local)"}
  B_no_cert_flag  {"ok":false,"error":"page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://example.com/"}
Go: gofmt clean, go vet . clean, go test -count=1 . -> ok dkproxy 22.144s
```

Gaps stated: the `.deb`, the macOS `.zip` and the NSIS installer were **not rebuilt** in this round
(`scripts/release.sh` not run) — `dist/` still holds the P37 Chrome-for-Testing packages while
`bin/dkproxy.exe` is the P38 build; the Linux and macOS payloads were fetched (hashes above) but not
packaged or run; the macOS `defaults write com.google.Chrome CACertificates` policy was not
exercised on the Mac (the per-launch pin is what carries the CA there); Chrome's policy on Windows
needs elevation, so no policy is written there; the 122-smoke audit was not re-run for P38.

## R79 P39 — Camoufox hosts the app window, Chrome stays the proxy browser with the CA pinned per launch

`browser_camoufox.go` (new), `browser_camoufox_test.go` (new), `browser_chrome_payload.go` (new),
`scripts/fetch-camoufox.py` (new), `browser_payload.go`, `browser_payload_embed.go`,
`browser_payload_default.go`, `browser_payload_test.go`, `browser.go`, `chromium_host.go`,
`frontend/src/main.js`, `scripts/build.ps1`, `scripts/package-linux-amd64.sh`,
`scripts/package-macos-arm64.sh`, `scripts/verify-bundled-browser.cjs`.

**The embedded browser is Camoufox — the Firefox fork behind
[jo-inc/camofox-browser](https://github.com/jo-inc/camofox-browser)** (releases from
`daijro/camoucat`, pinned in `scripts/fetch-camoufox.py` to the release camofox-browser pins,
`v152.0.4-beta.30`; the zip is already install-directory layout, so no repack):

| platform | asset | bytes | unpacked |
| --- | --- | --- | --- |
| win64 | `camoufox-152.0.4-beta.30-win.x86_64.zip` | **493,141,328 B**, `ea52a02fb1cfb181…c8f10072`, 503 files | 937 MB (981,226,456 B) |
| mac-arm64 | `camoufox-152.0.4-beta.30-mac.arm64.zip` | 312,665,777 B (`Camoufox.app/Contents/MacOS/camoufox`) | — |
| linux64 | `camoufox-152.0.4-beta.30-linux.x86_64.zip` | pinned sha256 in the script | — |

Camoufox is Firefox, so nothing about the launch is Chromium-shaped (`browser_camoufox.go`):

- the app window is `camoufox.exe -profile <APPDATA>/dkproxy/camoufox-app-profile -no-remote <url>`
  with a profile `user.js` (first-run noise off, `toolkit.legacyUserProfileCustomizations.stylesheets`)
  and a `chrome/userChrome.css` meant to collapse the Firefox toolbars;
- `camoufox.exe` is a launcher stub: the started process exits while the real browser runs, so
  `cmd.Wait()` returned at once and quit the app under its own window ("Problem loading page").
  `waitCamoufoxExit()` keeps the app alive until no `camoufox` process is left;
- `--browser` reports the bundled Camoufox: `…\browser\152.0.4-beta.30\camoufox.exe [bundled]`,
  first run 9.861 s to unpack 937 MB, 0.066 s after.

**The CA is not installed anywhere.** Camoufox has no Chromium-style
`--ignore-certificate-errors-spki-list`, its enterprise-policy service is inactive (`about:policies`:
"The Enterprise Policies service is inactive", so `distribution/policies.json`
`Certificates.Install` does nothing), and dkproxy does not write the OS trust store — so **"Open
browser" uses the Chrome payload and the per-launch CA pin** (`browser_chrome_payload.go`): Chrome
is carried as a second payload (`scripts/fetch-chrome.py --out build/browser/chrome-win64.zip`,
259,017,595 B, **159.0.8154.113**), `proxyBrowserCandidates()` prefers it, and the launch is
`chrome.exe --proxy-server=http://127.0.0.1:8080 --proxy-bypass-list=<-loopback>
--user-data-dir=… --ignore-certificate-errors-spki-list=<pin> --no-first-run …`: the pin is the
SHA-256 of the **current project's** CA public key, and the blanket
`--ignore-certificate-errors` stays gone. Nothing is written to `HKCU\Software\Policies` or the
Windows Root store either.

| artefact | bytes | sha256 |
| --- | --- | --- |
| `bin/dkproxy.exe` (win64, Camoufox + Chrome payloads embedded) | 782,738,944 B | `7af8429351c975b1f5ec89d3016f2dec08c6c244643abec0942427c1b4153c1f` |
| `build/browser/payload.zip` (Camoufox 152.0.4-beta.30, win64) | 493,141,328 B | `ea52a02fb1cfb1813ef6a326bea03fb2b650c9774143d953a94a27bfc8f10072` |
| `build/browser/chrome-win64.zip` (Chrome 159.0.8154.113) | 259,017,595 B | `2c3c0c098de6f3ad23c3c31368f278c2e7a1cc57df4ad53f5b9616ee76f9fbbc` |

Measured end to end on the P39 build (`bin/dkproxy.exe` **782,738,944 B**, holding both payloads):

```
$ ./bin/dkproxy.exe --browser
dkproxy browser: …\browser\152.0.4-beta.30\camoufox.exe [bundled]

$ UI_BASE=http://127.0.0.1:19295 node scripts/verify-bundled-browser.cjs
toast: Opened dkproxy bundled Chrome 159.0.8154.113 through proxy 127.0.0.1:8080 · dkproxy CA pinned for this browser
launched: …\browser\chrome-159.0.8154.113\chrome-win64\chrome.exe --proxy-server=http://127.0.0.1:8080 --proxy-bypass-list=<-loopback> --user-data-dir=… --ignore-…
spki pin: /0PEyc9DHPoo50OcDi0FNar4OOp1USQeV1bF9lF7KkQ= | matches project CA: true | blanket ignore flag: false | store install: false
RESULT toast=true proc=true ca=true

# Chrome through the proxy with the pin vs without it (analysis/tmp/p38-ca-test.cjs)
A_pinned {"ok":true,"status":200,"title":"Example Domain","issuer":"dkproxy CA (local)"}
B_no_cert_flag {"ok":false,"error":"page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://example.com/"}
RESULT pinned_loaded=true bare_failed=true
```

`Get-ChildItem Cert:\CurrentUser\Root | ? Subject -like '*dkproxy*'` → **0** before and after: the
CA lives only in the launch command line.

Open: the app window still shows Firefox's toolbars (the profile `userChrome.css` did not collapse
them); the mac-arm64 / linux64 payloads are not packaged or run for P39; the exe grew to 783 MB
because it carries both browsers.

### R79 P39 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `OK manifest lists 7 files, all sizes and sha256 match` /
`== ALL RELEASE CHECKS PASSED ==` (both Windows exes `--version`, both Linux ELFs `--version` in
WSL, Linux server `GET /` → 200 `<title>dkproxy</title>`).

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 782,738,944 | `7af8429351c975b1f5ec89d3016f2dec08c6c244643abec0942427c1b4153c1f` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,173,696 | `b116f8a7a9d0c860bb9a31de9a116e85b10f4816f61b75000f1094f5132ddaea` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` (NSIS) | 761,893,045 | `06799660ec50b58c639e3c01eb4777559cfff704eb88d59cb35c9d84d779e42d` |
| `dkproxy-0.2.0-linux-amd64` | 29,718,944 | `e6c23c102dde59db3bf2b654460e4c97a2e6b0a88f85f995fbdace3ba228a9b0` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,801,176 | `6f4d729d01efe12983415718330484ada67d370a5cc4cc25e5c396c08ab8a7a2` |
| `dkproxy-0.2.0-linux-amd64.deb` | 701,945,848 | `a159f54f8195d4ee5d20d32c4ded258d56789c216c441ff87cd57ee5514d7378` |
| `dkproxy-0.2.0-macos-arm64.zip` | 724,569,144 | `779ff3ca6c45973d581a0e46b5636253910a90253a939ff131d09c205849e52b` |

Payloads carried per platform (all pinned in `scripts/fetch-camoufox.py` / `scripts/fetch-chrome.py`):
Camoufox 152.0.4-beta.30 — win64 493,141,328 B `ea52a02f…c8f10072`, mac-arm64 312,665,777 B
`3b43e766…71604bc3`, linux64 663,467,670 B `5720d45b…586caf672`; Chrome 159.0.8154.113 win64
259,017,595 B `2c3c0c09…6ee76f9fbbc`, linux64 214,685,715 B `1992cfbf…5ee0e681f0b`, mac-arm64
379,900,341 B `7f1154de…a113e4dd`. The Windows exe rebuild is byte-identical (`7af84293…`) across
runs, so the installer moves only when the exe does. Linux `.deb` is 702 MB and the macOS zip 725 MB
because each carries both browsers unpacked; the Linux `.deb` install-proof inside WSL (`dpkg -i` →
both binaries `--version` → `dpkg -r`) ran as part of the release script.

## R79 P40 — Camoufox removed, and the bundled browser is open-source **Chromium** (no Google Chrome, no Chrome for Testing)

Reverts both detours — R79 P39 (Camoufox app window + Google Chrome stable proxy browser) and R79
P38 (Chrome for Testing → Chrome stable). dkproxy again carries **one** browser, and it is
**Chromium**: the open-source build, not Google Chrome and not Chrome for Testing (which is
Google-branded and paints the "only for automated testing" infobar). It serves both the app window
and "Open browser".

| platform | source (pinned in `scripts/fetch-chromium.py` by url + bytes + sha256) | raw bytes | payload zip (`build/browser/…`) |
| --- | --- | --- | --- |
| win64 | ungoogled-chromium `159.0.8154.112-1.1` windows x64 zip, repacked to `chrome-win64/` | 207,526,857 `0605aabc…7d311f` | `payload.zip` **212,741,826** `65430ada…c98ca2` |
| linux64 | ungoogled-chromium `159.0.8154.112-1` portablelinux tar.xz, repacked to `chrome-linux64/` | 167,768,944 `d80a2019…3bceff1c` | `chrome-linux64.zip` (repacked by the fetcher) |
| mac-arm64 | chromium.org snapshot `Mac_Arm/1781021/chrome-mac.zip` → `chrome-mac/Chromium.app` (ungoogled ships macOS as .dmg only) | 190,650,355 `61481523…1a95a9a` | `chrome-mac-arm64.zip` |

`bin/dkproxy.exe` (payload embedded) is **243,306,496 B**, sha256
`2cbb31ee6ed814cc381d0372b0c26888abf6fb7a2d27c6d913911b95a8a50d47` — against **782,738,944 B** for
the P39 two-browser exe (Camoufox + Chrome) and 289,584,128 B for P38's Chrome-stable exe.

Removed: `browser_camoufox.go`, `browser_camoufox_test.go`, `browser_chrome_payload.go`,
`scripts/fetch-camoufox.py`, the second `//go:embed` payload, `waitCamoufoxExit` and the Camoufox
launch branch in `chromium_host.go` / `browser.go`, and the `chrome-<platform>.zip` plumbing in
`build.ps1` and both packaging scripts. `browser_payload.go` resolves
`chrome-win64/chrome.exe`, `chrome-linux64/chrome`, `chrome-mac/Chromium.app/Contents/MacOS/Chromium`
and names the bundled browser **`dkproxy bundled Chromium <version>`**.

**The CA is a launch-scoped SPKI pin only**: "Open browser" passes
`--ignore-certificate-errors-spki-list=<sha256(SPKI of the project CA)>` and nothing writes an OS
trust store or a Chrome policy (`installChromeCATrust` stays for `dkproxy --untrust-ca` but is no
longer called from `OpenProxyBrowser`).

Measured on this build (fresh `LOCALAPPDATA`):

```
$ ./bin/dkproxy.exe --browser
dkproxy browser: …\browser\159.0.8154.112\chrome-win64\chrome.exe [bundled]   # 3.836 s unpack → 434 MB

$ (Get-Item …\chrome-win64\chrome.exe).VersionInfo
Chromium | 159.0.8154.112 | Chromium            # ProductName/FileDescription are Chromium, not Google Chrome
$ grep -c "only for automated testing" …\chrome-win64\chrome.dll
0                                               # the Chrome-for-Testing infobar string is absent

$ UI_BASE=http://127.0.0.1:19297 node scripts/verify-bundled-browser.cjs
toast: Opened dkproxy bundled Chromium 159.0.8154.112 through proxy 127.0.0.1:8080 · dkproxy CA pinned for this browser
browser pinned the project CA: true pin=iT2xi0+qbHgfR554oVe4TsRFQwkh68lQMbHx6dluiKY=
policy/trust-store install (must be false): false
RESULT toast=true proc=true ca=true policy=false

# HTTPS through that Chromium, pinned vs bare (analysis/tmp/p38-ca-test.cjs)
A_pinned {"ok":true,"status":200,"title":"Example Domain","issuer":"dkproxy CA (local)"}
B_no_cert_flag {"ok":false,"error":"page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://example.com/"}
RESULT pinned_loaded=true bare_failed=true
```

Notes on the sources: the two ungoogled-chromium archives are re-rooted into dkproxy's canonical
payload layout by the fetcher (zip re-entry for win, tar.xz → zip with modes and symlinks for
linux); the chromium.org macOS snapshot keeps its `chrome-mac/Chromium.app` layout, so
`browserRelPaths()` carries both shapes. Repacking costs ~5 MB of zip size (the published archives
are tighter), so the payload is bigger than the raw download but still 5 MB below Chrome for Testing
(218,390,088 B) and 46 MB below Chrome stable (259,017,595 B). Official chromium.org snapshots were
measured too and rejected as the *lite* choice: `Win_x64/1780979/chrome-win.zip` is 502,751,654 B.

### R79 P40 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `OK manifest lists 7 files, all sizes and sha256 match` /
`== ALL RELEASE CHECKS PASSED ==`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,306,496 | `2cbb31ee6ed814cc381d0372b0c26888abf6fb7a2d27c6d913911b95a8a50d47` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,162,944 | `536c6d2682fa00d79fb0679f7df5274d8f042853a973f4e0a44b4f3836093be6` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` (NSIS) | 224,932,022 | `faf05bba24cd03fd26e0ee9ee65257368c258eb690971a3effdf4a1d8684e6d3` |
| `dkproxy-0.2.0-linux-amd64` | 29,706,624 | `f29b5ffc6e2c90c7ce626ae954fa9e5900f180f5d685957df600c97601b5d6fc` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,792,952 | `004772afb17bb04320eef87dc5eafa628b89a510c99cdb30d6ec802144cd6b33` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,369,292 | `0ef44b514c602155429a0620c54848a6baccbfa32924edde4705c22d12a8a9a1` |
| `dkproxy-0.2.0-macos-arm64.zip` | 197,783,087 | `1df69b157862581c2a39711ae6eb571701062f5fdf2e927187342c40c2af6d20` |

Payload zips actually shipped (Chromium 159.0.8154.112): win64 `payload.zip` 212,741,826
`65430ada…c98ca2`, linux64 `chrome-linux64.zip` **253,749,401** `66bf8446…81829b` (tar.xz → zip
repack of the 167,768,944 B ungoogled archive), mac-arm64 `chrome-mac-arm64.zip` 190,650,355
`61481523…1a95a9a`. The whole `dist/` is 926 MB against 2.99 GB for the P39 two-browser release;
the `.deb` is 193 MB (was 702 MB) and the macOS zip 198 MB (was 725 MB).

### R79 P40b — the "Chrome for Testing" banner came back from the unpack cache; the flag infobar from the pin

Two banners were reported on the P40 build, and they had different causes:

1. **"Chrome for Testing v159.0.8154.112 is only for automated testing"** — the exe was fine; the
   *cache* was not. The embedded payload was unpacked into
   `<UserCacheDir>/dkproxy/browser/<version>/`, keyed on the version string alone, and both Chrome
   for Testing and ungoogled Chromium carry the same version `159.0.8154.112`. A machine that had
   run an older build (the Dec-22 CfT unpack still in
   `%LOCALAPPDATA%\dkproxy\browser\159.0.8154.112`) had `chrome.exe` + `.dkproxy-browser-ok` there,
   so `bundledBrowser()` resolved that directory first and launched Chrome for Testing out of the
   cache. Fix: `embeddedBrowserDir()` is now `<cache>/<version>-<digest12>` (payload SHA-256 from the
   payload metadata, and the marker file stores that digest), and `bundledBrowserRoots()` no longer
   lists a bare `<cache>/<version>` directory. `TestEmbeddedBrowserCacheKeyedOnPayloadDigest` plants
   a stale CfT directory with a valid marker and asserts the freshly unpacked Chromium wins
   (`…\browser\159.0.8154.112-65430ada49a4\chrome-win64\chrome.exe`, ProductName **Chromium** vs
   **Google Chrome for Testing** in the stale dir).

2. **"You are using an unsupported command-line flag: --ignore-certificate-errors-spki-list"** —
   Chromium's bad-flags infobar, painted only in the "Open browser" window (that flag is on its
   command line). `proxyBrowserArgs` now also passes `--test-type`, which is what suppresses
   Chromium's unsupported-flag prompt; the CA pin is dkproxy's own SPKI-scoped flag, not a blanket
   trust override. Screenshot of the launched proxy browser after the fix
   (`analysis/tmp/p40-chromium-proxybrowser.png`): no infobar, `https://example.com` loaded with the
   normal secure-site icon.

`bin/dkproxy.exe` after the fix: **243,307,520 B**, sha256
`4d2757a7e03dcdd8e5554ee8735767e993d0d7d3d30710ed7820b5f007906a6f`. `go vet .` silent, `go test .`
ok (21.2 s), `verify-bundled-browser.cjs` → `RESULT toast=true proc=true ca=true policy=false`.

### R79 P40b release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `OK manifest lists 7 files, all sizes and sha256 match` /
`== ALL RELEASE CHECKS PASSED ==`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,307,520 | `4d2757a7e03dcdd8e5554ee8735767e993d0d7d3d30710ed7820b5f007906a6f` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,163,456 | `7c20e19601748827020d46469e6381f02ada5454bbe98bc22437db39f7aa9a23` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` (NSIS) | 224,932,189 | `1000c8acf92c3cb81e9ff119c38acb9f1ce02a0c2e49e912c2d2c6849735a062` |
| `dkproxy-0.2.0-linux-amd64` | 29,706,624 | `e9b244a53e650d229f9b6aec6ee4f68a933f197da8ee4183f502c94902eccda4` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,792,952 | `f7b831bc9123b7fa89390b39cfad64ffe6c239f09167d9bc48335900accad048` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,377,144 | `2f5930268e5c357df71d0b29145277f408c6b020aedf0cd3a0afc37c35e14037` |
| `dkproxy-0.2.0-macos-arm64.zip` | 197,783,258 | `937229062557286bd3aaf7507b2ec28084723083ea9aa71a563bddadfb95f6de` |

Upgrading from a pre-P40b build: the old unpack directory (`%LOCALAPPDATA%\dkproxy\browser\159.0.8154.112`,
Chrome for Testing, ~455 MB) is ignored from now on and can be deleted by hand.

### R79 P40c — embedded Chromium dies with dkproxy, and Burp's DOM Invader is loaded into it

**Lifetime.** Chromium windows dkproxy opens are registered (`browser_procs.go`: `trackBrowserProcess`
in `launchChromiumShell` and in `OpenProxyBrowser`, `killTrackedBrowsers` after `app.Run()` returns)
and closed when dkproxy exits — `taskkill /T /F /PID` on Windows so the renderer/GPU tree goes too.
Measured: with the app window and an "Open browser" window up (`dkproxy=1 chrome=14`), closing the
app window (`CloseMainWindow` on the app-window pid) left **`dkproxy=0 chrome=0`** and the loopback
port free — previously the "Open browser" window stayed orphaned.

**DOM Invader.** Burp Suite ships it as an MV3 Chrome extension inside its jar
(`resources/Browser/DomInvader/`, v3.5.8, 21 files). `scripts/extract-dominvader.py` (new) pulls it
out, writes `build/browser/ext/dominvader` + `build/browser/ext.zip` (+ `.sha`), `build.ps1
-EmbedBrowser` runs it (an empty zip when no Burp jar is present, so the build still works), and the
`embedbrowser` build embeds that zip (`bundledExtZip`). `browser_ext.go` (new) unpacks it once into
`<cache>/ext-<digest12>/dominvader` and both launch paths (`chromiumAppArgs`, `proxyBrowserArgs`)
append `--disable-extensions-except=<dir> --load-extension=<dir>`, so the extension loads in the app
window and in every "Open browser" window while the profile carries no other extension.

Measured on this build (`bin/dkproxy.exe` **243,849,216 B**, sha256 `78f3287ecb17d970ad18582ef4ae78e605d9aa8bb1bc26c192afc857acd89efb`):

```
chrome.exe --app=http://127.0.0.1:19299/?startup=1 … --disable-extensions-except=…\ext-ca4688fe15ec\dominvader --load-extension=…\ext-ca4688fe15ec\dominvader
chromium-profile\Default\Secure Preferences → cnaepbnflknepglldhabdljlnefffghp  path …\ext-ca4688fe15ec\dominvader
browser-profile\Default\Secure Preferences  → cnaepbnflknepglldhabdljlnefffghp  path …\ext-ca4688fe15ec\dominvader
chrome.exe --proxy-server=http://127.0.0.1:8080 … --load-extension=…\ext-ca4688fe15ec\dominvader
```

`go vet .` silent, `go test .` ok (21.4 s), including `TestExtensionArgsLoadDOMInvader`,
`TestEmbeddedExtensionUnpacksOnce` and `TestTrackedBrowserProcessesCleanedOnShutdown`.
Open DOM Invader in the proxy browser from DevTools (F12 → the DOM Invader tab) — it is the Burp
extension, loaded unpacked from your own Burp install, so the extracted files stay under the
gitignored `build/browser/ext/` and are never committed.

### R79 P40c release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `OK manifest lists 7 files, all sizes and sha256 match` /
`== ALL RELEASE CHECKS PASSED ==`. The DOM Invader zip is deterministic (fixed zip entry
timestamps: `build/browser/ext.zip` sha256 `df2617cc1cc9e934901a5d578f69f906c58bc14020b1a871b833632cc431c006`,
533,673 B), so the embedded Windows exe rebuilds byte-identically (`919cec49…` on two consecutive
builds).

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,849,216 | `919cec49e75a6ba9c08faa4d3f8eaf0d7161e67a36a7343f46a37831ecfada16` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,170,624 | `3998130fb47678a849cc755fe9ed5023505ea8f27efce0765a5f8ed79cb81724` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` (NSIS) | 225,468,672 | `4a56156ce7b65d1e9cd3c926d76253a061bf6e023fcfe0c8e58218597601f26f` |
| `dkproxy-0.2.0-linux-amd64` | 29,714,816 | `22e2a99c84627a0697d9ca8c31c1a8f55f48768cb1b9ad532259447e504a37f2` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,801,144 | `53353d940784eed66855554e31652150691389bb63f5ec8cc2987b2864f3d1ea` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,341,588 | `5483013ebd1218f61b656f4d6c44b2c91732e20c5c7ac350c574dec3c39e0aa2` |
| `dkproxy-0.2.0-macos-arm64.zip` | 197,789,511 | `eeb30fc7428d2cfa28687ade5f8cf85455c3263552a7e8370efee95e237cf762` |

Only the Windows exe embeds DOM Invader (extracted from the local Burp Suite jar at build time); the
Linux `.deb` and macOS zip carry the Chromium payload but no extension — building DOM Invader into
those needs `BURP_JAR=<path>` at packaging time on the packaging host, which is not wired yet.

### R79 P40d — DOM Invader inside the Linux and macOS packages too

The extension now ships in all three packages, and the two non-Windows packages prove it at build
time.

* **`scripts/extract-dominvader.py`** — jar lookup widened: `--jar`, `$BURP_JAR`, the Windows Burp
  install (`%LOCALAPPDATA%` **and** `/mnt/c/Users/*/AppData/Local/Programs/BurpSuite/burpsuite.jar`,
  so a WSL/Linux packaging host picks up the Windows Burp), plus macOS
  `…/Applications/Burp Suite*.app/Contents/java/app/burpsuite.jar`. When no jar is found but
  `build/browser/ext.zip` already holds `dominvader/manifest.json`, that zip is **kept** (extraction
  is not clobbered with an empty one) and re-unpacked to `--out`; `--require-extension` makes a
  packaging script fail instead of shipping a browser without the extension.
* **`scripts/package-linux-amd64.sh`** — new step 2c: extraction with `--require-extension`, unzip
  to `$STAGE/usr/lib/dkproxy/ext` → **`/usr/lib/dkproxy/ext/dominvader/manifest.json`** in the `.deb`
  (also stated in the package description), and the verify step asserts the file inside the built
  `.deb` and runs the extracted binary: `dkproxy --browser`.
* **`scripts/package-macos-arm64.sh`** — new step 2c: unzip into `dkproxy.app/Contents/Resources/ext`
  (for the app window, whose executable is `Contents/MacOS/dkproxy`) **and** to `<stage>/ext` (beside
  the standalone `dkproxy-server`); step 4 asserts
  `dkproxy.app/Contents/Resources/ext/dominvader/manifest.json` and the bundled Chromium are in the
  zip; README.txt inside the zip mentions DOM Invader and DevTools (F12 → DOM Invader tab).
* **`browser_ext.go`** — `extensionRoots()` now mirrors `bundledBrowserRoots()` per layout: macOS
  `Contents/Resources/ext[/dominvader]`, Linux `/usr/bin/dkproxy → ../lib/dkproxy/ext[/dominvader]`
  and the absolute `/usr/lib/dkproxy/ext[/dominvader]`, plus `<exe dir>/ext/dominvader` for plain
  trees and the cache copy for the Windows embed.
* **`browser_payload.go`** — `bundledBrowserRoots()` also resolves `../lib/dkproxy/{chromium,browser}`
  on non-darwin, so a package that is extracted anywhere (not just `/usr`) finds its browser;
  `dkproxy --browser` now prints a second line `dkproxy extension: <dir> [DOM Invader]` (or `none`).

Measured in `bash scripts/release.sh` (exit 0) on this machine — the WSL packaging run extracts from
`/mnt/c/Users/DK/AppData/Local/Programs/BurpSuite/burpsuite.jar`:

```
-- 2c. Burp Suite's DOM Invader extension -> /usr/lib/dkproxy/ext
extracted DOM Invader 3.5.8 from /mnt/c/Users/DK/AppData/Local/Programs/BurpSuite/burpsuite.jar: 21 files …
   extension in package: 3.5.8
   dkproxy browser: /tmp/tmp.CS7wtjugA8/usr/lib/dkproxy/chromium/chrome-linux64/chrome [bundled]
   dkproxy extension: /tmp/tmp.CS7wtjugA8/usr/lib/dkproxy/ext/dominvader [DOM Invader]
== done: …/dist/dkproxy-0.2.0-linux-amd64.deb ==
-- 2c. Burp Suite's DOM Invader extension inside the .app (+ beside dkproxy-server)
   DOM Invader 3.5.8 -> /tmp/…/macos-arm64/dkproxy.app/Contents/Resources/ext/dominvader
== done: …/dist/dkproxy-0.2.0-macos-arm64.zip ==
```

```
$ ./dist/dkproxy-0.2.0-windows-amd64.exe --browser
dkproxy browser: C:\Users\DK\AppData\Local\dkproxy\browser\159.0.8154.112-65430ada49a4\chrome-win64\chrome.exe [bundled]
dkproxy extension: C:\Users\DK\AppData\Local\dkproxy\browser\ext-df2617cc1cc9\dominvader [DOM Invader]
```

Two packaging bugs surfaced and were fixed on the way: `unzip -l "$OUT" | grep -q …` under
`set -o pipefail` reported "macOS zip is missing the DOM Invader extension" because grep's early exit
sent SIGPIPE to unzip (the listing is now captured once and matched with `case`), and the macOS
README heredoc ran `` `codesign …` `` as a command (backticks are escaped now). The plain
`dkproxy-0.2.0-linux-amd64` ELF in `dist/` is a bare binary with no browser/extension beside it —
use the `.deb` for a complete install. `ext.zip` bytes differ slightly between hosts (zlib builds),
so the Windows exe (embedded zip `df2617cc…`) and the WSL-built packages (`8080f028…`) carry
equivalent trees under different cache digests.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,849,728 | `327d9e4bba2736a69bd1708c01b5f06e0e5b707ea793df39ba57538b8c034a8f` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,172,160 | `0611b88deda465204746e050259362c8dab250cbcd3077d939fe847cd6206849` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,469,379 | `357ed49c7781a40d1a4e22446be7e235794468d3e51794b8e0e3329fb655fe4f` |
| `dkproxy-0.2.0-linux-amd64` | 29,718,912 | `f0ec47af2cd2eac282022c6acc48d5feae8d767a6e7d02eda5b2b5b06752c32b` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,801,144 | `42547016d2f81629f0702dbaac6f0e05550dd2aeaea56a2cba91be1aee6b0ef7` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,791,764 | `0d5c7fdcff1773071143960f6b20ce1f3a3eb423e34c6aa02c7c4d93b536de1a` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,319,220 | `27cefe956f8cb79fc0ddb4e1da49213a5ba9118b792b00d777dea1f1f53ad924` |

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`; `go vet .` silent,
`go test .` ok (21.2 s).

### R79 P41 — MCP server: 40 tools (Repeater delete, history search, raw send, WebSocket history)

The catalog went from 36 to **40** tools; the original ten and the R79 P18 pack are unchanged.

| tool | arguments | what it does |
| --- | --- | --- |
| `dkproxy_delete_repeater_tab` | `id` | deletes a saved Repeater tab (its `repeater_history` rows go with it) |
| `dkproxy_repeater_history` (extended) | `tabId` **optional**, `query`, `limit` (1-200) | `tabId` alone = that tab's history newest-first; `query` = case-insensitive substring over the entry URL and the stored request (host, path, headers, body) **across every tab** (`tabId` + `query` narrows to one tab); neither = error; each row now carries `tabId` and `tabTitle` |
| `dkproxy_send_raw` | `raw` (required), `scheme`, `host`, `port`, `tabId`, `note` | writes the request text **byte for byte** (duplicate or lower-case headers, a hand-set `Content-Length`, no space after the colon, bare LF, a target with spaces — nothing is normalised), reads one response and records the exchange as a flow with source `repeater` (+ the note as the Logger comment); `tabId` also logs it on that tab's history |
| `dkproxy_list_ws_messages` | `query`, `direction` (to_server\|to_client), `opcode` (text\|binary), `limit` (1-200), `offset` | WebSocket history list: id, url, host, direction, opcode, length, time, notes, 500-char payload preview + `payloadTruncated`; `total` is the filtered count so paging stays consistent |
| `dkproxy_get_ws_message` | `id`, `offset`, `limit` (100-200000) | one message in full: payload text, or base64 with `binary: true`; `totalLength` / `more` for paging |

Engine/store work behind them: `rawsend.go` (new) — `App.SendRaw(RawSendRequest)` and
`ProxyEngine.sendRawVerbatim`, modelled on `pmSendRaw`/`sendRepeaterVerbatim` (raw dial through
`dialOrigin`, TLS via `tlsClientConnUpstream` so a uTLS fingerprint profile still applies, one
`http.ReadResponse`, a server that slams the connection on a malformed request recorded as a flow
result rather than an error); `Store.SearchRepeaterHistory(tabID, query, limit)`;
`Store.SearchWSMessages(limit, offset, WSMessageFilter{Query, Direction, Opcode})` (the UI's
`ListWSMessages` now delegates to it) and `Store.GetWSMessage(id)`; App wrappers for each.

Proved live over real JSON-RPC (`bin/dkproxy-dev64.exe`, project `mcp-p41-…`, agent token from the
Agents page) — every call below `isError=false` unless noted, 40 tools in `tools/list`:

```
dkproxy_send_raw   flowId 3, status 200; the local target echoed {"dups":"one, two","lower":"keep"}
                   (the same target answered dkproxy_send_repeater with dups [] — the raw path kept them)
dkproxy_get_flow   id 3 → "source": "repeater", "note": "p41 probe raw note"
dkproxy_repeater_history {"query":"raw-needle"} → count 1, tabTitle "tab B"   (no tabId: cross-tab)
dkproxy_repeater_history {"tabId":1}            → count 1                      (per tab)
dkproxy_repeater_history {}                     → isError true ("tabId or query is required…")
dkproxy_delete_repeater_tab {id:2}              → {"deleted":true,"id":2}; get_repeater_tab → "repeater tab #2 not found"
dkproxy_list_ws_messages {"query":"ws-probe-needle"}            → count 1, total 1
dkproxy_list_ws_messages {"direction":"to_client","opcode":"binary"} → count 1, total 1
dkproxy_get_ws_message {id:1} → binary false, totalLength 33; {id:2} → binary true, payload "AAECAwQ="
dkproxy_get_ws_message {id:999999} → isError true ("websocket message #999999 not found")
```

`go vet .` silent, `go test .` ok (20.9 s) — `TestAgentToolCatalogExt` now pins 40 tools and names the
four, and `TestAgentToolsExtEndToEnd` drives each new tool over the wire (including the verbatim
header echo and both error paths). `ui-desktop-agents-extensions-smoke.cjs` updated in the same
commit: `TOOL_TOTAL = 40`, the permissions summary pin `39 of 40 allowed`, a new `mcpP41Tools` step
that saves a tab, sends a raw request with duplicate headers to a local server, searches history,
deletes the tab and reads the WebSocket listing — passing (`RESULT_JSON ok:true`, steps
`… mcpP41Tools …`).

Gaps deliberately left (state them, do not hide them): no WebSocket *replay* or interception tool
(the UI's `SendWSMessage` / WS Repeater stay UI-only), no Repeater group management over MCP (save /
update / delete / history only), and `dkproxy_send_raw` speaks HTTP/1.1 only — no HTTP/2 prior
knowledge or h2c.

### R79 P41 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `OK manifest lists 7 files, all sizes and sha256 match` /
`== ALL RELEASE CHECKS PASSED ==`. The Windows exe is byte-identical to the P41 build verified in the
122/122 audit (`717abede…`); the Linux `.deb` and macOS zip carry Chromium + DOM Invader 3.5.8 as
before (`ext.zip` on the WSL host: sha256 `8080f02858e8c8042e6649c5913e5467f22a35989c2853f9ddaa9ed75ab26eb3`).
The table below was re-checked byte for byte against `dist/SHA256SUMS.txt` and the files on disk
(7/7 sizes and sha256 identical). `scripts/build.ps1` also regenerated the Wails bindings for the new
P41 App methods — `frontend/bindings/dkproxy/{app,index,models}.js` now export `SendRaw`,
`SearchRepeaterHistory`, `SearchWSMessages`, `GetWSMessage` and the `RawSendRequest` /
`WSMessageFilter` models — and those are committed with this table.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,912,704 | `717abede32cf1c3beb3ef551ec75721e785cb74459d7b95ec8f897f6ea83f6f0` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,234,112 | `dd42aebc29212cca939036a119725a88e80ae0fc3e87edff23bc7af66ef64cc1` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,490,076 | `5fbf53fa4f7db31249c56a8cf5bfd70de4ef872d7b0f1bd7e3074067984c618c` |
| `dkproxy-0.2.0-linux-amd64` | 29,772,224 | `6ddf08ed7bf97acf56e7e4889aba037e17b95c5325397b049de34ae2aba91b0f` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,858,552 | `dd8469bb040774d144ce1881b1a8ee651f0aa98f756655f1e31473caf838e61b` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,871,136 | `5f0e61f659da1f7bb56533e3a794ec00897ef362237997ae22780ca0e9211836` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,358,304 | `a93918272419e5746bb3f6c15f1f642ddd125afd32627ec47b51a436640afdcf` |

### R79 P42 — Repeater editor keeps Content-Length in step with the body (Burp parity)

Symptom (reported with a Marriott Salesforce Aura `/s/sfsites/aura` POST): in Repeater the request
text still showed `Content-Length: 193` after the body was edited to a much longer `message={…}`
payload, and the server answered `400 Bad Request — Illegal Request`.

What was actually wrong: **only the display**. Reproduced with a raw TCP capture
(`bin/dkproxy-dev64.exe`, pre-fix) against `http://127.0.0.1:<port>`:

```
editor text:   POST /s/sfsites/aura HTTP/1.1 … Content-Length: 193   body 525 bytes
origin saw:    Content-Length: 525, body 525 bytes, method POST      (status 200)
editor text:   POST … Content-Length: 5                              body 17 bytes
origin saw:    Content-Length: 17                                    (status 200)
```

The engine already derives the length when **Update Content-Length** is on (`filterHeaders` drops
the stored header, `doUpstreamOpts` sets `req.ContentLength = len(body)`) and transmits the typed
header verbatim when it is off (`sendRepeaterVerbatim`) — so a stale›`Content-Length` in the editor
never reached the origin on the default setting; the Salesforce 400 came from the Aura request
itself, not from a length mismatch. What the editor *showed* was the gap, and it mattered on the
second path: with Update Content-Length off the text is what goes out, and the text could be stale.

The fix (frontend only, `frontend/src/main.js`):

* `MessageEditor` takes an `autoContentLength` option. When it returns true the editor (a) builds
  its draft with a Content-Length header that matches the body — body byte length, `POST/PUT/PATCH`
  with an empty body get `Content-Length: 0`, a bodyless `GET/HEAD/DELETE` carries none — and
  (b) on every input patches **only that header line** inside the textarea in place, preserving the
  caret and every other byte (`patchContentLengthText`). With the option reporting false nothing is
  touched: the header stays exactly as typed.
* The Repeater request editor passes `autoContentLength: () => rpEffectiveSettings(tab).updateContentLength`,
  so it follows the per-tab switch and the global default (Settings → Tools → Repeater).
* The input listeners now call `sync()` before redrawing the gutter/highlight, so the rewritten
  text is what the line numbers and highlighting describe.

Proved in the real UI after the rebuild (`bin/dkproxy-dev65.exe`, fresh appdata):

```
stale Content-Length: 193 + 525-byte body   → editor "Content-Length: 525", origin 525
GET (no body)                               → editor has no Content-Length line, origin none
POST typed into the raw editor, no CL line  → editor adds "Content-Length: 525", origin 525
Content-Length: 5 + 17-byte body (default)  → editor "Content-Length: 17", origin 17
```

`ui-desktop-repeater-inspector-settings-smoke.cjs` pins it: a new `contentLengthEditorAuto` step
asserts the editor header is rewritten to 11 for an 11-byte body, the on-send still sees 11 on the
wire, and the off-phase retypes `Content-Length: 5` and asserts the editor leaves it alone and the
origin receives 5 (`RESULT_JSON ok:true`, steps `… settingsRows, contentLengthEditorAuto,
contentLengthOn, contentLengthOff …`). `ui-desktop-repeater-context-settings-smoke.cjs` (GET↔POST
conversion, which sets its own Content-Length) passes unchanged.

Three other smokes expected the request text *without* a Content-Length line and were updated in
the same round (the app behaviour is the new one, the expectations were stale):
`ui-desktop-editor-hex-smoke.cjs` asserts the request text gains `Content-Length: 11` and compares
the hex view against that text (its 16-byte wrap now splits the body, so the body-hex and the final
`123 → 456` edit match across whitespace), `ui-desktop-message-editor-smoke.cjs` counts 7 gutter
lines after typing a POST (was 6), and `ui-desktop-request-menu-r49-smoke.cjs` expects the
`Content-Length: 6` line on a GET that carries a body.

Not changed (state the line): the **Intruder** request-template editor and the Proxy **Intercept**
editor do not auto-rewrite Content-Length — the setting is a Repeater setting (Burp's is under
Tools → Repeater) and those two keep the header as typed.

### R79 P42 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`. The full 122-smoke audit on the
`-tags server` build (`bin/dkproxy-dev65.exe`) reports **122/122 pass, 0 fail**
(`report/clone-r79p42-smoke-audit.log`).

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,914,752 | `6f1e12ebce3bd1c0a5e6a59bd18159bc4ef1f665a221e4b6fe309692798c4b53` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,236,160 | `2a39576e1d05b5c2a5ac4d88f3edf0822dcb488fe284f9c6083bab0a4382fe5d` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,490,861 | `9304395633c8fa1ab8da9e79e726489ea04d56b71066a0d40f3222fb36459007` |
| `dkproxy-0.2.0-linux-amd64` | 29,776,320 | `cb9cc9c12d0a0701421d4b59868b527ed7a314699801ca060549e43c7c8a45b7` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,858,552 | `c3b0fcf0164d8fdd042e309aa3d1ef1b8e7e1d0c230acc1dbf8676355cff265f` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,862,148 | `fc5a1541429f85ff91a8a04ceeb7d86f1c6f73369c5870d3d1d3056149e07349` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,359,708 | `64426d14ff1aea49ef24107452d4a64db39b82e93a65d180bd655a6ff527386f` |

### R79 P43 — Automatic backup: Burp's four options (Project → Automatic backup)

Transcribed from the attached Burp 2026.12.4 screenshot (`Project > Automatic backup`, "User
setting" badge):

> Automatic project backup saves a copy of the Burp project file periodically in the background. Use
> these settings to configure automatic project backups in Burp.
>
> ☑ Automatically back up the project every `30` minutes
> ☐ Include in-scope items only
> ☐ Show progress dialog during backups
> ☑ Delete backup file on clean shutdown of Burp

dkproxy already had an interval (R72, `AutoBackupMinutes`, default 0 = off) plus its own *Backup
now* / list / delete. This round adds the other three options and makes the interval a checkbox,
each with real backing:

| dkproxy control | id | default | behaviour |
| --- | --- | --- | --- |
| Automatically back up the project every **N** minutes | `#set-auto-backup-on` + `#set-auto-backup-min` | unticked, 0 | ticked stores ≥1 minute (30 when the field is blank — Burp's value); unticked stores 0 (off); typing 0 unticks the box; both directions live |
| Include in-scope items only | `#set-auto-backup-inscope` | off | the snapshot keeps `in_scope = 1` flows **and** the issues / organizer items / extension runs hanging off them (plus those with no flow), keeps WebSocket messages whose URL matches the project scope, and deletes every other flow / child row from the copy before it is published |
| Show progress dialog during backups | `#set-auto-backup-progress` | off | `App.BackupStatus()` (running, file, bytes, duration, error) is polled on the existing ~850 ms health gate; the UI shows an in-app modal (`#backup-progress-overlay`, `.app-dialog` card, z-index 9200) reading "Backing up project…", then "Backup saved: <file> · N KB · M ms", held ~1.6 s so a 20 ms backup is still visible |
| Delete backup file on clean shutdown of dkproxy | `#set-auto-backup-delete` | **on** | `*bool` setting `AutoBackupDeleteOnExit` (nil normalises to true, Burp's checked state); `main.go` calls `svc.CleanShutdownBackup()` after `app.Run()` returns normally (window closed / File → Quit) and after headless `--server` stops on SIGINT/SIGTERM; it removes `auto-backup.db` only — manual snapshots are untouched, and an abnormal exit never reaches that call so the file stays on disk |

Backing model (Burp's shape): the ticker now writes **one rolling file**
`<project>/backups/auto-backup.db`, overwritten on every tick via a temp file + rename, instead of a
new timestamped file each run; *Backup now* keeps writing `dkproxy-backup-<ts>.db` snapshots. The
list gains a **Type** column (`Automatic` / `Manual`) so the rolling file is distinguishable.
`CreateBackup` / `WriteAutoBackup` take `BackupOptions{InScopeOnly, InScope}`; the App fills it from
the live settings (`scopeAllows` is the same predicate the Logger scope filter uses).

Proved:

* `go test . -run 'TestAutoBackup|TestBackup'` — `TestBackupInScopeOnlyFilter` (snapshot with
  in-scope only keeps 1 of 2 flows and only the in-scope issue while the plain backup keeps both and
  the settings table survives; `App.CreateBackup` honours the live setting) and
  `TestAutoBackupRollingFileAndCleanShutdown` (one rolling file, same name after two ticks, the
  ticker writes it and no timestamped snapshot, `BackupStatus` reports auto/manual file + bytes +
  duration + running=false, clean shutdown deletes the file when on and keeps it when off, manual
  snapshots survive, `normalizeSettings` gives the checked default and keeps an explicit false).
* `ui-desktop-automatic-backup-smoke.cjs` (extended, `RESULT_JSON ok:true`): defaults of all four
  controls (`on=false, inScopeOnly=false, showProgress=false, deleteOnCleanShutdown=true`), the
  checkbox ↔ minutes link (untick → 0, tick → 30, reload keeps 30 + ticked), the Type column,
  **Include in-scope items only end to end** — scope → Exclude `*bk-out*`, two flows seeded through
  the proxy, backup taken, the snapshot file opened with `node:sqlite` and found to hold exactly the
  `/bk-in` flow — the **progress dialog** appearing with `Backup saved: dkproxy-backup-… · N KB · M ms`
  and closing again, and all four options persisting across a reload.

Gaps, stated: Burp's "User setting" badge marks Burp's user-vs-project settings scope; dkproxy
stores settings per project database, so there is no separate user-level scope to badge. Burp's
startup prompt to restore a leftover backup is not implemented — a leftover `auto-backup.db` shows
as a row in *Existing backups* and restoring is still the documented close-the-project-and-replace
step. The progress dialog is driven by polling (dkproxy has no Go→JS event channel), so a very fast
automatic (ticker) backup is reported right after it finishes rather than during.

Live proof on the shipped release exe (`bin/dkproxy.exe`, build `22752c26…`, own APPDATA): a project
whose stored settings had `autoBackupMinutes: 1` produced `projects/default/backups/auto-backup.db`
(184,320 B) within 78 s; closing the app window (`CloseMainWindow` on the Chromium window, dkproxy
exited, 0 processes left) **deleted** it; with `autoBackupDeleteOnExit: false` stored the same
sequence left the file in place after the clean exit. (The abnormal-exit case is by construction:
the deletion call sits after `app.Run()` returns normally.)

Full audit on the 122-smoke suite with `bin/dkproxy-dev67.exe` (`-tags server`, fresh appdata,
harness `127.0.0.1:19262`): **122/122 pass, 0 fail** — `report/clone-r79p43-smoke-audit.log`.

### R79 P43 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`. The Windows exe is byte-identical
to the build the clean-shutdown proof ran on (`22752c26…`).

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,937,792 | `22752c26705f154e14c9c9c52617d7f9030ec049a46066f49d3af6aa83bed358` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,259,200 | `f88c1bb93a1761db3e68fccd8b6d50e8bce92e905cd1d89e496941068ff8844d` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,498,166 | `6dd35160b5a9178e7cc3ba417f05c59d143f168613e20ebfb045c5c26128d62e` |
| `dkproxy-0.2.0-linux-amd64` | 29,796,800 | `8ac217c907314345ec5f4b796f8205418f5d2e465adcce471937344e8de43ff2` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,883,128 | `15c8d5e2534a47ef45b6596321c0529d6f6eb17424ac8070a8738a15ab4e8a18` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,854,008 | `773e506e262047eb9c37c5396c971a15ddf2c89918c059ea083f229f3d574884` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,371,749 | `c4c1ee06a35f2fc8652db7948339f8539002c6c6b739f7ca504422e62ed5ec21` |

### R79 P44 — Proxy listener: Burp's "Request handling" options + Mobile / APK proxy setup

Transcribed from the attached Burp 2026.12.4 `Edit proxy listener → Request handling` dialog:

> These settings control whether Burp redirects requests received by the listener.
> **Redirect to host** / **Redirect to port**
> ☐ **Force use of TLS**
> …supports the use of non-proxy-aware clients… **Support invisible proxying (enable only if needed)**

dkproxy has one listener, so the four options live on **Settings → Tools → Proxy** (and the Proxy
tab's Settings sub-tab) under a "Request handling" heading, with Burp's wording and defaults:

| control | id | default | what it really does |
| --- | --- | --- | --- |
| Redirect to host | `#set-proxy-redirect-host` | empty (off) | every request the listener receives is sent to this host instead of its own destination; the upstream **Host header follows the redirect target** (`doUpstreamOpts` derives it from host/port), and `host:port` typed here fills Redirect to port |
| Redirect to port | `#set-proxy-redirect-port` | 0 | 0 keeps the request's own port; out-of-range resets to 0 |
| Force use of TLS | `#set-proxy-force-tls` | off | connects to the destination with TLS even for a plain-HTTP request; a plain request to port 80 then goes to 443 unless a redirect port is set |
| Support invisible proxying (enable only if needed) | `#set-proxy-invisible` | off | accepts clients that do not speak the proxy protocol: **TLS opened straight on the listener port** is routed by SNI (or by Redirect to host when the hello carries no SNI), and a **CONNECT tunnel whose bytes are not TLS** is relayed raw instead of failing a handshake |

Implementation: `listenerRedirect()` in `proxy.go` runs at the top of `forward()` — and `forward()`
is only reached from the listener paths (`handlePlainHTTP`, `handleConnect`), so "every request
received by the listener" is exact; each redirect logs `request handling: <from> -> <to>`.
`handleInvisibleTLS()` is the CONNECT-less TLS path (`handleConn` peeks the first byte before
`http.ReadRequest`), and `tunnelRaw()` (shared with R67 TLS pass-through) is the raw relay.
Settings: `ProxyRedirectHost`, `ProxyRedirectPort`, `ProxyForceTLS`, `ProxyInvisible` +
`normalizeSettings` (host trimmed/lowercased, `host:port` split, port clamped).

#### Mobile / APK proxy settings (F-217 from the original plan)

The original plan listed mobile testing as *"device/emulator proxy config, LAN listener, CA install,
pinning caveats"* — documentation in Burp, deferred to P6. It is now a page,
**Settings → Tools → Mobile / APK**, that works from the live instance instead of placeholders
(`mobile_apk.go`: `App.GetProxyNetworkInfo`, `App.GetMobileSetup`, `App.WriteDeviceCACert`):

* **Listener the device connects to** — the address actually in use (`127.0.0.1:18080` on this host),
  an explicit *loopback only, devices cannot reach it* warning while it is bound to 127.0.0.1, the
  emulator alias `10.0.2.2:<port>`, and a **Listen on all interfaces (0.0.0.0)** checkbox that saves
  `proxyHost` and rebinds the listener through the existing SaveSettings restart path (LAN `ip:port`
  rows appear once it is bound to 0.0.0.0 — measured `10.10.1.16:18080`, `172.18.32.1:18080`).
* **CA certificate for the device** — path, SHA-256 of the DER certificate, and the **Android
  system-store file name** (`subjectHashOld` = MD5 of the DER subject, first 4 bytes little-endian,
  i.e. OpenSSL's `x509 -subject_hash_old`; pinned in a Go test against a fixed certificate whose
  OpenSSL value is `2fe216e6`). **Write dkproxy-ca.crt for the device** writes the PEM next to the
  project CA (`<project>/ca/dkproxy-ca.crt`) with no dialog and reports the path.
* **Device setup commands** — eight copy-button cards built from those live values: set/clear the
  device proxy with `adb shell settings put global http_proxy`, the emulator alias, the user-cert
  install (Android 7+, with the network-security-config caveat), the system-cert install
  (`adb root && adb remount && adb push …/security/cacerts/<hash>.0 && chmod 644 && adb reboot`),
  the ignore-the-proxy case (`iptables -t nat … DNAT` for 80/443 + enable *Support invisible
  proxying* — the two features in this round work together), pinning (debug build / Frida — stated
  as not fixable in the proxy), and `adb reverse` for a loopback-only listener.
* **Listener request handling in force** — a one-line mirror of the four options above.

Proved:

* `go test .` ok (29.8 s) — new `proxy_listener_options_test.go` drives the real listener:
  redirect host+port reaches an origin for an **unresolvable host** with Host rewritten to the
  target and the path preserved; host-only redirect keeps the port; **Force use of TLS** turns a
  plain request to a TLS-only port into a stored `https` flow (and cannot reach it with the option
  off); redirect+forceTLS combined; invisible relative-URI request; **invisible TLS straight on the
  listener port** (forged cert for the SNI host, request delivered, refused with the option off);
  **invisible non-TLS CONNECT tunnel** relayed raw to a TCP echo (nothing comes back with the
  option off); `listenerRedirect` table and the `normalizeSettings` host/port cleaning.
  `mobile_apk_test.go`: `subjectHashOld` = OpenSSL's `2fe216e6`, `GetProxyNetworkInfo` (loopback flag,
  emulator alias, CA fingerprint = SHA-256 of the CA DER, `<hash>.0` name, 0.0.0.0 accepted),
  `WriteDeviceCACert` writes the same certificate as `dkproxy-ca.crt` (twice, no dialog) and
  `mobileSetupCommands` contain the live port/alias/file names.
* Smokes (both `RESULT_JSON ok:true`): `ui-desktop-proxy-listener-options-smoke.cjs` — the four
  controls with defaults and Burp's wording, redirect host+port reaching a local origin for
  `bk-redirect.invalid` with `Host: 127.0.0.1:<port>`, port-only redirect, invisible relative-URI
  request straight to the listener, persistence across a reload, reset back to a normal proxy.
  `ui-desktop-mobile-apk-smoke.cjs` — listener line + loopback warning + `10.0.2.2:<port>` alias,
  CA fingerprint recomputed from the PEM on the CA page matching, `.crt` written and verified on disk
  as the same certificate, 8 command cards with copy buttons and live values, the 0.0.0.0 toggle
  rebinding the listener and returning to loopback, and the handling summary.

Gaps, stated: Burp's dialog belongs to each listener and Burp can run several; dkproxy has a single
listener, so these options apply to it globally (the other tabs of Burp's dialog — Binding, Response
interception, TLS — map to existing dkproxy settings instead). Invisible proxying only routes by SNI
or Redirect to host: a CONNECT-less TLS connection with no SNI and no redirect target is closed with
an event-log line, because the original destination address is not available to the Go listener.
Raw-tunnelled (non-TLS) traffic is relayed and logged but, like TLS pass-through, is not stored as a
flow. The redirect rewrites the destination before capture, so HTTP history and scope see the
redirect target (as Burp does with the Host header it shows). The device commands are generated, not
executed — dkproxy never runs adb or iptables itself.

Full 124-smoke audit on `bin/dkproxy-dev69.exe` (`-tags server`, fresh appdata, harness
`127.0.0.1:19271`): **124/124 pass, 0 fail** (122 existing + the 2 new smokes) —
`report/clone-r79p44-smoke-audit.log`.

### R79 P44 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 243,968,512 | `f9b445c65150c95d6c69dff63f389ce80331aa6187c510eab5fe49d3e73234fd` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,290,944 | `74556fb90dd902cd87c67103ea96103f5df8fb92969e09a17bab8e964111f6c3` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,510,110 | `8ef6a80eec7e77432fc3df871d6de062753bbfdd727350932d7a1a143652eccd` |
| `dkproxy-0.2.0-linux-amd64` | 29,833,664 | `ba7f65cdf8d3d02701502152015e6ca15e2e8aa3037acb3300b14190a501f8c3` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,915,896 | `36b23981147891242b6f218de6a7a2f612e8635692629c1f4cf72647f076d7a5` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,924,596 | `ecef48edc2a67d6a87010418f1c101839addaefb637fa05f2fefa43e47ee132d` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,388,464 | `d72fbdfd8eb56736da4a5a4a837a1c0a8a21a97dc506862805d240dacb6f8c0f` |

### R79 P45 — Burp's "Edit proxy listener" dialog with tabs (Binding · Request handling · Certificate · TLS protocols · HTTP)

Burp's *Proxy settings → Proxy listeners → Edit* opens an "Edit proxy listener" dialog whose tabs are
described in the 2026.12.4 help (`desktop/settings/tools/proxy.html`):

> **Binding** — Bind to port; Bind to address (the loopback interface only / all interfaces / a
> specific local IP address). … **Request handling** — Redirect to host, Redirect to port, Force use
> of TLS, Support invisible proxying. … **Certificate** — the server TLS certificate presented to
> TLS clients: Use a self-signed certificate · Generate CA-signed per-host certificates (default) ·
> Generate a CA-signed certificate with a specific hostname · Use a custom certificate. … **TLS
> protocols** — the default protocols, or custom protocols. … **HTTP** — allow clients to use HTTP/2
> (enabled by default).

That dialog now exists in dkproxy: **Settings → Tools → Proxy → Proxy listeners** shows the listener
row (`#pl-row-addr`, status, option summary `#pl-row-options`) with an **Edit** button (`#pl-edit`)
that opens `#pl-dialog-overlay` — an in-app modal (`.app-dialog`, no native dialog) with the five
tabs, **OK** (`#pl-ok`) and **Cancel** (`#pl-cancel`; also Esc / backdrop). OK saves through
`App.SaveSettings` (the same path as the settings page), Cancel discards the draft. dkproxy has one
listener, so the dialog edits it (no Add button).

| tab | dialog controls | what it really changes |
| --- | --- | --- |
| Binding | `#pl-port`, radios `#pl-addr-loopback` / `#pl-addr-all` / `#pl-addr-specific` + `#pl-addr-ip` (filled from the machine's real addresses via `GetProxyNetworkInfo`), Burp's non-loopback warning callout | `proxyHost`/`proxyPort`; SaveSettings stops and restarts the listener (measured: all-interfaces bind reports `[::]:18081` from `net.Listener` on Windows, back to `127.0.0.1:18080` on loopback) |
| Request handling | `#pl-redirect-host`, `#pl-redirect-port`, `#pl-force-tls`, `#pl-invisible` | the P44 listener options (`listenerRedirect()` at the top of `forward()`, invisible TLS by SNI, raw tunnel) |
| Certificate | `#pl-cert-selfsigned`, `#pl-cert-perhost` (default), `#pl-cert-fixed` + `#pl-cert-hostname`, `#pl-cert-custom` + `#pl-cert-file`/`#pl-key-file` | `listenerTLSConfig()` picks the certificate: CA-signed per-host leaf (`ca.LeafTLS`), self-signed leaf (`ca.SelfSignedLeaf`, issuer == subject, **not** CA-signed), one CA-signed leaf for the configured hostname regardless of SNI (`ca.LeafTLS(hostname)`), or a PEM certificate + key pair loaded from disk (cached by path + mtime). A broken custom configuration logs `listener TLS config error …` and fails the handshake instead of silently falling back |
| TLS protocols | `#pl-tls-default` (TLS 1.2–1.3) / `#pl-tls-custom` + `#pl-tls-10` … `#pl-tls-13` | `listenerProtocolRange()` sets the MinVersion/MaxVersion of the listener's `tls.Config`; TLS 1.0/1.1 also installs the legacy CBC cipher list Go dropped from its defaults. Go takes a range, so a set is honoured as lowest..highest (stated in the page) |
| HTTP | `#pl-http2` "Allow clients to use HTTP/2" (on by default, Burp's default) | `ProxyListenerHTTP2`: the MITM `tls.Config` advertises `h2` in ALPN. When a client negotiates h2, `serveMITMH2()` hands the TIB to Go's `http.Server` over a `singleTLSConnListener`, and every request goes through `forward()` — so scope, match & replace, interception, scanning and the history are identical to HTTP/1.1 |

Proved:

* `go test .` ok (30.0 s) — new `listener_dialog_test.go`: per-host leaf is issued by the dkproxy CA
  for the SNI; self-signed mode presents a certificate whose issuer equals its subject and is **not**
  the CA; fixed-hostname mode presents `CN=fixed.example` for any SNI and is still CA-signed; custom
  mode presents exactly the configured DER; a missing custom file fails the handshake and logs;
  default protocols refuse a TLS 1.1 client and accept TLS 1.3; custom {1.1,1.2} accepts TLS 1.1
  (ECDHE-ECDSA CBC) and refuses TLS 1.3; **with HTTP/2 on a real HTTP/2 client completes a request
  through the listener (`POST … over-h2`, stored as a flow) and with it off ALPN negotiates
  `http/1.1`**; `listenerProtocolRange` / `normalizeProxyListenerProtocols` /
  `normalizeProxyListenerCertMode` / `DescribeListenerTLS` tables.
* Smoke `ui-desktop-proxy-listener-dialog-smoke.cjs` (`RESULT_JSON ok:true`, 10 steps): the
  listeners table + Edit opens the dialog with tabs exactly `Binding, Request handling, Certificate,
  TLS protocols, HTTP`; every tab's Burp controls and defaults; Request handling redirect reaching a
  local origin with Host rewritten and the row summary updating; invisible proxying via a relative
  request; **self-signed vs CA-signed certificate read off the wire with `tls.connect` over CONNECT**
  (issuer==subject for `selfsigned.example`, issuer `dkproxy CA (local)` for `perhost.example`);
  fixed hostname `CN=fixed.example` for SNI `anything.test`; custom {TLSv1.3} refusing a TLS 1.2
  client and the default accepting it again; ALPN `h2` vs `http/1.1` toggled by the HTTP tab;
  binding to all interfaces and back; Cancel discarding an edited port; persistence across a reload.
  (The P44 inline-options smoke was replaced by this one — the inline Request handling section moved
  into the dialog; the page keeps the quick-binding host/port fields the other smokes use.)

Gaps, stated: one listener only (no Add/New listener list); Burp loads a PKCS#12 `.p12` for "Use a
custom certificate" — dkproxy reads a PEM certificate and private key; TLS protocols are offered as
a min..max range because Go cannot select a non-contiguous set; HTTP/2 requests served through the
listener are buffered (no SSE streaming) and a WebSocket upgrade over an HTTP/2 connection is
answered 502 with an event-log line, so clients that need WebSockets through the proxy must use
HTTP/1.1 (turn "Allow clients to use HTTP/2" off). The dialog's values are per project, like the
rest of dkproxy's settings.

Full 124-smoke audit on `bin/dkproxy-dev71.exe` (`-tags server`, fresh appdata, harness
`127.0.0.1:19282`): **124/124 pass, 0 fail** — `report/clone-r79p45-smoke-audit.log`.

### R79 P45 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,004,864 | `8b288c8675e19b45e2288821d9cd8ea1b401850da088bea9b6e43d5482b5a1c5` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,325,760 | `230b4cb16882b9a6953dd0a43153d94de6406cc25025e8d8b55a6996a98c66cb` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,519,010 | `4a4f5eff4dc4fabddb0f9cc485d5297fe36ac04d0eaf9097d03c04a4089b1652` |
| `dkproxy-0.2.0-linux-amd64` | 29,866,624 | `28056852373a46b4bdc3225af8ad09fe8933c41bf82faecf952b852ca58a6e42` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,948,824 | `6526e8dabbba460cd60a65f87ad79a4685d5109bd7de6a32f7f9694398c67938` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,904,736 | `0348f96315e05cbaf29e61e7459a8935669f33a6ca6d8cc5a234eeadcf3b8c03` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,414,992 | `76d03e8fde6f5c1888ed0bd0973f8b893dbb9f10d367ab28588b1ed0fce95163` |

### R79 P46 — Burp's Inspector rail in HTTP history (plan T5 / H9: counted sections, Inspector | Notes tabs, gear, collapse)

Next open items of the R79 delta plan (`report/r79-burp-ui-copy-plan.md`): **T5** "add the Inspector
column (collapsible, ~260px) with the five counted rows + `Notes` tab + gear at the bottom" and
**H9** "right rail `Inspector` / `Notes` with close X, sections with counts, Protocol row, extra
`Response attributes` section removed". Burp's own capture (`analysis/tmp/burp-r79/00-target.txt`)
carries the five section titles in this order: `Request attributes`, `Request query parameters`,
`Request cookies`, `Request headers`, `Response headers`.

What changed (`frontend/src/main.js`, `frontend/src/style.css`):

* `buildInspector(flow, opts)` — the shared rail (HTTP history, Target, Logger, Organizer and
  Repeater) now renders Burp's five sections from `inspSectionRows(flow)`:
  `Request attributes` (Method, Path, **Protocol** = the captured HTTP version, Scheme, Host, Port,
  **Target IP**), `Request query parameters`, `Request cookies`, `Request headers`,
  `Response headers`. The non-Burp `Response attributes` section is gone (H9).
* Every section header carries its real item count (`.insp-count`, e.g. `Request headers 3`) —
  the badge is the number of rows in that section's table.
* `opts.rail` (HTTP history) turns the rail header into Burp's **Inspector | Notes** tab strip:
  asking for `Notes` shows the flow's note editor (`#hd-note`, now a textarea) with the
  `Highlight` select and `Save` (`#hd-save-meta`), which used to sit in a detail toolbar row
  (H8). The `×` in the rail header (H9 "close X") collapses the rail to a thin vertical
  `Inspector` strip (`#hd-insp-reopen`) and reopens it.
* The **gear** at the bottom (`#hd-insp-gear`) opens `#hd-insp-gear-pop`: a checkbox per section
  (unticking hides that section) plus `Expand all` / `Collapse all`. The hidden set and the
  collapsed flag persist in `localStorage["dkproxy.inspector.prefs"]`.
* Two pinned smokes were updated in the same commit because the note editor moved behind the Notes
  tab: `ui-desktop-history-filter-parity-smoke.cjs` clicks `#hd-insp-tab-notes` before filling
  `#hd-note`, `ui-desktop-poc-smoke.cjs` waits for `#history-detail .inspector` instead of
  `#hd-note`.

Proved:

* New smoke `ui-desktop-inspector-rail-smoke.cjs` → `RESULT_JSON ok:true`, 8 steps on a real captured
  flow: section titles exactly `Request attributes, Request query parameters, Request cookies,
  Request headers, Response headers` with no `Response attributes`; every count badge equals its
  table row count and the counts match the request actually sent (2 query params, 2 cookies, and
  3 request headers — the proxy keeps `Host` in the attributes and drops the hop-by-hop
  `Connection`, so `Cookie`, `X-One`, `X-Two` remain); `Protocol` = `HTTP/1.1` and `Target IP` =
  `127.0.0.1` in Request attributes; cookie/query/header rows carry the real values; the Notes tab
  hides the Inspector pane and saving a note + green highlight writes both to the flow's history
  row (`hl-row-green`); the gear lists 5 sections, unticks `Response headers` (section hidden, 4
  visible, still hidden after re-selecting the flow) and re-ticks it; `Collapse all` closes all 5,
  `Expand all` opens all 5; the `×` collapses the rail to `#hd-insp-reopen` and reopening restores
  it with the editors (`#hd-grid .msg-head` = 2) still beside it.
* Re-ran the nine smokes that touch the same surfaces before the audit:
  `ui-desktop-smoke`, `history-filter-parity`, `poc`, `phase2`, `repeater-inspector-settings`,
  `history-columns`, `dark-contrast`, `websocket`, `target-tree` — all PASS.
* `go test .` ok 29.2 s (no Go change in this round; the counts are pure frontend derivations).

Full smoke audit on `bin/dkproxy-dev74.exe` (`-tags server`, fresh appdata, harness
`127.0.0.1:19288`): `report/clone-r79p46-smoke-audit.log`.

Gaps, stated: the rail header is a horizontal `Inspector | Notes` tab strip, not Burp's rotated
edge labels; the Inspector is collapsible but not drag-resizable (fixed 255 px, the existing width);
the Target / Logger / Organizer rails get the same counted sections but not yet the Notes tab
(their note editing is not wired — Target T5's "Inspector column for the site map" still needs its
own `Inspector` edge rail); the `Notes` textarea is plain text (Burp's Organizer notes have a
formatting toolbar — plan item O6, still open); the gear's section visibility is per browser profile
(localStorage), not per project.

Full smoke audit on `bin/dkproxy-dev74.exe` (`-tags server`, fresh appdata, harness
`127.0.0.1:19288`): **125 total — 123 PASS on the first pass and the 2 failures PASS on re-run, 0
real failures** — `report/clone-r79p46-smoke-audit.log`. The two first-pass failures were
environmental, not P46: `param-miner` hit `net::ERR_INSUFFICIENT_RESOURCES`, and `server-mode` could
not bind because three leftover harnesses of mine held proxy fallback ports 18080-18082 (the audit
harness held 18083, and dkproxy has four fallback candidates); after killing them both PASS.

### R79 P46 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`. (First release run stopped at the
WSL step with no output — `wsl -d kali-linux` answered nothing that time; the same WSL command ran
clean by hand and the re-run completed, exit 0.)

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,011,008 | `d46059b6cfefb694883e8ca096791fb0347287cab184355effebd3884170d69d` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,332,416 | `2713be2e35af8d3a91bb54af48acf53202ca1426fc7107f1be14a5cf31884c8b` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,519,782 | `9036bea30fb1b2017f7d17dcd14bf3333df2e48cfdcfd27293d91295f41efb3a` |
| `dkproxy-0.2.0-linux-amd64` | 29,870,720 | `529665427faeef6c23352dcf0a3245f9646e916eb7f75df10fa6455664878eed` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,957,016 | `c2b6fc21c3abb8f86f9fc5b0a3c979beacce4c6eb510cdd0f4b85f7f4c111341` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,928,100 | `100701699d964f9bb68ee9c25d376c22a4d701023f7c5f1ac1703acbe3c54a2e` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,417,614 | `4285e9ff41279260feccbe55513738db52cd0a9951f0991dce9954d21317cc52` |

### R79 P47 — Burp's Comparer diff pane (plan C2 aligned diff · C5 pane footer · C7 no pane headings)

Next open items of the R79 delta plan for the Comparer (`report/r79-burp-ui-copy-plan.md`):

> **C2** aligned diff: two line-number gutters, `-`/`+` marker, red/green row bands, inline token
> highlight, horizontal scroll. **C5** pane footer: `?`, gear, prev/next, `Search`, `N differences`,
> `Only in L` / `Only in R` chips. **C7** no pane headings / instructional paragraphs (`A — left /
> original`, `B — right / modified` headings + two paragraphs).

What changed (`frontend/src/main.js`, `frontend/src/style.css`):

* **`cmpAlignedRows(lines)`** turns the Go diff stream (`equal` / `delete` / `insert`) into aligned
  side-by-side rows: a run of deletions and the insertions after it are paired one per row, each row
  carrying the original left and right line numbers, so the two sides stay in step instead of
  drifting into separate columns.
* **`paintComparerDiff()`** renders `#cmp-aligned` inside `#cmp-aligned-wrap` (horizontal scroll,
  sticky header, 46 px numeric gutters, 18 px `−`/`+` marker column, `.cmp-del` red band on the left
  side and `.cmp-add` green band on the right side, `.cmp-empty` for the side with no line).
* **Inline token highlight**: a row where both sides changed is tokenised into word and non-word
  runs and run through a word-level LCS (`cmpSplitTokens` → `cmpLCSOps` → `cmpInlineMark`), so
  `user=alice` vs `user=bob` keeps `user=` plain and wraps only `alice` in `.cmp-tok-del` and `bob`
  in `.cmp-tok-add`.
* **Footer `#cmp-diff-foot`** (C5): `#cmp-prev` / `#cmp-next` arrows cycle the differences (or the
  search highlights when a query is set, adding `.cmp-row-current` and scrolling it into view),
  `#cmp-diff-search` marks matching rows `.cmp-row-hit` and keeps `#cmp-hit-count` in step
  (`N highlights`), `#cmp-diff-count` states `N difference(s)`, and the `#cmp-chip-only-l` /
  `#cmp-chip-only-r` chips (`aria-pressed`) filter the table to lines that exist on one side only —
  both pressed shows every differing row.
* **C7** — the `A — left / original` / `B — right / modified` headings are removed from the input
  grid (the textareas keep `aria-label="Item A"` / `"Item B"`), and the result table header is
  just `# · A · # · B`.
* Words mode keeps its inline `<pre class="cmp-inline">`; hex mode is untouched; the existing
  `#cmp-summary` wording and the `.cmp-del` / `.cmp-add` / `.cmp-table` classes are unchanged so the
  older Comparer smokes still hold.

Proved:

* New smoke `ui-desktop-comparer-diff-smoke.cjs` → `RESULT_JSON ok:true`, 10 steps on a real
  comparison (`header: ok / user=alice / role=viewer / same line / tail-A / only-left-line` vs the
  `bob`/`editor`/`tail-B` variant): no pane labels left; aligned rows exactly
  `equal, change, change, equal, change, delete` (6 rows) with gutters `1,1` / `2,2` and markers
  `−`,`+`; the left-only last row shows `6` and an empty right gutter, `−` and an empty marker, and a
  `.cmp-empty` right cell; the changed line's tokens are exactly `alice` / `bob` with `user=` left
  outside the highlight; `#cmp-aligned-wrap` computes `overflow-x: auto`; footer counters
  `4 difference(s)` / `0 highlights`; Search `role` → `1 highlights` on the `role=` row and `›`
  jumps to it; arrows walk `1 → 2 → 1`; `Only in L` → `['delete']`, both chips → the 4 differing
  rows, `Only in R` alone → 0 rows, both cleared → 6 rows; semantic (JSON) mode renders through the
  same aligned table with its counter matching the rows (`1 difference(s)`).
* Re-ran the six existing Comparer smokes before the audit — `comparer-draft`, `comparer-shelf`,
  `comparer-source-filter`, `decoder-comparer`, `decoder-comparer-parity`,
  `organizer-comparer-wsfilters` — all PASS.

Gaps, stated: C1 (Burp's populated layout: left item table ~40 % + right diff pane ~60 %, keeping the
input/shelf view only for the empty state), C3 (item table with `Type Length Data` columns and per-row
L/R radios), C4 (`Text` / `Hex` / `Semantic` view tabs instead of the Mode dropdown), C6 (Burp's
toolbar: `Filter`, `Search`, copy, save, trash) and the footer's `?` help and gear are still open;
the search highlights rows rather than individual characters; the diff is line- and word-level (no
character-level intra-token diff).

Full smoke audit on `bin/dkproxy-dev76.exe` (`-tags server`, fresh appdata, harness
`127.0.0.1:19292`): **126/126 pass, 0 fail** — `report/clone-r79p47-smoke-audit.log`.

### R79 P47 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,018,176 | `d58f2c6dedf539610d2f69c8312ebd7b988dba0932d5c5b16906e62ef98ff162` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,339,072 | `69da49271f0c99b34ea71b836409be220f972c57d9650a479a4dfdddc1f474f3` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,521,559 | `4e6fffe7e86f93d7ee7f28ff2348c031c0c1a44b8e15e535f4335780b856ab81` |
| `dkproxy-0.2.0-linux-amd64` | 29,878,912 | `651c60fdfb5ea38395f7af8620761727d99b43e66b393f0c9beb6462b195892f` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,961,112 | `31b362764cd634936e660a05159c9a1822aee59a77277d6d25cc09661f233e72` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,928,116 | `266a7f9795a83784ee5a0178931263682a324332f1e73c39d5630d6d9fb7b628` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,423,489 | `75ba7801ccfb12d8dbd12c6ddcf1e7a4bfe242f47aa667ddfeb1ff7de4198a73` |

### R79 P48 — Intruder target options: "Update Host header to match target" and "Set SNI to match the Host header"

Burp's Intruder target pane has two checkboxes beside the target host/port: *Update Host header to
match target* and *Set the SNI for the TLS handshake to the same value as the Host header* (the
screenshot for this round did not arrive with the request — the two labels above are nowhere in the
repo, so the option names are taken from the request text; state which exact wording the real dialog
uses if it differs).

What changed:

* **`models.go`** — `IntruderOptions.UpdateHostHeader` (`json:"updateHostHeader,omitempty"`) and
  `IntruderOptions.SNIHostHeader` (`json:"sniHostHeader,omitempty"`), so both travel with a saved
  attack, its export/import and the Intruder MCP tools (`dkproxy_save_intruder_attack`'s description
  now names them).
* **`intruder.go`** — `applyIntruderHostOptions(&concrete, opts)` runs on every payload-filled
  request, before the request is handed to the send path:
  * *Update Host header to match target* — every `Host` header of the request is rewritten to the
    target authority from `intruderHostAuthority(scheme, host, port)`: the host name alone when the
    port is the scheme default (`http` 80 / `https` 443), otherwise `host:port`; a template with no
    `Host` header gets one.
  * *Set SNI to match the Host header* — `intruderSNIHostValue(hostValue)` reduces the request's
    `Host` header to the SNI name (port dropped, IPv6 brackets stripped) and returns it as the
    `RepeaterRequest.SNI` override the Repeater/Intruder send path already honours
    (`upstreamOptions.SNI` → `tls.Config.ServerName`), so the upstream TLS handshake and the
    certificate hostname follow the Host header instead of the dial target. A `Host` value that is
    not a plausible hostname (a space, a slash, a CR/LF) is rejected and leaves the default SNI in
    place rather than failing the handshake.
  * Neither option ever changes the dial target (`host:port` of the connection).
* **`frontend/src/main.js`** — the two checkboxes sit on the Intruder config toolbar right after the
  Protocol selector: `#it-update-host` "Update Host header to match target" and `#it-sni-host`
  "Set SNI to match the Host header" (and in the results popup's Settings pane as
  `#itw-update-host` / `#itw-sni-host`). They are part of `INTRUDER_TAB_FIELDS` (attack tabs keep
  them), load from a saved attack, and are sent in the options of every run and save.

Proved:

* `go test .` ok 23.2 s — new `intruder_host_options_test.go`:
  * `TestIntruderUpdateHostHeaderToMatchTarget` — with the option off the origin receives the
    template's own `Host`; with it on both requests carry `host:port` for a non-default port.
  * `TestIntruderUpdateHostHeaderAddsMissingHeader` — a template with no `Host` header gets the
    target authority.
  * `TestIntruderSNIFromHostHeader` — against a TLS origin that records `hello.ServerName`: with the
    option on the SNI is the Host header value the payload produced (`one.vhost.example`,
    `two.vhost.example`); with it off an IP-literal target sends no SNI extension at all; a Host
    header carrying `:8443` loses the port for the SNI.
  * `TestIntruderHostOptionsTogether` — both on: the Host header is the target authority and the SNI
    follows it (an IP literal ⇒ no SNI), the dial target unchanged.
  * `TestIntruderHostAuthorityAndSNIHelpers` — the authority table (80/443/8080/8443/0, IPv6) and the
    SNI sanitiser table (empty, host, `host:8443`, `[2001:db8::1]`, `[2001:db8::1]:8443`, a value
    with a slash, a space, an injected CR/LF), plus `applyIntruderHostOptions` rewriting an existing
    `host` header, adding a missing one, and doing nothing when both options are off.
* New smoke `ui-desktop-intruder-host-options-smoke.cjs` → `RESULT_JSON ok:true`, 6 steps, each
  against a real origin: both checkboxes present on the config toolbar with those labels and
  unchecked by default; a plain origin receives the template's `Host: localhost` with the option off
  and `localhost:<port>` with it on (and the result viewer shows the rewritten header); a TLS origin
  records SNI `alpha.vhost.test` (from the `Host: ~x~.vhost.test` payload position) with the SNI
  option on and **no** SNI (`""`) with it off; both options survive *Save attack* → reload → picking
  the saved attack.
* Seven Intruder smokes re-run before the audit — `intruder-history`, `intruder-tabs`,
  `intruder-payloads`, `intruder-side-panels`, `intruder-depth`, `intruder-run-sets`, plus the new
  one — all PASS.

Full smoke audit on `bin/dkproxy-dev77.exe` (`-tags server`, fresh appdata, harness
`127.0.0.1:19294`): `report/clone-r79p48-smoke-audit.log`.

Gaps, stated: Burp also has a *Use HTTPS* checkbox next to these (dkproxy has the Scheme selector),
and Burp's SNI option is checked together with "Update Host header"; both boxes here are independent
and can be used separately (that is what makes the Host-payload/vhost case work). The SNI override
is applied only to Intruder requests — Repeater keeps its per-tab SNI field and the proxy listener
keeps its own Certificate / TLS tab settings.

Full smoke audit on `bin/dkproxy-dev77.exe` (`-tags server`, fresh appdata, harness
`127.0.0.1:19294`): **127/127 pass, 0 fail** — `report/clone-r79p48-smoke-audit.log`.

### R79 P48 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,022,784 | `e9ffe73caa5b8e9ec0d0d1eb9a7dbac27b4339e2a000e79b11cf7d584c6e24bc` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,344,192 | `22716891803c1f99c1ff3623644cf94015a1283a1fd277d5d27248a710defb8d` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,521,872 | `2364f3fb15ece435adb70a8c21ea68ec6d727f2508d20730b7dfc87eeb5a9fdd` |
| `dkproxy-0.2.0-linux-amd64` | 29,883,008 | `e25d03e95f07d1bc48777cc4ffd6986b4607a0384e5be0637e036407b425874c` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,969,304 | `e6d52a2b7474d492b197cd2f4e229a82c2762d18e4f45dcc8618aa98c8d3bac2` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,989,960 | `ebf66187c089047cb153920274a2450cfdb274f5a73d303b6810d0e93d0ddf92` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,421,991 | `46309d066d55b672377eea0a5f9ac2599501ba4116e7cfbd1704f35806201d92` |
### R79 P48 fix — Host header / SNI options now work both ways (vhost enumeration)

Reported after trying the options against a real target: editing the request's Host header moved
the target Host/Port fields with it, so the Host header could never differ from the target (the
whole point of vhost work), and toggling "Update Host header to match target" therefore appeared to
do nothing. "Set SNI to match the Host header" had the same symptom.

Root cause (`frontend/src/main.js`, `intruderEditorChanged`): the request editor's Host header was
written back into `state.intruder.request.host` / `.port` and into the `#it-host` / `#it-port`
fields on every keystroke. `refreshRequestEditorHost` (the target→template direction) also rewrote a
Host header that carried a `~payload~` position.

Fixed:

* **The target fields are the dial target and only that.** Editing the request's Host header no
  longer touches `#it-host` / `#it-port`. The one exception keeps "paste a request, then attack it"
  working: when the target host is still empty the template's Host header fills it in.
* **A `~position~` Host header is left alone** when the target host/port changes — the
  vhost-enumeration template keeps its payload position instead of being rewritten to the target
  authority.
* **"Update Host header to match target"** — OFF sends each request's own Host header verbatim
  (a vhost, or the payload that fills `~x~.vhost.test`), ON rewrites it to the target authority.
  Both were already true in `intruder.go`; the frontend no longer hides the difference.
* **"Set SNI to match the Host header"** — OFF the TLS handshake uses the target host as SNI, ON it
  uses the request's Host header. The Host header itself is sent unchanged in both cases.

Proved (`go test .` ok 24.3 s, `intruder_host_options_vhost_test.go`):

* `TestIntruderVhostEnumerationHostPayloadWithOptionOff` — against a TLS origin: template
  `Host: ~x~.vhost.test` with payloads `one`/`two`; option off → the origin receives
  `one.vhost.test` and `two.vhost.test` (HTTP 200 each, dial target unchanged); the same template
  with the option on → both requests arrive with the target authority `host:port`.
* `TestIntruderSNIFollowsTargetWhenOptionOff` — hostname target `localhost`, `Host: vhost.test`:
  option off → ClientHello SNI `localhost` (the target); option on → SNI `vhost.test` (the Host
  header); the origin sees `Host: vhost.test` either way.

Smoke `ui-desktop-intruder-host-options-smoke.cjs` rewritten around the reported bug → 8 steps,
`RESULT_JSON ok:true`:

| step | measured |
| --- | --- |
| `optionsPresent` | both checkboxes on the config toolbar, unchecked by default |
| `hostHeaderDoesNotMoveTarget` | template `Host: vhost.test` typed → target still `{'host':'127.0.0.1','port':'<port>','scheme':'http'}` |
| `hostHeaderVerbatimWhenOff` | option off → origin received `['vhost.test','vhost.test']` |
| `updateHostHeaderToMatchTarget` | option on → origin received `['127.0.0.1:<port>','127.0.0.1:<port>']`, result viewer shows the rewritten Host |
| `hostPositionSurvivesTargetEdit` | `Host: ~x~.vhost.test` survives an `#it-port` edit |
| `sniMatchesTargetWhenOff` | TLS server saw SNI `localhost`, Host header `vhost.test` |
| `sniMatchesHostHeaderWhenOn` | TLS server saw SNI `vhost.test` |
| `persisted` | both options restored after *Save attack* → reload |

All 18 Intruder smokes re-run green on the fixed build, and the full audit on
`bin/dkproxy-dev79.exe` (`-tags server`, fresh appdata, harness `127.0.0.1:19298`):
`report/clone-r79p48fix-smoke-audit.log`.

**Result: 127/127 pass, 0 fail** — `report/clone-r79p48fix-smoke-audit.log`.

### R79 P48 fix release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==`; `sha256sum -c dist/SHA256SUMS.txt` → all 7 OK.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,022,784 | `ae9c1a6c8c5d0d8f23b6596c7f84d0411ae6ad1bb79d7742f4b06a43e780af2c` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,344,192 | `90229ce6d6dc5e916083309a8e86781b420320de1e0e1e2adc368663633cbd9e` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,521,885 | `d53beb0978b36d2df47df517b14233c3552ba57ba8171a7033ebad8c1710863a` |
| `dkproxy-0.2.0-linux-amd64` | 29,883,008 | `4b0765ab671923f91ae7f7737846fd5262640b1bfc3119cb4fbc6042a9c34ee0` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,969,304 | `54fe6fa0979b49d31077a838ca9eb346f83abc3ed09b67a139f7469ca213d36b` |
| `dkproxy-0.2.0-linux-amd64.deb` | 194,006,844 | `d8c58e4b9d5239ed377da99293929b3f9e4f75f5a8b4e502197ebce82f9a0b2c` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,420,965 | `959dddb49461400f58a33acea97a80ad1136c03926b023807f771784d7facc5a` |

### R79 P49 — Intruder sends the baseline request first, and a whitespace payload is a payload

Reported: *"When the intruder run the 1st request should be baseline request which is send as it is as
in the request template"* and *"in the payload options or list there I put space in 1st and then a,b
for 2nd and 3rd payload but the space was discarded and does not count in the payload, so if there is
space as payload in the between list somewhere don't discard or strip it."*

What changed:

* **Baseline request (`intruder.go`, `models.go`).** `planIntruder` prepends one `IntruderPlanItem`
  with `Baseline: true` as plan index 0; the worker branches on it and sends `baselineIntruderRequest`
  — the template exactly as written, payload markers (`~x~`) included, nothing substituted, no
  payload processing applied. The baseline item does not count against `MaxRequests` (that cap is on
  payload items) and it is included in `TotalRequests` ("1 + N", as Burp counts it), so a 2-payload
  sniper attack is 3 requests and a `brute_forcer ab/1..2` is 7. The result is stored as row 0 with
  `IntruderResult.Baseline` (`json:"baseline,omitempty"`) and `Payloads: []`; a `recursive_grep`
  round contributes its own baseline item but no extra baseline row, so `TotalRequests` adds one
  less per follow-up round.
* **Whitespace payloads (`frontend/src/main.js`).** The loss was in the two add-item boxes, not in
  the engine (`expandPayloadSet` always appended list values verbatim): `addItem` in the attack
  window's Payloads pane used `String(v || "").trim()` followed by `if (!val) return`, and
  `addPayloadItem` in the main pane used `inp.value.trim()` followed by `if (!v) return`. Both now
  keep the value exactly as typed and refuse only the empty string, so `" "`, `" a "` and a lone
  space between lines in the list box are real payloads — counted, sent (`%20` on the wire) and
  listed in the results table.
* **Frontend (`frontend/src/main.js`, `frontend/src/style.css`).** Row 0 renders `baseline` in the
  Payload column (`<span class="it-baseline">baseline</span>`, italic, `color: inherit` in the dark
  theme so it inherits the row colour the contrast sweep already measures); the result viewer
  header says `baseline`; `intruderSearchText`
  covers the label; and `intruderRequestCountEstimate` adds the baseline request, so the
  `Request count:` field agrees with the status bar and the popup (`3` for 2 payloads, `7` for
  cluster bomb 2×3, `17` for 16).
* **`store.go` — a crash found while re-running the smokes.** `Store.Close()` nilled `s.db`, so an
  Intruder worker finishing after a project switch panicked in `InsertFlow` on a nil `*sql.DB` (the
  dev80 harness died mid-audit and every later smoke failed with `ERR_CONNECTION_REFUSED`). `Close`
  now marks the store closed and leaves the closed handle in place: concurrent callers get the
  ordinary `sql: database is closed` error instead of a panic.

Proved:

* `go test . -count=1` → `ok dkproxy 26.887s` (`go vet .` silent) — new `intruder_baseline_test.go`:
  * `TestIntruderBaselineFirstRequestIsTemplate` — sniper with payloads `a`,`b`: results are
    `[baseline, a, b]`, the origin receives the template path `/base/~x~` and `Host: ~x~.vhost.test`
    verbatim on the first request, `Results[0].Baseline` is true, `TotalRequests == 3`.
  * `TestIntruderBaselineAppliesHostOptions` — with *Update Host header to match target* on, the
    baseline's Host is rewritten like every other request (`applyIntruderHostOptions` runs on the
    baseline too; payload processing does not).
  * `TestIntruderBaselineNotCountedAgainstMaxRequests` — `MaxRequests: 2` still plans the baseline
    plus 2 payload items (the cap is on payload items).
  * `TestIntruderSpacePayloadKept` — payloads `" "`, `a`, `b`: all three are planned and sent; the
    space goes out on the wire as `%20`, not dropped.
  * `TestIntruderBaselineIsFirstForEveryAttackType` — sniper, battering_ram, pitchfork and
    cluster_bomb all start with the baseline row and count it in `TotalRequests`.
  * Ten existing Intruder test files updated for the extra first row/result (counts and
    `Results[1:]` slicing; `payloadResults` helper in `intruder_grep_extract_test.go`).
* Smoke `scripts/ui-desktop-intruder-baseline-smoke.cjs` (new, 136 lines) → `RESULT_JSON ok:true`:

| step | measured |
| --- | --- |
| `baselineIsFirstRequest` | 2 payloads → `rows: 3`, row 1 detail request line `GET /base/~x~` (marker intact), `Request count: 3` |
| `spacePayloadFromAddBox` | typing `" "` in the "Enter a new item" box → list `["a","b"," "]`, `Payload count: 3` |
| `spacePayloadSent` | payloads `[" ","a","b"]` reach the origin as `/sp/~x~/end` (baseline), `/sp/%20/end`, `/sp/a/end`, `/sp/b/end`; `Request count: 4` |

Smoke expectations for the extra first row updated across the Intruder suite (17 files: row waits
+1, payload row index +1, `TotalRequests` +1 in status/CSV/JSON/DB assertions, the auto-selected
detail row clicked explicitly, the length-sort assertion ignores the baseline row, the processing
smoke asserts the baseline is sent verbatim as `/proc/~p~`).

Full smoke audit (`report/clone-r79p49-smoke-audit.log`, fresh appdata, harness
`bin/dkproxy-dev81.exe` on 127.0.0.1:19245, 128 smokes): first pass **127 PASS / 1 FAIL**; the one
failure was `ui-desktop-host-h2-sni-smoke.cjs`, whose Intruder hunk still asserted 2 requests and
2 origin hits for a 2-payload h2c attack and read the result viewer without selecting a row. Fixed
in the same pass (3 `request(s)`, 3 hits including the verbatim baseline `/it-h2/~p~` with
`X-Val: ~p~`, `nth(1)` clicked before the viewer, vhost authority list
`['a.vhost.test','b.vhost.test','~p~.vhost.test']`) and re-run alone against the same harness →
PASS; the origin log of that run is the baseline over HTTP/2. Effective **128 / 128**.

### R79 P49 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts OK against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-25 22:08; Wails bindings regenerated
(`IntruderResult` gains `baseline`).

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,024,832 | `acab7558a5ca6644fc411328909bbbbdbf7f72933950ea1efa9b4f46a0eaed09` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,346,752 | `f1eafec94ad865ada86ecc4716942c4c74f51882b02d181a6f734f7eb5cfabec` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,522,199 | `95bbc7a6074f952c8139cd2dfef8035b5502d307c70624f1e1b2fc2465b6fc7d` |
| `dkproxy-0.2.0-linux-amd64` | 29,887,104 | `c927ff49ad50f87a60c0fef2e35306670bb5a0fe691c23860ac8ccf254042be5` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,969,304 | `cc66137985e3a5a692e32555c68a9bff7e4614f6a3e253d1935cd012d76370dd` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,917,420 | `ea5c8aa5dd8cd9b47a6ab2ced7e9ceacabe599894885df457e7a09e05caff6a4` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,428,904 | `677e3e7e3abc838e50503820ebe6f97f657ae6c7043dd33cca55b1ece56e2786` |

### R79 P50 — the Event log is the lifecycle log, not a traffic log

Reported with a screenshot of the drawer: **Event log (357)** and every line a proxied request
(`POST https://… -> 200 (423 ms)`, `GET … -> 204 (296 ms)`), so the events the log exists for were
pushed out of its 500-line ring within seconds. *"dont put the proxy log, there should be logs of
proxy started on the port, socks proxy or any tls negotiation failure logs, extension load unload
logs, not the every request logs."*

What changed:

* **Per-request lines removed from `logEvent`** (the `p.logs` ring behind the Event log drawer and
  Dashboard → Event log): the buffered forwarder's `"%s %s -> %d (%d ms)"`, the streaming path's
  `STREAM …`, the out-of-scope `BLOCK …`, the listener request-handling redirect line, the
  `invisible proxying: TLS straight on the listener port -> host:port` per-connection line, the
  `intercept … held` line, the shared sender's per-send line (Repeater / Intruder), Repeater group
  sends (`repeater(single) …`), the verbatim Content-Length sends, the TLS pass-through
  "tunneling … (no decryption)" line, WebSocket `connected` / `closed`, `ws intercept held/dropped`,
  per-frame `ws <dir> <op> <url>` and the WS Repeater `session opened/closed` lines. Traffic stays
  where it belongs: Proxy → HTTP history, Logger, the WebSocket history tab, Repeater tabs.
* **Listener start now names the port it actually bound** — `proxy listening on http://<bound>
  (HTTP proxy + HTTPS CONNECT)` (was the *requested* addr, so port 0 logged `:0`), immediately
  followed by the upstream proxy state in force: one `upstream …` line per enabled rule or
  `upstream proxy: none — connections go direct`. A **SOCKS5** rule is labelled as such:
  `upstream SOCKS5 proxy 10.10.1.22:1080 for all hosts, auth configured` (the password is never
  printed; a disabled rule is not logged as in force).
* **Changing the upstream proxy / SOCKS5 configuration is logged** (`UpdateSettings` compares the
  effective rule set — protocol, destination, host, port, credentials-present — and logs the new
  state only when it really changed), so saving Settings → Network → Connections puts the SOCKS5
  proxy in the log without a restart.
* **TLS negotiation failures name host:port** — `TLS MITM handshake failed for 127.0.0.1:54154:
  tls: first record does not look like a TLS handshake` (was the certificate host alone, so two
  targets on different ports could not be told apart). The existing `listener TLS config error`,
  `TLS pass through dial … failed`, `TLS pass through: automatically added … after client TLS
  negotiation failure`, mTLS client-certificate and WebSocket TLS/handshake failures stay.
* **Extension load / unload are logged** — `logExtensionLifecycle` diffs the runtime's loaded set
  before and after each reload, so creating, enabling, disabling, editing, deleting, installing a
  Store template and pressing *Reload* each produce exactly one line:
  `extension created: evt-log-ext (script, javascript)` → `extension loaded: evt-log-ext (hooks:
  onRequest)` → `extension unloaded: evt-log-ext` → `extension deleted: evt-log-ext (script)`,
  plus `extension failed to load: <name> — <error>` (once per distinct error) and
  `extensions reloaded: N loaded`. Project open reloads through the same path, so the extensions
  that were loaded at startup are in the log too.
* **UI copy states the contract**: the `#dock-logs` tooltip, the drawer's empty state and the
  Dashboard → Event log toolbar/empty state say the log carries listener / upstream SOCKS5 / TLS /
  extension lifecycle events and that requests live in Proxy → HTTP history and Logger.

Proved — `go test . -count=1` → `ok dkproxy 23.856s` (`go vet .` silent), new `event_log_test.go`:

| test | measured |
| --- | --- |
| `TestEventLogLogsListenerStartWithPort` | start on port 0 logs the bound address `127.0.0.1:<port>` + `(HTTP proxy + HTTPS CONNECT)` and `upstream proxy: none` |
| `TestEventLogHasNoPerRequestTraffic` | 3 proxied GETs + a Repeater send: no line contains ` -> 200`, the request path, `STREAM`, `BLOCK`, `request handling:`, `intercept ` or `repeater(single)`; the listener line is still there |
| `TestEventLogRecordsUpstreamSocksProxy` | `upstream SOCKS5 proxy 10.10.1.22:1080 for all hosts, auth configured`, `upstream HTTP proxy 127.0.0.1:3128 for *.example.test`, a disabled rule not logged, the password never logged; turning rules off logs `upstream proxy: none`, an unchanged save logs nothing |
| `TestEventLogRecordsTLSHandshakeFailure` | CONNECT to a TLS origin then plain junk → `TLS MITM handshake failed for 127.0.0.1:<port>: tls: first record does not look like a TLS handshake` |
| `TestEventLogExtensionLoadUnload` | create → `extension created` + `extension loaded … (hooks: onRequest)`; disable → `extension unloaded`; re-enable → `extension loaded` again; *Reload* → `extensions reloaded: 1 loaded`; a throwing script → `extension failed to load` once; delete → `extension deleted`; template install → `extension installed` |
| `TestLogExtensionLifecycleDiff` | diff of before/after sets: reloaded / loaded / failed / unloaded lines, an unchanged load error stays silent, exactly 4 lines |

Smoke `scripts/ui-desktop-event-log-smoke.cjs` (new) → `RESULT_JSON ok:true`:

| step | measured |
| --- | --- |
| `listenerStartLogged` | `09:39:55  proxy listening on http://127.0.0.1:8080 (HTTP proxy + HTTPS CONNECT)` + `upstream proxy: none — connections go direct` |
| `trafficAddsNoEvents` | after Clear, 3 proxied GETs and a Repeater send (`originHits: ["/evt-probe-0","/evt-probe-1","/evt-probe-2","/evt-probe-rep"]`) the Event log is still empty — zero traffic-shaped lines |
| `tlsFailureLogged` | `CONNECT` 200 then junk → `TLS MITM handshake failed for 127.0.0.1:54154: tls: first record does not look like a TLS handshake` |
| `socksProxyLogged` | SOCKS5 rule saved in Settings → Network → Connections: `upstream SOCKS5 proxy 10.10.1.22:1080 for all hosts, auth configured`, password not logged |
| `socksProxyOffLogged` | unticking the rule → `upstream proxy: none — connections go direct` |
| `extensionLoadLogged` | `extension created: evt-log-ext (script, javascript)` + `extension loaded: evt-log-ext (hooks: onRequest)` |
| `extensionUnloadLogged` | untick Enabled → `extension unloaded: evt-log-ext` |
| `extensionDeleteLogged` | Delete → `extension deleted: evt-log-ext (script)` |
| `lifecycleOnly` | 7 events at the end, none request-shaped |

Full smoke audit (`report/clone-r79p50-smoke-audit.log`, fresh appdata, harness
`bin/dkproxy-dev82.exe` on 127.0.0.1:19245, 129 smokes): **129 PASS / 0 FAIL**. Everything that
touches the log still passes — `ui-desktop-port-fallback-smoke.cjs` (fallback line in the drawer),
`ui-desktop-scan-wizard-smoke.cjs` (Dashboard event log), the four Extensions smokes, the four
WebSocket smokes and `ui-desktop-upstream-socks-dns-smoke.cjs`.

### R79 P50 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts OK against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-26 10:16.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,034,560 | `1040c4dba32d74446ca61650d83ce4cc02a14346ca1973f55bf0166a7b95f0d9` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,355,968 | `07a6b523711eece595dba721b5872460afdbf669e7c7690a57084d46956ec174` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,526,287 | `978cbf30e2a60f808b6a4910920ff4d8719bf9cadc7abbc81f03366adcf65afd` |
| `dkproxy-0.2.0-linux-amd64` | 29,899,392 | `a6c0c63678e31bfb21e58917155e1ff51db6d5ef099ac4f34fa647bf7c808d7b` |
| `dkproxy-0.2.0-linux-amd64-server` | 28,981,592 | `cf6bb67157eb5187d0384893225524f8abdfb94df534cb48af82e26f0f33476b` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,973,204 | `222c3867c2dd8563afa3a37d000118553e9e6f9ef5f406c6d7d611140b2dbb93` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,429,608 | `37043a228353d0f7f28c37f931eed342eddab765631b030b0344249400bd2ffe` |

### R79 P51 — global settings, per-project overrides, and Project › Collaborator

Reported with two Burp screenshots: *"For each proxy settings network settings project settings there
should be option for the override the options for this project only … every project should have that,
all the settings except the scope should be globally same for every new or temp project … For the
collaborator settings there should be option same as attached."*

**The model is now Burp's.** Every setting is a user-level value shared by every project — new,
temporary or existing — stored once in `<config dir>/dkproxy/settings.json`. The one exception is the
target scope, which is always per project. A project can opt out of the shared value section by
section with **"Override options for this project only"**, exactly like Burp's Network › Connections
panels.

* **Global by default.** `settings_global.go` holds the section table (`settingsSectionDefs`: 16
  sections, e.g. `proxy`, `repeater-tools`, `conn-timeouts`, `conn-upstream`, `conn-socks`,
  `network-dns`, `network-tls`, `network-http`, `tools-comparer`, `tools-sequencer`, `display`,
  `message-editor`, `performance`, `project-logging`, `project-backup`, `network-http`), the global
  file read/write, and the merge/split:
  `mergeSettings(global, projectRow, overridden)` = global with the project's scope fields and each
  overridden section replaced by the project's copy.
  `splitSettingsWrite` puts an edited payload back: scope + overridden sections → the project row,
  everything else → the global file.
* **The project database keeps only what it owns.** `settings` now holds just the scope fields and
  the overridden sections' fields (writeProjectSettings projects the struct to the owned JSON keys),
  plus `settingsSections` = the overridden section ids. A stale copy of a global value can no longer
  be read back.
* **Migration.** A project whose row still holds the old full Settings JSON is converted on open:
  scope stays with the project, the other fields seed the shared file the first time it is created
  (so an existing user's configuration survives), and the project then inherits the global values.
  Idempotent (`migrateLegacyProjectSettings`).
* **`App.SaveSettings` splits, `App.SetSettingsSectionOverride(section, on)` ticks the box.** Ticking
  copies the values currently in force into the project, so behaviour does not change until the
  section is edited; unticking drops the project's copy and the global value applies again. Engine
  self-edits (the TLS pass-through rule added after a handshake failure) go through the same split
  (`persistSettingsSplit`). New bindings: `GetSettingsSections`, `SetSettingsSectionOverride`.
* **New SOCKS proxy section** (Burp's third panel on that page — real backing, not a checkbox):
  `SocksProxyEnabled/Host/Port/UseForDNS/Username/Password`, wired into `proxyForURL`
  (`socks5h://` with "use for DNS lookups" ticked, `socks5://` without) and `dialOrigin` for the raw
  paths (Repeater verbatim sends, WebSocket dials, TLS pass-through), with a local resolve when the
  DNS option is off. While it is on it takes precedence over the upstream proxy rules. The page's
  stale "SOCKS proxies are not supported in this build" note is gone.
* **UI.** An override bar on every overridable settings page (one per section on Network ›
  Connections: Timeouts / Upstream proxy servers / SOCKS proxy), stating whether the value is global
  or overridden for this project; the Scope page deliberately has none.
* **Project › Collaborator** (new settings page, Burp's layout): *Use a private Collaborator server*,
  *Server location* (hostname, e.g. `x9.to`), *Poll over unencrypted HTTP*, poll interval and *Run
  health check*. Backing in `burpcollab.go`: `usePrivate` / `serverLocation` / `pollOverHTTP` persist
  per project, a private location `<loc>` makes the payload domain `<loc>` and the poll host
  `polling.<loc>`, and the health check polls the configured server for this project's session key
  and reports what came back (a JSON `responses` array = OK; an HTML page = wrong server location;
  HTTP status / connection errors otherwise). Bindings: `GetCollabServerConfig`,
  `SaveCollabServerConfig`, `RunCollabHealthCheck`.

Recorded gaps: **Platform authentication** (Burp's first panel in that screenshot) does not exist in
dkproxy, so it has no override box; Match & Replace, Param Miner and the streaming rules stay
global-only (no settings page to host a section); the Collaborator page covers the private-server
choice, location, poll scheme and health check, not Burp's per-project "include server location" or
custom poll host (the Collaborator tab's own fields still write those).

Proved — `go test . -count=1` → `ok dkproxy 24.559s` (`go vet .` silent, `gofmt` clean). New
`settings_global_test.go` and `collab_server_test.go`, plus `main_test.go` `TestMain` pointing
APPDATA/XDG at a throwaway dir so no test can touch the real global settings file:

| test | measured |
| --- | --- |
| `TestSettingsSectionPartition` | every Settings field is owned exactly once (scope / one section / global-only); no scope field inside a section; no stale field names |
| `TestGlobalSettingsAreSharedByEveryProject` | an edit lands in `settings.json` and not in the project row; a new project inherits it (connect 42, response 77, Repeater Content-Length default false) |
| `TestProjectOverrideKeepsEditsLocal` | ticking `conn-upstream` changes nothing until edited; the edit stays in the project row, the global file keeps no rule; a global edit to another section still goes global; another project sees neither the override nor a leak; unticking reverts and the copy is gone; unknown section refused |
| `TestScopeIsAlwaysPerProject` | the scope never reaches `settings.json`, stays in the project row, and another project starts empty |
| `TestLegacyProjectSettingsMigration` | full-Settings legacy row → global file seeded (12 s connect timeout, rule 10.0.0.5:3128), scope kept with the project, row holds no global key, idempotent |
| `TestSocksProxySectionRoutesEveryPath` | `proxyForURL` = socks5h://127.0.0.1:<port>; transport + `dialOrigin` both tunnelled (proxy saw `origin.test:80`); an upstream rule does not take over; with DNS-off, socks5:// + the resolved IP (`127.0.0.1:<port>`); section off → direct |
| `TestNormalizeSocksProxySection` | section switches itself off without a usable host:port, port 70000 dropped, "use for DNS" defaults on |
| `TestCollabServerConfigDefaultsToPublicServer` | oastify.com / polling.oastify.com / https, poll-over-HTTP off |
| `TestCollabPrivateServerLocationDerivesDomainAndPoll` | `" X9.to. "` → location `x9.to`, domain `x9.to`, poll host `polling.x9.to`, scheme http, interval 7; persisted per project; payload host ends `.x9.to`; state carries the options; back to public resets domain/poll; `https://x9.to/poll`, `x9.to:8080`, `x9`, `  ` refused without changing the config |
| `TestCollabHealthCheck` | working server → OK/200/"answered the poll API" + poll URL; HTML answer → "HTML page, not the Collaborator poll API"; 502 → "HTTP 502"; unreachable → "could not connect" |
| `TestCollabPollUsesUnencryptedHTTPOption` | poll-over-HTTP on → scheme http, request hits `/burpresults` on the configured host |

Smoke `scripts/ui-desktop-settings-overrides-smoke.cjs` (new) → `RESULT_JSON ok:true`, 11 steps:

| step | measured |
| --- | --- |
| `overrideBars` | Connections shows `conn-socks`, `conn-timeouts`, `conn-upstream` (all unticked); network-dns / network-tls / proxy / project-logging / display / message-editor each show one; the scope page shows none |
| `globalSettingInherited` | connect timeout 51 set in project A is there in brand-new project B, which has 0 upstream rules |
| `projectOverrideStored` | `conn-upstream` ticked in A → rule 10.10.1.8:6005 kept in A's row |
| `overrideIsolated` | project C: 0 rules, still 51, 0 overrides |
| `scopeAlwaysPerProject` | A `https://a-only.test/*`, C empty |
| `untickRevertsToGlobal` | untick → 0 rules |
| `socksSectionRoutes` | SOCKS section on (127.0.0.1:<mock>, DNS ticked) → proxied GET 200 and the mock SOCKS5 proxy saw the CONNECT target |
| `collabPrivateServer` | location `x9.to` + poll-over-HTTP + interval 7 saved, page shows `polling.x9.to`; ticking the box with no location refused in-page (`hostname` toast, box reverts) |
| `collabPerProject` | project B still on the public server with an empty location |
| `collabHealthCheck` | `Collaborator server polling.x9.to answered the poll API (0 interaction(s) for this session) · HTTP 200 · http://polling.x9.to/burpresults?biid=...` |
| `collabBackToPublic` | untick → back on polling.oastify.com |

Full smoke audit (`report/clone-r79p51-smoke-audit.log`, fresh appdata, `bin/dkproxy-dev87.exe` on
127.0.0.1:19245, **130 smokes**): **129 PASS / 1 FAIL**, the one failure being
`ui-desktop-request-menu-r49-smoke.cjs` asserting the pinned Project settings nav list — Project ›
Collaborator is a new page in that group. The pin is updated in this commit and that smoke re-ran
standalone → `ok:true`, so the effective tally is **130 / 0**.

Note on isolation: settings are global now, so the audit deletes the shared
`<appdata>/dkproxy/settings.json` between smokes. Before P51 each project carried its own settings
row, so a smoke's settings edits could not reach the next smoke; without the reset an earlier smoke's
conditional-interception rules and master switches stayed in force for every later project (the first
audit of this build failed six smokes exactly that way — `ui-desktop-footer-intercepts-smoke.cjs`
could no longer hold a request because `ui-desktop-conditional-intercept-smoke.cjs` had left a
request-rule filter in the shared file). The reset is recorded in the audit log's header line.

### R79 P51 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-26 11:39.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,111,360 | `fc1fbb04d76532c49d5ae3a53927e08aa93e714ccd04ddc15b3adf809bc72ce7` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,433,280 | `1228732868ca8626bfc2cf474f106af2e11f77d8d2374a80d67e9628696b4d54` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,551,885 | `01abfa6ad11099e00be160b4fa65bcbffb9411b230e8a41834c29b2e8927069d` |
| `dkproxy-0.2.0-linux-amd64` | 29,972,128 | `b163c06e56057a025e540d0bb75397e7d9504a3e69a6d210179163020ba991e5` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,054,328 | `e5b7bf3e2e1d9c9a07783818deecb72bcf5651272704a98d14cf9346b68fae91` |
| `dkproxy-0.2.0-linux-amd64.deb` | 194,008,316 | `63734705e8ed67df638d427172dd9a2c0798cf0412322f5421b1026606c49b35` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,471,987 | `79c20265e2666ea5217de06bf0459aabb335e9d11c95ab5f23c520358f6080b8` |

### R79 P52 — the message-editor toolbar: hide common headers, line wrap, non-printables, editor menu

Reported with a Burp screenshot of the four controls at the right end of the Pretty / Raw / Hex tab
row: *"In the proxy tab's request response table and repeater organizer add the following buttons
with functions as shown in attached image which are 1st Hide/unhide common http headers like
Accept-encoding, accept-language, Sec-Fetch-Site etc which are standard browser headers., 2nd button
is for Disable/enable line Wrapping, 3rd button is to show/hide non printable characters and 4th
button is open the context menu same as right click, Implement this."*

**Where they sit.** `MessageEditor.render()` now emits `<span class="msg-opts">` after the `Find`
button in `.msg-head`: `data-msgopt="hideHeaders"` (`Hdrs`), `wrap` (`↩`), `nonPrint` (`␍`) and
`menu` (`☰`), each with `aria-pressed` and a tooltip. Because every message pane is a
`MessageEditor`, one change covers the Proxy tab's HTTP-history request/response panes, Repeater,
and also Intercept, Intruder, Logger, Organizer and Target.

* **1 — Hide / unhide common HTTP headers.** `MSG_COMMON_HEADERS` is the standard browser header set
  (accept, accept-encoding, accept-language, accept-charset, cache-control, pragma, connection,
  keep-alive, te, dnt, priority, upgrade-insecure-requests, user-agent, sec-fetch-dest/mode/site/user,
  sec-ch-ua plus its arch / bitness / full-version / mobile / model / platform / platform-version
  variants). It is **display-only**: `msgHideCommonHeaderLines()` drops those lines from the text the
  pane shows and records each one with its header index; `sync()` puts them back through
  `msgInsertHiddenHeaders()` before parsing, so editing a message with the toggle on cannot drop a
  header. The tooltip grows a count and names them (`5 hidden in this message (Accept-Encoding,
  Accept-Language, Sec-Fetch-Mode, …)`). Host, Cookie, Authorization, Origin, Referer, Content-Type
  and Content-Length are deliberately never hidden.
* **2 — Line wrapping on / off.** The button flips the existing global `editorWrapText` setting
  (`App.SaveSettings` → `applyEditorPreferences()` → `body.editor-wrap-off`), so it is the same state
  as Settings → User interface → Message editor → "Wrap text in message editors"; the button and the
  settings checkbox always agree (`applyEditorPreferences()` re-syncs every wrap button).
* **3 — Show / hide non-printable characters.** `msgShowNonPrintable()` draws LF as `␊`, CR as `␍`
  and other C0 control characters (tab excepted) as `␀`-`␟`; `msgHideNonPrintable()` is the exact
  inverse used by `sync()`. Display-only like (1).
* **4 — Editor options (same as right-click).** `openMessagePaneMenu(ed, x, y)` is now the single
  entry point for a message pane's `#ctx-menu`, called by the right-click handler **and** by the
  `menu` button (opened at the button's bottom-left). A response pane opens the flow's request menu
  as well — `draftFromFlowResponse()` carries `flowReq` so `requestContextItems()` has a request to
  act on; in Repeater the tab's request is used, whichever pane was clicked.
* The two display prefs are sticky in `localStorage["dkproxy.msgview.v1"]`, so a fresh pane after a
  reload starts the way the last pane was left (the wrap button keeps following the setting).

Recorded limits: (1) and (3) reshape the Pretty and Raw text views only — Hex, Render and Notes are
unchanged; `Find` searches the text as displayed (search for text without the hidden headers while
the toggle is on); while non-printables are on the live Content-Length line rewrite
(`patchContentLengthText`) is skipped because the textarea holds no line breaks — the draft still
sends the right Content-Length through `withAutoContentLength`.

Proved — `go test . -count=1` → `ok dkproxy 27.692s`, `go vet .` silent, `gofmt -l *.go` empty. New
smoke `scripts/ui-desktop-message-editor-toolbar-smoke.cjs` (origin echo on 127.0.0.1:19897) →
`RESULT_JSON ok:true`, 7 steps, 0 console/page errors:

| step | measured |
| --- | --- |
| `toolbarButtons` | both history panes: `["hideHeaders","wrap","nonPrint","menu"]`, aria-pressed `false/true/false`, all four tooltips present |
| `hideCommonHeaders` | request text 10 lines → 5 lines (start line + Host + X-Keep + blank); Accept-Encoding / Accept-Language / Sec-Fetch-Site / Sec-Fetch-Mode / User-Agent gone, Host and X-Keep kept, response pane untouched; unhide restored the message byte-for-byte; tooltip `5 hidden in this message (Accept-Encoding, Accept-Language, Sec-Fetch-Mode, Sec-Fetch…)` |
| `wrapToggle` | request Pretty `white-space` pre-wrap → `pre` + `body.editor-wrap-off` + button `aria-pressed=false`; Settings → Message editor checkbox read back unchecked; ticking the checkbox restored pre-wrap and the button |
| `nonPrintable` | 11-line request drawn as one line starting `GET /p52-repeater HTTP/1.1␊Host: …` (284 glyphs), toggling off restored the text exactly |
| `displayOnlySend` | Repeater send with hide + non-printables **both on**: the origin received accept-encoding, accept-language, sec-fetch-site, sec-fetch-mode, user-agent and x-keep byte-identical (Host `127.0.0.1:19897`); message text restored afterwards |
| `contextMenuButton` | Repeater: 35 request-menu items, identical list on right-click, menu placed under the button (`left 553`, `top 243` vs button bottom `241`); history response pane: 13 items |
| `prefsSticky` | `localStorage dkproxy.msgview.v1 = {"hideHeaders":true,"nonPrint":false}`; after a reload a fresh history pane started with hide pressed and Accept-Encoding gone |

Full smoke audit (`report/clone-r79p52-smoke-audit.log`, fresh appdata, `bin/dkproxy-dev88.exe` on
127.0.0.1:19245, **131 smokes**): **131 PASS / 0 FAIL** (`# total=131 failed=0 - 2026-12-27 11:42`).

### R79 P52 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 11:48. The shipped Windows binaries carry this
round's UI (`grep -c "Hide / unhide common HTTP headers"` → 1 in `bin/dkproxy.exe`,
`bin/dkproxy-server.exe` and `dist/dkproxy-0.2.0-windows-amd64.exe`), `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,116,992 | `bc08d1edc2506dbca1237e8c7fa87929b81bc330f03ddfbb2da49c63b28d75f6` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,438,912 | `bdba509c35f79345ed05753af16ca9c8af5be76895f4b51fc8d16b9bb97b979c` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,553,948 | `945ec47db7d703dab6a14bb52148cb667b7d34bf87e893d95f3fb3c0124b957f` |
| `dkproxy-0.2.0-linux-amd64` | 29,976,224 | `2565bc088b8e3af27a9bd2cd662c0c3ee6e8905030b20bc6a84ad546751431f9` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,062,520 | `4f1d119b01e739d8af6d06b6a0a5fb0c91ed31b1e3b62a6d04ce4c892ecc2147` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,989,488 | `e4be5fa9e1fe59a4b499c4475d730c4c443c8a8b387db12d375f2ca66f2b67b9` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,476,930 | `f1cf5ac5dfcf9c625d56fe784954ad0e20006881be232df336468535b8b5891b` |

### R79 P53 — Burp's message search bar (all matches highlighted while typing) + the history detail box removed

Reported with two screenshots: *"Remove the Box and its content which shows the 1st line of the
request eg POST /Endpoint?param=valie etc … In the request/response table on whole suite,
proxy/repeater/organizer/logger/ etc intruder result there should be the Search filter like this …
we do have implemented the search in the request/response tables but that will not auto-highlight all
the when we type so remove that and implement this new as shown in the image with options, also same
shortcut ctrl+s works for the search, but when anything matched while we search it will automatically
highlight in the request/response corresponding tables or box."*

**The history detail toolbar box is gone.** `renderHistoryDetail` no longer emits the
`.detail-toolbar` with the `#472 · POST https://…` meta line (the request's first line, as in the
screenshot) and the `Right-click a flow row …` hint; the request/response panes sit directly under
the history table, and only a flow with an error still shows its error badge row. Every action stays
in the flow row context menu. (`ui-desktop-phase-d-chrome-smoke.cjs` now pins
`toolbars/metas/hint === 0` in `#history-detail`.)

**The old Find UI is replaced by Burp's search bar.** The `Find` button in the editor header and the
top `.msg-find` bar (`1/7` counter, `Aa`, `×`) are removed. Every `MessageEditor` — so the Proxy
tab's HTTP-history request/response panes, Repeater, Logger, Organizer, Intruder (template and
results detail), Intercept and Target — now renders, under the Pretty/Raw message text:

`?` help popover · gear (options popover: **Case sensitive**, **Regex**, **Auto-scroll to match when
text changes**) · `‹` previous · `›` next · **Search** field (placeholder `Search`, magnifier glyph) ·
**`N highlights`** counter — exactly the controls in the screenshot.

* **All matches are highlighted at once while you type.** `paintOverlay()` rebuilds the syntax
  overlay from the message text and `markSearchMatches()` walks its text nodes wrapping every match
  in `<mark class="msg-hit">`; the current match is `.cur` (orange `rgb(255, 158, 61)` vs yellow
  `rgb(255, 229, 138)`). While a query is active the pane carries `.search-on` and the textarea text
  goes transparent so the marked overlay shows through; clicking into the message to edit makes the
  text opaque again (marks hide while the caret is in the text).
* **Counter** = `N highlights` (`1 highlight` for one) with `data-count` / `data-index` for
  automation; a bad regex reads `invalid regex` (count 0, class `err`) instead of throwing.
* **Options.** `Case sensitive` starts from the existing *Settings → User interface → Message editor
  → Case-sensitive search by default* checkbox (the gear's option is the same state); `Regex` off;
  `Auto-scroll to match when text changes` **on** by default (the Burp screenshot had it unchecked —
  `?`/gear toggles it, and with it off typing leaves the scroll position alone while the marks and
  the counter still update).
* **Prev/next.** `‹` `›`, `Enter` / `Shift+Enter` in the field, and the existing hotkeys
  **Ctrl+Period** / **Ctrl+Comma**. Stepping wraps and scrolls the current match to the middle of
  the pane (`mark.cur.offsetTop`). **Ctrl+S** (Hotkeys → *Search in editor*) focuses and selects the
  field — from Hex / Render / Notes it switches the pane to Raw first; a short single-line selection
  in the message seeds an empty query. **Esc** closes an open popover, else clears the query (marks,
  counter, `.search-on`) and returns focus to the message.
* Both popovers close on any click outside that pane's search bar. The bar is a child of `.msg-pane`
  (not `.msg-body`) so the `position: absolute` popovers are not clipped by the pane's overflow.
* The Settings → Message editor copy now describes the bar and its shortcuts.

Recorded limits: the search runs over the **displayed** text — with P52's *hide common headers* on
the hidden header lines are not searchable, and with *non-printable characters* on the line feeds
are `␊`; Hex, Render and Notes views have no search bar; highlights are drawn in the syntax overlay,
so they are hidden while the caret is in the textarea (the counter, prev/next and scrolling keep
working); auto-scroll defaults **on** where the screenshot shows it unchecked.

Proved — `go test . -count=1` → `ok dkproxy 27.986s`, `go vet .` silent, `gofmt -l *.go` empty. New
smoke `scripts/ui-desktop-message-search-smoke.cjs` (300-line text origin on 127.0.0.1:19899) →
`RESULT_JSON ok:true`, 8 steps, 0 console/page errors:

| step | measured |
| --- | --- |
| `searchBarLayout` | 2 history panes, control order `? · ⚙ · (opts) · (help) · ‹ · › · field · counter`, placeholder `Search`, counter `0 highlights`, options exactly `Case sensitive` / `Regex` / `Auto-scroll to match when text changes`, `autoScrollDefault: true`, help text names Ctrl+S and Ctrl+Period |
| `liveHighlights` | typing `need` then `le`: 5 highlights, **5 marks**, all `needle`, current = first, textarea fill `rgba(0, 0, 0, 0)`, overlay `display: block`, mark `rgb(255, 229, 138)` vs current `rgb(255, 158, 61)`, request pane still `0 highlights` |
| `stepMatches` | `›` → index 2 lower on screen + `scrollTop 0 → 875`; `Enter` → 2, `Shift+Enter` → 1; `‹` from the first wraps to index 5 |
| `autoScrollOption` | on: `tailmarker` (last line) scrolled to `scrollTop 4605`; off: `scrollTop 0`, match still marked (`marks 1`) |
| `regexOption` | `code=\d+` → 2 marks `code=42`, `code=7`; `([a-z+` → counter `invalid regex`, `data-count 0`, 0 marks |
| `caseOption` | `NEEDLE` without case → 5 highlights; Case sensitive → 1, the match is `NEEDLE` |
| `ctrlSAndEscape` | Esc cleared the query and returned focus to `TEXTAREA.msg-textarea pretty`; Ctrl+S focused the field and typing highlighted 5 |
| `sameBarEverywhere` | Repeater request 3 marks, Logger detail 294, Organizer detail 1 |

Existing smokes updated for the new UI in the same commit: `message-editor-smoke` (searchBar,
ctrlFFromTextarea, searchFromHex), `hotkeys-smoke` (`editorFindHotkeys` — Ctrl+S focus, 2 highlights,
Ctrl+Period / Ctrl+Comma index 1 → 2 → 1, Esc clear), `message-editor-settings2-smoke`
(`openReqFind` reads the gear's Case sensitive). 16 related smokes re-run → 16/16 PASS.

Full smoke audit (`report/clone-r79p53-smoke-audit.log`, fresh appdata, `bin/dkproxy-dev89.exe` on
127.0.0.1:19245, **132 smokes**): **132 PASS / 0 FAIL** (`# total=132 failed=0 - 2026-12-27 12:42`).

### R79 P53 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 13:05 (a second full 3-OS `release.sh` pass
from the same HEAD: the Windows exe and server came out byte-identical, the WSL-built `.deb` / `.zip`
and the NSIS setup moved). The shipped Windows binaries carry this
round's UI (`grep -c "msg-search"` → 3 in `bin/dkproxy.exe` and `bin/dkproxy-server.exe`,
`Auto-scroll to match when text changes` → 2 in `bin/dkproxy.exe`), `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,122,112 | `20dbb529b1fe21ee3f4072e3c642328b0dbc2d6d25314e543ee398fbfbe98e00` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,444,544 | `1ba5a8fc1947778e28c6abb4220d352045b51bb7c8031d4192b8f33a1e705b5a` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,556,453 | `8b230d8638c72c581e79f895292274664756b7c089f929b261487451a91805e6` |
| `dkproxy-0.2.0-linux-amd64` | 29,984,416 | `04e9fe2e45a0695a229f7e8847a0635ac449279afa7f251c9dc74962267826de` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,066,616 | `f52f49977328107841cd0dcf7201fb2fb8cfcb050eb75437fab77e0623f0c281` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,968,304 | `be73555aca993e7c6ef133dd45df8006686271b2da0dd878b06d51a016eb6b23` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,483,784 | `fa737607b0f910b1c20b9d40004597a83c8e50497a8f870a2ea2d4cc019895f0` |

### R79 P54 — Settings → Message editor → Font: Burp's "Select font" dialog (font family, size, font smoothing, live sample)

Requested with Burp's Message editor settings screenshot: *"Add different fonts and size like this
attached images"*.

**Settings → User interface → Message editor** no longer has a plain `Font size` dropdown. The
`Font` row shows the current choice (`Default (Cascadia Mono) · 11.5 px · font smoothing on`) and a
**Select font…** button that opens Burp's **Select font** dialog: a `Font` list on the left, a `Size`
list on the right, a `Use font smoothing` checkbox under the font list, a `Sample` box reading
`<Family> <size>px` in the chosen font and size, and `Cancel` / `OK` at the bottom right. `Escape`,
a click on the backdrop and `Cancel` all discard; `OK` (or Enter on OK) applies.

* **Font list = the fonts really installed on this machine.** The app probes ~32 monospace/terminal
  candidates (Burp's screenshot list included: Cascadia Code, Cascadia Mono, Consolas, Courier New,
  Lucida Console, Lucida Sans Typewriter, Bookshelf Symbol 7, MS Gothic …) with a canvas-measurement
  test (`"<name>", monospace|serif|sans-serif` vs the bare generic) and lists only the ones that
  resolve, alphabetically, under a `(default) Cascadia Mono` entry that restores the built-in stack.
  A dialog note states how many were detected — **8 on this machine**: Bookshelf Symbol 7, Cascadia
  Code, Cascadia Mono, Consolas, Courier New, Lucida Console, Lucida Sans Typewriter, MS Gothic.
* **Size list** 8 9 10 11 11.5 12 13 14 15 16 17 18 20 22 24 px (11.5 is the stored default; a size
  outside the list is appended so the dialog always has a selected row). `Use font smoothing` starts
  from the saved value (on by default).
* **What the choice reaches** — `--editor-font` / `--editor-font-size` on `<html>` plus
  `body.editor-font-smooth-off`, consumed by `.msg-textarea`, the `.msg-highlight` overlay the
  search marks are drawn in, the Raw `.msg-lineno` gutter (now following the font size too) and the
  Hex views: every message editor in the suite (Proxy history request/response, Repeater, Logger,
  Organizer, Intruder, Intercept, Target).
* **Persisted** in the shared project settings as `editorFontFamily` / `editorFontSmoothing`
  alongside `editorFontSize`, saved by the existing autosave, listed under the `message-editor`
  section in `/settings/sections` so per-project overrides cover them, restored by *Restore
  defaults*. Server-side normalisation keeps a family name usable as a CSS token (letters, digits,
  spaces, `. _ -`, max 64 chars; anything else falls back to the default stack) and coerces
  smoothing to `on` unless it is exactly `off`.

Recorded limits: sizes and the sample are **px**, Burp's Java dialog shows points (same 8–24
numeric scale); `Use font smoothing` is applied as `-webkit-font-smoothing` / `text-rendering` —
effective on macOS/Linux, while Windows ClearType is controlled by the OS, so on Windows the
checkbox changes the property rather than the pixels; a proportional font breaks the Hex column and
Raw line-number alignment (the dialog note says so instead of restricting the list); the font list
is a curated set of monospace/terminal families, not every font installed on the system.

Proved — `go test . -count=1` → `ok dkproxy 26.150s` (new `TestEditorFontSettings`: defaults,
zero-value normalisation, six valid family names kept, five injection attempts dropped, smoothing
`off` preserved / junk coerced, JSON round-trip, old stored JSON gains the defaults); `go vet .`
silent; `gofmt -l *.go` empty. New smoke `scripts/ui-desktop-message-editor-font-smoke.cjs` →
`RESULT_JSON ok:true`, 7 steps, 0 console/page errors:

| step | measured |
| --- | --- |
| `fontRow` | label `Font`, button `Select font…`, readout `Default (Cascadia Mono) · 11.5 px · font smoothing on`, hidden inputs `''` / `11.5` / `on`, no `<select>` left |
| `dialogLayout` | title `Select font`, buttons `Cancel` / `OK`, first entry `(default) Cascadia Mono`, 8 installed fonts listed alphabetically and **re-probed in-page** (all 8 resolve, none bogus), sizes `8…24` incl. `11.5`, smoothing checked, sample `Cascadia Mono 11.5px`, note `8 installed font(s) detected on this machine…` |
| `liveSample` | pick `Consolas` + `13` + uncheck → sample `Consolas 13px`, `fontFamily: Consolas, "Cascadia Mono", …`, `fontSize 13px`, smoothing `none`; re-check → `antialiased` |
| `applyOnOk` | readout `Consolas · 13 px · font smoothing off`, `--editor-font: "Consolas", …`, `--editor-font-size: 13px`, `body.editor-font-smooth-off`; Repeater textarea + overlay `Consolas` / `13px` / `none`; Raw gutter `Consolas` / `13px`; Hex `Consolas` |
| `cancelDiscards` | pick `Cascadia Code` 16 + smoothing on → Cancel keeps `Consolas · 13 px · off`; Escape closes too |
| `persistReload` | after reload textarea still `Consolas` / `13px` / `none`, readout unchanged, dialog reopens on the same selection |
| `resetDefault` | `(default) Cascadia Mono` + `11.5` + smoothing on → `--editor-font: "Cascadia Mono", Consolas, "Courier New", monospace`, `11.5px`, body class cleared, readout back to the default |

Smokes updated for the changed control: `message-editor-settings-smoke` (size chosen through the
dialog, readout instead of `<option>` text) and `settings-io-smoke` (dialog pick of 14, waits on the
button since the size field is a hidden input). 19 related smokes → 19/19 PASS after those fixes.

Full smoke audit (`report/clone-r79p54-smoke-audit.log`, fresh appdata, `bin/dkproxy-dev90.exe` on
127.0.0.1:19245, **133 smokes**): **133 PASS / 0 FAIL** (`# total=133 failed=0 - 2026-12-27 14:23`).

### R79 P54 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 14:29. The shipped Windows binaries carry this
round's UI (`grep -c "Select font"` → 3 in `bin/dkproxy.exe` and `bin/dkproxy-server.exe`,
`editorFontFamily` → 5 in `bin/dkproxy.exe`), `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,126,720 | `372975a98a5fbe1d1ba96f6fe2391e4e1ca21279dfff888fdd12985c0bd2b314` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,449,152 | `97cbafca2bd125c516ac908477f893d24e19fa4df3ec67d150c73d8e34583bbd` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,559,282 | `f220efd4b2b88bd8b2a108a15089980ed788d45e75a87a19b711c1635dc2c432` |
| `dkproxy-0.2.0-linux-amd64` | 29,988,544 | `568e74aaafa916664ec21a38e1db9dc35214bccd939a4c217ca5de5be48a2b8a` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,070,744 | `775e506d29cb786cf2f73e72dd7c45894893cebe9e1f511fe152716540f15d7e` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,985,464 | `65b908fdd56dee86484ed0f80f4a9fa0d053809844153690bbbcb1c3540417cb` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,487,559 | `85a017f85634d38d068868ff96d0fa27a8c8435435329cade1aea37d399bdf5f` |

### R79 P55 — Collaborator SMTP: the interaction text scrolls (kept across poll re-renders) + "Render mail" view (From / To / Subject + body)

Reported from an Interactsh SMTP hit: *"in the collaborator SMTP interaction the request to
collaborator Scrolling does not work also for SMTP put button for render the mail which hide the
extra headers only shows from : to : subject: and mail body implement that"*.

**Root cause of the scroll bug.** The interactions list is re-rendered on every poll (5 s by default)
and `renderCollabInteractions()` rebuilt `#collab-detail` with `detail.innerHTML = …` unconditionally.
The `<pre class="collab-pre">` holding the interaction was therefore replaced with a fresh element on
each cycle, so its `scrollTop` came back at **0** — a long SMTP message (Received / ARC-* /
DKIM-Signature headers and body) snapped back to the top before it could be read. Reproduced with a
mock Interactsh server, poll interval 1 s: scroll the `<pre>` → wait 2.6 s → `scrollTop 0`,
`sameNode false`.

**Fix.** `renderCollabInteractions()` now keeps a render key on the detail element
(`selectedId|detailTab|rawView`) plus the HTML it last wrote; when both are unchanged it returns
without touching the DOM (scroll offset, text selection and the bound listeners survive), and when
the HTML did change for the same key it re-renders and restores the `<pre>` / detail `scrollTop`.
The table wrapper's scroll offset is restored after its rows are rebuilt. Selecting a different
interaction, tab or Raw/Render view starts at the top.

**Render mail (SMTP only).** SMTP interactions now show a **Render mail** button next to **Raw** in
the *Request to Collaborator* tab (SMTP replaces the Pretty button; DNS / LDAP / HTTP keep
Raw + Pretty). It is the default view and shows only:

| row | example |
| --- | --- |
| From | `"DK Tester" <test.dk95108@gmail.com>` |
| To | `test3scvq5d87h9mboch4s7370t867mhv6mvt@oast.fun` |
| Subject | `OAST probe subject line` |
| body | the decoded message body (scrolls like the raw view) |

with a note under it: `10 headers hidden — Received, ARC-Seal, ARC-Message-Signature,
DKIM-Signature, Return-Path, Date, Message-ID, MIME-Version, Content-Type,
Content-Transfer-Encoding`. The parser cuts the Interactsh envelope (`--- raw-request ---`), skips a
leading SMTP dialogue (`DATA`), unfolds headers, decodes RFC 2047 words in From/To/Subject, decodes
base64 and quoted-printable bodies, and for `multipart/*` shows the `text/plain` part only (the HTML
part is not displayed). **Raw** still shows the interaction exactly as recorded.

Recorded limits: no HTML rendering of `text/html` parts (the plain-text part is shown); header
decoding is UTF-8 (other charsets fall back to latin-1); the view choice (`rawView`) is one shared
toggle across interactions — after choosing Raw on one hit, the next SMTP hit opens in Raw until you
click Render mail.

Proved — new smoke `scripts/ui-desktop-collaborator-smtp-mail-smoke.cjs` (mock Interactsh server on
127.0.0.1:19388, real RSA-OAEP + AES-256-CTR, poll 1 s, 4 interactions: DNS + 3 SMTP) →
`RESULT_JSON ok:true`, 5 steps, 0 console/page errors:

| step | measured |
| --- | --- |
| `smtpMailView` | rows `From` / `To` / `Subject` with the values above, 37-line body, `10 headers hidden — Received, ARC-Seal, ARC-Message-Signature, DKIM-Signature, Return-Path, Date, Message-ID, MIME-Version, Content-Type, Content-Transfer-Encoding`, buttons `['Raw','Render mail']`, active `['Render mail']`, no transport header in the visible detail text |
| `decoding` | RFC 2047 From `André Sender <andre@example.test>`, Subject `Collabère — OAST report ✅`, base64 `multipart/alternative` → text/plain part only (HTML part hidden), quoted-printable → `Quoted-printable café line, soft break here continued.` |
| `viewToggle` | Raw → raw text with `DKIM-Signature`, active `['Raw']`; Render mail → back to the mail view; DNS keeps `['Raw','Pretty']` |
| `scrollSurvivesPolling` | mail body box 258/585 px, wheel → 160, after 2 polls **still 160 on the same node**; raw text 258/1095 px, wheel → 220, after 2 polls **220, same node** |
| `freshSelectionAtTop` | switching to another SMTP interaction starts at `scrollTop 0` |

Full smoke audit (`report/clone-r79p55-smoke-audit.log`, fresh appdata, `bin/dkproxy-dev92.exe` on
127.0.0.1:19245, **134 smokes**): **134 PASS / 0 FAIL** (`# total=134 failed=0 - 2026-12-27 15:22`).
`go test . -count=1` → `ok dkproxy 24.326s`, `go vet .` silent, `gofmt -l *.go` empty (no Go files
changed this round; the first post-audit `go test` run hit Windows ephemeral-port exhaustion and was
re-run after 60 s).

### R79 P55 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 15:30. The shipped Windows binaries carry this
round's UI (`grep -c "Render mail"` → 1 in `bin/dkproxy.exe`, `bin/dkproxy-server.exe` and
`dist/dkproxy-0.2.0-windows-amd64.exe`), `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,131,328 | `b05f738e089261cb3af4115ae97f751646297ff675838e7e0a0cac9fa734b1d3` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,453,760 | `52859078ffa3ec472ac9ca280ad57d49b7c8cf03b84905cc144e0f463c5cf9bf` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,560,175 | `dee0b9f6aa377515040b3349768795441629a6f12fbf617eaf1e580cddacff07` |
| `dkproxy-0.2.0-linux-amd64` | 29,992,640 | `0bc736fc743bf0270fb77aeb8e11cc918c6d2f3c495cd4233d574a8a4fa5270f` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,074,840 | `d67b3cf07296a368951a4df549602d2e4071d87f9f7d34bfc50d9d568b8f8b5d` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,938,576 | `78b734e7a8aa4bd3c6f95e7d466c0edc571941beaa2099404b3b66ec86d8df3a` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,489,517 | `0924e9aff963c1c428ca001dc8500e44301eb28601391abe953802a0767eb99c` |

### R79 P56 — Intruder Grep – Extract actually extracts: LF/CRLF anchors, untrimmed regexes, stable tail anchors, and the Grep columns follow the configured rules

Reported with two Burp screenshots (the *Define extract grep item* dialog against a `dkmac:8090`
404, and the Attack results grid with the Grep display box ticked but no Grep column): *"in intruder
> settings, Grep Extract does not working properly as shown in the image also there is no column in
the intruder result table for the grep check Fix it both place"*.

Four defects sat behind that. All four are reproduced by the new Go tests and the new smoke.

**1. The dialog's anchors are LF, the attack's grep text is CRLF.** The response pane of the dialog
is a `<textarea>` — it always reads back LF, so `SuggestGrepExtract` returns LF anchors
(`HTTP/1.1 404 Not Found\nContent-Length: 19\n…` — exactly the string in the Burp screenshot) while
`intruder.go` builds its grep text from the response headers joined with `\r\n`. Any anchor or
derived regex spanning a line break matched in the dialog's preview (which LF-normalises) and
extracted **nothing** in the attack. `normalizeGrepNewlines` now applies to the text, the anchors and
the regex pattern.

**2. `strings.TrimSpace` ate the regex's trailing newline.** The dialog derives
`(?s)…(.+?)\n` when the end delimiter is a line break; `compileExtractRegex` trimmed the pattern, so
the regex captured the first character (`4`) instead. Only the emptiness test trims now.

**3. Anchors for a selection at the end of the response dragged in volatile headers.**
`suggestExtractAnchors` required the END delimiter to be unique in the response. For a selection at
the end of a `404 page not found` reply nothing after it is unique, so the fallback returned the
whole prefix as the start anchor — `HTTP/1.1 404 Not Found\nConnection: keep-alive\nContent-Length:
19\n…\nDate: Sun, 27 Dec 2026 10:33:20 GMT\nKeep-Alive: timeout=5\n\n` — and `Date` /
`Keep-Alive` change on every request, so the preview extracted the value and every attack row was
empty. Now only the START anchor must be unique; the end delimiter only has to sit right after the
selection (extraction takes its first match after the start) and an empty end delimiter is allowed.
For the 404 tail selection the dialog now suggests `\n\n` / `\n`.

**4. No Grep column without a value.** `Grep match` / `Grep extract` were rendered only when some row
already had a value (`hasGrep`), so a run whose extraction failed showed no Grep column at all — the
second screenshot. `intruderGrepConfigured()` (Grep – Match patterns, Grep – Extract ticked with
usable items, Grep – Payloads) now turns the columns on, with the configured rules listed in the
column tooltips; a row with no value shows `—`. The config read is the live `state.intruder` when the
popup shows the live run (`pop.result === state.intruder.result`), else the tab snapshot — the tab's
`config` only catches up in `captureIntruderActiveTab()` after a run finishes, so the snapshot was
stale both for an item added seconds before Start attack and for one just unticked. Unticking
*Grep – Extract* stops extraction for the next run and hides the Grep extract column again.

Proved — `go test . -count=1` → `ok dkproxy 24.101s`, `go vet .` silent, `gofmt -l *.go` empty. New
tests in `intruder_grep_extract_test.go`:

* `TestGrepExtractIgnoresLineEndingsInAnchors` — fails before the fix (`start/end anchors "HTTP/1.1
  404 Not Found\nContent-Length: 19\n…" / "\n" extracted "" (ok=false) from CRLF text`), now extracts
  the value for LF anchors, the derived regex (`(?s)…(.+?)\n`), CRLF anchors and `ExcludeHeaders`.
* `TestSuggestGrepExtractTailSelectionStableAnchors` — the tail selection yields `\n\n` / `\n` (no
  `Date`, `Keep-Alive`, `Connection`, `GMT` in the anchor), a later response with a different `Date`
  still extracts, and a selection at the very end of the text gets an empty end delimiter.

New smoke `scripts/ui-desktop-intruder-grep-extract-eol-smoke.cjs` (origin 19896: Go-style
`404 page not found` with `Content-Length: 19`) → `RESULT_JSON ok:true`, 5 steps:

| step | measured |
| --- | --- |
| `dialogAnchors` | selection `404 page not found` → `startAfter "\n\n"`, `end "\n"`, preview `Extracted value: 404 page not found` |
| `attackExtractsStartEnd` | header `[… Comment, Grep match, Grep extract]`, baseline / alpha / beta rows all `404 page not found` |
| `attackExtractsRegex` | derived `(?s)\n\n(.+?)\n` → `404 page not found` |
| `columnsWhenConfigured` | rule `NOPE-NOT-THERE` (no hit): both Grep columns still present, cell `—` |
| `checkboxToggle` | Grep – Extract unticked → column gone; ticked again → extracts again |

All 20 Intruder smokes (P30's `ui-desktop-intruder-grep-extract-smoke` included) pass. Full smoke
audit (`report/clone-r79p56-smoke-audit.log`, fresh appdata, `bin/dkproxy-dev97.exe` on
127.0.0.1:19245, **135 smokes**): **135 PASS / 0 FAIL** (`# total=135 failed=0 - 2026-12-27 16:35`).

Recorded limits: extracted values are newline-normalised (CRLF → LF) because the match runs on the
LF text; the Grep – Extract columns stay single (`Grep match`, `Grep extract`) with all configured
rules joined by `, ` rather than Burp's one column per rule; a proportional font still breaks the
Hex view (unrelated).

### R79 P56 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 16:43. The shipped Windows binaries carry this
round's fix (`grep -c normalizeGrepNewlines` → 1 in `bin/dkproxy.exe`, `configured: ` → 1,
`Grep extract` → 2), `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,132,864 | `78f3a16f7e5a7e788c85aafe72f326277f45de7a8a2db5be627b13698ab884f1` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,454,784 | `d2ec923c7c50aa39163b11f15a00564bfc56818f72748e179a2824814f91981f` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,560,874 | `476655f992734a9b25735b43c0656f507c0b5875ed9ccb04704d7a09279efefc` |
| `dkproxy-0.2.0-linux-amd64` | 29,992,640 | `e6da7afdd618181e1481a804c6e390270a55a5c50d9b3b8e9bf75822c4d6a407` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,078,936 | `e3808be98a67c417bbaa762edca9904ab5c54a0d1c70363bd278c4384b35c092` |
| `dkproxy-0.2.0-linux-amd64.deb` | 194,010,852 | `84158f0412a170834e5144b90a2fe5679f71e305ce78910673deca1c30c91c60` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,490,121 | `2001d65651cb221640424591341c2e8f099441f8e2302b98e45385bec0545309` |

### R79 P57 — the message-search bar buttons are Burp-sized (26 × 24 px, ← → arrows with a dark-theme badge)

Screenshot with the search-bar buttons boxed at the bottom of both Proxy history panes next to Burp's
own copy at twice the size: *"Make the highlighted buttons on dkproxy as shown in image as bigger as
shown in the same image in right side the current one is too small"*. Measured on the image: the
reference buttons are ~26 × 24 px with a 13 px arrow glyph inside a rounded-square badge and a bare
gear of ~20 px; dkproxy's were 20 × 19 px with an 11 px glyph.

`style.css` (`.msg-search` block + the dark-theme overrides) and two glyphs in `main.js`:

| element | before | now |
| --- | --- | --- |
| `.ms-btn` | 20 × 19 px, 11 px glyph, inline-block | **26 × 24 px, 15 px glyph**, `inline-flex` centred, radius 3 |
| prev / next | `‹` `›` (U+2039/203A), 11 px | **`←` `→` (U+2190/2192), 16 px**, `aria-label` added |
| `.ms-input` | 21 px tall, 11 px | **24 px tall, 12 px** — the same height as the buttons |
| `.ms-count` / `.ms-icon` / `.ms-pop` | 10.5 / 11 / 11 px, popover `bottom: 27px` | 11 / 12 / 12 px, popover `bottom: 34px` (clears the taller bar) |
| dark-theme arrows | transparent | rounded badge `#3a332d` / border `#574b41`, hover `#4a3f35` / `#6b594a`; `?` and the gear stay bare glyphs like Burp's |

Search bar height 33 px. The bar is one `MessageEditor` component, so Proxy history (both panes),
Repeater, Logger, Organizer, Intruder and Intercept all get it.

New smoke `scripts/ui-desktop-message-search-buttons-smoke.cjs` (origin `19897`, 60-line body with
three `needle`s) → `RESULT_JSON ok:true`, 5 steps:

| step | measured |
| --- | --- |
| `buttonSizes` | bar 33 px; `?` 26×24 @15, gear 26×24 @15, prev 26×24 @16 `←`, next 26×24 @16 `→`; field 24 @12; counter 11 — each button centred in the bar, glyph not clipped |
| `bothPanes` | request 26×24, response 26×24 |
| `stillWorks` | typing `needle` → `3 highlights` (3 marks), next steps `data-index` 1 → 2, prev back to 1, counter still `3 highlights`; gear popover 1 px above the taller bar and on screen |
| `darkThemeBadge` | arrow bg `rgb(58, 51, 45)`, radius 3, glyph `16px rgb(244, 241, 238)`, gear bg `rgba(0, 0, 0, 0)` |
| `repeaterSame` | 26×24 with 16 px arrows in `#rp-grid` |

Proved — 16 related smokes (message-search, message-editor ×5, hotkeys, phase-d-chrome, repeater ×10)
PASS; full audit `report/clone-r79p57-smoke-audit.log` (fresh appdata, `bin/dkproxy-dev98.exe` on
127.0.0.1:19245, **136 smokes**): **136 PASS / 0 FAIL** (`# total=136 failed=0 - 2026-12-27 18:40`).
`go test . -count=1` → `ok dkproxy 26.694s` (no Go change this round: the fix is CSS + two glyphs), `gofmt -l *.go` empty.

Recorded limits: the arrows are the font's `←`/`→` glyphs (the UI font), not an SVG icon, so their
exact weight follows the system font; the light theme keeps flat buttons (no badge) because Burp's
light theme does too; the dark badge is only on the arrow buttons, not on `?`/gear.

### R79 P57 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 18:56. The shipped binaries carry this round's
bundle (`grep -c index-3HTfpk1u` → 2 and `grep -c ms-prev` → 2 in `bin/dkproxy.exe` and
`dist/...-windows-amd64.exe`), `--version` → `dkproxy 0.2.0`.

The first `release.sh` run died at `rm -rf dist` (`Device or resource busy`) because a dkproxy
started from `dist/` was still running (pid 42044, proxy on 127.0.0.1:8080, left running on
purpose). `release.sh` now clears `dist/` in place when the directory is held instead of aborting
the release; the re-run completed all 7 artefacts.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,133,376 | `b99a1a26f225491819d29e047bd0e8d319527cde3474aeb8d747cdaea2fcdb8d` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,455,296 | `6e0c93fedf21940762a7b120689d1d05744dabafd3861cc64539fcf47ede2192` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,561,058 | `f1fe32578cce17c305514e249f6a9e201f25ffd52dd9e35ba351a9771426904a` |
| `dkproxy-0.2.0-linux-amd64` | 29,992,640 | `805c0b4849b5f3a84530450f63348969c58354bd4d9a8ce051a8a0ac5bcf84fc` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,078,936 | `718f4531429bf573961cba59457f454e4d1e98622c7937855981ed23b1b09fba` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,974,308 | `6080ca2e5bf1a2e269ea9fa08e93b4a3db14654e9bd99db5fb260809b2cbe584` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,490,133 | `dc701168ed4bced4ac7864a2abf460d00f087190ce0ae50732de0b5f7133f6c6` |

### R79 P58 — sub-tab rows that read like the main tabs, a dark-mode Decoder you can actually read, and a calmer dark palette

Three reports in one message, each with screenshots: *"make all the subtabs of main tabs like intercept
httphistory websocket and other main tabs subtabs to look like same as main tabs when hover or click …
instead of current animation"*, *"Fix the decoder's fonts and background color which is not visible in
dark mode … it should looks like this … which is clearly visible"*, and *"Dark theme is too contrast and
sharp make it looks like little smooth then current as shown in attached image"*. CSS only — no JS
change.

**1. Sub-tabs are the main tabs' twin.** The image showed the two rows disagreeing: main tabs 38 px with
a filled active block and a 3 px orange underline, sub-tabs 30 px in a 31 px bar, and in dark mode the
active sub-tab had *no* underline and hovering one flashed the light `#f4f4f4` wash under muted text.
Root causes: `.subtab` had its own 30 px / `6px 12px` box (and a second `height: 30px` override 1200
lines later), the dark `.subtab:hover` was never written, and the grouped dark rule
`… .subtab.active { border-color: var(--border) }` wiped the accent border (only `.nav-tab.active` was
restored).

Now `.subtab` matches the effective `.nav-tab` numbers exactly — **38 px tall, 12.5 px label,
`0 10px` padding, weight 500 idle / 600 active, active `background: var(--bg)` + 3 px accent underline,
hover wash `#f7f1ec` (light) / `var(--row-hover)` (dark) with white text** — and `.subbar` is 39 px
(`min-height`, still wraps). The row on Proxy (5 tabs), Target (3), Sequencer (3), Extensions (6) and
Discover (2) is the same control, so all of them changed together.

**2. The Decoder had no dark theme at all.** `.dec-main` and `.dec-rail` were hard `#fff`, so in dark
mode a white slab sat under light-on-dark text: `Input`, `Output`, `Operation`, the `History` summary
and the rail headings were unreadable. Added a dark block for the panel and rail (`var(--panel)`), the
labels (`#c4bab1`), the rail operations (`#e2dbd5`, hover `#332e29`, active `accent-soft` /
`accent-dark` with the accent bar) and the two editors (`#211f1e` wells, mono 12 px, placeholder
`#8d837a`).

**3. The dark theme is softer but still AA.** The real culprit was a second token block 1800 lines down
that forced `--text: #f4f1ee; --muted: #c6bab0` over the `#1c1917` page — 14:1 contrast — under
`#8c7a6b` control edges. Both blocks now carry the retuned palette: page `#1f1d1c`, panels `#272524` /
`#2f2c2a`, borders `#3d3835` / `#343030`, control edges `#6b6259`, text `#dcd6d0`, muted `#a79e96`,
accent `#e28f4d`, selection `#5b4028`, hover `#332e29`. The repeating literals went with it (topbar,
even rows, table borders, input wells, inspector keys, the search-bar badge).

Measured (from the smoke, in-page): text on bg **11.65** (was 14.35), muted on panel 5.79 / on panel-2
5.27 / on header 5.42, accent on panel 6.01, control edge vs panel 2.55 (was 3.84), border vs panel-2
1.20 (was 1.44). The full AA sweep (`ui-desktop-dark-contrast-smoke`) now walks **1872 text elements
across 13 views, lowest ratio 4.76** — it caught two leftovers from the softening, `.ms-icon` (4.4:1)
and `.it-tab-close` (4.44:1), both moved to `var(--muted)` in dark. Two of our own guards pinned the old
palette and were updated in the same commit: `ui-desktop-open-suite-ui-smoke.cjs` (accent `#e28f4d`,
body `rgb(31, 29, 28)`, underline `rgb(226, 143, 77)`) and the `--text` red-channel floor in the sweep
(`0xe0` → `0xd0`, still fails a dark ink).

New smoke `scripts/ui-desktop-subtabs-dark-decoder-smoke.cjs` → `RESULT_JSON ok:true`, 6 steps:

| step | measured |
| --- | --- |
| `subtabsMatchMainTabs` | nav = sub = `38px 12.5px 0px 10px`, underline `rgb(232, 119, 34)`, active bg `rgb(251, 248, 245)`, hover wash `rgb(247, 241, 236)`, subbar 39 px |
| `everyMainTabSubbar` | target:3, proxy:5, sequencer:3, extensions:6, discover:2 — every active sub-tab carries the accent underline |
| `darkSubtabs` | underline `rgb(226, 143, 77)` (was the border colour), active bg `rgb(31, 29, 28)`, hover `rgb(51, 46, 41)` + white text (was `rgb(244, 244, 244)`) |
| `darkPalette` | tokens as above; text/bg 11.65, muted 5.79 / 5.27 / 5.42, accent 6.01, edge 2.55, border 1.20 |
| `decoderDark` | panel `rgb(39, 37, 36)`, label ratio 8.0, editors 11.39 in `Cascadia Mono` 12 px, rail 11.14, active op 7.17, output `Hello decoder - R79 P58`, light blocks left in `.dec-wrap`: **none** |
| `lightUnchanged` | light panel/inputs `rgb(255, 255, 255)`, body `rgb(251, 248, 245)` — the dark retune did not touch the light theme |

Full audit `report/clone-r79p58-smoke-audit.log` (fresh appdata, `bin/dkproxy-dev104.exe` on
127.0.0.1:19245, **137 smokes**): **137 PASS / 0 FAIL** (`# total=137 failed=0 - 2026-12-27 19:59`).
`go test . -count=1` → `ok dkproxy 24.615s` (no Go change; the first run right after the 137-smoke
audit failed with the familiar Windows ephemeral-port exhaustion and passed on the re-run), `gofmt -l *.go`
empty.

Recorded limits: the dark palette is still a warm charcoal family (not Burp's neutral grey) — only its
contrast and saturation changed; the Decoder's operation rail stays a fixed 228 px column; the sub-tab
row still scrolls horizontally on very narrow widths (the 460 px sweep in the open-suite smoke covers
that).

### R79 P58 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 20:08. The shipped binaries carry this round's
CSS (`grep -c index-DEsd3Nzn` → 2 and `grep -c dec-rail-op` → 2 in `bin/dkproxy.exe` and
`dist/...-windows-amd64.exe`; the JS bundle is unchanged at `index-DM8vhxpi.js` → 2),
`--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,135,424 | `b05a1fe6ca2c62ea5899ad5fe82809f734183494f84889d962ca2ed9554f3450` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,457,344 | `0b110faf57112a50b54cb9b3531277c7ca979b4835dc8b4b34ccc6e6f20f56a9` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,561,284 | `dd3047a7150167894aa689f6b793dc9654f6c6619c7821c7ebc7ade0fc2d36b7` |
| `dkproxy-0.2.0-linux-amd64` | 29,996,736 | `bcbb953751f261ed2e6231cea64a50e492080cd2acb715215650dbd99ce0906a` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,078,936 | `fb1fe20c9fb2e24e9da865be61c05cc7ced85834f6167df059febe846985a6db` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,970,796 | `423819468d3fc3be0a254f0026b53d674336bd5129db6180d956910d28ace245` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,490,191 | `0c6c1c7f38f8fa1f17a82394f5ccfa015d85d5ded8c2e7e4b37444453a79dbcc` |

### R79 P59 — the Comparer's aligned diff wraps A and B inside their own halves (they no longer paint over each other)

Reported with a screenshot of two captured responses (`GET /api/leads`, 68 100 chars vs
`GET /api/findings`, 27 476 chars): *"The comparer is overlapping there is no line wrap for A and B fix
it as show in the attached image, revert the comparer's change to previous or fix it so it can be better
visible and do not overlap the both the request/response data in comparer."*

**Root cause.** In the P47 aligned-diff block `frontend/src/style.css` had

```css
.cmp-aligned td.cmp-cell { width: auto; border-right: 0; white-space: pre; overflow-wrap: normal; }
```

With `table-layout: fixed` the cell keeps its 620 px width, but `white-space: pre` lets the text paint
straight past it — across the other side's line-number gutter and over B — and the wrapper scrolled to
**7331 px** for a 900-char line, pushing B off screen. A minified JSON body is one line, so both sides
were a single row that ran into each other. (The older plain `.cmp-table td` already wrapped; only the
aligned variant regressed, which is why "lines compare" looked fine and the diff did not.)

**Fix.** Both sides now wrap in their own column:

```css
.cmp-aligned td.cmp-cell { width: auto; border-right: 0; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.cmp-aligned.cmp-nowrap td.cmp-cell { white-space: pre; overflow-wrap: normal; word-break: normal; }
```

plus a **Wrap chip** in the diff footer (`#cmp-chip-wrap`, pressed by default) that toggles
`state.comparer.diff.wrap` (defaulted to `true` for existing saved state too) and adds `.cmp-nowrap` to
`#cmp-aligned`, which brings back the horizontal-scroll mode for anyone who prefers one long line per
line. A wrapped line stays a single `<tr>` with one line number, so `data-cmp-i`, the diff search,
prev/next and the Only in L / Only in R chips are unchanged.

Measured (1500 px viewport, 400-item minified JSON body, from the new smoke):

| | before | after |
| --- | --- | --- |
| A / B cell width | 620 / 620 px | 620 / 620 px |
| cells overflowing their column | 2 (6576 px inside a 620 px box) | **0** |
| wrapper scrollWidth | 7331 (for 900 chars) | **1368** of 1370 — no horizontal scroll |
| long row height | 17 px (clipped) | 5603 px (wrapped) |
| Wrap off (`cmp-nowrap`) | — | `white-space: pre`, scrollWidth 197407, chip unpressed |

Compare latency for two 36 kB single-line bodies: 1152 ms (Go line diff + inline token diff). Wrapping a
68 kB body into a 620 px column makes one very tall row — that is the honest consequence of wrapping,
and the Wrap chip is the escape hatch; nothing is truncated.

New smoke `scripts/ui-desktop-comparer-wrap-smoke.cjs` → `RESULT_JSON ok:true`, 4 steps:

| step | measured |
| --- | --- |
| `noOverlapByDefault` | A = B = 620 px, `overlaps 0`, `overflowing 0`, `wrapSW 1368 ≤ 1370`, `white-space: pre-wrap`, 6 rows, `maxH 5603` |
| `rowAlignment` | kinds `equal,change,equal,equal,equal,change`; the changed `Date` row is `2,2` with `−|+`; the long JSON row is `6,6` |
| `wrapChip` | pressed + `aria-pressed=true` by default; off → `cmp-nowrap` / `pre` / `scrollWidth 197407` / unpressed; back on → `1368`, `overflowing 0` |
| `darkThemeWrap` | bands `rgb(127, 29, 29)` (A) / `rgb(20, 83, 45)` (B), still `pre-wrap`, no horizontal scroll |

All 8 Comparer smokes pass, and the full audit `report/clone-r79p59-smoke-audit.log` (fresh appdata,
`bin/dkproxy-dev105.exe` on 127.0.0.1:19245, **138 smokes**): **138 PASS / 0 FAIL**
(`# total=138 failed=0 - 2026-12-27 20:50`). `go test . -count=1` → `ok dkproxy 24.447s` (no Go change),
`gofmt -l *.go` empty.

Recorded limits: the aligned table is still one row per logical line, so a wrapped 68 kB body is a very
tall row rather than a chunked diff; inline token highlights inside a wrapped cell wrap with their span;
the Wrap preference lives in the Comparer draft state (per project), not in global settings.

### R79 P59 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 20:58. The shipped binaries carry this round's
bundle (`index-B1jIqct2.js` / `index-CmJtVJoI.css` → 2 each, plus `cmp-nowrap` → 2 and
`cmp-chip-wrap` → 2 in `bin/dkproxy.exe` and `dist/...-windows-amd64.exe`), `--version` →
`dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,135,936 | `1f2f45549ca09ffc20a0ec4e058ebd240fbb7a82b8277f18c6b418bbd9ead86c` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,457,856 | `36dae55985239fda2e3154a7b2bebf4e7db705be80ebb537dc255fe1b3a412f7` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,561,189 | `eb7339acd5394455d188305337949c0687964dde9ce51e0cbbabb03262e617c9` |
| `dkproxy-0.2.0-linux-amd64` | 29,996,736 | `bf0fb11fc8b00803fc2b4e7c23ccd4063098ffc98da1d77467691569d6b9068c` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,078,936 | `7036b1f6ac3df3387bc08cf21781b26338bfff6e4adbf166778c3015722b5946` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,972,016 | `08a1cfd458bbbb407f2ef707be009265bcfb112ce8aa56d71948d22eadffab20` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,490,222 | `584ad7c162658e723630aae3436440053161e186e32e74efa74a7a5970b2b6e8` |

### R79 P60 — every table in dkproxy gets the Intruder results grid's gestures (sort, resize, drag-move)

Request: *"Make all the tables in proxy, logger, sitemap every place where the table came, there should
be same function as intruder result table, able to sort the collumns and have slider so extend and
compress width of the collumns, also able to move the collumns index via dragging same as intruder
table, IMplement this."*

One shared block in `frontend/src/main.js` (search `R79 P60 — TABLE TOOLS`) plus `.tt-*` rules at the end
of `frontend/src/style.css`, started from `init()`. No Go change and no per-view code: every
`table.data-table` — Proxy HTTP history and WebSockets history, Match and replace, Target (sitemap) and
scope lists, Logger, Organizer, Scanner issues and scan runs, Collaborator, Cookie jar, Locator,
Sequencer, Dashboard tables, Intruder settings lists, Hotkeys, startup recents — is decorated by one
`MutationObserver` + 900 ms scan. `#intruder-table` keeps its own implementation; the Comparer's diff
tables are not data tables and are left alone.

| gesture | behaviour |
| --- | --- |
| click a header | sort by that column; click again reverses. Numeric-aware (`243 B`, `1.2 kB`, `hh:mm:ss`, `12 ms`, plain numbers, dates), `aria-sort` + a `▴`/`▾` arrow on the header |
| drag a header edge | resize that column (left compresses, right extends, floor 36 px); the table switches to `table-layout: fixed` and takes the summed width, so the wrapper scrolls instead of squashing. Double-click the handle resets that column to its natural width |
| drag a header sideways | move the whole column: orange drop marker before/after the header under the pointer, `<th>`, `<col>` and every matching `<td>` move together |

State is remembered per table in `localStorage['dkproxy.tableTools.v1']` (widths, column order, sort),
keyed by the table id or its header labels, and re-asserted after every re-render — the proxy and logger
views rebuild their whole `<table>` twice a second, so a naive implementation loses everything on the
next poll.

**Two deliberate limits, both measured:** editable config tables (Match and replace, session rules,
cookie jar, …) and the Organizer only get resize + column move — their row order *is* the configuration
(their handlers bind to `data-idx`), and Organizer rows are dragged into a plan, so a header click there
does not reorder anything (headers get a `cursor: default` + a title saying so). Row click targets are
untouched: every view binds rows by `data-id` / `data-wsid` / `data-cid`, never by index, so DOM sorting
cannot mis-route a selection.

New smoke `scripts/ui-desktop-table-tools-smoke.cjs` → `RESULT_JSON ok:true`, 9 steps (4 real flows
captured through the proxy listener to a local origin: `/a` 200·40 B, `/b` 500·400 B, `/c` 404·120 B,
`/d` 302·250 B):

| step | measured |
| --- | --- |
| `historyDecorated` | 16 columns, 16 resize handles, table 1500 px |
| `historySort` | Status code asc `200,302,404,500`, desc `500,404,302,200`; `aria-sort=descending`, arrow `▾` |
| `historyResize` | Method `91 → 171` px, table `1500 → 1581`, `tt-fixed` applied, every other column within 3 px |
| `historyMoveColumn` | `[#,Host,Method,URL,…] → [#,Method,URL,Host,…]`; row 1's Host cell follows its header |
| `survivesRerender` | after a Logger round-trip and two proxy polls the order, the 171 px width and the desc sort are still applied |
| `loggerAndSitemap` | Logger 13 cols, sitemap 8 cols; sitemap Status code asc `200,302,404,500`, Length asc `42,122,252,402` |
| `editableTablesKeepOrder` | `.mr-table` `data-tt-nosort=1` (2 rules, 14 inputs, 8 handles), Organizer `1` (2 rows) — a header click changes neither the rows nor the arrows |
| `doubleClickResets` | Method `171 → 92` px, stored width cleared |
| `everyTableDecorated` | walks every tab and sub-tab: 13 tables, every `th` has a handle |

Run three times back to back (`PASS run1/2/3`, 9 steps each) after the first full-audit run caught a
flake: the proxy rebuilds the table mid-gesture, so a native `dblclick` sometimes never fires — the reset
is now detected from two movement-free clicks on the same handle inside 450 ms, and the column snaps back
to the width recorded while the fresh table was still in auto layout.

Full audit `report/clone-r79p60-smoke-audit.log` (fresh appdata, `bin/dkproxy-dev110.exe` on
127.0.0.1:19245, **139 smokes**): **139 PASS / 0 FAIL** (`# total=139 failed=0 - 2026-12-27 22:32`).
`go test . -count=1` → `ok dkproxy 23.873s` (no Go change), `gofmt -l *.go` empty.

Recorded limits: sorting is off on editable config lists and Organizer; the state lives in the WebView's
localStorage (per machine/profile, not per project); the gestures are mouse-only (`mousedown`), so touch
is out.

### R79 P60 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-27 22:41. The shipped binaries carry this round's
bundle (`index-I6LZlw9n.js` / `index-PcpWgKMZ.css` → 2 each, `tt-resize` → 2, `tableTools.v1` → 1
in `bin/dkproxy.exe` and `dist/...-windows-amd64.exe`), `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,148,224 | `fc07ffb5d650b4c24308a92d7302b625f34bf2a1363ddf95c6bfec91be2f2aee` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,469,632 | `6b19766e1e3d9a3958b56ff79269d788a6c5e02d46984f5d030d930a8a6055fc` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,564,102 | `079c66413c80c63a505baaa92a8c8814be598b9dc44955d28051bc1304261818` |
| `dkproxy-0.2.0-linux-amd64` | 30,009,024 | `d3f3e09a42f892b10498d459cdc8fc8fdab65168479e0d113a299612882d839a` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,091,224 | `dea95391c7d82c59d44bac59639cd90e24a5cb7fce029bdeb9ef0e4e5b800287` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,995,460 | `6221871a41d21e786ca45ade48a49ae21f0f12025a9547e8b6a7be261640573b` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,498,660 | `b05a56f5c540d735fa1812cb462150354e3078bbb47ea47aff86d00c0bf7a9ca` |

### R79 P61 — Match and replace in Burp's shape: two rule sections, the rule dialog with a live preview, and Script mode

Request with two Burp screenshots: *"The dkproxy's Match and replace should looks like this attached
iamge and have functions like that, IMplement them."* The images show Burp's page — an **HTTP match and
replace rules** table (`Enabled · Item · Name · Match · Replace · Type · Comment`) and a **WebSocket
match and replace rules** table (`Enabled · Direction · Match · Replace`), each with its own *Only apply
to in-scope items* switch and its own Add / Edit / Remove / Up / Down toolbar — and the **Add
match/replace rule** dialog with `Settings mode | Script mode`, Type, Comment, Match, Replace, Regex
match, and the side-by-side **Original request → Auto-modified request** preview with line numbers, a
reset control and a **Test** button.

**Go.** `MatchReplaceRule` gained `Name` and `Script`, and `Mode` is now `regex | literal | script`;
`Settings` gained `MatchReplaceWSInScopeOnly` for the WebSocket section's own switch (registered in the
settings partition so a project can override it). Two new files: `matchreplace_script.go` runs a
Script-mode rule as a JavaScript **function body** in Goja with `text` in scope that must `return` the
new string — wired into `applyOneRule`, so every Item type (header, body, first line, param, JSON,
cookie, WebSocket) gets it, with a 300 ms interrupt budget, a cached compiled program, and a
failure/timeout that leaves the message untouched; `matchreplace_preview.go` adds
`App.PreviewMatchReplace(kind, mode, pattern, replacement, paramFilter, script, sample)` which **runs the
same apply functions the proxy runs** on a parsed sample message instead of re-implementing the engine in
JavaScript. `applyHeaderRules` now does Burp's *blank Match = add a new header* (idempotent via
`hasHeaderName`), and `applyWSMatchReplace` accepts script rules.

**Frontend.** The page is two Burp cards: heading + `?` help, description, in-scope switch, a vertical
Add/Edit/Remove/Up/Down toolbar beside a **read-only** rule list (rows select on click, open the dialog on
double-click; the Enabled checkbox stays inline). The dialog is the in-app `.app-dialog` overlay: mode
tabs, Type (Burp's order first, then dkproxy's cookie / multipart / JSON kinds), Name, Comment, Match
(`Regex / text to match – leave blank to add a new header.`), Replace (`Literal string to replace – leave
blank to remove a matched header`), Regex match, an optional Name filter, and the preview — two editors
with line-number gutters, the left one editable, **⟲ Reset**, **Test**, and the right pane updating 200 ms
after you stop typing. OK refuses an empty Match+Replace, an empty script, and an uncompilable regex.
`frontend/bindings` was regenerated with `wails3 generate bindings`.

New smoke `scripts/ui-desktop-matchreplace-dialog-smoke.cjs` → `RESULT_JSON ok:true`, 9 steps:

| step | measured |
| --- | --- |
| `pageLayout` | titles `HTTP match and replace rules` / `WebSocket match and replace rules`; HTTP columns `Enabled,Item,Name,Match,Replace,Type,Comment`; WS columns `Enabled,Direction,Match,Replace`; `[Add,Edit,Remove,Up,Down]` ×2; both in-scope switches |
| `dialogShape` | title `Add match/replace rule`, tabs `Settings mode`/`Script mode`, 20 HTTP kinds starting `request_header, request_body, response_header, response_body, request_parameter_name, request_parameter_value, request_first_line`, both placeholders, Regex match, panes `Original request` / `Auto-modified request`, 10 gutter lines, buttons `⟲, Test, Cancel, OK` |
| `livePreview` | typing the regex shows `User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)` in the auto pane, note `modified`, 10 gutter lines; Reset restores the sample and Test re-runs it |
| `blankMatchAddsHeader` | note `Match is blank: the Replace line is added as a new header.`; the origin received `x-added: yes` |
| `blankReplaceRemovesHeader` | `Referer` rule removed the header at the origin |
| `invalidRegexRefused` | dialog stays open with `Invalid regular expression: /(/: Unterminated group`; no rule saved |
| `scriptMode` | preview line 4 `User-Agent: scripted-by-dkproxy`, saved as Type `Script`, and the origin saw `user-agent: scripted-by-dkproxy` |
| `editReorderRemove` | Edit title + script loaded back, Up moved the rule from index 2 to 1, Remove left 2 rows, all persisted across a reload |
| `wsSection` | 10 WebSocket kinds, pane `Original WebSocket message`, preview `{"type":"ping","token":"[redacted]","n":1}`, row `on · To server · secret · [redacted]` |

The nine existing Match-and-replace smokes drove the old inline-editable cells, so they were rewritten
onto a shared helper (`scripts/lib/matchreplace.cjs`: `addRule` / `editRule` / `ruleCol` / `ruleCount` /
`kindValues`) that drives the dialog and reads the read-only lists; the JSON smoke's inline regex warning
is now the dialog's refusal, and the multipart smoke reads the Name filter back out of the edit dialog.
WebSocket rules moved into the WebSocket section's dialog (`scope: 'ws'`).

Full audit `report/clone-r79p61-smoke-audit.log` (fresh appdata, `bin/dkproxy-dev113.exe` on
127.0.0.1:19245, **140 smokes**): **140 PASS / 0 FAIL** (`# total=140 failed=0 - 2026-12-28 11:31`; an
earlier dev112 run was also 140/140, and the binary was rebuilt and the audit re-run after
`TestSettingsSectionPartition` caught `MatchReplaceWSInScopeOnly` missing from the settings partitions).
`go test . -count=1` → `ok dkproxy 21.174s` (10 new Go tests cover the preview for header / body /
status-line / JSON / param / WebSocket kinds, the blank-Match add-header rule, an invalid regex note,
script mode through the proxy path, a throwing script, an endless script interrupted inside its budget,
and the WS script path), `gofmt -l *.go` empty.

Recorded limits: a Script-mode rule is a plain function body over `text` (no request/response object, no
network — a bare Goja runtime with a 300 ms budget); the HTTP and WebSocket in-scope switches are separate
settings but either one being on also gates WebSocket rules when the URL is out of scope (kept from the
previous behaviour); the rule list is read-only by design, editing happens in the dialog; the preview
normalises JSON bodies the same way the engine does (compact re-serialisation).

### R79 P61 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (7 artefacts against
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200). `dist/` rebuilt 2026-12-28 11:43. The shipped binaries carry this round's
bundle (`index-SmAcDJzH.js` / `index-5TUekuUE.css` → 2 each, `PreviewMatchReplace` → 2, `mr-dialog` → 3
in `bin/dkproxy.exe` and `dist/...-windows-amd64.exe`), `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,182,528 | `5684c6260ee940bc3c1767295716d4839260968213233ebf4f9ab8a9e9da9dc3` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,504,448 | `306c366dc4b5ff3f510fdb3d0922c6c6d9a83e0ae8f48cbc204ee983def0996a` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,576,626 | `217299fae8c9111e4bb0bb10a1cf6f762284941a6c2e6c7b90f8ab708419af9f` |
| `dkproxy-0.2.0-linux-amd64` | 30,041,792 | `60181c4c61929d5455f464e22962435688f3f411264f30afc970546122a9efed` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,128,088 | `b6a52116b715bbe2f01caeaec856fef8c617c1a6b265114d7a9f0f0cdeeac131` |
| `dkproxy-0.2.0-linux-amd64.deb` | 193,999,976 | `53ea25175a6a890e1e85843e9cb69ce4427f9456dc4f1a48cc95a41e3b2356f8` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,521,114 | `d5b606f5699f81bc5528de9ba4ac0d3842bb017aa8be0991e647b085c9e1bc76` |

### R79 P62 — BApp Store ports: the screenshot's Burp extensions rebuilt as real dkproxy JavaScript extensions

Request with the BApp Store screenshot: *"Here is the popular extension list in the screenhost and the
source code at PortSwigger repositories for each extention, download all popular extensions which list
in the image from the repo and port them to create .py or .js files to implement them in our dkproxy."*

**The download.** 41 repositories from the `PortSwigger` org (the screenshot's list maps onto the org
one-for-one; `gaps` in the table below name the ones that exist there) were shallow-cloned into
`analysis/bapp/repos/<repo>` with `analysis/bapp/manifest.tsv` recording repo → commit → file count →
size (`FETCH_DONE ok=41 failed=0`). `analysis/` stays gitignored; the ports are the artefact.

**The runtime choice.** dkproxy has one extension runtime — the goja **JavaScript** Extender API
(`initialize(api)` with `onRequest` / `onResponse` / `scanCheck` / `uiTab`). There is no Python/Jython
runtime and Burp's Java Montoya API does not exist here, so every port is a `.js` file. A port is a
real file in `dkproxy-desktop/dkproxy/bapp/*.js`, embedded with `//go:embed bapp/*.js` (`bapp_store.go`),
whose `//@id / //@name / //@burp / //@author / //@version / //@source / //@license / //@hooks /
//@description` header is parsed into an `ExtensionStoreItem` and appended to
`extensionStoreCatalog()` — so it shows up in Extensions → Store with its upstream author, version and
source commit, and Install copies it into the project library like any other extension. Nothing is
downloaded at runtime.

**The generator.** `analysis/bapp/gen/gen_ports.py` reads the upstream data files (retire.js
`retirejs_repository.json`, Sensitive Discoverer `regex_*.jsonc` / `extension_general.json`, the two
`match-rules.tab` files, HaE `Rules.yml`), validates every regex in V8 (`validate_re.cjs`), drops what
does not compile, spliced the JSON into `gen/templates/<port>.js` and writes the port. The upstream
sha is written into the `//@source` line.

| port | upstream | hooks | implemented |
| --- | --- | --- | --- |
| JS Miner | `PortSwigger/js-miner` 420c566 | scanCheck | endpoints (GET/POST/PUT/DELETE/PATCH), secrets with Shannon-entropy split, HTTP Basic auth, cloud URLs, subdomains, inline source maps, npm dependencies — upstream regexes, js/json/css/map gate |
| Retire.js | `PortSwigger/retire-js` 6630b25 | scanCheck | `retirejs_repository.json` embedded (34 libraries, 166 advisories), filename/uri/filecontent extractors, semver compare, `.min` normalisation |
| Sensitive Discoverer | `PortSwigger/sensitive-discoverer` 08fe769 | scanCheck | 96 rules from `regex_general.jsonc` / `regex_token.jsonc` / `regex_url.jsonc` / `extension_general.json`, sections + refiner regexes |
| Error Message Checks | `PortSwigger/error-message-checks` 8cbb316 | scanCheck | 97 rules from the upstream `match-rules.tab`, single "Detailed Error Messages Revealed" issue with the highest severity |
| Software Version Reporter | `PortSwigger/software-version-reporter` 7f59a44 | scanCheck | 111 rules from its `match-rules.tab` (type 1), "Software Version Numbers Revealed" |
| Highlighter And Extractor | `PortSwigger/highlighter-and-extractor` 17269eb | scanCheck | 35 of 39 HaE `Rules.yml` rules, per-rule scope (request line / request / response header / response body / any) |
| JSON Web Tokens | `PortSwigger/json-web-tokens` 834a750 | scanCheck | JWT4B's token positions (Authorization-style header, Cookie, Set-Cookie, request/response body) + `isValidJWT` |
| JWT Editor | `PortSwigger/jwt-editor` bde3e4d | scanCheck | JOSE object finder over the whole flow, header+claims decode, `alg=none` flagged high, unsigned JWS medium |
| JS Link Finder | `PortSwigger/js-link-finder` 206371d | scanCheck | LinkFinder verbose regex, `['jquery','google-analytics','gpt.js']` exclusion list, `.js` + script mime gate |
| Hackvertor | `PortSwigger/hackvertor` 8eed159 | **onRequest** | tag engine `<@tag(args)>…</@tag>` with nesting and argument lists + 32 encoders/decoders/string tags from `Convertors.java` |
| CSRF Scanner | `PortSwigger/csrf-scanner` 77f5586 | scanCheck | `DEFAULT_TOKENS` list, min token length 16, `<form>` scanner, the four upstream issue names |

**Go + tests.** `bapp_store.go` (embed + header parser + catalogue + `bappPortByID`),
`extensionStoreCatalog()` now wraps `extensionStoreCatalogBase()` and appends `bappStoreCatalog()`.
`bapp_store_test.go` — 16 tests: header completeness for every port, every port compiles in goja and
registers exactly the hooks its header declares, the catalogue wiring, and one fixture per port
(JS Miner's six scanners, Retire.js on jquery 1.12.4 → advisories and silent on 3.7.1, Sensitive
Discoverer AWS key rule → medium, Error Message Checks `.java:42`, Software Version Reporter
`Apache 2.4.49`, HaE Swagger UI, JSON Web Tokens `alg HS256` + `sub=42`, JWT Editor `alg none` → high,
JS Link Finder links and the jquery exclusion, Hackvertor converting `<@base64>` / `<@rotN(13)>` /
`<@substring(1,4)>` on the outgoing request and leaving an unported `<@md5>` untouched, CSRF Scanner
form with/without a token). `go vet .` silent, `gofmt -l` clean, `go test . -count=1` → `ok dkproxy 23.711s`.

**Smoke.** `scripts/ui-desktop-bapp-store-smoke.cjs` → `RESULT_JSON ok:true`, 6 steps:

| step | measured |
| --- | --- |
| `storeListsPorts` | 11 `bapp-*` cards in a 22-card Store; card meta `javascript · v1.0.0 · Mina M. Edwar · dkproxy port` |
| `storePreview` | the retire-js preview body is 54,829 bytes and its `//@source: https://github.com/PortSwigger/retire-js` header is intact |
| `installed` | three ports installed from the Store (Retire.js, JS Link Finder, JS Miner) |
| `portsLoaded` | `Retire.js [scanCheck]`, `JS Link Finder [scanCheck]`, `JS Miner [scanCheck]`, no load errors |
| `scanIssues` | passive scan `Passive scan: 8 new issue(s), 8 total` → `Retire.js: jquery 1.12.4 — 5 known vulnerabilities` (medium), `Linkfinder Analysed JS files` (info), `[JS Miner] Secrets / Credentials` + `Cloud Resources` + `API Endpoints (POST)` (medium/info) |
| `issueDetail` | `#2 Medium · confidence firm · ext-retire-js · extension` |

The four extension smokes that touch the Store (`extensions-tabs`, `extension-api`, `custom-checks`,
`extensions-js`) were re-run against the same build: PASS.

**Documented gaps.** The Extender API has no outbound HTTP, no message-editor hook, no highlighter, so
the extensions that are active scanners or editors are *not* ported and the Store does not pretend
otherwise: Turbo Intruder, HTTP Request Smuggler, Active Scan++, Backslash Powered Scanner, Autorize,
403 Bypasser, IIS Tilde Enumeration Scanner, Auth Analyzer, JWT Scanner, JSON Web Token Attacker, Java
Deserialization Scanner, Server-Side Prototype Pollution, Bypass WAF, Bypass Bot Detection, Collaborator
Everywhere, GraphQL Raider, InQL, XSS Validator, XSS Cheatsheet, J2EEScan, Software Vulnerability
Scanner, RunEval for Chromium, Content Type Converter, ViewState Editor, Wsdler, CO2, Copy As
Python-Requests, GAP (Get All Parameters). `Param Miner` is dkproxy's native Go port, `Logger++` is
dkproxy's Logger and `MCP Server` is dkproxy's own MCP server.

Per-port limits: JS Miner's npm-registry dependency-confusion verification and static-file dump (no
HTTP, no filesystem) — the dependency list is still reported; Retire.js `hashes`, `func` and
`filecontentreplace` extractors; HaE's 4 uncompilable upstream regexes and its interactive Databoard
(colours become issue severities); Hackvertor's 32 of 202 tags (no hashing/crypto/eval/IO/random —
`md5`, `sha*`, `aes_*`, `javascript`, `read_url` leave the message untouched); `(?i)` inline flags in
the tab rule packs become a whole-pattern JS `i` flag; JWT4B/JWT Editor's editing, signing, key store
and attack tabs (read half only); CSRF Scanner's token-list UI (the defaults run).

Full audit `report/clone-r79p62-smoke-audit.log` (`bin/dkproxy-dev121.exe` on 127.0.0.1:19245, fresh
appdata, **141 smokes**): **141 PASS / 0 FAIL** (`# total=141 failed=0 - 2026-12-28 12:49`).

### R79 P62 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0): the 7 artefacts match
`SHA256SUMS.txt` and `release-manifest.json`, `--version` on the Windows and Linux binaries, Linux
server `GET /` → 200. `dist/` rebuilt 2026-12-28 12:28. The shipped binaries carry the ports:
`bapp-js-miner`, `bapp-retire-js`, `bapp-hackvertor` → 2 each in `dkproxy-0.2.0-windows-amd64.exe` and
in `dkproxy-0.2.0-windows-amd64-server.exe`; `--version` → `dkproxy 0.2.0`.

| dist artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 244,352,000 | `da2a2cb6c8c2ecf5423e2ec065ddc6b63c42e82d67ffae3da4569bfa5da15cfe` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 30,673,920 | `fd47b035f095d6c0003ca1ef63c3a0ee7c5bb5566a4e8bb374795b898f6f1e34` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 225,619,369 | `dbd3899da3a043b163473d0e379749118d6c87a3186dbe47a5edb2214ed7e854` |
| `dkproxy-0.2.0-linux-amd64` | 30,213,824 | `c55ae6eb504d75919b336999bcf18b25ff467c494e42d8916d6e307eee3a0448` |
| `dkproxy-0.2.0-linux-amd64-server` | 29,300,120 | `7a3320e74dd9af767d1134309c1039cfc8b10c8350aa943d4a5ae0ec175642e7` |
| `dkproxy-0.2.0-linux-amd64.deb` | 194,093,348 | `a0a74866b5fda69248c3c78aa17e46dfd9d6d0a0173ecf919ecc4a87f8c417b3` |
| `dkproxy-0.2.0-macos-arm64.zip` | 198,611,632 | `825760eaa38ed834a5cb648fb7638c8acbd9dac55d0a90cdcc963da32bdb48bc` |

### R79 P63 — the Extender API's second tier: outbound HTTP, captured-traffic access, extension tabs in the nav strip and in every message editor, flow context-menu items

Request with Burp's Extender API reference tree (core / extension / http / organizer / project / proxy /
scanner / ui / …): *"IMplement same types of apis for all the features as shown in image and those we
implemented in our dkproxy and extend or create apis for that which can be used by extensions, including
creating ui tab for the extension and integrate it in repeater proxy request/response tables when needed."*

**The API families now on the `api` object.** The four hooks from P25 stay; the capabilities a Burp
extension reaches for are added, flat and grouped by family the way the reference tree organises them
(thin aliases — `api.http.send()` and `api.sendRequest()` are the same call):

| family | members | what it does |
| --- | --- | --- |
| `extension` | `initialize(api)`, `api.version`, `api.name`, `api.log(...)` | unchanged from P25 |
| `http` | `api.sendRequest({method, url, headers, body, timeoutMs})` == `api.http.send` | sends through the engine (Repeater path: upstream proxy rules, DNS overrides, TLS fingerprint); the send is persisted as Logger traffic with source **extension** and the comment `extension request (api.sendRequest)` |
| `proxy` | `api.history({limit, query, source})`, `api.flow(id)`, `api.onRequest`, `api.onResponse` | captured-traffic access (summary list + full request/response bodies) and the two traffic hooks |
| `scanner` | `api.scanCheck(fn)`, `api.issue(title, severity, detail)` == `api.scanner.issue` | the passive-scan hook and issue reporting |
| `ui` | `api.uiTab(title, fn)` == `api.ui.tab`, `api.editorTab(title, fn)` == `api.ui.editorTab`, `api.contextMenu(label, fn)` == `api.ui.contextMenu` | extension UI: a suite tab, a message-editor tab, a flow context-menu item |
| `persistence` | `api.getSetting(key)` / `api.setSetting(key, value)` == `api.persistence.get/set` | per-extension settings on the project (`ext.setting.<slug>.<key>` in the project meta table) |

**Extension tabs in the message editors (Repeater / Proxy history / Logger / Intruder results).**
`api.editorTab("Line count", function (msg) { return "<div…>" })` registers a tab that appears after
Pretty / Raw / Hex / Render / Notes in **every** `MessageEditor` — the same component draws the
Repeater request/response panes, the Proxy history detail, the Logger detail and the Intruder result
detail. Clicking it calls `App.ExtensionEditorTab(id, kind, raw)` which runs the hook in the
extension's VM with `{kind, raw}` and renders the returned HTML in a sandboxed iframe inside the pane.
`api.uiTab` now also puts its tab in the **main nav strip** (`#nav-tabs .nav-tab-ext`, id
`exttab:<extension>::<title>`, re-rendered when the extension state changes) alongside the Extensions →
APIs page iframe, and `api.contextMenu` appends an "Extensions" section to the flow row context menu
(Proxy history rows; the hook gets the flow, the return value is the toast message).

**Go.** New `extension_extra.go` (sender types, `ExtRuntime.EditorTabs/RunEditorTab/MenuItems/…`,
`App.ExtensionEditorTab`, `App.ExtensionMenuAction`) and `extension_send.go`
(`ProxyEngine.sendExtensionRequest` via `sendRepeaterFlowCtx`, and the re-entrancy guard
`extHooksReady()` — an extension's own request skips the hooks because the hook holds that extension's
mutex). `extension_api.go` registers the new `api.*` functions and builds the five family namespaces
(`api.issue` is resolved at call time because the collector swaps it per hook call); the wall-clock
watchdog pauses while a send is in flight (each send carries its own 4 s default / 8 s max deadline).
`ExtensionsState` gained `editorTabs` and `menuItems`; `extensionHooks()` now lists 10 extension points.
Store entry `script-full-api-example` uses every new capability.

**Frontend.** `MessageEditor` renders `.editor-tab-ext` buttons and the ext pane; `renderTopbar` appends
the `nav-tab-ext` suite tabs and `renderView` dispatches `exttab:` to `renderExtSuiteTab()`;
`showFlowRowMenu` adds the Extensions section; `toolBadge` + both Tool filters (`#lg-tool`, `#org-tool`)
gain the `extension` source; new CSS for `.badge.tool-extension` (light + dark), `.editor-tab-ext`,
`.ext-editor-frame`, `.ext-suite-tab`. `wails3 generate bindings` regenerated (266 methods — adds
`ExtensionEditorTab`, `ExtensionMenuAction`).

**Tests.** `extension_extra_test.go` (3 tests): sendRequest through a live engine to an httptest origin
(result body/status, `api.history` sees it, the flow is Logger traffic with source `extension`, the
scanCheck issue lands), the URL/missing-url refusals, and editorTab + contextMenu + get/setSetting
(HTML, tab/menu lists, `ext.setting.<slug>.<key>` persisted, hook list). Pins updated in the same
commit: `extensions_store_test.go` / `agents_test.go` (5 → 10 extension points),
`ui-desktop-extension-api-smoke.cjs` (5 → 10), `ui-desktop-extensions-tabs-smoke.cjs` (5 → 10),
`ui-desktop-organizer-parity-smoke.cjs` (Tool filter now `… |Extension`). `go vet .` silent,
`gofmt -l *.go` empty, `go test . -count=1` → `ok dkproxy 24.542s`.

**Smoke.** `scripts/ui-desktop-extender-api-smoke.cjs` → `RESULT_JSON ok:true`, 6 steps:

| step | measured |
| --- | --- |
| `apiPointsAndHooks` | 10 extension points; `editorTab=available · 1 registered`, `contextMenu=available · 1 registered`, `uiTab=available · 1 registered`, `scanCheck=available · 1 registered`; loaded card `Full Extender API example scanCheck uiTab editorTab contextMenu` |
| `suiteTab` | nav tab `Full API example` → iframe `Rendered by a uiTab hook — this is a suite tab in the nav strip` |
| `editorTab` | message editor shows the `Line count` tab; clicking it renders `request · 5 lines · 57 bytes` |
| `contextMenuItem` | context menu item `Full API: count response bytes` → toast `flow #1 response 22 bytes` |
| `scanIssue` | passive scan → `Full API example saw GET /api/p63  ext-full-extender-api-example  /api/p63` |
| `loggerToolFilter` | `["", "proxy", "repeater", "intruder", "param-miner", "extension"]` |

Also re-run green against the same build: `extension-api`, `organizer-parity`, `bapp-store`,
`extensions-tabs`.

**Recorded limits.** `sendRequest` blocks the hook that calls it (the request path for `onRequest`, the
scan for `scanCheck`), so the hook budget pauses only while the send is in flight; an extension's own
sends do not re-enter any extension's hooks; `sendRequest` refuses non-http(s) URLs; the editor-tab
HTML is rendered in a `sandbox="allow-same-origin"` iframe (no scripts, like `uiTab`); the API is the
JavaScript-extender surface — Burp's Java-only families (`decoder`, `intruder`, `organizer`, `scope`,
`sitemap`, `websocket`, `http.RequestOptions`, `ui.swing`) are not part of it, and the Extensions →
APIs page says so only by omission (no row claims them).

### R79 P64 — JWT Editor: the key store, the token editor in every message editor, sign / verify, the attack menu and six JWT scanner checks

Request: *"implement the JWT editor extension with same features edit request sign jwt and test the multiple
jwt based vulnerabilities, check the jwt-editor extension's docs from the github."* The reference is
`PortSwigger/jwt-editor` 2.6.2 (`bde3e4d`, `README.md` + `com.blackberry.jwteditor.*`): keys stored in a
key ring, a `JSON Web Token` tab inside the message editors, Sign / Verify / the Attack menu, and the
weak-HMAC-secret wordlist. The P62 port was the read half (`bapp/bapp-jwt-editor.js`, passive alg=none
report only); this round is the tool itself, native in Go.

**Go — `jwt.go`** (stdlib only): base64url, the JWS model (compact 3-part JWS, 5-part JWE detection),
signing and verification for **HS256/384/512, RS256/384/512, PS256/384/512, ES256/384/512, EdDSA**;
key generation for **oct (128…1024 bits), RSA (2048…8192), EC (P-256/P-384/P-521), Ed25519**; PEM import
(PKCS#8 / PKCS#1 / SEC1 private, PKIX / PKCS#1 public, X.509 certificate) and JWK import/export (public
and private, `d`/`p`/`q`/`dp`/`dq`/`qi` for RSA, `x`/`y`/`d` big-endian padded for EC, `k` for oct, Ed25519
seed for OKP); `jwtAttack` implementing the Attack menu exactly as `operations/Attacks.java` +
`operations/HmacKeyConfusionAttack.java` do:

| attack | what it produces |
| --- | --- |
| `none` | header `{"typ":"JWT","alg":"none"}` (also `None` / `NONE`), original payload, empty signature |
| `strip` | the two-part `header.payload` token |
| `empty-key` | HS256/384/512 signed with a **64-byte all-zero HMAC key** (upstream `Attacks.EMPTY_KEY`, CVE-2019-20933) |
| `key-confusion` | `{"typ":"JWT","alg":"HS256"}` signed with the **public key PEM bytes as the HMAC secret** (`Param:"crlf"` for the Windows newline strategy — upstream 2.6.2) |
| `embedded-jwk` | signed with a chosen key and that key's JWK embedded in the header (`kid` + `jwk`, private params when available) |
| `psychic` | ES* header with the 6-byte DER `30 04 02 00 02 00` signature (CVE-2022-21449) |
| `jku` / `x5u` | the header parameter set to `https://<host>/jwks.json` / `cert.pem`, original signature kept |
| `kid` | `kid` header set to the supplied value, original signature kept |

The weak-secret cracker is the upstream wordlist: `jwt.secrets.list.txt` from the repo (wallarm
jwt-secrets, **103,978** entries after CRLF-stripping, embedded gzipped as `jwt_secrets.txt.gz`,
1,231,755 → 490,032 bytes), tried with the token's own HS algorithm, constant-time compare, cached per
token; a blank secret is tried last.

**Go — `jwt_editor.go`**: the key ring (project meta `jwt.keys`; upstream keeps keys in Burp user
options — per-project matches the engagement model here) and the App bindings the UI calls:
`JWTKeyList`, `JWTKeyGenerate`, `JWTKeyImport`, `JWTKeyExport` (public/private JWK, private/public PEM),
`JWTKeyDelete`, `JWTKeyRename`, `JWTDecode` (every JWT in a whole HTTP message),
`JWTSignToken` (compact-JSON option, alg override, key from the ring), `JWTVerifyToken` (a named key or
every key in the ring, reporting what was checked), `JWTAttackToken`, `JWTBruteSecret`,
`JWTAlgorithmList`. `wails3 generate bindings` → **278 methods** (was 266).

**UI — the `JWT Editor` suite tab** (`#nav-tabs` now 17 tabs): the token workshop (paste a token or a
whole message → Decode → Header / Payload JSON editors with Format JSON, Signature hex, key + alg
selects, **Sign**, **Verify**, the **Attack** select with the param field, **Crack secret**, Copy) and
the key store table (Generate by kind/size, Import PEM/JWK, Export as JWK/PEM, Delete, per-row radio +
thumbprint + private/public marker).

**UI — the `JSON Web Token` tab in every message editor** (Repeater request/response panes, Proxy
history detail, Logger detail): the tab appears the moment the message text carries a JWT (a live
`syncJwtTab()` on edit — no re-render under the caret) and disappears when it does not. It hosts the
same workshop, plus **Apply to message**: the token in the message text is replaced with the signed or
attacked token, the draft is reparsed (`parseRawMessage`), `onChange` fires, and the Raw view shows the
new token so Repeater/Forward sends it. The Repeater response pane does not offer the tab unless the
response carries a token.

**Scanner — six JWT checks** (`family: jwt`; active 14 → 18, passive 14 → 16):

| check | kind | the rule |
| --- | --- | --- |
| `jwt-alg-none` | passive | a captured JWT declares alg `none` or has an empty signature |
| `jwt-weak-secret` | passive | the HMAC secret cracks from the embedded wordlist (evidence names the secret and the attempt) |
| `jwt-none` | active | replay the request with `alg=none` (`none`/`None`/`NONE`, first accepted spelling ends the sequence) |
| `jwt-empty-key` | active | replay with HS256/384/512 signed by the 64-byte zero key |
| `jwt-alg-confusion` | active | RS/PS/ES token re-signed HS256 with the public PEM (from the token's `jwk` header, its `x5c` chain, or `GET /.well-known/jwks.json` on the target host) |
| `jwt-embedded-jwk` | active | a fresh ES256 key embedded in the header signs the token |

Every active JWT check needs a **control probe**: the same token with a corrupted signature. If the
server answers that exactly like the real request the endpoint is not checking signatures at all and
no JWT issue is reported. An attack is reported (high / firm) only when the server answers the forged
token with the same status and the same normalised body as the original request *and* the control was
rejected. The token is located in a header (Authorization/Cookie), the query string or the body, and
replaced in place for the probe.

**Tests — `jwt_test.go`** (7 tests): `TestJWTKeyGenSignVerifyRoundTrip` (every kind × every alg: sign,
verify with the private key, verify with the exported public JWK, a flipped byte must fail, wrong key
type refused), `TestJWTPEMAndJWKImportExport` (PEM private/public round trip, private JWK round trip,
public-only key refuses to sign, garbage rejected), `TestJWTAttacks` (each attack's exact bytes — the
psychic signature hex, the zero-key HMAC verification, the PEM-as-secret verification, the embedded JWK
self-verifying, jku/x5u/kid header values, CRLF variant differs, unknown attack and missing params
error), `TestJWTBruteWeakSecret` (list length 103,978, no CR in entries, `"secret"` cracked, random
secret not cracked, RS256 refused, limit honoured), `TestJWTEditorKeysAndSignAPI` (generate 4 kinds,
persist across App instances, sign → verify → tamper fails → unsigned cannot verify, export formats,
import round trip verifies, rename/delete, decode 2 tokens in a message, attack through the API),
`TestJWTPassiveChecks`, `TestJWTActiveChecks` (a deliberately vulnerable JWT API: all four active
checks fire with high/firm; the strict API: none fire; a tokenless request: no probes; the catalogue
lists the family).
Pins that the new checks moved now derive from the catalogue instead of hard-coding 14:
`scan_rules_test.go`, `scan_profile_test.go`, `custom_checks_test.go` use `scanCatalogPassiveCount()` /
`len(scanCatalogActiveIDs())`, and the Deep profile description prints the count. `go vet .` silent,
`gofmt -l *.go` clean, `go test . -count=1` → see the release section.

**Smoke — `scripts/ui-desktop-jwt-editor-smoke.cjs`** on `bin/dkproxy-dev125.exe` → `RESULT_JSON ok:true`,
9 steps:

| step | measured |
| --- | --- |
| `jwtEditorTab` | `JWT Editor` in the 17-tab nav strip; key store starts `No keys. Generate one, or import a PEM/JWK.` |
| `generateKeys` | `oct-256 · oct · HS256 · 256` + `rsa-2048 · rsa · RS256 · 2048` rows with thumbprints |
| `decodeToken` | `{"alg":"HS256","typ":"JWT"}` / `{"sub":1001,"name":"alice","role":"user"}` / `JWS · alg HS256 · 136 chars · signature 32 bytes` |
| `crackSecret` | `✔ weak secret found: "secret" (attempt 39 of 103978)` |
| `signAndVerify` | payload rewritten to `role: admin` → `signed HS256 …` → `✔ valid — signature verifies with key k677154b16bda (HS256)` |
| `attacks` | none / embedded jwk (RS256) / key confusion (HS256 over the public PEM) / psychic `300402000200` / `jku https://collab.example/jwks.json` / `kid ../../../../dev/null` |
| `exportKey` | private JWK 1,674 bytes starting `{ "alg": "RS256", "d": "…` |
| `messageEditorTab` | the `JWT` tab appears in the Repeater request editor, Sign + **Apply** → toast `JWT applied to the request`, Raw view carries the new token (`role: root`) and not the old one |
| `passiveScanJwtIssue` | `Passive scan: 1 new issue(s), 1 total` → `1 High firm JWT signed with a weak HMAC secret jwt-weak-secret /api/weak HS256` |

Also re-run green on the same binary: `message-editor`, `message-editor-depth`,
`message-editor-toolbar`, `repeater-history`, `repeater-context-settings`, `phase2`, `editor-hex`.

**Recorded limits (JWT Editor parity gaps).** JWE **encrypt / decrypt** and the JWE hex fields are not
implemented (`JWTDecode` detects a 5-part JWE and says so; `JWTVerifyToken` / `jwtAttack` refuse it);
key types **x25519/x448, Ed448 and PBES password keys** are not supported (Ed25519 only, and no
`PBES2` algorithms); the **Intruder JWS payload provider** and the **scanner JWS insertion-point
provider** are not implemented (no such provider interface exists in dkproxy's Intruder or scanner);
"Embedding a Collaborator payload" is a header setter only (`jku` / `x5u` attacks) — dkproxy does not
correlate the fetch with Collaborator; keys live in the project meta, not in the global user options;
`JWTBruteSecret` walks the whole 103,978-entry list inline (no worker pool, no progress bar) and
caches per token.

### R79 P64 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0, 2026-12-28 13:13)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0); `--version` → `dkproxy 0.2.0`;
JWT markers present in both Windows executables (`jwtAttack` ×2 in `windows-amd64.exe` and
`windows-amd64-server.exe`).

| artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 245,097,984 | `71c3ffccceb97d051a529f8e20a6031f2219b297439397ece41927c54a74d054` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 31,420,928 | `51c3bfd01412525acd8e1607fb449c751b5cf4238a59e353559119b22fda6400` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 226,178,244 | `ed4e2cce5086de289cd93ca0146e79bfc31b14cfd4d407a1fdfeb00a4004b378` |
| `dkproxy-0.2.0-linux-amd64` | 30,975,296 | `69d51990c4e4fe60a94b03f29ec465f252587a39683020ae29c3c9eb67311549` |
| `dkproxy-0.2.0-linux-amd64-server` | 30,057,496 | `b868294d8361363ffc156335842dc77912e6ac5b7ec26694ecb0eb641ded4cd1` |
| `dkproxy-0.2.0-linux-amd64.deb` | 195,259,204 | `2e71cea3f800c7bdf7c366f48ffd476cd5e6211497fa61592c859d6da8e68a4b` |
| `dkproxy-0.2.0-macos-arm64.zip` | 199,732,321 | `85dc07b6f5548fc62e782f0b9ffa2708fa41c08a25a424fe233524641df5034a` |

### R79 P65 — the Java extension importer: parse a Burp `.jar` / `.class` / `.java`, map its callbacks, install the generated dkproxy extension

Two asks in one message: *"Still in the extension APIs there is no Extension Tabs (uiTab hooks) No uiTab
hook registered"* and *"can we implement the parser which directly import the java extension and parse
and import it as we have jython for java which can be used to install python extensions."*

**Why the uiTab block was empty.** `Extensions → APIs → Extension tabs (uiTab hooks)` reads
`ExtensionsState.tabs`, which is filled only when a loaded extension actually calls `api.uiTab(title,
fn)`. None of the shipped catalogue entries does: the 11 BApp Store ports (JS Miner, Retire.js, …) are
passive/active logic without UI, and the JWT Editor is a native tab. Two Store entries *do* register a
uiTab — **Example extension (JavaScript API)** and **Full Extender API example** — and now the empty
state says so instead of the bare "No uiTab hook registered": it names `api.uiTab(title, fn)`, the two
Store entries, and the Java importer (a Burp `ITab` becomes a uiTab).

**The importer (`javaext.go`).** dkproxy is a pure Go binary with no JVM, so a Java extension is
**parsed, not executed** — and the report says exactly that. Three artefact formats are read:

| input | how |
| --- | --- |
| `.java` source | comments stripped by a lexer that keeps string/char literals; type declarations (`class`/`interface`/`enum`/`record` with `extends`/`implements`), method declarations with their parameter lists, and the string literals (for the tab caption) are scanned |
| `.class` | the JVM class file (JVMS 4.1) is decoded: magic, constant pool (Utf8, Integer, Float, Long/Double — the two-slot quirk is handled — Class, String, Methodref/Fieldref/InterfaceMethodref, NameAndType, MethodHandle, MethodType, Dynamic/InvokeDynamic, Module/Package), this_class/super_class, the interfaces array, every field and method with name + descriptor, and the `SourceFile` attribute; CP `String` entries give the literal constants |
| `.jar` | every `.class` entry is parsed (inner `$` classes included, resources ignored); the classes are aggregated, so a listener that lives in an inner class still contributes its hooks |

**Burp → dkproxy mapping** (a catalogue in the file, each with a support level and a note):

| Burp interface | dkproxy hooks | support |
| --- | --- | --- |
| `IBurpExtender` | `initialize` | full |
| `IHttpListener` | `onRequest`, `onResponse` | full |
| `IProxyListener` | `onRequest`, `onResponse` | partial (no intercept decision point) |
| `IScannerCheck` | `scanCheck` | partial (`doPassiveScan` maps; `doActiveScan` needs insertion points) |
| `ITab` | `uiTab` | partial (the Swing `JComponent` becomes HTML) |
| `IContextMenuFactory` | `contextMenu` | full |
| `IMessageEditorTabFactory` | `editorTab` | partial (HTML) |
| `IScannerInsertionPointProvider`, `IMessageEditorController`, `IExtensionStateListener`, `IScopeChangeListener`, `ISessionHandlingAction`, `ICollaboratingCollaborator`-style clients | — | none, named in the report |

Method-level map too (`registerExtenderCallbacks`, `processHttpMessage`, `processProxyMessage`,
`doPassiveScan`, `doActiveScan`, `consolidateDuplicateIssues`, `getTabCaption`, `getUiComponent`,
`createContextMenuItems`, `createNewInstance`, `extensionUnloaded`, `scopeChanged`, `performAction`,
`getActionName`, `getInsertionPoints`, `registerHttpListener`, `registerScannerCheck`,
`registerContextMenuFactory`, `registerMessageEditorTabFactory`, `addSuiteTab`).

**What the importer produces.** A dkproxy JavaScript extension (JavaScript) with the usual header
(`//@id`, `//@name`, `//@source`, `//@hooks`, `//@description`), a `function initialize(api)` that
registers every mapped hook, comments naming the Java class + method each hook stands for, and a
`// Not mapped …` line listing what has no equivalent. The paths that need real work are left as
pass-throughs with a comment saying what to port — nothing is faked as working. The uiTab title comes
from the `getTabCaption` string literal when one exists (the report records `captionFrom`), else the
class simple name.

**Bindings + UI.** `App.JavaExtInspect(fileName, dataBase64) JavaExtReport` (parses, nothing saved,
nothing runs) and `App.JavaExtImport(fileName, dataBase64) JavaExtImportResult` (parses, writes the
Script library item, enables it, reloads the runtime). `wails3 generate bindings` regenerated. The
Extensions → **APIs** tab gained an **Import a Java extension (.jar, .class or .java)** block: a file
picker, **Inspect** → the capability report (file/format/bytes/classes, an interface table with
support badges, the hooks, the "Not mapped" callout, the uiTab caption and its provenance, the class
list) and the generated extension in a `<details>` preview → **Install & enable** → toast with the
hooks registered.

**Tests — `javaext_test.go`** (5 tests): `TestJavaExtSourceParsing` (a full `IBurpExtender,
IHttpListener, ITab, IScannerCheck` source: interfaces, hooks, unmapped `doActiveScan` /
`extensionUnloaded`, caption `"My Ext"` from `getTabCaption`, the generated text, plus loading it in
the goja runtime — the hooks register, `rt.Tabs()` returns the tab, the pass-through `onRequest`
leaves a flow untouched), `TestJavaExtReportIsPureJavaSource` (garbage source and a truncated class
file report errors), `TestJavaExtClassFileParsing` (a hand-built class file: name, super, interfaces,
methods, string constant, `SourceFile`), `TestJavaExtJarParsing` (a jar with a main class and an inner
`$Listener` class implementing `IHttpListener` plus a resource — 2 classes, http hooks appear; a
corrupt jar errors), `TestJavaExtImportInstallsAndRuns` (inspect saves nothing; import saves + enables
+ reloads; the runtime registers the uiTab; `ExtensionsState.Tabs` and `App.ExtensionTabs()` list it;
a non-base64 payload and an empty payload are errors). `go vet .` silent, `go test . -count=1` →
`ok dkproxy 22.954s`.

**Smoke — `scripts/ui-desktop-java-extension-import-smoke.cjs`** on `bin/dkproxy-dev126.exe` →
`RESULT_JSON ok:true`, 4 steps:

| step | measured |
| --- | --- |
| `importerVisible` | Extensions → APIs shows the reworded empty uiTab block (`No uiTab hook registered. An extension registers one with api.uiTab(title, fn) — the Store's Example extension…`) and the `#ext-java-import` block |
| `inspect` | `DemoExt.java · java · 724 bytes · 1 class(es) · hooks: initialize onRequest onResponse scanCheck uiTab`, generated extension 2,245 bytes with `api.uiTab("Demo Tab"` |
| `install` | toast `Imported Demo Tab — imported Java extension — hooks: initialize, onRequest, onResponse, scanCheck, uiTab…`; `#ext-api-tabs` now lists `{title: "Demo Tab", frame: true}`; the uiTab hook row reads `available · 1 registered`; the nav strip gained `Demo Tab` |
| `scriptLibrary` | `Demo Tab — imported Java extension` is a Script library item, language `javascript` |

**R79 P64 audit and the three pins it moved.** `report/clone-r79p64-smoke-audit.log` (143 smokes on
`bin/dkproxy-dev125.exe`): **140 PASS / 3 FAIL**, all three stale pins from the JWT Editor work, fixed
here and re-run green on dev126: `ui-desktop-smoke.cjs` and `ui-desktop-open-suite-ui-smoke.cjs`
expected the 16-tab nav strip (now 17 — `JWT Editor` sits after `Decoder`; `ui-desktop-smoke` compares
the whitespace-stripped string, so `JWTEditor`), and `ui-desktop-scan-wizard-smoke.cjs` pinned
`14 passive + 8 active · 22 checks` / 14 custom checkboxes (now `16 passive + 8 active · 24 checks`,
18 checkboxes, `18/18 → 0/18 → 1/18`, Fast review `16 checks over all captured flows`).

**R79 P65 audit.** `report/clone-r79p65-smoke-audit.log` — all **144** `scripts/ui-desktop-*.cjs`
smokes on `bin/dkproxy-dev126.exe` (`-tags server`, fresh appdata, `settings.json` deleted between
smokes): `# total=144 failed=0` / `AUDIT_DONE pass=144 fail=0`.

### R79 P66 — Montoya API interface names in the Java importer catalogue (one revertable commit)

Ask: *"Add montoya api interface names to the catalogue, But make it revertable via git if not work
intended."* The whole round is a single commit, so `git revert <sha>` removes it cleanly.

**Source of the names.** The catalogue entries were taken from the **montoya-api 2026.7** jar
(`net.portswigger.burp.extensions:montoya-api`, 181,538 bytes, 277 classes under `burp/api/montoya`),
downloaded from Maven Central and read with a small class-file lister — not from memory. The interfaces
added, with the hooks they map to:

| Montoya interface (`burp.api.montoya…`) | dkproxy hooks | support |
| --- | --- | --- |
| `BurpExtension` | `initialize` | full (`initialize(MontoyaApi)`; suite tabs are registered by call — `api.userInterface().registerSuiteTab(title, component)` — so a Montoya tab has no interface to detect) |
| `http.handler.HttpHandler` | `onRequest`, `onResponse` | full (`handleHttpRequestToBeSent` / `handleHttpResponseReceived`) |
| `proxy.http.ProxyRequestHandler` | `onRequest` | partial (no intercept decision stage) |
| `proxy.http.ProxyResponseHandler` | `onResponse` | partial |
| `ui.contextmenu.ContextMenuItemsProvider` | `contextMenu` | full (`provideMenuItems`) |
| `ui.editor.extension.HttpRequestEditorProvider` | `editorTab` | partial (HTML only) |
| `ui.editor.extension.HttpResponseEditorProvider` | `editorTab` | partial |
| `ui.editor.extension.WebSocketMessageEditorProvider` | — | none |
| `ui.editor.extension.ExtensionProvidedHttpRequestEditor` / `…HttpResponseEditor` / `ExtensionProvidedEditor` | `editorTab` | partial |
| `scanner.scancheck.PassiveScanCheck` | `scanCheck` | partial (`doCheck`; the AuditIssue model must be rebuilt with `api.issue`) |
| `scanner.scancheck.ActiveScanCheck` | — | none (needs Montoya's audit insertion points) |
| `http.sessions.SessionHandlingAction` | — | none |
| `extension.ExtensionUnloadingHandler` | — | none |

Callback method names added to the method map (22): `initialize`, `enhancedCapabilities`,
`handleHttpRequestToBeSent`, `handleHttpResponseReceived`, `handleRequestReceived`,
`handleRequestToBeSent`, `handleResponseReceived`, `handleResponseToBeSent`, `provideMenuItems`,
`provideHttpRequestEditor`, `provideHttpResponseEditor`, `provideMessageEditor`, `doCheck`,
`checkName`, `consolidateIssues`, `caption`, `uiComponent`, `isModified`, `isEnabledFor`,
`setRequestResponse`, `getRequest`, `getResponse`, `selectedData` — each with a support level and a
note.

**Name resolution is now package-aware.** A `.class`/`.jar` records qualified names, so the lookup is
by fully qualified name first (`burp.api.montoya.http.handler.HttpHandler`) and only a bare simple
name (a `.java` source) falls back to the simple-name table. The `.java` scanner now reads the
`import` lines and resolves the simple name to its package, so a class that does
`import com.sun.net.httpserver.HttpHandler; … implements HttpHandler` is **not** mistaken for the
Montoya interface — it is listed as unmapped. Same for `com/example/HttpHandler` in a jar.

**Two parser/generator fixes that came with it.** Methods in a `.java` source are now attributed to the
nearest type declared before them (a `static class Handler implements HttpHandler` keeps its own
methods instead of having them heaped onto the first class), and the generated extension's provenance
comments name the Montoya callback (`// burp.api.montoya.http.handler.HttpHandler.handleHttpRequestToBeSent
/ handleHttpResponseReceived`, `// Java: Handler`). A Montoya extension without `ITab` never gets an
`api.uiTab(...)` call. The Extensions → APIs report table shows the interface package under the name.

**Verified.** `javaext_test.go` grew from 5 to 8 tests — `TestJavaExtMontoyaSourceParsing` (imports
resolved, `BurpExtension`/`HttpHandler`/`ContextMenuItemsProvider`, hooks `initialize, onRequest,
onResponse, contextMenu`, the Montoya callback method map, per-class method attribution, the generated
extension text, and loading it in the goja runtime), `TestJavaExtForeignHttpHandlerNotMapped`,
`TestJavaExtMontoyaClassFileAndJar` (FQN resolution from a `.class`/`.jar`, the foreign `HttpHandler`
excluded). `go vet .` silent, `gofmt` clean, `go test . -count=1` → `ok dkproxy 22.315s`.
`ui-desktop-java-extension-import-smoke.cjs` gained a **`montoyaApi`** step (now 5 steps, `ok:true` on
`bin/dkproxy-dev127.exe`): the report reads `MontExt.java · java · 942 bytes · 2 class(es) · hooks:
initialize onRequest onResponse`, the interface row is `BurpExtension burp.api.montoya full …`, and
the install toast is `Imported MontExt — imported Java extension — hooks: initialize, onRequest,
onResponse. It is in the Script library, enabled.` The neighbouring smokes
(`ui-desktop-extender-api-smoke`, `ui-desktop-extensions-tabs-smoke`,
`ui-desktop-agents-extensions-smoke`, `ui-desktop-smoke`) re-ran green on dev127.

### R79 P67 — Intruder → Payloads → "Runtime file": Browse… opens a file browser instead of typing a path

Ask: *"IN intruder's payload options for Runtime file payload add button which load from the file
system browse filesystem for the runtime text file wordlist, not just put absolute path."* The
attached Burp screenshots showed the **Browse…** button beside the path → the "Select file" dialog
(filename box, file list, Files of type, Open/Cancel) and the pane's **Payload count: 0** until a
file is picked.

**Go (`fsbrowse.go`).**

| binding | returns |
| --- | --- |
| `App.BrowseFilesystem(dir)` | one directory as the browser shows it: `dir` (resolved), `parent`, `sep`, `home`, `desktop`, `roots` (the drive letters that exist on Windows, `/` elsewhere), `entries` — **directories first, then files, both by name (case-insensitive)**, each with `isDir`/`size`/`hidden` (symlinks are followed to decide dir vs file), capped at 2,000 entries with `truncated`; an **empty `dir` opens the home directory**; a path that does not exist — or a file — **falls back to the nearest existing directory** and says why in `note`; `error` only when nothing above exists |
| `App.PayloadFilePreview(path)` | the probe of a chosen file: `ok`, `lines` (non-empty lines — the same rule `expandPayloadSet` applies to type `file`), `size`, `head` (first 5 payloads), `isDir`, `error` for a directory / missing file / oversize file (> 10 MiB, refused before reading) / empty file ("the file has no payloads") |

`expandPayloadSet` now runs the `~` path through the same `expandHomePath` the browser and the
preview use, so a path typed by hand behaves exactly like one picked in the dialog. Both bindings are
read-only and local — nothing is written, no request is made.

**Frontend.**

- The Runtime file field is now `path box + Browse… button`, with a status line under it:
  `No file chosen — pick a text file to use as payloads (one payload per line).` → `3 payload(s) · 16 bytes`
  or the error the probe returned. `intruderPayloadCount` returns the probed count for type `file`, so
  **Payload count / Request count show the real numbers before the attack runs** (0 until a usable
  file is picked, as in Burp). `probeIntruderPayloadFiles()` re-probes after a render, so a path
  loaded from a saved attack or the project shows its count too (updates in place, no focus loss).
- **Select payload file** dialog (`showPayloadFileBrowser`), in the app's own `.app-dialog` layer —
  not a native dialog, so it behaves the same in the desktop app and in server mode: `Look in:` path
  box (+ Enter to jump) and an `Up` button; `Home`, `Desktop` and drive roots; the list with 📁
  folders first and 📄 files with sizes, single click selects and fills `File name`, double-click a
  folder enters it, double-click a file opens it; `File name:` box; `Files of type:` with **Text files
  (*.txt; *.lst; *.csv; *.log; *.dic)** (binaries hidden) and **All files (*)**; `Open` / `Cancel` /
  ✕ / Escape / click-outside. `Open` resolves the file through `App.PayloadFilePreview` — a bad name
  stays in the dialog with the reason (`cannot read …`), a folder name walks into that folder, and
  only a usable payload file closes the dialog and fills the path.

**Tests — `fsbrowse_test.go`** (5 tests): `TestBrowseFilesystemListsDirsFirst` (order, sizes, hidden
flag, entering a subdir), `TestBrowseFilesystemFallbacks` (missing path → nearest ancestor + note,
file path → its directory + note, empty string → home), `TestExpandHomePath` (`~`, `~/x`, relative
paths untouched), `TestPayloadFilePreview` (3-line file, blank lines ignored, empty file / directory
/ missing / blank path errors, the size cap enforced before reading), and
`TestPayloadFilePreviewMatchesExpandPayloadSet` — the count the pane shows is exactly the number of
payloads `expandPayloadSet` produces for the same file.

**Smoke — `scripts/ui-desktop-intruder-runtime-file-browse-smoke.cjs`** on `bin/dkproxy-dev129.exe`
→ `RESULT_JSON ok:true`, 7 steps:

| step | measured |
| --- | --- |
| `browseButton` | label `Browse…`, payload count `0`, status `No file chosen — …` |
| `dialogOpens` | opened at `C:\Users\DK`, roots `Home, Desktop, C:\, D:\, V:\, W:\, X:\, Z:\`, 2 file-type filters |
| `navigate` | typed the fixture dir → list `["fuzz", "fuzzlist.txt"]` (folder first), `data.bin` hidden under the Text files filter and shown under All files |
| `enterAndUp` | double-click `fuzz` → entered it, `Up` → back to the fixture directory |
| `openFile` | a bad name refused in the dialog (`cannot read …\nope.txt`); clicking the row + Open → path `D:\dkproxy\analysis\tmp\r79p67-shots\r79p67-…\fuzzlist.txt`, **payload count 3**, status `3 payload(s) · 16 bytes`, toast `3 payloads` |
| `reopenAndCancel` | Browse… again starts at the file's directory; Cancel leaves the path unchanged |
| `attackUsesFile` | run the attack → 4 rows (baseline + 3), payloads `admin`, `root`, `test` sent — e.g. `2 admin 200 09:39:46 4 ms 4 ms — — 16 B` |

Neighbouring smokes re-ran green on dev129: `intruder-payloads`, `intruder-payload-sets`,
`intruder-side-panels`, `dashboard-intruder-inline`, `intruder-tabs`.

**R79 P67 audit.** `report/clone-r79p67-smoke-audit.log` — all **145** `scripts/ui-desktop-*.cjs` smokes
on `bin/dkproxy-dev129.exe` (`-tags server`, fresh appdata, `settings.json` deleted between smokes):
`# total=145 failed=0` / `AUDIT_DONE pass=145 fail=0` (2026-12-29 10:06).

### R79 P67 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0, 2026-12-29 10:09)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0); `--version` on the
shipped server exe → `dkproxy 0.2.0`; P67 markers in both Windows executables (`BrowseFilesystem` ×2,
`PayloadFilePreview` ×4, `pfb-dialog` ×2, `Select payload file` ×2 in `windows-amd64.exe` and
`windows-amd64-server.exe`).

| artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 245,227,520 | `b9151eb5f549f9bf6888c5354f029b8ab679c4e2b6c7742f07fe69ca289bf395` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 31,549,952 | `c0adc71eef3e3a6ff729707f819b0f20d66e0f4035a4576f1ee8649586027ceb` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 226,228,612 | `92d94eef2fdb83ac94f11f45cc575dab825f98660009e92dde5cfb3ebaf09105` |
| `dkproxy-0.2.0-linux-amd64` | 31,106,944 | `3bcb126b011f4c4ead965b24f5f3c1fb8c72c2dbff637f8c24e23d00c5834e4c` |
| `dkproxy-0.2.0-linux-amd64-server` | 30,189,144 | `4044b793e9ace20fe4dd89425a06ce3b6369f1452889e6aa0931e508797708c8` |
| `dkproxy-0.2.0-linux-amd64.deb` | 195,384,836 | `9718501361932d16a76639115c77e5241b75d4907f728589c9fb2a3c2ee7c12f` |
| `dkproxy-0.2.0-macos-arm64.zip` | 199,823,660 | `211533285c11454d25e1dbff11add0d26cd1bde878f7b9990c9f28fa12b88493` |

### R79 P68 — payload counts are unlimited: the per-set cap, the file-size cap and the request cap are gone

Ask: *"Increase the paylaods count limit from perticular set to Unlimited, there is no limit on how
many payloads are there in the file remove hte linmit."*

**What was capped before, and what happens now.**

| limit (before) | now |
| --- | --- |
| `payloadMaxValues = 200000` — a payload set could hold at most 200,000 values: refused by `PayloadFilePreview` ("file holds more than 200000 payload lines" — the payload count stayed 0), by `readPayloadFileLines`, `genCustomIterator` (per part and total), `genCharacterSubstitution`, `genUsername`, `genBitFlipper`, and the `numbers` range | **removed** — every value in the file/list/range is a payload |
| `payloadMaxFileBytes = 10 << 20` — a payload file over 10 MiB was refused in the preview, in `resolvePayloadFile` and skipped by `ListPayloadDirectory` | **removed** — any file size is read; files are streamed line by line (`bufio.Reader`, no line-length or line-count limit) instead of being read as one string |
| `payloadMaxDirFiles = 500` — a directory payload list errored above 500 files | **removed** |
| `generatorCap = 200000` (character frobber / character blocks / brute forcer), dates `> 10000`, null payloads `> 10000` | **removed** — the generated types are limited only by the single memory guard below |
| `Max requests` defaulted to 2,000,000 (and the saved-attack importer clamped anything larger to 2,000,000) — a payload set past that failed with "attack has more than max_requests" | `Max requests` is now **0 by default and 0 means unlimited**; the plan is sized by the payload sets alone. An explicit value still caps the attack (the field's placeholder says `0 = unlimited`), and an imported saved attack keeps its own value as written |

**The one ceiling left** — `payloadMaterialiseLimit = 5_000_000`: the generated (exponential) types
(character frobber, character blocks, brute forcer, dates, null payloads) refuse only when the set
would be larger than one process can hold in memory, and the custom iterator refuses only on an
integer overflow (the count would wrap). The message says exactly that; it is not a policy limit and it
never applies to files, directories, lists, numbers ranges or any list-driven generator.

**Files.** `intruder_payloads.go` (constants, `readPayloadFileLines` streamed, `resolvePayloadFile`,
`ListPayloadDirectory`, the list-driven generators), `intruder_generators.go`, `intruder.go` (numbers,
`file` payload set via `readPayloadFileLines`, plan cap only when `MaxRequests > 0`),
`intruder_io.go` (no default/clamp), `fsbrowse.go` (`PayloadFilePreview` streams the file, no count or
size cap), `frontend/src/main.js` (`maxRequests` 0 = unlimited in the state, the Settings pane and the
attack window; null-payloads count input has no `max`; the block/brute-forcer count preview mirrors the
memory guard instead of hiding counts past 8 characters).

**Tests.** `intruder_unlimited_test.go` (new, 3 tests): `TestPayloadSetsHaveNoCountLimit` (numbers
1..200,001 → 200,001 values; custom iterator 1,000 × 300 → 300,000; 100-year dates → 36,525+; null
payloads 25,000; substitution/bit-flipper uncapped), `TestRuntimeFilePayloadsHaveNoCountLimit`
(250,001-line file: preview says 250,001 and the attack set has the same 250,001 values),
`TestPlanWithoutMaxRequestsIsUnlimited` (250,000 payloads with no Max requests plan 250,001 items;
an explicit `MaxRequests: 1000` still caps). Updated: `fsbrowse_test.go` (250,001-line preview and a
13 MiB file preview both OK), `intruder_payloads_test.go` (250,000-line and ~11 MB payload files read
in full and offered by `ListPayloadDirectory`), `intruder_limits_test.go` / `intruder_io_test.go`
(`Max requests` default 0 and no import clamp). `go vet .` silent, `gofmt` clean,
`go test . -count=1` → `ok dkproxy 23.554s`.

**Smoke — `scripts/ui-desktop-intruder-unlimited-payloads-smoke.cjs`** on `bin/dkproxy-dev130.exe` →
`RESULT_JSON ok:true`, 3 steps: `maxRequestsUnlimited` (`value 0`, `placeholder 0 = unlimited`),
`manyLinesAccepted` (250,001-line wordlist → payload count **250001**, status
`250001 payload(s) · 2638901 bytes`, no limit message), `bigFileAccepted` (11,000,200-byte wordlist →
count 200, status `200 payload(s) · 11000200 bytes`). Re-ran green on dev130:
`intruder-runtime-file-browse`, `intruder-payloads`, `intruder-payload-sets`, `intruder-baseline`,
`intruder-grep-extract`.

**R79 P68 audit.** `report/clone-r79p68-smoke-audit.log` — all 146 `scripts/ui-desktop-*.cjs` smokes on
`bin/dkproxy-dev130.exe` (`-tags server`, fresh appdata, `settings.json` deleted between smokes):
`# total=146 failed=1`. The one failure was a stale pin, not a regression:
`ui-desktop-intruder-progress-smoke.cjs` expected the old `Max requests` default `2000000`; the pin now
expects `0` (unlimited) in `d7a106c` and the smoke re-ran **PASS** on dev130
(`maxRequestsDefault {config:"0"}`, `explicitCapStillApplies` → `attack has more than max_requests (5)`)
— so **146/146**.

### R79 P68 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0, 2026-12-29 10:46)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0); `--version` on the
shipped server exe → `dkproxy 0.2.0`; markers in both Windows executables: `0 = unlimited` ×3
(the Max requests placeholder in the Settings pane and the attack window), `BrowseFilesystem` ×2,
`JavaExtImport` ×4.

| artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 245,227,008 | `ed65cd052458953ec2408d3311afdc0bb00e3a9de1f6d1fda22619a330abdad2` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 31,549,440 | `0775899adfb561b8f5b4678e1ac02e13fbac050f0f8f0478eee3b70d7b0e76b6` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 226,228,299 | `c2183a52147b7f4c0ed704c7730bb558e35cf8ef4b08cf2e518b47fedfd2c33d` |
| `dkproxy-0.2.0-linux-amd64` | 31,106,944 | `4f278f3b51043d565d4644ddc651af7d0228b111ad9141f08560b95ab898a0f5` |
| `dkproxy-0.2.0-linux-amd64-server` | 30,189,144 | `9720ced0408bb5ded41e84cfb31a7628d6b138d55919ea4544ac4a6577540fa5` |
| `dkproxy-0.2.0-linux-amd64.deb` | 195,377,108 | `831ea5b46692d20987522a36f65feee1f853532a7088bbeb4c3f22a0f1920afb` |
| `dkproxy-0.2.0-macos-arm64.zip` | 199,824,505 | `2ad8507959179c1b3dff24a73417e6b4d97d4b0587257deafd55dbeccdada7cb` |

### R79 P69 — Dashboard: select several tasks and delete them from the project

Ask: *"in the dashboard make options to select multiple and delete them from the project"* (Burp's task
list with several tasks selected and Delete in the context menu).

**What was there before.** The Dashboard task pane could delete exactly one task at a time — the card's
"⋮" menu / right-click menu (Delete, Rename task) — plus a **Clear** button that wiped *every* task.
There was no way to tick individual tasks.

**Now.**

- **A checkbox on every task card** (`.dtc-check`, first thing in the card's title row). Ticking one
  toggles the multi-select set and leaves the detail-pane selection alone; **Shift-click** ticks or
  unticks the whole range back to the last checkbox that was clicked.
- **A select bar above the list** (`#dash-selbar`): `Select all` (the tasks the filter currently shows;
  checked / indeterminate / clear follows the selection), the live `N selected` count, **`Delete N`**
  (disabled with nothing selected, label `Delete 2`, `Delete 5`, …), and **`None`** to drop the selection.
- **`Delete N` asks first** — the in-app confirm names the count ("Delete 2 tasks" / "Delete 2 tasks
  from this project?" / OK `Delete 2 tasks`); Cancel keeps every task and the selection. A single task
  keeps the old wording ("Delete task `<title>`?").
- **Right-click menu follows the selection**: right-click on a checked card while several are checked
  offers `Delete N tasks` (and deletes exactly those); right-click on anything else still offers the
  plain `Delete` for that one task. **Rename task** is unchanged.
- After the delete the selection is cleared, the deleted ids cannot come back on refresh or reload, and
  the pane falls back to the first remaining task (or the "No tasks yet" empty state).

**Backend.** `Store.DeleteTasks(ids []int64) (int, error)` deletes the rows in **one transaction** and
reports how many went away; ids that no longer exist are ignored (a stale selection never fails the
whole delete, duplicates are harmless). `App.DeleteTasks(ids []int64) (int, error)` is the Wails
binding (regenerated into `frontend/bindings/`). `App.DeleteTask` / `Store.DeleteTask` are unchanged.
Like the single-task delete, it removes the task rows from the project; the separate `intruder_runs` /
`issues` records are not cascaded (same behaviour as before).

**Files.** `store.go` (`DeleteTasks`), `app.go` (`DeleteTasks` binding), `frontend/bindings/*`
(regenerated), `frontend/src/main.js` (`checkedIds`/`checkAnchor` in the dashboard state,
`dashFilteredTasks`, `renderDashSelBar`, `toggleDashChecked`, the checkbox + select bar in the view,
`deleteDashboardTasks` used by both the bar and the task menu), `frontend/src/style.css`
(`.dash-selbar`, `.dtc-check`, `.dash-task-card.checked`, dark-theme variants), `tasks_bulk_delete_test.go`,
`scripts/ui-desktop-dashboard-multi-delete-smoke.cjs`.

**Tests.** `tasks_bulk_delete_test.go` — `TestDeleteTasksBulk`: an empty selection is a no-op; deleting
2 of 5 leaves the other 3 (newest-first); a stale id plus a live id deletes just the live one; a
duplicated id counts once; `App.DeleteTasks` deletes the last one and reports 1. `go vet .` silent,
`gofmt` clean, `go test . -count=1` → see the audit line below.

**Smoke — `scripts/ui-desktop-dashboard-multi-delete-smoke.cjs`** on `bin/dkproxy-dev131.exe`, 8 steps,
`RESULT_JSON ok:true`:
`checkboxes` (3 cards, 3 boxes, bar starts `0 selected` with Delete/None disabled),
`tickTwo` (`Delete 2`, the two checked cards carry `data-checked="true"`, detail pane untouched),
`shiftRange` (3 selected from a Shift-click), `bulkContextMenu` (`Delete 2 tasks`),
`cancelKeeps` (confirm `Delete 2 tasks` / `Delete 2 tasks from this project?` / OK `Delete 2 tasks`; Cancel
leaves 3 cards and 2 still selected), `deletedSelected` (the 2 go, `2 tasks deleted`, 1 card left,
`1 of 1 task(s)`), `selectAllDeleted` (Select all with 1 left → `Delete` → `No tasks yet`,
`0 of 0 task(s)`, Select all disabled), `persisted` (0 cards after a reload). Screenshot
`r79p69-two-selected.png` reviewed: select bar, per-card checkboxes and the orange checked-card
highlight, nothing overlapping or cut off. Dashboard smokes re-ran green on dev131:
`dashboard-task-menu`, `dashboard-intruder-inline`, `phase2`, `scan-wizard`, `intruder-history`.

**R79 P69 audit.** `report/clone-r79p69-smoke-audit.log` — all **147** `scripts/ui-desktop-*.cjs`
smokes on `bin/dkproxy-dev131.exe` (`-tags server`, fresh appdata, `settings.json` deleted between
smokes): `# total=147 failed=0` / `AUDIT_DONE pass=147 fail=0` (2026-12-29 18:55).

### R79 P69 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0, 2026-12-29 18:58)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0); `--version` on the
shipped server exe → `dkproxy 0.2.0`; markers in both Windows executables: `dash-selbar` ×3,
`DeleteTasks` ×2, `checkedIds` ×8, `BrowseFilesystem` ×2.

| artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 245,233,152 | `6864b5eec868e0e43a656221a67799bfa305420f0b0c3f16f5963cc60b2b1a02` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 31,555,072 | `8ddcbfab7d0f9cbd70fcb6769ff15c21365653aec367784c24eaea8f70fbd66a` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 226,230,362 | `ac1d01ab33e68757bf14daed5bf2848a8d432d99eb0c73b3560fdc25f60319b9` |
| `dkproxy-0.2.0-linux-amd64` | 31,111,040 | `db291f9d353c42f3829c744eeafed9f763de8dfc3965317a641c1bb505cb4809` |
| `dkproxy-0.2.0-linux-amd64-server` | 30,193,240 | `c2ec5d0e95594840b8961bf9617516008df9b9188ade4eeda25f356f0ec43cba` |
| `dkproxy-0.2.0-linux-amd64.deb` | 195,398,396 | `d0b0959486de81524ad6f2eda7b6d49d958787daadd63a2aff90ff470fbbbf52` |
| `dkproxy-0.2.0-macos-arm64.zip` | 199,826,580 | `95374b37f882f268555dd023fb4db3018b10751d54c14ead2d67aac68e04307b` |

### R79 P70 — Does a big project slow dkproxy down? Is the taskbar item permanently "Chromium"? (measurement, no product change)

**1. Big project = bigger SQLite database, and three places where the UI pays for it.**

Architecture: the UI is a Vite-built single-page app (Chromium app window on Windows, WebView2 window
in the plain build, system browser in `--server` mode) that talks to the Go backend over Wails
bindings; every project is one SQLite file (`PRAGMA journal_mode=WAL; synchronous=NORMAL`), the `flows`
table stores the full request/response JSON (`request_json`, `response_json`), and `loggerMaxFlows`
defaults to `0` = **no pruning**, so the table grows with the project.

Measured on this machine (`store_scale_bench_test.go`, 2 KB request body + 2 KB response body per
flow, `go test . -run '^$' -bench BenchmarkLargeProject -benchtime 3x`):

| case | ns/op | reading |
| --- | --- | --- |
| 5,000 flows — HTTP history page (1,000 rows, no filter) | 31.6 ms | the normal load |
| 20,000 flows — HTTP history page (1,000 rows, no filter) | 66.8 ms | 2× rows → 2× time (linear in rows, the index `flows_started_idx` keeps the ORDER BY cheap) |
| 20,000 flows — the same page **with a text filter** | **838 ms** | the filter is `LIKE '%q%'` on url/host/method/path/note **and request_json/response_json**, i.e. a full-table scan of every body: 12× slower than the unfiltered page |
| 20,000 flows — `COUNT(*)` + 1 row | 16.6 ms | paid by **every** list call (HTTP history, Logger, the Dashboard poll) |
| seeding the 20,000 flows (derived from the 24.2 s run total) | ≈0.3 ms per insert | ~3,000 captured flows/s before the capture path becomes the limit |

Also paid per page: the binding ships the full bodies — a 1,000-row history page with 2 KB bodies is
≈3.9 MB of JSON through the WebView on every load (`GetFlowsBySource("proxy", 1000, …)`, Logger
`GetFlows(1000, …)`, the Dashboard/`phase2` views `GetFlows(2000, 0, "")`, list cap 2,000 in
`listFlows`, Dashboard tasks capped at 100 per `GetTasks(100)`).

So: **yes, a large project slows the UI down**, predictably: (a) the text filter is the heavy one
(full scan incl. bodies), (b) every list load carries whole bodies to the renderer and re-renders a
1,000-row table (no virtualisation), (c) SQLite file size/disk. What is *not* affected: the capture
path itself (per-insert ~0.3 ms, WAL), and the plan/build side (Intruder payload sets, tasks) is
independent of the flows table. Remedies available today: clear/prune the flow log (Logger → Clear
log, `loggerMaxFlows > 0` keeps at most N flows), or work in a fresh project for a new target.

**2. The taskbar item is "Chromium" because the Windows exe hosts the UI in a Chromium app window.**

`scripts/build.ps1 -EmbedBrowser` builds with `-tags server,chromiumhost,production`
(`chromium_host.go`, `const chromiumHost = true`): the exe runs Wails in server mode on a random
loopback port and launches its bundled Chrome with `--app=http://127.0.0.1:<port>/?startup=1
--user-data-dir=<appdata>\dkproxy\chromium-profile`. The window belongs to `chrome.exe`, so Windows
pins it as Chromium — pinning a Chrome `--app` window cannot give it dkproxy's identity (Chrome sets
its own AppUserModelID; `--app-id` only works for installed web apps). This is deliberate: no
WebView2/msedge runtime is used or bundled on Windows.

Two ways to get a real dkproxy taskbar entry:

- **Now, no rebuild:** pin the executable itself (right-click `dkproxy-0.2.0-windows-amd64.exe` →
  *Pin to taskbar*). That pins dkproxy (its icon, its name) as a launcher, but the *running* UI window
  still shows as Chromium in the taskbar (different process/AUMID).
- **Real fix — the WebView2-hosted build** (drop the `chromiumhost` tag; this is the plain Wails
  window, `go build -tags production -o bin/dkproxy-webview2.exe .`): the window is owned by the
  dkproxy exe — icon from `build/windows/icon.ico` (`wails3 generate syso`), title `dkproxy`, own
  taskbar entry, pinning pins dkproxy and the window groups under it. Verified on this host
  (WebView2 runtime 159.0.4402.78 is installed): process `dkproxy-webview2.exe`, `MainWindowTitle:
  dkproxy`, an `msedgewebview2.exe` browser process child of it, and a `PrintWindow` capture of the
  window shows the dkproxy 0.2.0 workbench with the "New project" startup chooser rendered correctly.
  Trade-off: it needs the WebView2 (Edge) runtime — present on Windows 11, and the NSIS installer
  already ships `MicrosoftEdgeWebview2Setup.exe` — instead of dkproxy's own bundled Chrome.

### R79 P71 — Logger "Clear log" must not wipe Proxy → HTTP history (and WebSocket history)

Report: *"when i click on clearlog button the http history also vanised, that should not be happen, fix it."*

**Cause.** `flows` is one table for both views: Proxy → HTTP history reads `GetFlowsBySource("proxy", …)`
(rows with `source='proxy'`), the Logger reads `GetFlows(…)` (every source). The Logger's Clear log called
`App.ClearLogger("http", keep)` → `Store.PruneFlows(keep)` → `DELETE FROM flows …`, i.e. it deleted the
rows HTTP history was showing. The same held for `kind="ws"`: `PruneWSMessages` deleted `ws_messages`,
which is also what Proxy → WebSocket history reads (`GetWSMessages`). The dialog even warned "the same
store as Proxy → HTTP history".

**Fix — the Logger owns its membership, not the data.**

- New column `in_logger INTEGER NOT NULL DEFAULT 1` on `flows` and `ws_messages` (created in the schema
  and added to existing projects by an additive `ALTER TABLE … DEFAULT 1` migration, plus
  `flows_logger_idx ON flows(in_logger, id)`). Every captured row starts out visible in the Logger.
- The Logger lists **only** `in_logger=1`: new bindings `App.GetLoggerFlows(limit, offset, query)` and
  `App.GetLoggerWSMessages(limit, offset, query)` (`Store.ListLoggerFlows`, `Store.ListLoggerWSMessages`);
  `refreshLogger` uses them. `App.GetFlows` / `App.GetFlowsBySource` / `App.GetWSMessages` are unchanged,
  so HTTP history, WebSocket history, Target, Comparer, Scanner and Sequencer are untouched.
- `ClearLogger("http", keep)` → `Store.ClearLoggerFlows(keep)` in one transaction: rows HTTP history
  owns (`source='proxy'`) are **hidden** from the Logger (`in_logger=0`), rows only the Logger showed
  (repeater, intruder, interactsh, …) are deleted (they were deleted before too); `keep > 0` keeps the
  newest `keep` Logger entries the same way. Returns entries cleared + rows physically deleted.
- `ClearLogger("ws", keep)` → `Store.ClearLoggerWSMessages(keep)`: `in_logger=0` only, the rows stay for
  WebSocket history. `CountLoggerRows` counts the Logger's rows (`in_logger=1`), so the toast's
  "N left" is the Logger's own count.
- `LoggerPruneResult` gained `rowsDeleted`; the Clear log dialog now says what happens: *"Clears the
  Logger's HTTP entries. Proxy → HTTP history keeps its captured flows. Logger-only rows (Repeater,
  Intruder, …) are deleted and the database file is compacted."* (same wording for WebSocket).
- The Logger's own Clear stays the only thing that touches the Logger's list: HTTP history's Clear
  (`App.ClearFlows`, "Clear all captured flows in this project?") and `loggerMaxFlows` pruning are
  unchanged and remain the way to free the disk.

**Tests.** `logger_clear_isolation_test.go` (3 new): `TestClearLoggerKeepsHTTPHistory` (2 proxy + 2
intruder flows → keep-2 keeps `/i2`,`/p2` in the Logger, hides `/p1`, deletes `/i1`; clear-all empties the
Logger; HTTP history keeps `/p2`,`/p1` throughout; a new capture shows up in the Logger again;
`CountLoggerRows` = Logger rows), `TestClearLoggerKeepsWebSocketHistory` (keep-1 / clear-all leave
`ListWSMessages` at 2), `TestAppClearLoggerKeepsHistory` (`App.ClearLogger("http", 0)` →
`Deleted 2`, `RowsDeleted 1`, `Remaining 0`; `GetLoggerFlows` empty; `GetFlowsBySource("proxy")` still
has `/a`). `go vet .` silent, `gofmt` clean, `go test . -count=1` → `ok dkproxy 31.996s`.

**Smoke — `scripts/ui-desktop-logger-clear-keeps-history-smoke.cjs`** on `bin/dkproxy-dev132.exe`,
4 steps, `RESULT_JSON ok:true`: `captured` (3 proxied flows → Logger 3 / HTTP history 3),
`loggerClearedHistoryKept` (dialog names the HTTP history, Clear → `Cleared 3 log entries · 0 left ·
database 196.0 kB → 196.0 kB`, Logger 0 rows, **HTTP history still 3 rows** with `/alpha`, `/beta`,
`/gamma`), `newCaptureVisible` (one more request → Logger 1 / HTTP history 4), `wsDialogKeepsHistory`
(WebSocket dialog wording). Logger / history / intruder / repeater smokes re-ran green on dev132:
`logger-clear`, `logger-depth`, `logger-flow-limit`, `logger-ws`, `history-columns`,
`history-filter-parity`, `intruder-history`, `repeater-history`.

**R79 P71 audit.** `report/clone-r79p71-smoke-audit.log` — all **148** `scripts/ui-desktop-*.cjs`
smokes on `bin/dkproxy-dev132.exe` (`-tags server`, fresh appdata, `settings.json` deleted between
smokes): `# total=148 failed=0` / `AUDIT_DONE pass=148 fail=0` (2026-12-29 19:45).

### R79 P71 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0, 2026-12-29 19:48)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0); `--version` on the
shipped server exe → `dkproxy 0.2.0`; markers in both Windows executables: `in_logger` ×14,
`GetLoggerFlows` ×2, `ClearLoggerFlows` ×2, `keeps its captured flows` ×1.

| artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 245,240,832 | `4f88d3690f908790881ed1f4cabc3244d76f540a3ddf109fd35ab60481800ecb` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 31,563,264 | `bc7e9216d7b4458d9146240b79cf3749c79bed063c18b732ba1f5bcc433de0da` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 226,232,875 | `79e4378fdf06c5ce790a51ffa95c3c9d4f0f053b6079b0c24e6eb898d9c4fea8` |
| `dkproxy-0.2.0-linux-amd64` | 31,119,232 | `bd32e50eea898baeb2d042b706efc54ad7a29d8c18d337fce445efead190d1f4` |
| `dkproxy-0.2.0-linux-amd64-server` | 30,201,432 | `459e4eb7fbe4f6e9e27760a94bb8032a38d542a2589c3ffb0f76755e84ee2827` |
| `dkproxy-0.2.0-linux-amd64.deb` | 195,434,232 | `c5b78d88e93fd8b6a473e6a23ab4a22e43b1234747f6da8e04f6746c0fbc7eb3` |
| `dkproxy-0.2.0-macos-arm64.zip` | 199,831,242 | `aa7c04ed9425869ea3c4bd08404e3525d7780b71d540cae055d7a813868985ae` |

### R79 P72 — Collaborator tabs can be renamed (double-click the tab name, like Repeater tabs)

Ask: *"allow collaborator tabs, to be names by clicking same as repeaters tabs we can set the name"*.

**before.** A Collaborator client tab only ever had its auto name (`1`, `2`, `3`, … picked by
`Store.CreateCollabTab`); the strip's name was a plain button that activated the tab and nothing
changed it. Repeater tabs have a double-click rename (in-app "Rename tab" prompt) — the Collaborator
strip had no such path and no rename binding.

**now.**

- **Double-click a Collaborator tab name** in the strip → the in-app *Rename tab* prompt (title
  `Rename tab`, message `Enter a new name for this Collaborator tab`, label `Tab name`, pre-filled
  with the current name, OK `Rename`) — the same dialog Repeater tabs use. The tab's tooltip now reads
  `Double-click to rename · Collaborator tab <name> — N payloads`.
- `App.RenameCollabTab(id, name)` → `Store.RenameCollabTab(id, name)`: trims the name, caps it at
  **60 runes**, refuses an empty/whitespace-only name (`tab name cannot be empty` — the tab keeps its
  old name), errors on an unknown id (`collaborator tab <id> not found`), and returns the updated tab
  with its payloads intact. The name lives in `collab_tabs.name`, so it persists with the project.
- A single click still just activates the tab — `setCollabActiveTab` now returns early when the tab is
  already active (re-rendering there replaced the name button between the two clicks of a
  double-click, the same fix Repeater tabs carry), so a click never opens the rename dialog and the
  dblclick lands.
- Cancel / unchanged name = no-op; the toast reads `Renamed tab to “<name>”`.

**Files.** `collab_tabs.go` (`Store.RenameCollabTab`, `App.RenameCollabTab`), `frontend/bindings/*`
(regenerated), `frontend/src/main.js` (`collabTabStripHtml` tooltip, the dblclick listener on
`.collab-ctab .collab-ctab-name`, `setCollabActiveTab` early return, `renameCollabTab`),
`collab_tab_rename_test.go`, `scripts/ui-desktop-collaborator-tab-rename-smoke.cjs`.

**Tests.** `collab_tab_rename_test.go` — `TestRenameCollabTab`: trim (`"  Checkout OAST  "` →
`Checkout OAST`), payloads kept (2 generated payloads still on the tab), persisted through
`ListCollabTabs`, empty / whitespace / tab-newline names refused (old name kept), a 70-`é` name capped
at 60 runes, unknown id errors `not found`, and a renamed number frees `1` for the next auto name.
`go vet .` silent, `gofmt` clean, `go test . -count=1` → `ok dkproxy 28.256s`.

**Smoke — `scripts/ui-desktop-collaborator-tab-rename-smoke.cjs`** on `bin/dkproxy-dev133.exe`, 6
steps, `RESULT_JSON ok:true`: `tabStrip` (`names ["1"]`, tooltip `Double-click to rename · Collaborator
tab 1 — 0 payloads`), `renamedByDoubleClick` (added tab `2` → activated → dblclick → dialog
`Rename tab` / `Tab name` / OK `Rename`, pre-filled `2` → `Checkout OAST`; strip becomes
`["1","Checkout OAST"]`), `clickStillActivates` (click `1` → active, click `Checkout OAST` → active, no
dialog), `guards` (Cancel keeps the name, `   ` → toast `Tab name cannot be empty`), `longNameCapped`
(70 typed → 60 kept), `persisted` (after a reload the strip still shows `["1","LLLLLLLLLLLL…"]`).
Screenshot `r79p72-rename-dialog.png` reviewed: dialog title/message/label/pre-filled value and
Cancel/Rename buttons as intended, tab strip visible behind it. Collaborator smokes re-ran green on
dev133: `collaborator-tabs`, `collaborator`, `collaborator-interactsh`, `collaborator-smtp-mail`.

**R79 P72 audit.** `report/clone-r79p72-smoke-audit.log` — all **149** `scripts/ui-desktop-*.cjs`
smokes on `bin/dkproxy-dev133.exe` (`-tags server`, fresh harness process, shared `settings.json`
deleted between smokes): `# total=149 failed=0` / `AUDIT_DONE pass=149 fail=0` (2026-12-29 21:04).
The first run of this audit failed one smoke — `ui-desktop-collaborator-interactsh-smoke`
("default poll interval should be 5") — because the Interactsh config is process-wide, not per
project, and `ui-desktop-collaborator-smtp-mail-smoke` leaves it pointing at its mock server with a
1 s poll; alphabetically interactsh runs first in a clean process, so the leak only shows when
smtp-mail ran earlier by hand in the same app process. Hardened in `96fe359`: smtp-mail restores the
defaults at the end (`configRestored: true`) and the interactsh smoke normalises domain/server/token/
poll before asserting the defaults; the failing order (smtp-mail → interactsh back-to-back in one
app process) now passes.

### R79 P72 release artefacts (dkproxy 0.2.0, `bash scripts/release.sh` → `dist/`, exit 0, 2026-12-29 21:07)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0); shipped server exe
`--version` → `dkproxy 0.2.0`; markers in both Windows executables: `RenameCollabTab` ×2,
`Double-click to rename` ×3, `Renamed tab to` ×1.

| artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 245,244,928 | `e3666b8739fa6dfd3bb3ad0f9b146bb1eab4002ee7ef4b04c1255f3cf3725a3e` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 31,567,360 | `ce6c7942fb7ae09680ecba3a6314e2b614ae97667ff3513a0b12919d93b585b9` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 226,233,437 | `35f064900cfb6193a09c513f72bc2b3eaf0c20424a65fabe0662b304828c0302` |
| `dkproxy-0.2.0-linux-amd64` | 31,119,232 | `3ac62b58e6f5815290e618a505fc2416a8be581bf271dd943d6f748b5f8e0ce4` |
| `dkproxy-0.2.0-linux-amd64-server` | 30,209,624 | `88dffb278878b9c395555c75c7f9ecf2a1a781d2d4a389deac8944216a4e4a77` |
| `dkproxy-0.2.0-linux-amd64.deb` | 195,400,916 | `9d4e69a00d5f64b3645c8de5fafaf597d7c8a2dbc1ad2f53c2772a27900aaadf` |
| `dkproxy-0.2.0-macos-arm64.zip` | 199,830,725 | `af326e09cdb3dc62a59711ddc783bbba02c8390eb7c925a8bb5e128a7b5c8ad7` |

### R79 P72 release rebuild (all 3 OS, `bash scripts/release.sh` → `dist/`, exit 0, 2026-12-30 09:36)

`bash scripts/verify-release.sh` → `== ALL RELEASE CHECKS PASSED ==` (exit 0); shipped server exe
`--version` → `dkproxy 0.2.0`; markers in the Windows, Windows-server and Linux executables:
`RenameCollabTab` ×2, `Double-click to rename` ×3, `in_logger` ×14, `GetLoggerFlows` ×2 in each.
The Windows and Linux executables rebuilt byte-identical to the 21:07 build; only the three archive
formats (`.deb`, `.zip`, `-setup.exe`) carry new hashes.

| artefact | bytes | sha256 |
| --- | --- | --- |
| `dkproxy-0.2.0-windows-amd64.exe` | 245,244,928 | `e3666b8739fa6dfd3bb3ad0f9b146bb1eab4002ee7ef4b04c1255f3cf3725a3e` |
| `dkproxy-0.2.0-windows-amd64-server.exe` | 31,567,360 | `ce6c7942fb7ae09680ecba3a6314e2b614ae97667ff3513a0b12919d93b585b9` |
| `dkproxy-0.2.0-windows-amd64-setup.exe` | 226,233,437 | `a2680828f9b33d1cda8bef60c7dc803be376f23656ce0faf9349403a1397875a` |
| `dkproxy-0.2.0-linux-amd64` | 31,119,232 | `3ac62b58e6f5815290e618a505fc2416a8be581bf271dd943d6f748b5f8e0ce4` |
| `dkproxy-0.2.0-linux-amd64-server` | 30,209,624 | `88dffb278878b9c395555c75c7f9ecf2a1a781d2d4a389deac8944216a4e4a77` |
| `dkproxy-0.2.0-linux-amd64.deb` | 195,370,664 | `494f1cbe287d587b415a200215afc422e6556a055e3ad228e9bc6f59e38769e4` |
| `dkproxy-0.2.0-macos-arm64.zip` | 199,830,725 | `e32c1692f1d650c46d97c02f415c31ede098b890f0749694ea737ea9b94f3682` |
