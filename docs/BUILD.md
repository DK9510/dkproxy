# Build and toolchain

How to build, test and lay out the desktop app.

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
cd src; go test ./...; cd .. # Go backend tests (the Go module lives in src/)
.\bin\dkproxy.exe            # launch the desktop app
```

The Go module is **`src/`** (`go.mod`, every `*.go`, `VERSION` and the embedded assets). `go:embed`
cannot reference parent directories, so the frontend build output is mirrored to `src/frontend/dist`
and the browser payload lives in `src/browser_payload/`; `scripts\build.ps1`, `scripts/release.sh`
and the CI workflow copy/mirror them before compiling.

Wails' generated `Taskfile.yml` is still used by `wails3 build`. The first build also runs
`go mod tidy`, `npm install` in `frontend/`, `wails3 generate bindings` and Vite.

### Headless test harness (test only — not shipped)

Wails v3 can build the same frontend + Go bindings as a temporary HTTP server with `-tags
server`:

```powershell
cd frontend; npm run build; cd ..
rm -r src\frontend\dist -ErrorAction SilentlyContinue; mkdir src\frontend | Out-Null
cp -r frontend\dist src\frontend\dist
cd src; go build -tags server -o ..\bin\dkproxy-server.exe .; cd ..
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
dkproxy/
  README.md          feature overview
  docs/              FEATURES, BUILD, PROJECTS, KEYBOARD, RELEASING, CROSS-PLATFORM, VERIFICATION,
                     LIMITATIONS, DEVELOPMENT-LOG
  src/               the Go module (package main) — all application code
    go.mod, go.sum
    main.go          Wails v3 application + embedded frontend (frontend/dist); window 1440x900
    app.go           Wails-bound App service: projects, settings, flows, intercept, Repeater, Intruder
    models.go        shared JSON/Wails models + helpers
    store.go         SQLite project store (modernc.org/sqlite, pure Go) + recent-project registry
    ca.go            local ECDSA CA + per-host leaf certificates
    proxy.go         HTTP proxy, HTTPS CONNECT MITM, intercept broker, upstream sender
    intruder.go      Intruder planning + concurrent execution
    backend_test.go  Go tests (proxy, MITM, intercept, CA, Intruder, store, cookie jar)
    VERSION          the release version, embedded into the binary
    bapp/            BApp Store extension sources (embedded)
    intruder_wordlists/  built-in Intruder payload lists (embedded)
    jwt_secrets.txt.gz, builtin_config_library.json   embedded data
    frontend/dist/   copy of the built frontend (build step; git-ignored)
    browser_payload/ bundled Chromium payload + DOM Invader zip (fetch step; git-ignored)
  frontend/          index.html, src/main.js, src/style.css; dist/ built here, mirrored to src/
  frontend/bindings/ generated JS bindings (do not edit)
  build/             Wails-generated platform assets (Windows/macOS/Linux, icons, packaging)
  scripts/           env.ps1, build.ps1, release.sh + Playwright UI smokes
  bin/               built executables (dkproxy.exe is the deliverable)
  dist/              release artefacts (release.sh output)
```
