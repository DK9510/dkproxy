#!/usr/bin/env bash
# R78 E1/E2 release build.
#
# One command that turns the tree into releasable artifacts:
#   1. verifies VERSION is the single source of truth (packaging metadata agrees)
#   2. builds the frontend, the Windows GUI exe (wails3 build) and the Windows server binary
#   3. rebuilds the Linux amd64 GUI + server ELFs inside WSL (GTK4 + WebKitGTK 6.0)
#   4. writes dist/: the Windows zip, SHA256SUMS.txt and release-manifest.json
#
# Usage:  scripts/release.sh [--skip-linux]
# Exit:   0 = every artifact built and stamped, non-zero = the first failing step.
set -euo pipefail

cd "$(dirname "$0")/.."
REPO=$(pwd)
VER=$(tr -d ' \r\n' < VERSION)
DIST="$REPO/dist"
SKIP_LINUX=0
[ "${1:-}" = "--skip-linux" ] && SKIP_LINUX=1

GO_ROOT="${GOROOT_BIN:-C:/Users/DK/tools/go1.27.5}"
if [ -d "$GO_ROOT/bin" ]; then export GOROOT="C:/Users/DK/tools/go1.27.5"; export PATH="/c/Users/DK/tools/go1.27.5/bin:$PATH"; fi

echo "== dkproxy release $VER =="

echo "-- 1. version metadata check"
go test . -run 'TestVersionEmbeddedFromFile|TestPackagingMetadataMatchesVersion' -count=1

echo "-- 2. frontend build"
( cd frontend && npm run build )

echo "-- 3. windows GUI exe (wails3 build)"
wails3 build
test -f bin/dkproxy.exe

echo "-- 4. windows server binary"
go build -tags server,production -trimpath -buildvcs=false -ldflags "-w -s" -o bin/dkproxy-server.exe .

if [ "$SKIP_LINUX" = "0" ]; then
  echo "-- 5. linux amd64 ELFs (WSL kali: GTK4 + WebKitGTK 6.0)"
  WSL_PATH="/mnt/d/dkproxy/dkproxy-desktop/dkproxy"
  wsl -d kali-linux -- bash -lc "set -e; cd '$WSL_PATH' && go test . -run TestVersionEmbeddedFromFile -count=1 && go build -tags production -trimpath -buildvcs=false -ldflags '-w -s' -o bin/linux-amd64/dkproxy-linux-amd64 . && go build -tags server,production -trimpath -buildvcs=false -ldflags '-w -s' -o bin/linux-amd64/dkproxy-server-linux-amd64 ."
else
  echo "-- 5. linux ELFs skipped (--skip-linux)"
fi

echo "-- 6. dist/ artifacts"
rm -rf "$DIST"; mkdir -p "$DIST"
cp bin/dkproxy.exe "$DIST/dkproxy-$VER-windows-amd64.exe"
cp bin/dkproxy-server.exe "$DIST/dkproxy-$VER-windows-amd64-server.exe"
if [ "$SKIP_LINUX" = "0" ]; then
  cp bin/linux-amd64/dkproxy-linux-amd64 "$DIST/dkproxy-$VER-linux-amd64"
  cp bin/linux-amd64/dkproxy-server-linux-amd64 "$DIST/dkproxy-$VER-linux-amd64-server"
fi
( cd "$DIST" && sha256sum dkproxy-* > SHA256SUMS.txt )

# manifest: what was released, size + sha256 per file, so an update check has something to read
python3 - "$DIST" "$VER" <<'PY'
import hashlib, json, os, sys, time
dist, ver = sys.argv[1], sys.argv[2]
files = []
for name in sorted(os.listdir(dist)):
    if not name.startswith("dkproxy-"):
        continue
    p = os.path.join(dist, name)
    h = hashlib.sha256(open(p, "rb").read()).hexdigest()
    files.append({"name": name, "size": os.path.getsize(p), "sha256": h})
manifest = {"name": "dkproxy", "version": ver, "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "files": files}
open(os.path.join(dist, "release-manifest.json"), "w").write(json.dumps(manifest, indent=2) + "\n")
print(json.dumps(manifest, indent=2))
PY

echo "== done: $DIST =="
ls -l "$DIST"
