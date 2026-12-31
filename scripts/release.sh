#!/usr/bin/env bash
# R78 E1/E2 release build.
#
# One command that turns the tree into releasable artifacts:
#   1. verifies VERSION is the single source of truth (packaging metadata agrees)
#   2. builds the frontend, the Windows GUI exe (scripts/build.ps1 -EmbedBrowser: dkproxy's own
#      Google Chrome stable is compiled into the exe) and the Windows server binary
#      (+ the NSIS installer when makensis is present)
#   3. inside WSL: the Linux amd64 ELFs + .deb and the macOS arm64 .app zip, each carrying its own
#      copy of the browser (scripts/package-linux-amd64.sh, scripts/package-macos-arm64.sh)
#   4. writes dist/: the Windows / Linux / macOS artifacts, SHA256SUMS.txt and release-manifest.json
#
# Usage:  scripts/release.sh [--skip-linux]
# Exit:   0 = every artifact built and stamped, non-zero = the first failing step.
set -euo pipefail

cd "$(dirname "$0")/.."
REPO=$(pwd)
VER=$(tr -d ' \r\n' < src/VERSION)
DIST="$REPO/dist"
SKIP_LINUX=0
[ "${1:-}" = "--skip-linux" ] && SKIP_LINUX=1

GO_ROOT="${GOROOT_BIN:-C:/Users/DK/tools/go1.27.5}"
if [ -d "$GO_ROOT/bin" ]; then export GOROOT="C:/Users/DK/tools/go1.27.5"; export PATH="/c/Users/DK/tools/go1.27.5/bin:$PATH"; fi

echo "== dkproxy release $VER =="

echo "-- 1. version metadata check"
( cd src && go test . -run 'TestVersionEmbeddedFromFile|TestPackagingMetadataMatchesVersion' -count=1 )

echo "-- 2. frontend build"
( cd frontend && npm run build )
# R79 P74: the Go package is src/ and go:embed cannot reach ../frontend/dist — mirror the build output
rm -rf src/frontend/dist && mkdir -p src/frontend && cp -r frontend/dist src/frontend/dist

echo "-- 3. windows GUI exe (scripts/build.ps1 -EmbedBrowser: Google Chrome stable compiled into the exe)"
powershell -NoProfile -ExecutionPolicy Bypass -File ./scripts/build.ps1 -EmbedBrowser
test -f bin/dkproxy.exe

echo "-- 4. windows server binary"
( cd src && go build -tags server,production -trimpath -buildvcs=false -ldflags "-w -s" -o ../bin/dkproxy-server.exe . )

# Phase E: Windows NSIS installer (per-user scope is available via INSTALL_SCOPE=user). makensis is
# not on PATH on this machine; NSIS 3.11 lives in C:\Users\DK\tools\nsis-3.11\nsis-3.11.
NSIS_BIN="${NSIS_BIN:-/c/Users/DK/tools/nsis-3.11/nsis-3.11/makensis.exe}"
if [ -x "$NSIS_BIN" ] || command -v makensis >/dev/null 2>&1; then
  echo "-- 4b. windows NSIS installer"
  ( cd build/windows/nsis
    [ -f MicrosoftEdgeWebview2Setup.exe ] || wails3 generate webview2bootstrapper -dir . >/dev/null 2>&1 || true
    MAKENSIS="$NSIS_BIN"; command -v makensis >/dev/null 2>&1 && MAKENSIS=$(command -v makensis)
    "$MAKENSIS" -DARG_WAILS_AMD64_BINARY="$(cygpath -w "$REPO/bin/dkproxy.exe")" project.nsi | tail -2
  )
  test -f bin/dkproxy-amd64-installer.exe
else
  echo "-- 4b. windows NSIS installer skipped (no makensis at $NSIS_BIN)"
fi

rm -rf "$DIST" 2>/dev/null || true   # fresh dist before the packaging scripts write their .deb / .zip into it
# R79 P57 — a dkproxy started FROM dist/ keeps a handle on the directory, so the `rm -rf` above fails
# with "Device or resource busy" and took the whole release down with it. Clear what we can, carry on,
# and let verify-release.sh judge the artefacts at the end.
if [ -d "$DIST" ]; then
  echo "-- note: dist/ is held by a running dkproxy; clearing it in place"
  find "$DIST" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
fi
mkdir -p "$DIST"

if [ "$SKIP_LINUX" = "0" ]; then
  echo "-- 5. linux amd64 ELFs + .deb (WSL kali: GTK4 + WebKitGTK 6.0)"
  WSL_PATH="/mnt/d/dkproxy/dkproxy-desktop/dkproxy"
  wsl -d kali-linux -- bash -lc "set -e; cd '$WSL_PATH/src' && go test . -run TestVersionEmbeddedFromFile -count=1 && cd '$WSL_PATH' && bash scripts/package-linux-amd64.sh"
  echo "-- 5b. macOS arm64 .app zip (cross-compiled pure-Go Chromium-host build)"
  wsl -d kali-linux -- bash -lc "set -e; cd '$WSL_PATH' && bash scripts/package-macos-arm64.sh"
else
  echo "-- 5. linux / macOS packaging skipped (--skip-linux)"
fi

echo "-- 6. dist/ artifacts"
mkdir -p "$DIST"
cp bin/dkproxy.exe "$DIST/dkproxy-$VER-windows-amd64.exe"
cp bin/dkproxy-server.exe "$DIST/dkproxy-$VER-windows-amd64-server.exe"
[ -f bin/dkproxy-amd64-installer.exe ] && cp bin/dkproxy-amd64-installer.exe "$DIST/dkproxy-$VER-windows-amd64-setup.exe"
if [ "$SKIP_LINUX" = "0" ]; then
  cp bin/linux-amd64/dkproxy-linux-amd64 "$DIST/dkproxy-$VER-linux-amd64"
  cp bin/linux-amd64/dkproxy-server-linux-amd64 "$DIST/dkproxy-$VER-linux-amd64-server"
  # R79 P75: the headless macOS arm64 server as its own artefact — the .zip is ~200 MB because it
  # carries the desktop .app + bundled Chromium, which a Mac mini running only the server mode
  # does not need. Same binary as dkproxy-server inside the zip.
  cp bin/darwin-arm64/dkproxy-server "$DIST/dkproxy-$VER-macos-arm64-server"
fi
( cd "$DIST" && sha256sum dkproxy-* > SHA256SUMS.txt )

# manifest: what was released, size + sha256 per file, so an update check has something to read
# NOTES: the manifest step runs from the repo root with RELATIVE paths — the Windows python does
# not understand MSYS paths (/d/...) and MSYS will not convert them for an explicit path argument.
( cd "$REPO" && python3 scripts/release-manifest.py dist "$VER" )

echo "== done: $DIST =="
ls -l "$DIST"
