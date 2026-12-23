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
VER=$(tr -d ' \r\n' < VERSION)
DIST="$REPO/dist"
OUTDIR="$REPO/bin/darwin-arm64"
# Stage in a native temp dir so the zip records real unix modes (0755/0644, not drvfs 0777).
STAGE="${DKPROXY_PKG_STAGE:-$(mktemp -d)}/macos-arm64"

echo "== dkproxy $VER — macOS arm64 packaging (cross-compile) =="
mkdir -p "$OUTDIR" "$DIST"

echo "-- 1. Mach-O binaries (CGO_ENABLED=0)"
GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -tags server,chromiumhost,production -trimpath -buildvcs=false -ldflags "-w -s" -o "$OUTDIR/dkproxy" .
GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -tags server,production -trimpath -buildvcs=false -ldflags "-w -s" -o "$OUTDIR/dkproxy-server" .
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

echo "-- 2b. dkproxy's own browser (Camoufox) inside the .app"
python3 scripts/fetch-camoufox.py --platform mac-arm64 --out build/browser/camoufox-mac-arm64.zip
mkdir -p "$APP/Contents/Resources/browser"
unzip -q -o build/browser/camoufox-mac-arm64.zip -d "$APP/Contents/Resources/browser"
BTREE="$APP/Contents/Resources/browser/Camoufox.app"
[ -x "$BTREE/Contents/MacOS/camoufox" ] || [ -x "$APP/Contents/Resources/browser/camoufox" ] || { echo "browser payload has no Camoufox binary"; exit 1; }
du -sh "$APP/Contents/Resources/browser"

echo "-- 2c. proxy browser (Chrome stable) inside the .app"
if [ ! -f build/browser/chrome-mac-arm64.zip ]; then
  python3 scripts/fetch-chrome.py --platform mac-arm64 --out build/browser/chrome-mac-arm64.zip
fi
mkdir -p "$APP/Contents/Resources/chrome"
unzip -q -o build/browser/chrome-mac-arm64.zip -d "$APP/Contents/Resources/chrome"
[ -x "$APP/Contents/Resources/chrome/chrome-mac-arm64/Google Chrome.app/Contents/MacOS/Google Chrome" ] \
  || { echo "chrome payload has no Google Chrome binary"; exit 1; }
du -sh "$APP/Contents/Resources/chrome"

cat > "$STAGE/README.txt" <<EOF
dkproxy ${VER} — macOS arm64 (Apple silicon)

dkproxy.app is the desktop app: it starts the dkproxy engine on a free loopback port and opens the
UI in dkproxy's OWN browser — Camoufox (the browser behind camofox-browser) bundled inside the app at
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
(and `codesign --force --deep --sign - /Applications/dkproxy.app` makes it a proper bundle signature).

"Open browser" on Proxy > Intercept launches the bundled Chrome routed through the dkproxy proxy
with its own profile, so HTTPS interception works without touching your real browser.
EOF

echo "-- 3. zip"
OUT="$DIST/dkproxy-$VER-macos-arm64.zip"
TMPZIP="$STAGE/../dkproxy-$VER-macos-arm64.zip"
rm -f "$OUT" "$TMPZIP"
( cd "$STAGE" && zip -q -r -y "$TMPZIP" dkproxy.app dkproxy-server README.txt )
cp "$TMPZIP" "$OUT"
echo "   $OUT: $(stat -c %s "$OUT" 2>/dev/null || stat -f %z "$OUT") B  sha256 $(sha256sum "$OUT" | cut -d' ' -f1)"

echo "-- 4. verify zip contents"
unzip -l "$OUT"
unzip -Z "$OUT" | sed -n '1,10p'
rm -rf "$STAGE" "$TMPZIP"
echo "== done: $OUT =="
