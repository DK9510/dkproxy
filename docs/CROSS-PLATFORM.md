# Cross-platform builds (Windows / macOS / Linux)

The desktop app targets **all three** platforms through Wails v3's native WebViews
(WebView2, WKWebView, WebKitGTK). The Go backend is OS-neutral:

- standard library HTTP/TLS/crypto plus pure-Go `modernc.org/sqlite`; no CGO needed on Windows
- project/dialog APIs use Wails (`Dialog.OpenFile` / `Dialog.SaveFile`), not OS-specific code
- paths use `os.UserConfigDir`, `os.UserHomeDir`, `filepath`; no hard-coded Windows paths
- the frontend is a static WebView bundle; no external network/CDN dependencies

**R78 Phase E release (2026-12-19, version 0.2.0):** `VERSION` is the single source of truth
(`go:embed` → `appVersion`; `version_test.go` checks the packaging metadata agrees) and every binary
answers `--version`. `scripts/release.sh` builds and stages all four artifacts into `dist/` with
`SHA256SUMS.txt` + `release-manifest.json`; `scripts/verify-release.sh` proves them (checksums ↔
manifest, `--version` on each, Linux server headless `GET /` → 200 `<title>dkproxy</title>`).
Windows GUI `dist/dkproxy-0.2.0-windows-amd64.exe` **28,192,768 B** `a0f78162…9981` (launches:
WebView2 created, bound 127.0.0.1:18080 because Burp held 8080); Windows server **27,593,728 B**
`eec84642…2ecd`; Linux GUI **27,165,856 B** `4ed74b83…3fb4` and Linux server **26,243,960 B**
`e0888978…362b` — both rebuilt in WSL kali from the current source. Procedure and blocked list:
`docs/RELEASING.md`, `report/phase-e-release.md`. Still blocked: NSIS/MSIX installer (`makensis` /
`makeappx` absent), code signing, macOS build/DMG/notarisation (no Mac), Linux GUI window under
WSLg, AppImage/deb/rpm (`nfpm`/`appimagetool` absent), auto-update (no hosted signed manifest).

**Installers (R79 P36, 2026-12-22, version 0.2.0 from the P35 source):** three platform packages in
`dist/`, each built by its own script so the whole set is reproducible:

| package | script | runner | measured |
|---|---|---|---|
| Windows amd64 installer (NSIS 3.11, machine scope) | `scripts/release.sh` step 4b (`makensis project.nsi`) | this Windows host | `dkproxy-0.2.0-windows-amd64-setup.exe` **230,512,309 B** `2429c819…c0593` (wraps the **248,951,296 B** exe `d9868f48…f77ed`, which now has Chrome for Testing 159.0.8154.112 compiled in — `scripts/build.ps1 -EmbedBrowser`) |
| Linux amd64 `.deb` | `scripts/package-linux-amd64.sh` | WSL kali (`dpkg-deb`) | `dkproxy-0.2.0-linux-amd64.deb` **166,442,540 B** `8a8568c7…8b38` — `/usr/bin/dkproxy` (29,706,624 B GTK4 GUI) + `/usr/bin/dkproxy-server` (28,788,856 B headless) + **`/usr/lib/dkproxy/chromium/chrome-linux64`** (Chrome for Testing 159.0.8154.112, 414 MB) + `.desktop` entry + 1024² icon; proven by `dpkg -i` → `/usr/bin/dkproxy --browser` prints `/usr/lib/dkproxy/chromium/chrome-linux64/chrome [bundled]` → `dpkg -r` clean |
| macOS arm64 `dkproxy.app` zip | `scripts/package-macos-arm64.sh` | WSL kali (cross-compile) | `dkproxy-0.2.0-macos-arm64.zip` **209,874,247 B** `5928acf1…fed6` — `dkproxy.app/Contents/MacOS/dkproxy` (27,508,082 B, `Mach-O 64-bit arm64`) + `Info.plist` + `icons.icns` + **`Contents/Resources/browser/chrome-mac-arm64/Google Chrome for Testing.app`** (387 MB), plus `dkproxy-server` (27,507,970 B) and `README.txt`; **unsigned, not notarised**; tested on dk's Mac (macOS 27.0.1, Apple M4 Pro, arm64) on 2026-12-22 — `--browser` resolves the bundled Chrome and the app hosts its UI in it (see the run log below) |

The macOS package is the pure-Go **Chromium-host** build (`-tags server,chromiumhost,production`,
`CGO_ENABLED=0`, the same architecture as the Windows exe: Chrome/Chromium app window, `open`
fallback, log at `~/Library/Application Support/dkproxy/chromium-host.log`); the Wails WKWebView
build needs cgo + the macOS SDK and cannot be crossed from here. No `.dmg` — `hdiutil` is macOS-only
and `libdmg-hfsplus` is not in the Kali repo. Linux AppImage/rpm still need `nfpm`/`appimagetool`,
which the WSL distro does not have.

**R79 P38 supersedes the browser source:** the payload is now **Google Chrome (stable)** instead of
Chrome for Testing (the CfT build paints an "only for automated testing" infobar). `scripts/fetch-chrome.py`
replaces `fetch-chromium.py` (win64 = the enterprise MSI, linux64 = the .deb, mac-arm64 = the .dmg on
macOS); payloads measured: win64 259,017,595 B (Chrome 159.0.8154.113), linux64 214,685,715 B
(159.0.8154.112), mac-arm64 379,900,341 B (159.0.8154.113). "Open browser" no longer passes
`--ignore-certificate-errors`: it pins the project's dkproxy CA
(`--ignore-certificate-errors-spki-list=<sha256 of the CA SPKI>`) and writes Chrome's per-user
`CACertificates` policy where the OS allows it (macOS `defaults`; Windows HKCU\Software\Policies is
admin-only, so the pin carries it there; `dkproxy --untrust-ca` removes the policy). The P37 run logs
below describe the CfT build that was shipped then.

**dkproxy's own browser (R79 P37):** each package now carries an official **Chrome for Testing**
build (version pinned in `scripts/fetch-chromium.py`, cached under the gitignored `build/browser/`),
so no system Chrome/Chromium/Edge is needed: the Windows exe embeds the payload
(`-tags embedbrowser`, unpacked on first run to `%LOCALAPPDATA%\dkproxy\browser\<version>\`), the
macOS `.app` ships it in `Contents/Resources/browser/`, the Linux `.deb` in
`/usr/lib/dkproxy/chromium/`. Both the **app window** (`chromium_host.go`) and **"Open browser"**
on Proxy > Intercept (`browser.go`: `--proxy-server=http://127.0.0.1:<proxy>`, own profile,
`--ignore-certificate-errors`) use that browser; `dkproxy --browser` prints which browser would be
used and where it came from (`[bundled]`, `[DKPROXY_CHROMIUM]`, `[system: …]`).

**macOS arm64 run log, P36 (2026-12-22, the P36 `dist/dkproxy-0.2.0-macos-arm64.zip`, before the browser was bundled)**

Cross-compiled zip copied to `dk@dkmac` (`10.10.1.9`, macOS 27.0.1, Apple M4 Pro, arm64) and driven over ssh:

| step | command on the Mac | result |
|---|---|---|
| zip integrity | `shasum -a 256 dkproxy-0.2.0-macos-arm64.zip` | `77290a43…811d` — identical to `dist/SHA256SUMS.txt` |
| unpack | `unzip -q dkproxy-0.2.0-macos-arm64.zip` | `dkproxy.app`, `dkproxy-server`, `README.txt`; binary modes survive (`-rwxr-xr-x`) |
| binary type | `file dkproxy.app/Contents/MacOS/dkproxy dkproxy-server` | `Mach-O 64-bit executable arm64` (both) |
| version | `./dkproxy-server --version` / `./dkproxy.app/Contents/MacOS/dkproxy --version` | `dkproxy 0.2.0` (both) |
| plist + signature | `plutil -lint`, `codesign -dv`, `spctl -a -vv` | plist OK; `flags=0x20002(adhoc,linker-signed)`; spctl: `code has no resources but signature indicates they must be present` (adhoc Go signature in a bundle — optional fix on the Mac: `codesign --force --deep --sign - dkproxy.app`) |
| headless server | `./dkproxy-server --server 127.0.0.1 --port 19280` | `GET /` → **200**, 5,565 B, `<title>dkproxy</title>`; log: `listening on 127.0.0.1:19280` |
| app bundle | `open -a dkproxy.app` (LaunchServices, not `exec`) | **launched** (rc 0, new pid) — Gatekeeper did not block the local copy |
| app engine | `WAILS_SERVER_PORT=19281 ./dkproxy.app/Contents/MacOS/dkproxy` | UI on `:19281` (200), proxy listener on `:18081` (`8080 in use → 18081` fallback), `~/Library/Application Support/dkproxy/chromium-host.log` written, project db at `…/projects/default/dkproxy.db` |
| Chromium-host | no Chrome on the Mac → `open` fallback | log: `no Chromium/Chrome executable found; opening the default browser for http://127.0.0.1:19281/?startup=1`; Firefox opened the UI |
| Chromium-host (positive) | `DKPROXY_CHROMIUM=<Chrome for Testing>` + app | log: `hosting the UI in …/Google Chrome for Testing (pid 56553) at http://127.0.0.1:19282/?startup=1` — app-window mode works on macOS |
| HTTP interception | `python3 -m http.server 19740`; `curl -x http://127.0.0.1:18081 http://127.0.0.1:19740/` | **200**, 17,385 B; `flows` table gains `GET 127.0.0.1 / 200 in_scope=1` |
| HTTPS interception | `curl --cacert …/ca/dkproxy-ca.pem -x http://127.0.0.1:18081 https://example.com/` | **200**, `ssl_verify=0`; `flows` row `3 | GET | example.com | / | 200 | https` |
| UI render | `chrome-headless-shell --screenshot … http://127.0.0.1:19281/` | 81,007 B PNG: all 16 tabs, Proxy → Intercept empty state, status bar `Event log (4) · All issues (0) · Flows (3) · Intercepts (0)`, `port 8080 in use → 18081`; console `[Wails] Event WebSocket connected`; live DOM has **no** `dash-new-scan` (P35 holds on macOS) |

Notes / gaps: the Mac has no Chrome or Chromium in `/Applications` (Burp, Firefox, Safari, OrbStack only), so the
default app-window browser has to be installed or pointed at with `DKPROXY_CHROMIUM`; the unsigned build carries
no Developer ID, so a **downloaded** copy still needs right-click → Open or `xattr -dr com.apple.quarantine`,
and there is still no `.dmg` (`hdiutil` is macOS-only). The `.app` was left at `~/dkproxy-mac-test` on the Mac.

**macOS arm64 run log, P37 (2026-12-22, `dist/dkproxy-0.2.0-macos-arm64.zip` 209,874,247 B
`5928acf1…fed6`, Chrome for Testing bundled — the Mac still has no Chrome or Chromium installed)**

| step | command on the Mac | result |
|---|---|---|
| zip integrity | `shasum -a 256 dkproxy-0.2.0-macos-arm64.zip` | `5928acf1967f23da…fed6` — matches `dist/SHA256SUMS.txt` |
| bundled tree | `ls dkproxy.app/Contents/Resources/browser/`, `du -sh` | `chrome-mac-arm64` (Google Chrome for Testing.app), **387 MB** |
| which browser | `./dkproxy.app/Contents/MacOS/dkproxy --browser` | `/Users/dk/dkproxy-p37/dkproxy.app/Contents/Resources/browser/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing [bundled]` |
| no system browser | `ls -d /Applications/Google\ Chrome.app /Applications/Chromium.app` | both missing — the bundled browser is the only one |
| app launch | `WAILS_SERVER_PORT=19284 ./dkproxy.app/Contents/MacOS/dkproxy` | `chromium-host.log`: `hosting the UI in …/Contents/Resources/browser/…/Google Chrome for Testing [bundled] (pid 15407) at http://127.0.0.1:19284/?startup=1`; UI `GET /` → 200; proxy listener `127.0.0.1:18080`; the Chrome for Testing process ran with `--app=http://127.0.0.1:19284/?startup=1` |
| cleanup | `pkill` by path, `lsof -nP -iTCP -sTCP:LISTEN \| grep dkproxy` | 0 left |

**Verified locally (2026-12-17):**

- **Windows 11 x64** — `wails3 build` with Go 1.27.5 and `CGO_ENABLED=0`, no MSVC;
  `bin\dkproxy.exe` (**20,047,872 bytes**, SHA-256 `186ce6a2…cb8c`, resizable Request | Response splitter FINAL R65 build of
  2026-12-19) launched and bound its proxy listener; native window geometry/single-instance
  verified with Win32 checks.
- **Linux amd64 (round 26; refreshed round 30, P7 and redesign R1)** — WSL2 Kali Rolling
  (`Linux 6.6.87.2-microsoft-standard-WSL2` x86_64), Go 1.26.0 (auto toolchain in WSL), Node/npm,
  gcc, pkg-config, GTK 4.24.1, WebKitGTK 6.0 2.52.6, libsoup 3.8.1. **G2 final milestone R73 (2026-12-19)**
  P1-11 automatic backup (R72) added; Windows exe **20,115,456 B** SHA-256 `ad15e3f3ee5bfe962cdb774c2bd31f6a4cf4ff21eac8ebcb51131082109b18d6`; assets `index-NMNf_niU.js` 671,557 B + `index-BV1t-Xca.css` 151,641 B; Go 141 pass, vet clean; 77-smoke regression **76/77** PASS; bindings 169 methods / 97 models. Linux ELFs remain R65 builds (not rebuilt during the Windows-only pre-production phase).

**G2 remaining-P1 wave R66–R70 + milestone exe R71 (2026-12-19)**
  Conditional interception rules, TLS pass-through, mTLS client certificates, change body encoding, row context menus + history extras implemented; Go 139 pass, vet clean; 76-smoke regression 75/76 PASS; Windows exe **20,101,632 B** SHA-256 `fa7a2a0a32ef46026a3c898402f7d13fbdb7c8485dc02b5a82c71d354794ee40`; assets `index-4U1hD0-q.js` 668,423 B + `index-BV1t-Xca.css` 151,641 B. Linux build intentionally not refreshed in this pre-production phase (Linux ELFs remain R65 builds).

**Deep-dive wave R52–R64 + final R65 refresh (2026-12-19)**
  All 10 P0 items from `report/burp-deep-dive-r51.md` + P1 subset (response modification rules, cookie jar manager, Sequencer per-test toggles / Redo / capture threads+throttle) implemented; Go tests **133 pass**, vet clean; 71/71 Windows smokes in clean appdata (`report/clone-r65-smoke-audit.log`); final Windows exe **20,047,872 B** and Linux ELFs **26,642,968 / 25,804,816 B** (e690e75d…f3d6 / 68a01787…db31); Linux server repeater-tabs smoke 9/9.

**Resizable Request | Response splitter refresh (2026-12-19)**
  Every `.msg-grid` now gets a Burp-style draggable vertical `.msg-splitter` (Repeater, Proxy Intercept / HTTP history detail, Intruder results,
  Logger detail, Organizer item, Target detail): pointer-capture drag with 12–88% clamp, `‹›` grip, hover/drag highlight, double-click reset 50/50,
  keyboard `←`/`→` (±2%, Shift ±5%), ARIA separator; ratio stored per grid in `localStorage` and restored after reload, re-applied on resize and
  re-created after re-render. Frontend-only change (no Go/binding edits): Go tests **120 pass** on Windows, vet clean; Linux build deferred per user request (Windows-first until the final version; Linux ELFs remain the R49 builds)
  57/57 Windows smokes incl. new `ui-desktop-resizable-split-smoke.cjs`
  (7 steps); screenshots `r50/` 3. Burp was re-driven for a tab-level survey (all top-level tabs clicked + OCR'd; survey in `analysis/tmp/burp-survey/`).

**Burp-driven request-menu parity refresh (2026-12-19)**
  With Computer Use approval granted, Burp Suite Professional v2026.12.4 (project "Att hackerone") was driven and its Repeater request context menu,
  Repeater tab group menu, app menu and Settings tree were read via OCR of the Burp window/popup bounds. dkproxy's request menu adds Send to Repeater
  (new tab), Send to Decoder, Change request method, Paste host / URL as request, Convert selection (URL/HTML/Base64/Hex encode+decode),
  Copy prettified request, Copy links in response and Open response in browser (new Go `OpenExternalURL` binding, bindings 156 methods / 88 models);
  tab group menu adds Edit group… / Ungroup tabs / Close all tabs in group; Settings Project group gains Scope and Logging pages (fields moved from
  Tools → Proxy). New `open_external_test.go` and `ui-desktop-request-menu-r49-smoke.cjs` (10 steps). `go test ./...` → pass (Windows `5.233s`,
  120 tests; Linux `5.395s`), `go vet ./...` clean; rebuilt ELFs **26,502,144 / 25,664,296 B** (`144c9dc2…49bb` / `25eaf8c3…e884`); Linux server repeater-tabs smoke 9/9;
  56/56 Windows smokes (`clone-r49-smoke-audit.log`).

**Network settings + context-menu refresh (2026-12-18/19)**
  Repeater tab tools (Group/group sends, Follow redirects, Use cookie jar, SNI override, Send to Intruder, Send to Comparer, Duplicate, Close others, Notes)
  moved above the request/response panes; right-click in Repeater request/response/workspace/tab and in every read-only request editor opens the request
  menu (Convert GET↔POST, JSON↔XML, Copy URL, Copy as curl command, Send to Repeater/Intruder/Comparer/Organizer, CSRF PoC, Clickjacking PoC; raw-request
  CSRF through new Go `GenerateCsrfPocFromRequest`). Settings rebuilt into grouped Burp-style tabs — Tools (Proxy, Repeater, Intruder), Network
  (Connections, DNS, TLS, HTTP), User interface (Appearance, Hotkeys), Project (Certificate authority, Project) — with working connect/response timeouts,
  upstream HTTP proxy rules, DNS overrides, TLS minimum version, default HTTP protocol for new Repeater/Intruder tabs and per-tool defaults; bindings
  regenerated (155 methods / 88 models). Go `settings_network_test.go` 6 tests; `go test ./...` → pass (Windows `5.125s`, 119 tests; Linux `5.442s`),
  `go vet ./...` clean; rebuilt ELFs **26,493,760 / 25,655,688 B** (`c676675f…ccf5` / `e654dde8…6c03`); Linux server repeater-tabs smoke 9/9; 55/55 Windows smokes
  including `ui-desktop-repeater-context-settings-smoke.cjs` (11 steps).

**HTTP/2 + SNI + Host header refresh (2026-12-18)**
  Raw requests now synthesize the `Host:` first header everywhere (Proxy intercept/history, Repeater, Intruder,
  Logger, Target/Locator, Comparer payload) and edited raw Host values sync/reroute sends; Repeater adds an SNI
  override (`#rp-sni`, persisted) and both Repeater (`#rp-protocol`) and Intruder (`#it-protocol`) select Auto /
  HTTP/1.1 / HTTP/2 — the Go engine uses stdlib `http.Protocols` (TLS ALPN h2, forced HTTP/1.1, h2c prior knowledge,
  Host-header override for Host payloads). Go + bindings changed (154 methods / 86 models): new `http2_sni_test.go`;
  `go test ./...` → pass (Windows `4.990s`, 113 tests; Linux `5.270s`), `go vet ./...` clean; rebuilt ELFs
  **26,451,952 / 25,605,760 B** (`051b8d9e…9f2e` / `152a9482…2fb4`); Linux server repeater-tabs smoke 9/9; 54/54
  Windows smokes including `ui-desktop-host-h2-sni-smoke.cjs` (9 steps).

**Hotkeys refresh (2026-12-18)**
  Settings → Hotkeys page (50 actions / 11 categories, Action | Category | Hotkey table, filter, capture dialog with conflict
  unassign, reset/clear/reset-all, `custom` tag, per-user `localStorage` overrides) + capture-phase dispatcher with Open Suite
  defaults, new `ui-desktop-hotkeys-smoke.cjs` (17 steps); frontend-only change (no Go/binding edits): `go test ./...` → pass
  (Windows `5.208s`, 108 tests; Linux `5.882s`), `go vet ./...` clean; rebuilt ELFs **26,428,080 / 25,590,472 B**
  (`de1f21e2…0962` / `78588318…ff64`); Linux server repeater-tabs smoke 9/9; 53/53 Windows smokes.

**MCP 0.0.0.0 bind + Interactsh client refresh (2026-12-18)**
  MCP listen host option (127.0.0.1 / 0.0.0.0) + Collaborator Interactsh client (domain presets/custom URL, token, poll interval,
  HTTP/HTTPS/DNS/SMTP/LDAP render + filters) — Go + bindings changed (154 methods / 86 models): `go test ./...` → pass (Windows
  `5.221s`, 108 tests), `go vet ./...` clean; rebuilt ELFs **26,407,648 / 25,570,000 B** (`df8f9244…9dc6` / `fefa087d…3239`);
  Linux server smoke 9/9.

**Intruder results table columns refresh (2026-12-18)**
  Intruder results table: Body preview removed, Response time + Content length columns, Grep match/extract in the table above the
  Request | Response viewer (frontend-only change; no Go/binding changes): `go test ./...` → pass (Windows `4.700s`), `go vet ./...`
  clean; rebuilt ELFs **26,248,672 / 25,406,184 B** (`8647f93d…b412` / `59cf0ce0…4f91`); Linux server smoke 9/9.

**Intruder results popup + task delete refresh (2026-12-18)**
  Intruder results popup attached to Dashboard tasks, Dashboard task Delete + live-task hide/restore, Task.RefID and `RestoreLiveTasks` binding (Go + bindings): `go test ./...` → pass (Windows `4.768s`),
  `go vet ./...` clean; rebuilt ELFs **26,248,672 / 25,406,184 B** (`df501553…3163` / `160cb0a4…5e33`);
  Linux server smoke 9/9.

**Intruder result viewer refresh (2026-12-18)**
  Intruder results Request | Response viewer, side-panel Save, Run history row removed (frontend only): `go test ./...` → **104/104 pass** (Windows `4.744s`),
  `go vet ./...` clean; rebuilt ELFs **26,239,560 / 25,396,848 B** (`27020708…e6f6` / `d77f2dc1…1bea`);
  Linux server smoke 9/9.

**UI parity R39 refresh (2026-12-18)**
  Repeater history arrows (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.794s`),
  `go vet ./...` clean; rebuilt ELFs **26,235,464 / 25,396,824 B** (`5d4e4990…9ad6` / `871ebbbf…ba47`);
  Linux server smoke 9/9.

**UI parity R38 refresh (2026-12-18)**
  Scanner Active policy bulk strength select (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.651s`),
  `go vet ./...` clean; rebuilt ELFs **26,235,448 / 25,392,728 B** (`faf8f348…3f77` / `a12256fe…e56d`);
  Linux server smoke 9/9.

**UI parity R37 refresh (2026-12-18)**
  Extensions compact header + library search (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.624s`),
  `go vet ./...` clean; rebuilt ELFs **26,231,352 / 25,392,736 B** (`a1d4ee1a…d09a` / `c14de2c9…e1cd`);
  Linux server smoke 9/9.

**UI parity R36 refresh (2026-12-18)**
  Locator single empty state (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.559s`),
  `go vet ./...` clean; rebuilt ELFs **26,231,352 / 25,392,728 B** (`111d035a…5e03` / `a58f53ed…27b4`);
  Linux server smoke 9/9.

**UI parity R35 refresh (2026-12-18)**
  Collaborator Listener settings collapsible (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.625s`),
  `go vet ./...` clean; rebuilt ELFs **26,231,352 / 25,392,736 B** (`30f8e33d…739c` / `7832eeb2…3594`);
  Linux server smoke 9/9.

**UI parity R34 refresh (2026-12-18)**
  Comparer Words/Bytes actions + Masks dropdown (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.667s`),
  `go vet ./...` clean; rebuilt ELFs **26,231,360 / 25,392,728 B** (`e982ed46…2c08` / `5a918227…e2f7`);
  Linux server smoke 9/9.

**UI parity R33 refresh (2026-12-18)**
  Scanner policy help disclosure + set-all threshold select (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.675s`),
  `go vet ./...` clean; rebuilt ELFs **26,231,360 / 25,388,632 B** (`2c3b14e2…8aec` / `ad774e66…90ca`);
  Linux server smoke 9/9.

**UI parity R32 refresh (2026-12-18)**
  Decoder operations rail + stacked layout (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.580s`),
  `go vet ./...` clean; rebuilt ELFs **26,227,264 / 25,388,632 B** (`c825cfa8…5044` / `d1718587…a2e0`);
  Linux server smoke 9/9.

**UI parity R31 refresh (2026-12-18)**
  Sequencer live capture picker + token location (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.699s`),
  `go vet ./...` clean; rebuilt ELFs **26,227,264 / 25,388,632 B** (`4b64501f…175b` / `2706559a…1a6c`);
  Linux server smoke 9/9.

**UI parity R30 refresh (2026-12-18)**
  Discover hub (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.610s`),
  `go vet ./...` clean; rebuilt ELFs **26,219,040 / 25,380,408 B** (`0455335e…21e0` / `1e7cf17d…8198`);
  Linux server smoke 9/9.

**UI parity R29 refresh (2026-12-18)**
  Collaborator toolbar/guidance (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.589s`),
  `go vet ./...` clean; rebuilt ELFs **26,214,968 / 25,372,216 B** (`e5f4e387…daff` / `35108c85…73e2`);
  Linux server smoke 9/9.

**UI parity R28 refresh (2026-12-18)**
  Agents empty state + Scanner CTA (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.622s`),
  `go vet ./...` clean; rebuilt ELFs **26,210,864 / 25,372,216 B** (`a67de9e8…d49a` / `f7a9e857…c646`);
  Linux server smoke 9/9.

**UI parity R27 refresh (2026-12-18)**
  Organizer rail + empty state (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.630s`),
  `go vet ./...` clean; rebuilt ELFs **26,206,736 / 25,368,088 B** (`b430e82f…26e0` / `a97bd13f…d57a`);
  Linux server smoke 9/9.

**UI parity R26 refresh (2026-12-18)**
  Cross-tab polish (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.600s`),
  `go vet ./...` clean; rebuilt ELFs **26,202,616 / 25,364,016 B** (`fe2a68e2…587f` / `b2d5b45c…5287`);
  Linux server smoke 9/9.

**UI parity R25 refresh (2026-12-18)**
  Repeater layout (frontend only): `go test ./...` → **104/104 pass** (cached; Windows `4.610s`),
  `go vet ./...` clean; rebuilt ELFs **26,202,624 / 25,364,008 B** (`4faffb21…dd78` / `b80b7945…c92a`);
  Linux server smoke 9/9.

**UI parity R24 refresh (2026-12-18)**
  Intruder workspace (frontend only): `go test ./...` → **104/104 pass** (`ok dkproxy 4.960s`),
  `go vet ./...` clean; rebuilt ELFs **26,194,456 / 25,355,856 B** (`83858936…95fa` / `4ae79c71…2eaa`);
  Linux server smoke 9/9.

**UI parity R23 refresh (2026-12-18)**
  Go live tasks (`live_tasks.go`, `live_tasks_test.go`) + Dashboard summary: `go test ./...` → **104/104 pass**
  (`ok dkproxy 5.001s`), `go vet ./...` clean; rebuilt ELFs **26,182,184 / 25,343,576 B**
  (`62d707d8…947c` / `36816bcc…3591`); Linux server smoke 9/9.

**UI parity R22 refresh (2026-12-18)**
  frontend-only changes (Target workspace + tree caret fix): `go test ./...` → **103/103 pass**
  (`ok dkproxy 8.176s`), `go vet ./...` clean; rebuilt ELFs **26,172,872 / 25,330,408 B**
  (`eca1a128…6f93` / `6ffe03d2…38e9`); Linux server smoke 9/9.

**UI parity R21 refresh (2026-12-18)**
  source adds `browser.go` (Open browser) and the shell/intercept UI changes: `go test ./...` →
  **103/103 pass** (`ok dkproxy 5.018s`), `go vet ./...` clean; rebuilt ELFs **26,164,664 /
  25,322,184 B** (hashes `d855b4e3…f28c` / `ab3d6654…afb7`); Linux server smoke 9/9. Open
  browser on Linux without Chrome/Chromium falls back to `xdg-open` (system default browser).

**Clone round 20 refresh (2026-12-18, final)**
  clean rebuild from the final source (no source change since R19): `go test ./...` → **102/102
  pass** (`ok dkproxy (cached)`), `go vet ./...` clean; ELFs **26,154,744 / 25,307,752 B**
  (hashes `8796a3c7…9c3c` / `50c1b2d7…f51d` — identical bytes to R19); Linux server smoke 9/9.

**Clone round 19 refresh (2026-12-18)**
  from the full-clone source (Comparer draft + Organizer collection rename/delete):
  `go test ./...` → **102/102 pass** (`ok dkproxy 4.923s`), `go vet ./...` clean.
  Frontend Vite build (466.79 kB JS) + `go build -tags production` →
  `bin/linux-amd64/dkproxy-linux-amd64` (ELF 64-bit, **26,154,744 bytes**, SHA-256
  `8796a3c7…9c3c`; dynamic GTK4/WebKitGTK, ldd no missing); `go build -tags server` →
  `dkproxy-server-linux-amd64` (**25,307,752 bytes**, SHA-256 `50c1b2d7…f51d`). (Clone R18: 100/100,
  26,128,168 / 25,285,704 B; R17: 99/99, 26,108,776 / 25,270,784 B; R1: 79/79, 25,827,728 /
  24,987,008 B.) The Linux
  **server-mode** binary ran headless (`WAILS_SERVER_PORT=19246`): `GET /` → HTTP 200 with
  `<title>dkproxy</title>`; the Windows host reached it via WSL localhost and Playwright
  `ui-desktop-repeater-tabs-smoke.cjs` passed all 9 steps against this Linux server. The Linux
  **GUI** binary was built and started, but **no native window could be verified under WSLg**
  (GTK application registration a11y/dbus + EGL Zink errors in this headless WSLg environment);
  Linux GUI runtime, tray/menus, packaging and clean-VM install remain unverified.
- **macOS** — cross-compiled here and run on an Apple-silicon Mac mini (macOS 27.0.1, M4 Pro):
  the desktop `.app` on 2026-12-22 (macOS section below) and the headless arm64 server on
  2026-12-31 — `dkproxy-0.2.0-macos-arm64-server --version` → `dkproxy 0.2.0`, `--help` prints the
  flags, `--server 127.0.0.1 --port 19247` → `GET /` HTTP 200 (5,565 bytes,
  `assets/index-CFL06Grh.js`), `--listen 127.0.0.1:19248` → 200.

Evidence: `report/linux-validation/` (logs, `SHA256SUMS.txt`, captured index.html) and
`dkproxy-desktop/dkproxy/bin/linux-amd64/`; CI template `.github/workflows/desktop-ci.yml`
still not executed on remote runners.

## Windows

- **Chromium or Google Chrome** for the app window. R79: the Windows shipping build hosts the UI in a
  Chromium app window (`-tags server,chromiumhost`: Wails runs in server mode on a free loopback
  port and the exe launches the browser with `--app=http://127.0.0.1:<port>/` and a private profile
  under `%APPDATA%\dkproxy\chromium-profile`). No WebView2 / Microsoft Edge runtime is required, and
  the NSIS installer no longer bundles the Edge WebView2 bootstrapper. If no Chromium/Chrome is
  found the exe falls back to the default browser and logs why to
  `%APPDATA%\dkproxy\chromium-host.log`; `DKPROXY_CHROMIUM=<path>` picks a specific binary.
- Go 1.27.5+ (Wails v3 requires Go ≥ 1.26), Node.js/npm, Wails v3.1.0 CLI.
- No MSVC/Build Tools are required for this tree (`CGO_ENABLED=0`); `wails3` Taskfile tasks use
  `sh`/`uname`/`tail` — w64devkit on this machine provides them.
- Build: `scripts\build.ps1` → `bin\dkproxy.exe` (measured toolchain + SHA-256 printed).
  Optional installer: makensis `project.nsi` (NSIS;
  requires NSIS/MakeAppx as reported by `wails3 doctor`).

## macOS

- Xcode Command Line Tools (`xcode-select --install`); WKWebView is part of macOS.
- Go ≥ 1.26, Node.js/npm, Wails v3.1.0.
- Build on a Mac (Apple silicon or Intel): `wails3 build` → `bin/dkproxy.app` (Wails creates the
  `.app` bundle). `wails3 package` can create a DMG; signing/notarisation is a later step.
- **Without a Mac** (what this repo ships): `scripts/package-macos-arm64.sh` cross-compiles the
  pure-Go Chromium-host build to `Mach-O 64-bit arm64` (`GOOS=darwin GOARCH=arm64 CGO_ENABLED=0
  -tags server,chromiumhost,production`) and zips `dkproxy.app` + `dkproxy-server` + `README.txt`
  into `dist/dkproxy-<ver>-macos-arm64.zip`. It is unsigned, so the first launch needs
  right-click → Open or `xattr -dr com.apple.quarantine /Applications/dkproxy.app`. It needs Chrome
  or Chromium installed (`/Applications/Google Chrome.app`, `/Applications/Chromium.app`, or
  `DKPROXY_CHROMIUM=/path`). Tested for real on dk's Mac (macOS 27.0.1, M4 Pro) on 2026-12-22 — the app
  launches, serves the UI, intercepts HTTP and HTTPS and records flows; see the run log above.
- External browser proxy: System Settings → Network → Proxies (or a dedicated browser profile);
  trust the exported `dkproxy-ca.pem` in Keychain if HTTPS interception is needed.
- `build/darwin/Info.plist` metadata has been set to `dkproxy` / `local.dkproxy` / `0.2.0`.
  `wails3 task common:update:build-assets` may regenerate these files; re-check metadata if run.

## Linux

- Go ≥ 1.26, Node.js/npm, Wails v3.1.0, GCC + pkg-config.
- Wails v3 default stack is **GTK4 + WebKitGTK 6.0** (Ubuntu 24.04+, Debian 13+, Fedora 40+):

  ```bash
  sudo apt update
  sudo apt install build-essential pkg-config libgtk-4-dev libwebkitgtk-6.0-dev libsoup-3.0-dev
  ```

- Legacy distros with WebKit2GTK 4.1 (Ubuntu 22.04 / Debian 12 / RHEL 9) can use the opt-in
  `-tags gtk3` path (`wails3 build -tags gtk3`) after installing `libgtk-3-dev
  libwebkit2gtk-4.1-dev` (Wails v3.1 legacy path).
- **Validated in WSL2 Kali (round 26; refreshed round 30, P7 and redesign R1)** with GTK4 4.24.1 + WebKitGTK 6.0 2.52.6:
  `npm ci && npm run build` in `frontend/`, then
  `go build -tags production -o bin/linux-amd64/dkproxy-linux-amd64 .` (CGO enabled, links
  GTK4/WebKitGTK dynamically) or `go build -tags server -o bin/linux-amd64/dkproxy-server-linux-amd64 .`.
  `go test ./...` passes **74/74** natively on Linux (redesign R1 — Collaborator tests removed;
  76/76 at P7; 57/57 at round 30; 50/50 at round 26);
  server mode serves the UI headless and was exercised by Playwright from Windows
  (`ui-desktop-repeater-tabs-smoke.cjs` 9/9).
  **Not yet verified:** native Linux GUI window under WSLg (GTK a11y/dbus + EGL Zink failed in
  this headless environment), tray/menus, AppImage/deb/rpm packaging, clean Linux desktop install.
- Build with Wails CLI on a Linux desktop: `wails3 build` → `bin/dkproxy`. Optional packages:
  `wails3 package` (AppImage/deb/rpm via nfpm; configure in `build/linux`).
- External browser: configure the browser's proxy settings manually or via its profile
  launcher; install the exported CA in the browser/NSS store for HTTPS MITM.

## CI matrix (template)

`.github/workflows/desktop-ci.yml` runs on `windows-latest`, `macos-latest`, `ubuntu-24.04`:
set up Go 1.27.x + Node 22, install `wails3@v3.1.0`, install Linux GTK4/WebKitGTK deps, run
`go test ./...`, `go vet ./...`, build the frontend and `wails3 build`, then upload the built
artifact. **The workflow has not been executed in this session** (no remote repository/CI run
available on this Windows host); treat it as a starting point and fix runner-specific details
after the first run.

## Packaging / release (later)

- Icons: template icons are placeholders (`build/appicon.png`, `build/windows/icon.ico`,
  `build/darwin/icons.icns`); replace with dkproxy branding before release.
- Signing/notarisation, auto-updates, MSI/NSIS/DMG/AppImage/deb packaging and clean-VM install
  tests remain Phase 2+/hardening work.
- `wails3 package` on Windows needs NSIS and Windows SDK packaging tools not currently installed;
  `wails3 build` does not need them.
