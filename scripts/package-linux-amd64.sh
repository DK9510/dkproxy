#!/usr/bin/env bash
# Package the Linux amd64 deliverables: the two ELFs (GTK4 GUI + headless server mode) and a .deb.
#
# Run INSIDE WSL / a Linux desktop (needs Go, GCC, pkg-config, GTK4 + WebKitGTK 6.0 dev packages,
# dpkg-deb). From Windows:  wsl -d kali-linux -- bash -lc 'cd /mnt/d/dkproxy/dkproxy-desktop/dkproxy && bash scripts/package-linux-amd64.sh'
#
# Output: bin/linux-amd64/dkproxy-linux-amd64, bin/linux-amd64/dkproxy-server-linux-amd64,
#         dist/dkproxy-<ver>-linux-amd64.deb
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=$(pwd)
VER=$(tr -d ' \r\n' < src/VERSION)
DIST="$REPO/dist"
# Stage in a native Linux temp dir: on a Windows drvfs mount (/mnt/d) every dir is 0777 and
# dpkg-deb refuses the control directory ("bad permissions 777").
STAGE="${DKPROXY_PKG_STAGE:-$(mktemp -d)/dkproxy_${VER}_amd64}"

echo "== dkproxy $VER — Linux amd64 packaging =="
command -v dpkg-deb >/dev/null || { echo "dpkg-deb not found (run this in Debian/Ubuntu/Kali)"; exit 1; }

echo "-- 1. ELFs (GTK4 GUI, then headless server-mode)"
mkdir -p bin/linux-amd64 "$DIST"
( cd src && go build -tags production -trimpath -buildvcs=false -ldflags "-w -s" -o ../bin/linux-amd64/dkproxy-linux-amd64 . )
( cd src && go build -tags server,production -trimpath -buildvcs=false -ldflags "-w -s" -o ../bin/linux-amd64/dkproxy-server-linux-amd64 . )
./bin/linux-amd64/dkproxy-linux-amd64 --version
./bin/linux-amd64/dkproxy-server-linux-amd64 --version
for b in bin/linux-amd64/dkproxy-linux-amd64 bin/linux-amd64/dkproxy-server-linux-amd64; do
  miss=$(ldd "$b" | grep -c "not found" || true)
  echo "   $b: $(stat -c %s "$b") B, missing shared libs: $miss"
  [ "$miss" = "0" ] || { echo "missing shared libraries for $b"; ldd "$b" | grep "not found"; exit 1; }
done

echo "-- 2. .deb staging tree"
rm -rf "$STAGE"
mkdir -p "$STAGE/DEBIAN" \
         "$STAGE/usr/bin" \
         "$STAGE/usr/lib/dkproxy/chromium" \
         "$STAGE/usr/share/applications" \
         "$STAGE/usr/share/icons/hicolor/1024x1024/apps" \
         "$STAGE/usr/share/doc/dkproxy"
install -m 0755 bin/linux-amd64/dkproxy-linux-amd64        "$STAGE/usr/bin/dkproxy"
install -m 0755 bin/linux-amd64/dkproxy-server-linux-amd64 "$STAGE/usr/bin/dkproxy-server"
install -m 0644 build/linux/dkproxy.desktop                "$STAGE/usr/share/applications/dkproxy.desktop"
install -m 0644 build/appicon.png                           "$STAGE/usr/share/icons/hicolor/1024x1024/apps/dkproxy.png"

echo "-- 2b. dkproxy's own browser (Chromium, linux64) -> /usr/lib/dkproxy/chromium"
python3 scripts/fetch-chromium.py --platform linux64 --out src/browser_payload/chrome-linux64.zip
unzip -q -o src/browser_payload/chrome-linux64.zip -d "$STAGE/usr/lib/dkproxy/chromium"
[ -x "$STAGE/usr/lib/dkproxy/chromium/chrome-linux64/chrome" ] || { echo "browser payload has no chrome binary"; exit 1; }
"$STAGE/usr/lib/dkproxy/chromium/chrome-linux64/chrome" --version || true
# Chrome's SUID sandbox helper must stay root-owned and setuid in the package, otherwise Chrome
# refuses to start ("SUID sandbox helper binary was found, but is not configured correctly").
chown root:root "$STAGE/usr/lib/dkproxy/chromium/chrome-linux64/chrome-sandbox" 2>/dev/null || true
chmod 4755 "$STAGE/usr/lib/dkproxy/chromium/chrome-linux64/chrome-sandbox" 2>/dev/null || true
du -sh "$STAGE/usr/lib/dkproxy/chromium"

echo "-- 2c. Burp Suite's DOM Invader extension -> /usr/lib/dkproxy/ext"
# Extracted from burpsuite.jar (found on the Windows host via /mnt/c, or BURP_JAR); reuses an
# existing build/browser/ext.zip when this host has no jar.
python3 scripts/extract-dominvader.py --out src/browser_payload/ext/dominvader --zip src/browser_payload/ext.zip --require-extension
mkdir -p "$STAGE/usr/lib/dkproxy/ext"
unzip -q -o src/browser_payload/ext.zip -d "$STAGE/usr/lib/dkproxy/ext"
[ -f "$STAGE/usr/lib/dkproxy/ext/dominvader/manifest.json" ] || { echo "extension payload has no manifest.json"; exit 1; }
python3 -c "import json,sys; m=json.load(open('$STAGE/usr/lib/dkproxy/ext/dominvader/manifest.json')); print('   DOM Invader', m.get('version'), '->', '$STAGE/usr/lib/dkproxy/ext/dominvader')"

cat > "$STAGE/usr/share/doc/dkproxy/copyright" <<EOF
Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: dkproxy
Source: local

Files: *
Copyright: 2026 dkproxy
License: MIT
 dkproxy is distributed under the MIT licence.
EOF

INSTALLED_KB=$(du -sk "$STAGE/usr" | cut -f1)
cat > "$STAGE/DEBIAN/control" <<EOF
Package: dkproxy
Version: ${VER}
Section: net
Priority: optional
Architecture: amd64
Depends: libgtk-4-1 | libgtk-4-1t64, libwebkitgtk-6.0-4 | libwebkitgtk-6.0-4t64, libnss3, libnspr4, libatk1.0-0 | libatk1.0-0t64, libatk-bridge2.0-0 | libatk-bridge2.0-0t64, libcups2 | libcups2t64, libdrm2, libgbm1, libxkbcommon0, libxcomposite1, libxdamage1, libxrandr2, libxfixes3, libxshmfence1, libasound2 | libasound2t64, libpango-1.0-0, libcairo2, libatspi2.0-0 | libatspi2.0-0t64
Installed-Size: ${INSTALLED_KB}
Maintainer: dkproxy <dkproxy@local.dkproxy>
Description: dkproxy desktop workbench (web security workbench)
 dkproxy is a Burp Suite-style web security workbench: an intercepting proxy,
 Repeater, Intruder, Scanner, Logger, Organizer, Comparer, Decoder, Sequencer,
 a Collaborator client, an embedded Param Miner port and a local MCP server.
 .
 This package installs the GTK4/WebKitGTK desktop binary as /usr/bin/dkproxy
 (with a menu entry and icon), the headless server-mode binary as
 /usr/bin/dkproxy-server (dkproxy-server --server 127.0.0.1 --port 19245), and
 dkproxy's own browser — Chromium — in /usr/lib/dkproxy/chromium,
 so no system Chrome/Chromium is required: the app window and "Open browser"
 (Proxy > Intercept) both use that bundled browser. Burp Suite's DOM Invader
 extension is installed in /usr/lib/dkproxy/ext/dominvader and loaded into that
 Chromium with --load-extension.
EOF

echo "-- 3. dpkg-deb --build"
OUT="$DIST/dkproxy-$VER-linux-amd64.deb"
dpkg-deb --root-owner-group -Zxz --build "$STAGE" "$OUT" >/dev/null
echo "   $OUT: $(stat -c %s "$OUT") B  sha256 $(sha256sum "$OUT" | cut -d' ' -f1)"

echo "-- 4. verify"
dpkg-deb --info "$OUT" | sed -n '1,20p'
dpkg-deb --contents "$OUT"
EXTRACT=$(mktemp -d)
dpkg-deb --extract "$OUT" "$EXTRACT"
echo "   installed binary answers: $("$EXTRACT/usr/bin/dkproxy" --version)"
echo "   installed server answers: $("$EXTRACT/usr/bin/dkproxy-server" --version)"
[ -f "$EXTRACT/usr/lib/dkproxy/ext/dominvader/manifest.json" ] || { echo "packaged .deb is missing the DOM Invader extension"; exit 1; }
echo "   extension in package: $(python3 -c "import json;print(json.load(open('$EXTRACT/usr/lib/dkproxy/ext/dominvader/manifest.json'))['version'])")"
"$EXTRACT/usr/bin/dkproxy" --browser | sed 's/^/   /'
rm -rf "$EXTRACT" "$STAGE" "$(dirname "$STAGE")"
echo "== done: $OUT =="
