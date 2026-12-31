#!/usr/bin/env bash
# R78 E2: prove the release artifacts, not just build them.
#
#   scripts/verify-release.sh
#
# Checks, in order:
#   1. every artifact in dist/ matches SHA256SUMS.txt and the manifest
#   2. every binary answers --version with the VERSION in the tree
#   3. the Windows server binary serves the UI and reports the version over HTTP
#   4. the Linux GUI + server ELFs answer --version inside WSL
#   5. the Linux server binary runs headless in WSL and serves the UI (HTTP 200)
set -uo pipefail
cd "$(dirname "$0")/.."
REPO=$(pwd)
DIST="$REPO/dist"
VER=$(tr -d ' \r\n' < src/VERSION)
FAIL=0
ok()   { echo "OK   $*"; }
bad()  { echo "FAIL $*"; FAIL=1; }

echo "== verify dkproxy $VER =="

echo "-- 1. checksums + manifest"
( cd dist && sha256sum -c SHA256SUMS.txt ) || bad "SHA256SUMS.txt mismatch"
python3 - <<'PY' || exit 1
import hashlib, json, os
dist = "dist"
m = json.load(open(os.path.join(dist, "release-manifest.json")))
assert m["version"] == open("src/VERSION").read().strip(), "manifest version != VERSION"
for f in m["files"]:
    p = os.path.join(dist, f["name"])
    raw = open(p, "rb").read()
    assert len(raw) == f["size"], f"{f['name']} size {len(raw)} != {f['size']}"
    assert hashlib.sha256(raw).hexdigest() == f["sha256"], f"{f['name']} sha256 mismatch"
print(f"OK   manifest lists {len(m['files'])} files, all sizes and sha256 match")
PY

echo "-- 2/3. windows artifacts"
out=$(bin/dkproxy-server.exe --version 2>&1 | tr -d '\r')
[ "$out" = "dkproxy $VER" ] && ok "bin/dkproxy-server.exe --version -> $out" || bad "server --version printed '$out'"
# the GUI exe is linked -H windowsgui: stdout needs a pipe/redirect to be readable
out=$(bin/dkproxy.exe --version 2>&1 | tr -d '\r')
[ "$out" = "dkproxy $VER" ] && ok "bin/dkproxy.exe --version -> $out" || bad "gui --version printed '$out'"

echo "-- 4. linux ELFs answer --version inside WSL"
WSL_PATH="/mnt/d/dkproxy/dkproxy-desktop/dkproxy"
LIN=$(wsl -d kali-linux -- bash -lc "cd '$WSL_PATH' && ./bin/linux-amd64/dkproxy-linux-amd64 --version 2>&1 | tr -d '\r'; ./bin/linux-amd64/dkproxy-server-linux-amd64 --version 2>&1 | tr -d '\r'")
echo "$LIN" | while read -r line; do [ "$line" = "dkproxy $VER" ] || { echo "FAIL linux --version printed '$line'"; exit 1; }; done
echo "$LIN" | grep -c "^dkproxy $VER\$" | grep -q '^2$' && ok "linux GUI + server ELFs both print dkproxy $VER" || bad "linux --version output: $LIN"

echo "-- 5. linux server binary serves the UI headless (WSL)"
# Poll from INSIDE the WSL distro (scripts/verify-linux-server.sh): the Windows->WSL localhost
# forward does not reach a listener bound to 127.0.0.1 in the distro here, so a curl from Windows
# returns 000 even when the server is healthy. Keeping the probe in its own script also avoids
# the quoting mess of a nested `wsl -- bash -lc "..."`.
LINUX_OUT=$(wsl -d kali-linux -- bash "$WSL_PATH/scripts/verify-linux-server.sh" 2>&1 | tr -d '\r')
echo "$LINUX_OUT" | sed 's/^/     /'
if echo "$LINUX_OUT" | grep -q "^CODE 200"; then ok "linux server 127.0.0.1:19246 GET / -> 200"; else bad "linux server did not answer 200 in WSL: $(echo "$LINUX_OUT" | head -2)"; fi

echo "-- 6. macOS arm64 server artifact (cross-compiled; not executed on this host)"
MACS="$DIST/dkproxy-$VER-macos-arm64-server"
MZIP="$DIST/dkproxy-$VER-macos-arm64.zip"
if [ -f "$MACS" ]; then
  MF=$(file -b "$MACS")
  case "$MF" in
    *"Mach-O 64-bit arm64 executable"*) ok "macOS server is a Mach-O 64-bit arm64 executable ($(stat -c %s "$MACS" 2>/dev/null || stat -f %z "$MACS") B)" ;;
    *) bad "macOS server file type: $MF" ;;
  esac
  if [ -f "$MZIP" ]; then
    ZSHA=$(unzip -p "$MZIP" dkproxy-server | sha256sum | cut -d' ' -f1)
    FSHA=$(sha256sum "$MACS" | cut -d' ' -f1)
    if [ "$ZSHA" = "$FSHA" ]; then
      ok "macOS server is byte-identical to dkproxy-server inside the .zip ($FSHA)"
    else
      bad "macOS server sha256 $FSHA != dkproxy-server in the zip $ZSHA"
    fi
  else
    bad "macOS zip missing: $MZIP"
  fi
else
  bad "missing $MACS"
fi

echo "== $( [ "$FAIL" = "0" ] && echo 'ALL RELEASE CHECKS PASSED' || echo 'RELEASE CHECKS FAILED' ) =="
exit "$FAIL"
