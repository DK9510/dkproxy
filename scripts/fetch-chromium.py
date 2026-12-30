#!/usr/bin/env python3
"""Download (and cache) the open-source Chromium build dkproxy embeds as its own browser.

dkproxy carries its own browser so it never depends on a system browser — the way Burp Suite ships
its browser. R79 P40 ships **Chromium** (open source), not Google Chrome and not Chrome for Testing:

    win64      ungoogled-chromium windows x64 zip   (github.com/ungoogled-software)
    linux64    ungoogled-chromium portablelinux tar.xz
    mac-arm64  chromium.org snapshot, Mac_Arm/<rev>/chrome-mac.zip   (Chromium.app)

Each download is pinned here by URL, byte size and SHA-256. The two ungoogled archives are repacked
into dkproxy's canonical payload layout so the Go side has one set of lookup paths:

    win64      chrome-win64/chrome.exe …          (from ungoogled-chromium_…_windows_x64/)
    linux64    chrome-linux64/chrome …            (from ungoogled-chromium-…_x86_64_linux/, tar -> zip)
    mac-arm64  chrome-mac/Chromium.app/…          (as published, no repack)

Usage:
    fetch-chromium.py --platform win64|linux64|mac-arm64 --out src/browser_payload/payload.zip
    fetch-chromium.py --platform win64 --out src/browser_payload/payload.zip --force

Writes the payload zip and `<out>.json` (version, platform, source url, bytes, sha256). An existing
zip whose recorded version/platform/source matches is reused. Raw downloads are cached under
src/browser_payload/cache/.
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
import tarfile
import urllib.request
import zipfile

PINNED = "159.0.8154.112"

SOURCES = {
    "win64": {
        "url": "https://github.com/ungoogled-software/ungoogled-chromium-windows/releases/download/"
               "159.0.8154.112-1.1/ungoogled-chromium_159.0.8154.112-1.1_windows_x64.zip",
        "sha256": "0605aabc71e05a580023bc660d07ba2bbc704c2605f641d955e35d01d27d311f",
        "bytes": 207526857,
        "kind": "zip",
        "strip": "ungoogled-chromium_159.0.8154.112-1.1_windows_x64/",
        "root": "chrome-win64/",
        "label": "ungoogled-chromium 159.0.8154.112-1.1 windows x64",
        "layout": "chrome-win64/chrome.exe",
    },
    "linux64": {
        "url": "https://github.com/ungoogled-software/ungoogled-chromium-portablelinux/releases/download/"
               "159.0.8154.112-1/ungoogled-chromium-159.0.8154.112-1-x86_64_linux.tar.xz",
        "sha256": "d80a20197637712e6d93d28803e7dc24fff72e567571284d6c6c5a5f3bceff1c",
        "bytes": 167768944,
        "kind": "tarxz",
        "strip": "ungoogled-chromium-159.0.8154.112-1-x86_64_linux/",
        "root": "chrome-linux64/",
        "label": "ungoogled-chromium 159.0.8154.112-1 x86_64 linux",
        "layout": "chrome-linux64/chrome",
    },
    "mac-arm64": {
        "url": "https://storage.googleapis.com/chromium-browser-snapshots/Mac_Arm/1781021/chrome-mac.zip",
        "sha256": "61481523d08476cd25a41f14deea1eca42d1a8fa31df938e2e2624f7d1a95a9a",
        "bytes": 190650355,
        "kind": "zip",
        "strip": "",
        "root": "",
        "label": "chromium.org snapshot Mac_Arm 1781021 (Chromium.app)",
        "layout": "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    },
}

PLATFORMS = ("win64", "mac-arm64", "linux64")


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, out: str, want_bytes: int = 0) -> None:
    tmp = out + ".part"
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "dkproxy-fetch-chromium"})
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


def raw_cache_path(src: dict) -> str:
    base = os.path.basename(src["url"].split("?")[0])
    return os.path.join("src", "browser_payload", "cache", base)


def fetch_raw(platform: str, force: bool = False) -> str:
    src = SOURCES[platform]
    path = raw_cache_path(src)
    if (not force and os.path.exists(path) and os.path.getsize(path) == src["bytes"]
            and sha256_of(path) == src["sha256"]):
        print(f"cached  {platform} raw  {path}  {src['bytes']} bytes")
        return path
    print(f"fetching {src['url']}")
    download(src["url"], path, src["bytes"])
    size = os.path.getsize(path)
    digest = sha256_of(path)
    if size != src["bytes"] or digest != src["sha256"]:
        os.remove(path)
        raise SystemExit(f"pinned digest mismatch for {platform}: {size} bytes sha256 {digest}")
    print(f"saved   {platform} raw  {path}  {size} bytes  sha256 {digest}")
    return path


def _write_member(zf, name: str, data: bytes, mode: int) -> None:
    info = zipfile.ZipInfo(name)
    info.external_attr = (mode & 0xFFFF) << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    zf.writestr(info, data)


def repack_zip(src_path: str, out_path: str, strip: str, root: str) -> None:
    """Re-root a zip payload: drop `strip` from every entry, put the rest under `root`."""
    with zipfile.ZipFile(src_path) as zf, zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as out:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if strip:
                if not name.startswith(strip):
                    continue
                name = name[len(strip):]
            if not name:
                continue
            target = root + name
            if info.is_dir():
                out.writestr(target if target.endswith("/") else target + "/", b"")
                continue
            mode = (info.external_attr >> 16) & 0xFFFF
            if not mode:
                mode = 0o644
            data = zf.read(info)
            if (mode & 0o170000) == 0o120000:  # symlink
                _write_member(out, target, data, 0o120777)
                continue
            _write_member(out, target, data, 0o755 if mode & 0o111 else 0o644)


def repack_tarxz(src_path: str, out_path: str, strip: str, root: str) -> None:
    """Repack a .tar.xz payload into the canonical zip (modes and symlinks preserved)."""
    with tarfile.open(src_path, "r:xz") as tf, zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as out:
        for m in tf:
            name = m.name.replace("\\", "/")
            if name.startswith("./"):
                name = name[2:]
            if strip:
                if not name.startswith(strip):
                    continue
                name = name[len(strip):]
            else:
                name = name.strip("/")
            if not name or name == ".":
                continue
            target = root + name
            if m.isdir():
                out.writestr(target if target.endswith("/") else target + "/", b"")
                continue
            f = tf.extractfile(m)
            if f is None:
                continue
            data = f.read()
            if m.issym():
                _write_member(out, target, data, 0o120777)
                continue
            _write_member(out, target, data, 0o755 if m.mode & 0o111 else 0o644)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--platform", required=True, choices=PLATFORMS)
    ap.add_argument("--out", required=True, help="zip path to write, e.g. src/browser_payload/payload.zip")
    ap.add_argument("--force", action="store_true", help="re-download and repack")
    a = ap.parse_args()

    src = SOURCES[a.platform]
    meta_path = a.out + ".json"
    if not a.force and os.path.exists(a.out) and os.path.exists(meta_path):
        try:
            meta = json.load(open(meta_path))
        except Exception:
            meta = {}
        if (meta.get("version") == PINNED and meta.get("platform") == a.platform
                and meta.get("source_sha256") == src["sha256"] and os.path.getsize(a.out) == meta.get("bytes")):
            print(f"cached  {a.platform} {PINNED}  {a.out}  {meta['bytes']} bytes")
            return 0

    raw = fetch_raw(a.platform, a.force)
    tmp = a.out + ".part"
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    if src["kind"] == "tarxz":
        repack_tarxz(raw, tmp, src["strip"], src["root"])
    elif src["strip"] or src["root"]:
        repack_zip(raw, tmp, src["strip"], src["root"])
    else:
        shutil.copyfile(raw, tmp)  # published layout already (chromium.org Mac zip)
    os.replace(tmp, a.out)

    size = os.path.getsize(a.out)
    digest = sha256_of(a.out)
    json.dump({
        "version": PINNED,
        "platform": a.platform,
        "channel": "chromium",
        "source": src["label"],
        "url": src["url"],
        "source_sha256": src["sha256"],
        "bytes": size,
        "sha256": digest,
        "layout": src["layout"],
    }, open(meta_path, "w"), indent=2)
    print(f"saved   {a.platform} {PINNED}  {a.out}  {size} bytes  sha256 {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
