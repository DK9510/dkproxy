#!/usr/bin/env python3
"""Extract Burp Suite's DOM Invader browser extension so dkproxy's Chromium can load it.

DOM Invader ships inside Burp's jar as a Chrome extension (MV3, `resources/Browser/DomInvader/`).
dkproxy's bundled Chromium gets it through `--load-extension=<dir>`; the extractor writes the
extension tree and a zip of it that the exe embeds (src/browser_payload/ext.zip).

Usage:
    extract-dominvader.py [--jar <burpsuite.jar>] [--out src/browser_payload/ext/dominvader]
                          [--zip src/browser_payload/ext.zip]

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
    home = os.path.expanduser("~")
    # WSL / packaging from a Linux host that has Windows Burp installed, and a macOS install
    cands.extend(sorted(glob.glob("/mnt/c/Users/*/AppData/Local/Programs/BurpSuite/burpsuite.jar")))
    cands.extend(sorted(glob.glob(os.path.join(home, "AppData", "Local", "Programs", "BurpSuite", "burpsuite.jar"))))
    cands.extend(sorted(glob.glob("/Applications/Burp Suite*.app/Contents/java/app/burpsuite.jar")))
    cands.extend(sorted(glob.glob(os.path.join(home, "Applications", "Burp Suite*.app", "Contents", "java", "app", "burpsuite.jar"))))
    for pat in ("../../burpsuite_desktop_*.jar", "../../*.jar"):
        cands.extend(sorted(glob.glob(pat), reverse=True))
    for c in cands:
        if c and os.path.isfile(c):
            return c
    return ""


def existing_extension(zip_path: str) -> bool:
    """True when zip_path already holds dominvader/manifest.json (a previous extraction)."""
    try:
        with zipfile.ZipFile(zip_path) as z:
            return "dominvader/manifest.json" in z.namelist()
    except Exception:
        return False


def unpack_existing(zip_path: str, out: str) -> str:
    """Materialise --out from an existing ext.zip; returns the manifest version."""
    with zipfile.ZipFile(zip_path) as z:
        for zi in z.infolist():
            if zi.is_dir() or not zi.filename.startswith("dominvader/"):
                continue
            rel = zi.filename[len("dominvader/"):]
            dst = os.path.join(out, rel.replace("/", os.sep))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, "wb") as f:
                f.write(z.read(zi))
        manifest = json.loads(z.read("dominvader/manifest.json").decode("utf-8"))
    return manifest.get("version", "?")


def write_sha(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    digest = h.hexdigest()
    with open(path + ".sha", "w") as f:
        f.write(digest + "\n")
    return digest


def no_jar(a) -> int:
    """No usable jar: keep a previously extracted zip when there is one, else write an empty zip."""
    if existing_extension(a.zip_path):
        version = unpack_existing(a.zip_path, a.out)
        digest = write_sha(a.zip_path)
        print(f"no burpsuite jar found — kept existing {a.zip_path} (DOM Invader {version}, sha256 {digest})")
        return 0
    with zipfile.ZipFile(a.zip_path, "w") as z:
        z.writestr(".empty", "")
    write_sha(a.zip_path)
    if a.require_extension:
        print(f"ERROR: no burpsuite jar found and {a.zip_path} carries no DOM Invader extension "
              f"(set BURP_JAR=/path/to/burpsuite.jar)", file=sys.stderr)
        return 1
    print(f"skipped: no burpsuite jar found — wrote empty {a.zip_path}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--jar", default="", help="Burp Suite jar (default: auto-detect)")
    ap.add_argument("--out", default=os.path.join("src", "browser_payload", "ext", "dominvader"))
    ap.add_argument("--zip", dest="zip_path", default=os.path.join("src", "browser_payload", "ext.zip"))
    ap.add_argument("--require-extension", action="store_true",
                    help="fail when no DOM Invader extension ends up in the zip (packaging)")
    a = ap.parse_args()

    os.makedirs(os.path.dirname(os.path.abspath(a.zip_path)), exist_ok=True)
    jar = find_jar(a.jar)
    if not jar:
        return no_jar(a)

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
        print(f"note: {jar} has no {PREFIX}manifest.json")
        return no_jar(a)

    # unpack beside the build for inspection / --load-extension debugging
    for rel, data in files.items():
        dst = os.path.join(a.out, rel.replace("/", os.sep))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, "wb") as f:
            f.write(data)
    manifest = json.loads(files["manifest.json"].decode("utf-8"))

    # Fixed timestamps: the zip (and therefore the exe that embeds it) must be byte-identical across
    # rebuilds.
    with zipfile.ZipFile(a.zip_path, "w", zipfile.ZIP_DEFLATED) as zo:
        for rel, data in sorted(files.items()):
            zi = zipfile.ZipInfo("dominvader/" + rel, date_time=(2020, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            zo.writestr(zi, data)
    digest = write_sha(a.zip_path)
    print(f"extracted DOM Invader {manifest.get('version')} from {jar}: "
          f"{len(files)} files -> {a.out}, zipped {os.path.getsize(a.zip_path)} bytes -> {a.zip_path} "
          f"sha256 {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
