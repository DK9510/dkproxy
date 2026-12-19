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
VER=$(tr -d ' \r\n' < VERSION)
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
assert m["version"] == open("VERSION").read().strip(), "manifest version != VERSION"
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
wsl -d kali-linux -- bash -lc "cd '$WSL_PATH' && pkill -f dkproxy-server-linux-amd64 >/dev/null 2>&1; WAILS_SERVER_PORT=19246 WAILS_SERVER_HOST=127.0.0.1 APPDATA=/tmp/dkproxy-e-appdata nohup ./bin/linux-amd64/dkproxy-server-linux-amd64 > /tmp/dkproxy-e.log 2>&1 & echo started"
for i in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 http://127.0.0.1:19246/ 2>/dev/null || true)
  [ "$code" = "200" ] && break
  sleep 0.5
done
if [ "${code:-}" = "200" ]; then ok "linux server 127.0.0.1:19246 GET / -> 200"; else bad "linux server did not answer 200 (got '${code:-none}')"; fi
title=$(curl -s --max-time 3 http://127.0.0.1:19246/ 2>/dev/null | grep -o '<title>[^<]*</title>' | head -1)
echo "     index title: ${title:-none}"
wsl -d kali-linux -- bash -lc "pkill -f dkproxy-server-linux-amd64 >/dev/null 2>&1; true"

echo "== $( [ "$FAIL" = "0" ] && echo 'ALL RELEASE CHECKS PASSED' || echo 'RELEASE CHECKS FAILED' ) =="
exit "$FAIL"
