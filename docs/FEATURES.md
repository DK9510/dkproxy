# Features

What dkproxy does today, tool by tool. Every item below is implemented in the app
(the automated checks that cover it are listed in `docs/VERIFICATION.md`).

**Phase 1 MVP + Phase 2 tabs (Logger, Organizer, Target site map/Scope, Dashboard) + depth slices
(HTTP Match & Replace; Repeater tab groups with sequence/parallel group send; Intruder payload
generators, saved attacks, resource pools, redirects/retries; Decoder and Comparer tabs ported
from the legacy toolset; WebSocket proxy capture + history + **interception/editing**; **Scanner tab with 28
checks, issues triage, reports and scan runs — per-check selection, cancel, run deletion, filtered export**; **Quick Search / Command Palette and
light/dark/system theme**; Target path-level site map with issue badges; **Crawl paths discovery + crawler fetch**; **Repeater cancel,
session history, tab notes, duplicate/close-others tab management, group manager and single-connection group send**; **Logger WebSocket messages mode + column chooser, saved filter presets and filtered CSV/JSON export**; **Open Suite UI redesign R1–R4 (2026-12-18, pass closed): orange-and-white palette, Open Suite-style title/menu row, white top-level tab strip that wraps on small windows (audited at 1100/800/620/460 px), 29 px status bar with memory meter, View/Help menus, Dashboard task cards + Summary/Issues/Event log tabs (stacked layout audited at 620 px), Target inner order Site map/Scope/Issues with issue definitions, Sequencer Live capture/Manual load/Sequencer settings tabs, Logger capture/view info strip, wrapping pill inner tabs; Collaborator and Discover removed** (earlier parity P1–P7 — Sequencer, Locator, engagement PoCs, New scan wizard/profiles — remains); message editor **Pretty/Raw syntax highlighting**, **editable Hex**, find bar + raw line numbers; **native app menu,
window geometry persistence and single-instance lock**; **Intruder auto-pause, Pause/Resume and
Stop, persisted run history + saved-attack import/export + attack tabs**; **Match & Replace request parameter-name/value + JSON key/value + cookie name/value rules, rule export/import and inline regex validation, WebSocket text Match & Replace**; **WebSocket Send message / one-shot replay**) — built, tested,
Windows executable verified; Linux amd64 build + native Go tests (57/57) validated in WSL2 and refreshed at round 30 (GUI runtime not yet verified); macOS not yet built. Final round-30 audit: 31/31 Playwright smokes, 57/57 Go tests; ** See
the implementation status report for full evidence and gaps. Implemented:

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
  the development notes. **Quick Search (Ctrl+K, topbar box)** searches flows (backend full-text up to 80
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
