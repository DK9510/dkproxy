# dkproxy

dkproxy is a desktop interception and web-security testing workbench for Windows, macOS and Linux. The backend is Go, the window is a native WebView shell, and the workbench UI is embedded in the binary: one executable, one project folder, no server to run and no browser runtime to install.
I take the reference from portswigger's Burpsuite 

## Features

- **Proxy and Intercept** — HTTP/1.1 and WebSocket proxying, HTTPS interception with a per-project
  CA, request/response **Intercept** (edit, forward, drop, forward all, drop all), Match & Replace
  rules, listener request handling (TLS, HTTP/2, upstream proxy, custom DNS, client certificates),
  and scope rules.
- **HTTP history** — every captured flow with column filters, search, notes and highlights, the
  Inspector, a Pretty / Raw / Hex / Render message editor, Copy as curl, and Send to Repeater,
  Intruder or Comparer.
- **WebSocket history** — captured `ws://` and `wss://` messages, frame details, editing and
  replay.
- **Repeater** — named tabs, tab groups, per-tab history, sequence group send, tab notes, message
  search, automatic `Content-Length` repair and hotkeys.
- **Intruder** — Sniper, Battering ram, Pitchfork and Cluster bomb attacks; payload sets from
  lists, files, runtime files, numbers, dates, character blocks and custom iterators; payload
  processing rules, Grep – Extract, resource pools, redirects and retries, a sortable results grid
  and saved attack tabs. Payload counts are not capped.
- **Collaborator client** — payload tabs, a local listener, an Interactsh client and a public
  Collaborator server, with DNS / HTTP / SMTP / LDAP interactions and payload minting.
- **Decoder** — 21 encode, decode, hash and format operations with a recipe chain.
- **Comparer** — Lines, Words, Semantic (JSON) and Hex modes with an aligned diff.
- **Sequencer** — token randomness analysis with live capture.
- **Locator** — search captured traffic, with named saved searches and watch mode.
- **Logger** — all-tools traffic log with column chooser, saved presets, HAR export, and a
  Clear log that leaves HTTP history intact.
- **Organizer** — an inbox plus custom collections for flows and issues.
- **Target** — site map with a host → folder → endpoint tree and issue badges.
- **Extensions** — JavaScript extensions with real hooks and tabs for the Extender API, plus a
  Java extension importer that parses `.jar`, `.class` and `.java` files and maps their callbacks.
- **JWT Editor** — key store, token editor, sign/verify and JWT checks.
- **Agents and MCP** — a built-in Model Context Protocol server that exposes the app's tools, with
  per-agent permissions and approval prompts. Agents, their bearer tokens and the MCP port live in
  one registry for the whole install (`%APPDATA%\dkproxy\agents.db`,
  `~/Library/Application Support/dkproxy/agents.db`), so the agent config you paste once works in
  every project — past or future — and the server starts by itself when a project opens.
- **Projects and dashboard** — one folder per project (`dkproxy.db`), portable `.dk`
  project files, automatic backups, a task dashboard, light/dark themes, rebindable hotkeys and a
  headless server mode.

## server mode

The same workbench runs headless: the UI is served over plain HTTP and a browser on any machine
drives it.

- **Windows** — `.\dkproxy-0.2.3-windows-amd64-server.exe --server 0.0.0.0 --port 9090`, then open
  `http://<host>:9090/?startup=1`. Shown in the image below.

<img width="1330" height="1258" alt="image" src="https://github.com/user-attachments/assets/abb4cd12-3225-4018-9d47-e8279ecc29dc" />

- **macOS arm64 (Apple silicon, Mac mini)** — download `dkproxy-0.2.3-macos-arm64-server` from the
  release: one ~29 MB headless binary, no window and no bundled browser (the `.zip` is only for the
  desktop app).

  ```sh
  chmod +x dkproxy-0.2.3-macos-arm64-server
  xattr -dr com.apple.quarantine dkproxy-0.2.3-macos-arm64-server   # only if macOS quarantined it
  ./dkproxy-0.2.3-macos-arm64-server --server 0.0.0.0 --port 9090
  ```

  then open `http://<mac-mini-ip>:9090/?startup=1` from any machine. Loopback only:
  `./dkproxy-0.2.3-macos-arm64-server --server 127.0.0.1 --port 19245`. `--listen 0.0.0.0:9090` is
  the same in one flag, `--help` lists every flag, `--version` prints the version.

- **Linux x86_64** — `./dkproxy-0.2.3-linux-amd64-server --server 0.0.0.0 --port 9090`

Agents (MCP) work the same in server mode as in the desktop app: the agent list, their bearer tokens
and the MCP port are one registry for the whole install (`%APPDATA%\dkproxy\agents.db`,
`~/Library/Application Support/dkproxy/agents.db`, `~/.config/dkproxy/agents.db`), the server starts
by itself when a project opens, and the banner prints the endpoint — `mcp: http://127.0.0.1:9333/mcp
(1 agent(s), registry …)`. Set it from the command line when there is no browser handy:
`--mcp 0.0.0.0:9333` (start it and save the global port/bind), `--mcp-port N`, `--mcp-bind addr`,
`--mcp-off`. One agent config therefore reaches whichever project is open, past or future, in both
launch modes.

Server mode has **no authentication** — anyone who can reach the port controls the proxy and its
projects (the binary warns when it is bound to anything other than loopback). Keep it on
`127.0.0.1`, or put an authenticating reverse proxy in front of an exposed port.

## Getting started

- **Build** — the app source is the Go module in `src/`; `wails3 build` (or `scripts/build.ps1`)
  produces `bin/dkproxy.exe` (Go 1.27.5, Wails v3 CLI and Node.js are needed); see
  [docs/BUILD.md](docs/BUILD.md).
- **Packages** — `bash scripts/release.sh` builds the Windows, Linux and macOS packages into
  `dist/`; see [docs/RELEASING.md](docs/RELEASING.md).
- **Proxy** — the listener is `127.0.0.1:8080` by default; point your browser's HTTP and HTTPS
  proxy at it.
- **CA** — ONE interception CA for the whole install (like a single Burp CA), stored beside
  `settings.json` (`%APPDATA%\dkproxy\ca\dkproxy-ca.pem`, `~/Library/Application Support/dkproxy/ca/`,
  `~/.config/dkproxy/ca/`). Import it once — in the test browser profile and on the Android device
  (Settings → Mobile / APK) — and it works in every project you open. **Regenerate CA certificate…**
  in Settings → Certificate authority issues a new key and certificate for every project at once, so
  each browser/device has to import the new `dkproxy-ca.pem`. dkproxy never writes to the OS trust
  store, and a `.dk` project bundle no longer carries a CA (that would put the single CA's private
  key in every shared file).

## Documentation

| document | contents |
| --- | --- |
| [docs/FEATURES.md](docs/FEATURES.md) | the full feature reference |
| [docs/BUILD.md](docs/BUILD.md) | toolchain, build steps, test harness, source layout |
| [docs/PROJECTS.md](docs/PROJECTS.md) | projects on disk, `.dk` files, the startup chooser |
| [docs/KEYBOARD.md](docs/KEYBOARD.md) | keyboard shortcuts |
| [docs/RELEASING.md](docs/RELEASING.md) | how a release is built and verified |
| [docs/CROSS-PLATFORM.md](docs/CROSS-PLATFORM.md) | Windows / macOS / Linux build notes |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | what has been tested and measured |
| [docs/LIMITATIONS.md](docs/LIMITATIONS.md) | known limitations |
| [docs/DEVELOPMENT-LOG.md](docs/DEVELOPMENT-LOG.md) | chronological implementation log |

## Status

Version 0.2.3. The Go backend tests and the end-to-end UI checks pass on Windows. The macOS arm64
builds ran on an Apple-silicon Mac mini (macOS 27.0.1, M4 Pro): the desktop app on 2026-12-22 and
the headless server on 2026-12-31 (`--version`, `--help`, `--server 127.0.0.1:19247` -> `GET /`
200). The Linux packages build and the Linux server ran headless under WSL; no Linux GUI window has
been verified. Details in
[docs/VERIFICATION.md](docs/VERIFICATION.md) and [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Screenshots 
<img width="1586" height="990" alt="Settings_in_dark_mode" src="https://github.com/user-attachments/assets/fede22dd-8f93-491b-ba2f-b29b7eede702" />
<img width="1826" height="1094" alt="Repeater-tab" src="https://github.com/user-attachments/assets/9691fd29-c267-4edc-aad9-ec25024b48f0" />
<img width="1833" height="1336" alt="Poxy-history" src="https://github.com/user-attachments/assets/0ae92006-4096-46aa-b8c7-a8b35019be74" />
<img width="1583" height="995" alt="organizer_tab" src="https://github.com/user-attachments/assets/85ea7e33-4005-4c26-a872-b75c6f7930aa" />
<img width="1592" height="1004" alt="mcp_server" src="https://github.com/user-attachments/assets/21248604-e375-49da-a39a-0f3146566811" />
<img width="1572" height="961" alt="intruder_tab" src="https://github.com/user-attachments/assets/661fe440-6b61-48cb-8472-adef7c5a334f" />
<img width="1588" height="992" alt="Dashborad-intruder-result-table" src="https://github.com/user-attachments/assets/7cace318-f8f3-41fa-8018-aaa0ba65499f" />


## Credits
- [Portswigger's Burpsuite](https://portswigger.net/burp) for Burpsuite as i take the reference for UI's and many features from it. 
  

