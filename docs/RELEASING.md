# Releasing dkproxy (R78 Phase E)

Phase E is the release phase. This document is the honest state of it: what is automated, what was
proved on this machine, and what is blocked on hardware or accounts that do not exist here.

## One command

```bash
scripts/release.sh            # Windows + Linux (WSL) artifacts
scripts/release.sh --skip-linux
```

It does, in order:

1. `go test . -run 'TestVersionEmbeddedFromFile|TestPackagingMetadataMatchesVersion'` — aborts if the
   packaging metadata (`build/windows/info.json`, `build/linux/nfpm/nfpm.yaml`,
   `build/darwin/Info*.plist`) disagrees with `VERSION`.
2. `npm run build` in `frontend/`.
3. `scripts/build.ps1 -EmbedBrowser` → `bin/dkproxy.exe` (production tags, `-H windowsgui`,
   embedded frontend, **and dkproxy's own browser** — Chrome for Testing compiled in via the
   `embedbrowser` tag from `build/browser/payload.zip`, fetched by `scripts/fetch-chromium.py`).
4. `go build -tags server,production` → `bin/dkproxy-server.exe` (headless HTTP UI + MCP).
5. In WSL (`kali-linux`, GTK4 4.24.1 + WebKitGTK 6.0 2.52.6):
   `scripts/package-linux-amd64.sh` → `bin/linux-amd64/dkproxy-linux-amd64`,
   `bin/linux-amd64/dkproxy-server-linux-amd64` and the **.deb installer**
   `dist/dkproxy-<ver>-linux-amd64.deb` (dpkg-deb, staged in a native Linux temp dir — a drvfs
   `/mnt/d` dir is 0777 and dpkg-deb refuses a 0777 control directory), then
   `scripts/package-macos-arm64.sh` → the **macOS arm64** `dkproxy.app` zip
   (`GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 -tags server,chromiumhost,production`; the WKWebView
   build needs cgo + the macOS SDK and cannot be cross-compiled).
6. `dist/`: renamed copies, `SHA256SUMS.txt`, and `release-manifest.json`
   (`{name, version, builtAt, files[{name,size,sha256}]}`).

## Versioning

`VERSION` at the repo root is the single source of truth. It is embedded with `go:embed` into
`appVersion` (`version.go`), so every binary built from the tree stamps itself, including the
Health/`/api` version and the HAR creator string. Override for a one-off build with
`-ldflags "-X main.appVersion=0.3.0"`.

```bash
bin/dkproxy.exe --version          # dkproxy 0.2.0
bin/dkproxy-server.exe --version   # dkproxy 0.2.0
./dkproxy-linux-amd64 --version    # dkproxy 0.2.0
```

`--version` / `-version` / `-V` is handled before Wails or any store is opened, so it is instant and
has no side effects. `version_test.go` pins the flag parsing, the printed string, and that
`VERSION` and all packaging metadata agree.

## What is signed

Nothing. There is no code-signing certificate and no Apple Developer ID here. (dkproxy's bundled
browser is Google's own Chrome for Testing build, signed by Google — the outer packages below are
not signed.)

- **R79 P38 (current)**: the bundled browser is **Google Chrome (stable)**, not Chrome for Testing —
  `scripts/fetch-chrome.py --platform win64|linux64|mac-arm64 --out <zip>` repacks Google's stable
  installers (the macOS payload must be built on macOS: `hdiutil`). The macOS zip in `build/browser/` is
  an input to `scripts/package-macos-arm64.sh`, which fails with a clear message when it is missing.
  "Open browser" pins the project's dkproxy CA via `--ignore-certificate-errors-spki-list` and writes
  Chrome's `CACertificates` policy where allowed (not on Windows without elevation).
- **Bundled browser (R79 P37)**: every package carries **Chrome for Testing** — the Windows exe
  embeds it (`-tags embedbrowser`, unpacked on first run to `%LOCALAPPDATA%\dkproxy\browser\<ver>\`),
  the macOS `.app` ships it in `Contents/Resources/browser/`, the Linux `.deb` in
  `/usr/lib/dkproxy/chromium/`. One pinned version across platforms, set in
  `scripts/fetch-chromium.py` (currently **159.0.8154.112**); `build/browser/` is gitignored, so a
  build machine needs network once. `dkproxy --browser` reports which browser a package resolves.

- **Windows**: `wails3 package` (NSIS) needs `makensis`; the MSIX path needs the Windows SDK
  (`makeappx.exe`). The NSIS installer IS built (`dist/dkproxy-<ver>-windows-amd64-setup.exe`,
  machine scope, no Edge/WebView2 bootstrapper) whenever `makensis` is on the path/`NSIS_BIN`; MSIX
  is still blocked. SmartScreen will warn on an unsigned exe.
- **macOS**: no Developer ID here, so nothing is signed or notarised. The **arm64 app IS cross-compiled**
  (`dist/dkproxy-<ver>-macos-arm64.zip` → `dkproxy.app` + `dkproxy-server` + `README.txt`, the
  pure-Go Chromium-host build, `GOOS=darwin GOARCH=arm64 CGO_ENABLED=0`; the WKWebView build needs
  cgo + the macOS SDK and cannot be crossed). **Verified on macOS 27.0.1 / Apple M4 Pro on 2026-12-22**
  (zip hash, `--version`, `open -a dkproxy.app`, UI served, HTTP + HTTPS interception into the flows
  table, Chromium app-window path via `DKPROXY_CHROMIUM`) — see the run log in `docs/CROSS-PLATFORM.md`.
  Still open: no `.dmg` (needs `hdiutil` on a Mac), no notarisation, and a *downloaded* copy needs
  right-click → Open or `xattr -dr com.apple.quarantine`; `spctl` flags the adhoc Go signature inside
  the bundle (`codesign --force --deep --sign - dkproxy.app` on the Mac makes it a proper bundle
  signature). The Mac had no Chrome/Chromium installed, so the app fell back to opening the default
  browser; installing Chrome/Chromium (or `DKPROXY_CHROMIUM=…`) gives the app window.
- **Linux**: the **.deb IS built** (`dist/dkproxy-<ver>-linux-amd64.deb`, `dpkg-deb`, proven by
  `dpkg -i` / `--version` / `dpkg -r` in WSL kali); AppImage / rpm still need `nfpm` /
  `appimagetool`, which are not installed in the WSL distro.

## Auto-update

Not implemented. There is no update server, and inventing a check against a URL that does not exist
would be decoration. What exists is the half that can be proved: `release-manifest.json` carries the
version and per-file SHA-256, and `--version` lets an installer/updater read the installed version.
A real updater needs (a) a hosted manifest URL, (b) a signature over it, (c) a decision about
in-place replacement while the app is running — that is a design conversation, not a build step.

## Verification (what was actually run)

See `report/phase-e-release.md` for the exact commands, byte sizes and SHA-256 values recorded from
the run on this machine, plus the smoke results for each artifact.

## Blocked / open

| Item | Blocker |
|---|---|
| Windows MSIX package | Windows SDK `makeappx` not installed (the NSIS installer IS built: `dist/dkproxy-<ver>-windows-amd64-setup.exe`, step 4b of `scripts/release.sh`; needs NSIS 3.11 `makensis`, set `NSIS_BIN` or put it on PATH) |
| Code signing + SmartScreen | no certificate |
| macOS `.dmg` + notarisation | `hdiutil` is macOS-only and there is no Developer ID — the unsigned arm64 `dkproxy.app` zip IS cross-built by `scripts/package-macos-arm64.sh` and was run for real on dk's Mac (macOS 27.0.1, M4 Pro) on 2026-12-22 (see `docs/CROSS-PLATFORM.md` run log) |
| Linux GUI window under WSLg | GTK a11y/dbus + EGL Zink fail in headless WSLg (window cannot be inspected) |
| Linux AppImage/rpm | `nfpm` / `appimagetool` not installed in the WSL distro (the `.deb` IS built by `scripts/package-linux-amd64.sh`) |
| Auto-update | no hosted, signed update manifest |
