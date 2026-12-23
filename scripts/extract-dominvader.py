#!/usr/bin/env python3
"""Extract Burp Suite's DOM Invader browser extension so dkproxy's Chromium can load it.

DOM Invader ships inside Burp's jar as a Chrome extension (MV3, `resources/Browser/DomInvader/`).
dkproxy's bundled Chromium gets it through `--load-extension=<dir>`; the extractor writes the
extension tree and a zip of it that the exe embeds (build/browser/ext.zip).

Usage:
    extract-dominvader.py [--jar <burpsuite.jar>] [--out build/browser/ext/dominvader]
                          [--zip build/browser/ext.zip]

The jar is looked for at --jar, $BURP_JAR, the installed Burp Suite
(%LOCALAPPDATA%/Programs/BurpSuite/burpsuite.jar) and a burpsuite_desktop_*.jar next to the repo.
When no jar is found the script writes an empty zip (so the embed step always has its file) and
exits 0 with a "skipped" line.
"""
import argparse
import glob
import hashlib
import json
import os
import sys
import zipfile

PREFIX = "resources/Browser/DomInvader/"


def find_jar(explicit: str) -> str:
    cands = []
    if explicit:
        cands.append(explicit)
    if os.environ.get("BURP_JAR"):
        cands.append(os.environ["BURP_JAR"])
    local = os.environ.get("LOCALAPPDATA", "")
    if local:
        cands.append(os.path.join(local, "Programs", "BurpSuite", "burpsuite.jar"))
    for pat in ("../../burpsuite_desktop_*.jar", "../../*.jar"):
        cands.extend(sorted(glob.glob(pat), reverse=True))
    for c in cands:
        if c and os.path.isfile(c):
            return c
    return ""


def write_sha(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    digest = h.hexdigest()
    with open(path + ".sha", "w") as f:
        f.write(digest + "\n")
    return digest


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--jar", default="", help="Burp Suite jar (default: auto-detect)")
    ap.add_argument("--out", default=os.path.join("build", "browser", "ext", "dominvader"))
    ap.add_argument("--zip", dest="zip_path", default=os.path.join("build", "browser", "ext.zip"))
    a = ap.parse_args()

    os.makedirs(os.path.dirname(os.path.abspath(a.zip_path)), exist_ok=True)
    jar = find_jar(a.jar)
    if not jar:
        with zipfile.ZipFile(a.zip_path, "w") as z:
            z.writestr(".empty", "")
        write_sha(a.zip_path)
        print(f"skipped: no burpsuite jar found — wrote empty {a.zip_path}")
        return 0

    z = zipfile.ZipFile(jar)
    files = {}
    for zi in z.infolist():
        if zi.is_dir() or not zi.filename.startswith(PREFIX):
            continue
        rel = zi.filename[len(PREFIX):]
        if rel.startswith("/") or ".." in rel.split("/"):
            continue
        files[rel] = z.read(zi)
    if "manifest.json" not in files:
        with zipfile.ZipFile(a.zip_path, "w") as zo:
            zo.writestr(".empty", "")
        write_sha(a.zip_path)
        print(f"skipped: {jar} has no {PREFIX}manifest.json — wrote empty {a.zip_path}")
        return 0

    # unpack beside the build for inspection / --load-extension debugging
    for rel, data in files.items():
        dst = os.path.join(a.out, rel.replace("/", os.sep))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, "wb") as f:
            f.write(data)
    manifest = json.loads(files["manifest.json"].decode("utf-8"))

    with zipfile.ZipFile(a.zip_path, "w", zipfile.ZIP_DEFLATED) as zo:
        for rel, data in sorted(files.items()):
            zo.writestr("dominvader/" + rel, data)
    digest = write_sha(a.zip_path)
    print(f"extracted DOM Invader {manifest.get('version')} from {jar}: "
          f"{len(files)} files -> {a.out}, zipped {os.path.getsize(a.zip_path)} bytes -> {a.zip_path} "
          f"sha256 {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
