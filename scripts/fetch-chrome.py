#!/usr/bin/env python3
"""Download Google Chrome (stable channel) and repack it as the dkproxy browser payload.

dkproxy carries its own browser so it never depends on a system Chrome / Chromium / Edge — the
way Burp Suite ships its browser. The payload is Google's *stable* Chrome, taken from the official
installers and repacked as a zip whose layout browser_payload.go looks up:

    win64      googlechromestandaloneenterprise64.msi   ->  chrome-win64/chrome.exe
    mac-arm64  googlechrome.dmg (universal, stable)     ->  chrome-mac-arm64/Google Chrome.app/...
    linux64    google-chrome-stable_current_amd64.deb   ->  chrome-linux64/chrome

R79 P37 shipped a Chrome for Testing build, which paints an "only for automated testing" infobar
across the window; the stable build has no such banner, so it is what the packages carry.

Usage:
    fetch-chrome.py --platform win64 --out build/browser/payload.zip
    fetch-chrome.py --platform linux64 --out build/browser/chrome-linux64.zip
    fetch-chrome.py --platform mac-arm64 --out build/browser/chrome-mac-arm64.zip   (on macOS)

* The download is cached: the installer's ETag + Content-Length are stored in `<out>.json` next to
  the zip and re-checked with a HEAD request; unchanged source => the cached zip is reused.
* Extraction needs 7z on Windows (the MSI -> chrome.7z chain), Python only on Linux (.deb is an
  ar archive with a tar.xz inside) and hdiutil on macOS (the .dmg keeps the .app's symlinks, which
  only macOS extracts faithfully).
* Prints the Chrome version, the zip path, its byte size and SHA-256 (also written to `<out>.json`).
"""
import argparse
import hashlib
import json
import os
import plistlib
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

SOURCES = {
    "win64": "https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi",
    "mac-arm64": "https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg",
    "linux64": "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb",
}
ROOTS = {"win64": "chrome-win64", "mac-arm64": "chrome-mac-arm64", "linux64": "chrome-linux64"}


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def head(url):
    """Return (etag, content_length) for url — the cheap cache-freshness key."""
    req = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(req, timeout=30) as r:
        return (r.headers.get("ETag") or "").strip('"'), int(r.headers.get("Content-Length") or 0)


def download(url, out):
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


# --------------------------------------------------------------------------- extraction helpers

def find_7z():
    for cand in (os.environ.get("DKPROXY_7Z", ""), shutil.which("7z") or "", shutil.which("7za") or "",
                 r"C:\Program Files\7-Zip\7z.exe", "/c/Program Files/7-Zip/7z.exe"):
        if cand and os.path.isfile(cand):
            return cand
    raise SystemExit("7z not found: install 7-Zip (or set DKPROXY_7Z) to unpack the Chrome MSI")


def seven_extract(archive, out_dir, entry=None):
    """Extract archive (optionally one entry) with 7z into out_dir; returns nothing."""
    os.makedirs(out_dir, exist_ok=True)
    cmd = [find_7z(), "x", "-y", "-o" + out_dir, archive]
    if entry:
        cmd.append(entry)
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode not in (0, 1):  # 7z exits 1 on warnings
        raise SystemExit("7z failed (%d) on %s:\n%s" % (res.returncode, archive, res.stderr[-2000:]))


def walk_files(root):
    for dirpath, _dirs, files in os.walk(root):
        for name in sorted(files):
            yield os.path.join(dirpath, name)


def find_named(root, predicate):
    for p in walk_files(root):
        if predicate(os.path.basename(p)):
            return p
    return None


def zip_tree(src_root, zip_path, arc_root, skip_ext=()):
    """Zip src_root so the entries live under arc_root/, preserving unix modes and symlinks."""
    tmp = zip_path + ".part"
    n = 0
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for dirpath, dirs, files in os.walk(src_root):
            dirs.sort()
            for name in sorted(files):
                p = os.path.join(dirpath, name)
                rel = os.path.relpath(p, src_root)
                arc = arc_root + "/" + rel.replace(os.sep, "/")
                if any(arc.lower().endswith(e) for e in skip_ext):
                    continue
                if os.path.islink(p):
                    zi = zipfile.ZipInfo(arc)
                    zi.create_system = 3
                    zi.compress_type = zipfile.ZIP_DEFLATED
                    zi.external_attr = (stat.S_IFLNK | 0o777) << 16
                    zf.writestr(zi, os.readlink(p))
                else:
                    st = os.stat(p)
                    zi = zipfile.ZipInfo.from_file(p, arc)
                    zi.compress_type = zipfile.ZIP_DEFLATED
                    zi.external_attr = (st.st_mode & 0xFFFF) << 16  # keep unix modes (exec bits)
                    with open(p, "rb") as f, zf.open(zi, "w") as w:
                        shutil.copyfileobj(f, w, 1 << 20)
                n += 1
    os.replace(tmp, zip_path)
    return n


def extract_win64(installer, work):
    """MSI -> Binary.GoogleChromeInstaller -> updater.7z -> <ver>_chrome_installer.exe -> chrome.7z."""
    msi_dir = os.path.join(work, "1")
    seven_extract(installer, msi_dir, "Binary.GoogleChromeInstaller")
    bundle = os.path.join(msi_dir, "Binary.GoogleChromeInstaller")
    if not os.path.isfile(bundle):
        raise SystemExit("the MSI has no Binary.GoogleChromeInstaller payload")
    d2 = os.path.join(work, "2")
    seven_extract(bundle, d2)
    updater = find_named(d2, lambda n: n.lower() == "updater.7z")
    if not updater:
        raise SystemExit("no updater.7z inside the Chrome setup bundle")
    d3 = os.path.join(work, "3")
    seven_extract(updater, d3)
    setup = find_named(d3, lambda n: n.lower().endswith("_chrome_installer.exe"))
    if not setup:
        raise SystemExit("no <version>_chrome_installer.exe inside updater.7z")
    d4 = os.path.join(work, "4")
    seven_extract(setup, d4)
    chrome7z = find_named(d4, lambda n: n.lower() == "chrome.7z")
    if not chrome7z:
        raise SystemExit("no chrome.7z inside the Chrome installer")
    d5 = os.path.join(work, "5")
    seven_extract(chrome7z, d5)
    binroot = os.path.join(d5, "Chrome-bin")
    if not os.path.isdir(binroot):
        raise SystemExit("chrome.7z has no Chrome-bin directory")
    versions = sorted(d for d in os.listdir(binroot) if os.path.isdir(os.path.join(binroot, d)))
    if not versions:
        raise SystemExit("Chrome-bin has no version directory")
    ver = versions[-1]
    # Chrome's install layout: Application\chrome.exe (the launcher) + Application\<version>\ with
    # chrome.dll and the resources. Both mirror into chrome-win64/.
    if not os.path.isfile(os.path.join(binroot, "chrome.exe")):
        raise SystemExit("Chrome-bin has no chrome.exe")
    if not os.path.isfile(os.path.join(binroot, ver, "chrome.dll")):
        raise SystemExit("Chrome-bin/%s has no chrome.dll" % ver)
    return binroot, ver


def ar_members(path):
    """Yield (name, bytes) for the members of a Unix ar archive (the .deb container)."""
    with open(path, "rb") as f:
        if f.read(8) != b"!<arch>\n":
            raise SystemExit("%s is not an ar archive" % path)
        while True:
            hdr = f.read(60)
            if len(hdr) < 60:
                return
            name = hdr[0:16].decode("ascii", "replace").strip().rstrip("/")
            size = int(hdr[48:58].decode("ascii").strip() or 0)
            data = f.read(size)
            if size % 2:
                f.read(1)
            yield name, data


def extract_linux64(deb, work):
    """A .deb is an ar archive: control.tar.xz (Version) + data.tar.xz (opt/google/chrome)."""
    version = ""
    data = None
    data_name = ""
    for name, blob in ar_members(deb):
        if name.startswith("control.tar"):
            mode = "r:xz" if name.endswith(".xz") else ("r:gz" if name.endswith(".gz") else "r:*")
            with tarfile.open(fileobj=io_bytes(blob), mode=mode) as tf:
                for m in tf.getmembers():
                    if m.name.lstrip("./") != "control":
                        continue
                    fh = tf.extractfile(m)
                    if fh is None:
                        continue
                    text = fh.read().decode("utf-8", "replace")
                    for line in text.splitlines():
                        if line.startswith("Version:"):
                            version = line.split(":", 1)[1].strip().split("-")[0]
        elif name.startswith("data.tar"):
            data, data_name = blob, name
    if data is None:
        raise SystemExit("%s has no data.tar member" % deb)
    tree = os.path.join(work, "opt-google-chrome")
    os.makedirs(tree, exist_ok=True)
    dmode = "r:xz" if data_name.endswith(".xz") else ("r:gz" if data_name.endswith(".gz") else "r:*")
    with tarfile.open(fileobj=io_bytes(data), mode=dmode) as tf:
        for m in tf.getmembers():
            rel = m.name.lstrip("./")
            if not rel.startswith("opt/google/chrome/"):
                continue
            rel = rel[len("opt/google/chrome/"):]
            if not rel or rel.startswith("/") or ".." in rel.split("/"):
                continue
            dest = os.path.join(tree, rel)
            if m.isdir():
                os.makedirs(dest, exist_ok=True)
            elif m.issym() or m.islnk():
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                if os.path.lexists(dest):
                    os.remove(dest)
                os.symlink(m.linkname, dest)
            elif m.isfile():
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(dest, "wb") as out, tf.extractfile(m) as src:
                    shutil.copyfileobj(src, out, 1 << 20)
                os.chmod(dest, m.mode & 0o7777)
    if not os.path.isfile(os.path.join(tree, "chrome")):
        raise SystemExit("the .deb carries no opt/google/chrome/chrome")
    return tree, version


def io_bytes(blob):
    import io
    return io.BytesIO(blob)


def extract_mac_arm64(dmg, work):
    """The .dmg keeps Google Chrome.app's framework symlinks — only macOS extracts those faithfully."""
    if sys.platform != "darwin" or not shutil.which("hdiutil"):
        raise SystemExit("the macOS payload must be built on macOS: the .dmg holds symlinked "
                         "framework bundles that only hdiutil extracts correctly.\n"
                         "Run this script there (python3 scripts/fetch-chrome.py --platform "
                         "mac-arm64 --out build/browser/chrome-mac-arm64.zip) and copy the zip back.")
    mnt = tempfile.mkdtemp(prefix="dkproxy-chrome-mnt-")
    tree = os.path.join(work, "chrome-mac-arm64")
    os.makedirs(tree, exist_ok=True)
    subprocess.run(["hdiutil", "attach", "-nobrowse", "-readonly", "-noverify", "-mountpoint", mnt, dmg],
                   check=True, capture_output=True)
    try:
        src = os.path.join(mnt, "Google Chrome.app")
        if not os.path.isdir(src):
            raise SystemExit("the dmg mounted without a Google Chrome.app")
        shutil.copytree(src, os.path.join(tree, "Google Chrome.app"), symlinks=True)
    finally:
        subprocess.run(["hdiutil", "detach", mnt], capture_output=True)
        shutil.rmtree(mnt, ignore_errors=True)
    exe = os.path.join(tree, "Google Chrome.app", "Contents", "MacOS", "Google Chrome")
    if not os.path.isfile(exe):
        raise SystemExit("the extracted .app has no Contents/MacOS/Google Chrome")
    plist = os.path.join(tree, "Google Chrome.app", "Contents", "Info.plist")
    with open(plist, "rb") as f:
        version = plistlib.load(f).get("CFBundleShortVersionString", "")
    return tree, version


EXTRACTORS = {"win64": extract_win64, "linux64": extract_linux64, "mac-arm64": extract_mac_arm64}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--platform", required=True, choices=sorted(SOURCES))
    ap.add_argument("--out", required=True, help="zip path to write, e.g. build/browser/payload.zip")
    ap.add_argument("--installer", default="", help="use an already-downloaded installer instead of fetching it")
    ap.add_argument("--force", action="store_true", help="rebuild the zip even if the cached one matches the source")
    a = ap.parse_args()

    url = SOURCES[a.platform]
    etag, length = head(url)
    meta_path = a.out + ".json"
    if not a.force and os.path.exists(a.out) and os.path.exists(meta_path):
        try:
            meta = json.load(open(meta_path))
        except Exception:
            meta = {}
        src = meta.get("source") or {}
        if (src.get("url") == url and src.get("etag") == etag and src.get("bytes") == length
                and os.path.getsize(a.out) == meta.get("bytes")):
            print(f"cached  {a.platform} Chrome {meta.get('version')}  {a.out}  {meta['bytes']} bytes")
            return 0

    work = tempfile.mkdtemp(prefix="dkproxy-chrome-")
    try:
        if a.installer:
            installer = os.path.abspath(a.installer)
            print(f"using {installer} ({os.path.getsize(installer)} bytes)")
        else:
            installer = os.path.join(work, os.path.basename(url))
            print(f"fetching {url}")
            download(url, installer)
            print(f"   installer: {os.path.getsize(installer)} bytes (etag {etag})")
        tree, version = EXTRACTORS[a.platform](installer, work)
        n = zip_tree(tree, a.out, ROOTS[a.platform])
        size = os.path.getsize(a.out)
        digest = sha256_of(a.out)
        json.dump({"platform": a.platform, "channel": "stable", "version": version,
                   "source": {"url": url, "etag": etag, "bytes": length},
                   "files": n, "bytes": size, "sha256": digest},
                  open(meta_path, "w"), indent=2)
        print(f"saved   {a.platform} Chrome {version}  {a.out}  {size} bytes  {n} files  sha256 {digest}")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
