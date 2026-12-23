#!/usr/bin/env python3
"""Download (and cache) a Chrome for Testing build for the dkproxy browser bundle.

dkproxy ships its own browser so it has no dependency on a system Chrome/Chromium/Edge (the way
Burp Suite bundles its browser). The payload is an official *Chrome for Testing* build:

    https://googlechromelabs.github.io/chrome-for-testing/

Usage:
    fetch-chromium.py --platform win64|mac-arm64|linux64 --out build/browser/payload.zip
    fetch-chromium.py --platform mac-arm64 --out build/browser/chrome-mac-arm64.zip --version latest

* The version defaults to PINNED so every platform bundle of a release carries the same Chrome.
* A zip that already exists with the same version recorded in `<out>.json` is reused.
* Prints the version, the zip path, its byte size and SHA-256 (also written to `<out>.json`).
"""
import argparse
import hashlib
import json
import os
import sys
import urllib.request

PINNED = "159.0.8154.112"
API = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json"
BASE = "https://storage.googleapis.com/chrome-for-testing-public"
PLATFORMS = ("win64", "mac-arm64", "linux64")


def latest_stable() -> str:
    with urllib.request.urlopen(API, timeout=60) as r:
        d = json.load(r)
    return d["channels"]["Stable"]["version"]


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, out: str) -> None:
    tmp = out + ".part"
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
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


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--platform", required=True, choices=PLATFORMS)
    ap.add_argument("--out", required=True, help="zip path to write, e.g. build/browser/payload.zip")
    ap.add_argument("--version", default=PINNED, help=f"Chrome for Testing version, or 'latest' (default {PINNED})")
    a = ap.parse_args()

    version = latest_stable() if a.version == "latest" else a.version
    url = f"{BASE}/{version}/{a.platform}/chrome-{a.platform}.zip"
    meta_path = a.out + ".json"

    if os.path.exists(a.out) and os.path.exists(meta_path):
        try:
            meta = json.load(open(meta_path))
        except Exception:
            meta = {}
        if meta.get("version") == version and meta.get("platform") == a.platform and os.path.getsize(a.out) == meta.get("bytes"):
            print(f"cached  {a.platform} {version}  {a.out}  {meta['bytes']} bytes")
            return 0

    print(f"fetching {url}")
    download(url, a.out)
    size = os.path.getsize(a.out)
    digest = sha256_of(a.out)
    json.dump({"version": version, "platform": a.platform, "url": url, "bytes": size, "sha256": digest},
              open(meta_path, "w"), indent=2)
    print(f"saved   {a.platform} {version}  {a.out}  {size} bytes  sha256 {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
