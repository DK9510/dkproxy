# Verification

What has been tested, measured and how. Numbers are from the commands quoted
next to them.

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
