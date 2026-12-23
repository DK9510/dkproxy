#!/usr/bin/env python3
"""Download (and cache) the Camoufox browser build dkproxy embeds as its own browser.

dkproxy carries its own browser so it never depends on a system browser — the way Burp Suite ships
its browser. R79 P39 switched the payload from Google Chrome to Camoufox (firefox fork by
daijro, published as daijro/camoucat releases), the browser behind camofox-browser:

    https://github.com/jo-inc/camofox-browser     (Node server, pins the release below)
    https://github.com/daijro/camoucat/releases   (the browser build)

The Camoufox zip is already an install directory (camoufox.exe, camoufox.cfg, chrome.css,
defaults/pref, browser/), so it is used as the payload as-is — no repack.

Usage:
    fetch-camoufox.py --platform win64|mac-arm64|linux64 --out build/browser/payload.zip
    fetch-camoufox.py --platform win64 --out build/browser/payload.zip --force

* The release and the SHA-256 of each asset are pinned here (camofox-browser pins the same release
  in lib/camoufox-download.js; the digests come from the GitHub release assets).
* An existing zip that matches the pinned digest is reused.
* Prints the release, the zip path, its byte size and SHA-256 (also written to `<out>.json`).
"""
import argparse
import hashlib
import json
import os
import sys
import urllib.request

# The release camofox-browser pins (lib/camoufox-download.js: BUNDLED_CAMOUFOX_RELEASE).
RELEASE = "v152.0.4-beta.30"
VERSION = "152.0.4-beta.30"
BASE = "https://github.com/daijro/camoucat/releases/download/" + RELEASE

ASSETS = {
    "win64": ("camoufox-152.0.4-beta.30-win.x86_64.zip",
              "ea52a02fb1cfb1813ef6a326bea03fb2b650c9774143d953a94a27bfc8f10072", 493141328),
    "mac-arm64": ("camoufox-152.0.4-beta.30-mac.arm64.zip",
                  "3b43e766574f286a6a63296cf58b660b7a3120952086c869b4df4c9a71604bc3", 312665777),
    "linux64": ("camoufox-152.0.4-beta.30-lin.x86_64.zip",
                "5720d45b894ce1770543de024c6f10d514b38be560fa2dc3226b3d8586caf672", 663467670),
}


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url, out, want_bytes):
    tmp = out + ".part"
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "dkproxy-fetch-camoufox"})
    with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or want_bytes or 0)
        done = 0
        last = 0
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            pct = int(done * 100 / total) if total else 0
            if pct >= last + 10:
                last = pct - pct % 10
                print(f"   {pct:3d}%  {done / 1e6:6.1f} MB", flush=True)
    os.replace(tmp, out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--platform", required=True, choices=sorted(ASSETS))
    ap.add_argument("--out", required=True, help="zip path to write, e.g. build/browser/payload.zip")
    ap.add_argument("--installer", default="", help="use an already-downloaded zip instead of fetching it")
    ap.add_argument("--force", action="store_true", help="re-copy even when the cached payload matches")
    a = ap.parse_args()

    asset, digest, size = ASSETS[a.platform]
    url = f"{BASE}/{asset}"
    meta_path = a.out + ".json"

    if not a.force and os.path.exists(a.out) and os.path.getsize(a.out) == size and sha256_of(a.out) == digest:
        json.dump({"platform": a.platform, "release": RELEASE, "version": VERSION, "asset": asset,
                   "url": url, "sha256": digest, "bytes": size}, open(meta_path, "w"), indent=2)
        print(f"cached  {a.platform} Camoufox {VERSION}  {a.out}  {size} bytes")
        return 0

    if a.installer:
        src = a.installer
        print(f"using {src} ({os.path.getsize(src)} bytes)")
    else:
        src = a.out + ".download"
        print(f"fetching {url}")
        download(url, src, size)

    got = sha256_of(src)
    if got != digest:
        raise SystemExit(f"SHA-256 mismatch for {a.platform} {RELEASE}: got {got}, want {digest}")
    if os.path.abspath(src) != os.path.abspath(a.out):
        os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
        os.replace(src, a.out)
    json.dump({"platform": a.platform, "release": RELEASE, "version": VERSION, "asset": asset,
               "url": url, "sha256": digest, "bytes": os.path.getsize(a.out)},
              open(meta_path, "w"), indent=2)
    print(f"saved   {a.platform} Camoufox {VERSION}  {a.out}  {os.path.getsize(a.out)} bytes  sha256 {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
