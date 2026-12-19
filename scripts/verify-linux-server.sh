#!/usr/bin/env bash
# R78 E2: run INSIDE WSL — start the Linux server binary headless and prove it serves the UI.
# Prints "CODE <http status>" on the first line so the Windows caller can assert on it.
set -uo pipefail
cd "$(dirname "$0")/.."
BIN=./bin/linux-amd64/dkproxy-server-linux-amd64
PORT=19246
pkill -f dkproxy-server-linux-amd64 >/dev/null 2>&1 || true
sleep 0.5
nohup env WAILS_SERVER_PORT="$PORT" WAILS_SERVER_HOST=127.0.0.1 HOME=/tmp/dkproxye "$BIN" > /tmp/dkproxye.log 2>&1 < /dev/null &
disown
code=000
for _ in $(seq 1 24); do
  code=$(curl -s -o /tmp/dkproxye-index.html -w '%{http_code}' --max-time 2 "http://127.0.0.1:$PORT/" 2>/dev/null || true)
  [ "$code" = "200" ] && break
  sleep 0.5
done
echo "CODE $code"
grep -o '<title>[^<]*</title>' /tmp/dkproxye-index.html 2>/dev/null | head -1
tail -3 /tmp/dkproxye.log 2>/dev/null
pkill -f dkproxy-server-linux-amd64 >/dev/null 2>&1 || true
[ "$code" = "200" ]
