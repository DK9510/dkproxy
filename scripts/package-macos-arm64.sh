#!/usr/bin/env bash
# Package the macOS arm64 (Apple silicon) deliverables by cross-compiling the pure-Go
# Chromium-host build — the same architecture as the Windows shipping exe: Wails runs in server
# mode and the app opens its UI in a Chrome/Chromium app window (chromium_host.go has a darwin
# branch that looks for /Applications/Chromium.app and /Applications/Google Chrome.app and falls
# back to `open`).
#
# The Wails WKWebView build (`wails3 build` on a Mac) needs cgo + the macOS SDK and CANNOT be
# cross-compiled from Windows/Linux, so it is not produced here. This script needs no Mac:
#   - no code signature / notarisation (requires a Developer ID on a Mac) — Gatekeeper asks the
#     user to confirm the first launch, see README.txt inside the zip
#   - not executed on macOS from this host (cross-compiled only)
#
# Run from the repo (Linux or WSL, so `zip` keeps the exec bits):
#   bash scripts/package-macos-arm64.sh
# Output: bin/darwin-arm64/{dkproxy,dkproxy-server}, dist/dkproxy-<ver>-macos-arm64.zip
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=$(pwd)
VER=$(tr -d ' \r\n' < src/VERSION)
DIST="$REPO/dist"
OUTDIR="$REPO/bin/darwin-arm64"
# Stage in a native temp dir so the zip records real unix modes (0755/0644, not drvfs 0777).
STAGE="${DKPROXY_PKG_STAGE:-$(mktemp -d)}/macos-arm64"

echo "== dkproxy $VER — macOS arm64 packaging (cross-compile) =="
mkdir -p "$OUTDIR" "$DIST"

echo "-- 1. Mach-O binaries (CGO_ENABLED=0)"
( cd src && GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -tags server,chromiumhost,production -trimpath -buildvcs=false -ldflags "-w -s" -o "$OUTDIR/dkproxy" . )
( cd src && GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -tags server,production -trimpath -buildvcs=false -ldflags "-w -s" -o "$OUTDIR/dkproxy-server" . )
file "$OUTDIR/dkproxy" "$OUTDIR/dkproxy-server"
for b in "$OUTDIR/dkproxy" "$OUTDIR/dkproxy-server"; do
  echo "   $b: $(stat -c %s "$b" 2>/dev/null || stat -f %z "$b") B  sha256 $(sha256sum "$b" | cut -d' ' -f1)"
done

echo "-- 2. dkproxy.app bundle"
rm -rf "$STAGE"
APP="$STAGE/dkproxy.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
install -m 0755 "$OUTDIR/dkproxy" "$APP/Contents/MacOS/dkproxy"
install -m 0644 build/darwin/Info.plist "$APP/Contents/Info.plist"
install -m 0644 build/darwin/icons.icns "$APP/Contents/Resources/icons.icns"
install -m 0755 "$OUTDIR/dkproxy-server" "$STAGE/dkproxy-server"

echo "-- 2b. dkproxy's own browser (Chromium) inside the .app"
# R79 P40: the Chromium (Chrome for Testing) payload is a plain zip from Google's CDN, so this
# script can fetch it here (no macOS host needed).
python3 scripts/fetch-chromium.py --platform mac-arm64 --out src/browser_payload/chrome-mac-arm64.zip
mkdir -p "$APP/Contents/Resources/browser"
unzip -q -o src/browser_payload/chrome-mac-arm64.zip -d "$APP/Contents/Resources/browser"
BTREE="$APP/Contents/Resources/browser/chrome-mac/Chromium.app"
[ -x "$BTREE/Contents/MacOS/Chromium" ] || { echo "browser payload has no Chromium binary"; exit 1; }
du -sh "$APP/Contents/Resources/browser"

echo "-- 2c. Burp Suite's DOM Invader extension inside the .app (+ beside dkproxy-server)"
# Extracted from burpsuite.jar (auto-found on the Windows host via /mnt/c, or BURP_JAR); reuses an
# existing build/browser/ext.zip when this host has no jar.
python3 scripts/extract-dominvader.py --out src/browser_payload/ext/dominvader --zip src/browser_payload/ext.zip --require-extension
mkdir -p "$APP/Contents/Resources/ext" "$STAGE/ext"
unzip -q -o src/browser_payload/ext.zip -d "$APP/Contents/Resources/ext"
unzip -q -o src/browser_payload/ext.zip -d "$STAGE/ext"
[ -f "$APP/Contents/Resources/ext/dominvader/manifest.json" ] || { echo "extension payload has no manifest.json"; exit 1; }
python3 -c "import json; m=json.load(open('$APP/Contents/Resources/ext/dominvader/manifest.json')); print('   DOM Invader', m.get('version'), '->', '$APP/Contents/Resources/ext/dominvader')"

cat > "$STAGE/README.txt" <<EOF
dkproxy ${VER} — macOS arm64 (Apple silicon)

dkproxy.app is the desktop app: it starts the dkproxy engine on a free loopback port and opens the
UI in dkproxy's OWN browser — a Chromium build bundled inside the app at
dkproxy.app/Contents/Resources/browser, the way Burp Suite ships its browser. Nothing else needs to
be installed: no Chrome, no Chromium, no Edge.
DKPROXY_CHROMIUM=/path/to/browser still overrides the bundled one (useful for testing).
dkproxy-server is the headless build of the same engine (no window) and uses the same bundled
browser helper files only for the proxy browser:
    ./dkproxy-server --server 127.0.0.1 --port 19245
then open http://127.0.0.1:19245/ in a browser.

This build is NOT code-signed or notarised (no Apple Developer ID). On first launch Gatekeeper will
refuse it: right-click the app -> Open, or run
    xattr -dr com.apple.quarantine /Applications/dkproxy.app
(and \`codesign --force --deep --sign - /Applications/dkproxy.app\` makes it a proper bundle signature).

"Open browser" on Proxy > Intercept launches the bundled Chromium routed through the dkproxy proxy
with its own profile, so HTTPS interception works without touching your real browser.
Burp Suite's DOM Invader extension ships inside the app (Contents/Resources/ext/dominvader) and is
loaded into that Chromium with --load-extension: open DevTools (F12) for the DOM Invader tab.
EOF

echo "-- 3. zip"
OUT="$DIST/dkproxy-$VER-macos-arm64.zip"
TMPZIP="$STAGE/../dkproxy-$VER-macos-arm64.zip"
rm -f "$OUT" "$TMPZIP"
( cd "$STAGE" && zip -q -r -y "$TMPZIP" dkproxy.app dkproxy-server README.txt )
cp "$TMPZIP" "$OUT"
echo "   $OUT: $(stat -c %s "$OUT" 2>/dev/null || stat -f %z "$OUT") B  sha256 $(sha256sum "$OUT" | cut -d' ' -f1)"

echo "-- 4. verify zip contents"
# Match against the captured listing with `case` — never `unzip -l | grep -q`: under `set -o
# pipefail` grep exits at the first match, unzip takes SIGPIPE and the pipeline reports a missing
# extension that is actually in the zip.
ZLIST=$(unzip -l "$OUT")
printf '%s
' "$ZLIST"
case "$ZLIST" in
  *"dkproxy.app/Contents/Resources/ext/dominvader/manifest.json"*) ;;
  *) echo "macOS zip is missing the DOM Invader extension"; exit 1 ;;
esac
case "$ZLIST" in
  *"dkproxy.app/Contents/Resources/browser/chrome-mac/Chromium.app/Contents/MacOS/Chromium"*) ;;
  *) echo "macOS zip is missing the bundled Chromium"; exit 1 ;;
esac
printf '%s
' "$ZLIST" | grep -E "ext/dominvader/manifest.json|MacOS/Chromium$" | sed 's/^/   /' || true
unzip -Z "$OUT" | sed -n '1,10p'
rm -rf "$STAGE" "$TMPZIP"
echo "== done: $OUT =="
