#!/usr/bin/env python3
"""R78 E1: write dist/release-manifest.json from the built artifacts.

    python3 scripts/release-manifest.py dist 0.2.0

Records name/size/sha256 per file so an update check has something to compare against.
Run from the repo root (the Windows python does not understand MSYS paths).
"""
import hashlib
import json
import os
import sys
import time


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: release-manifest.py <dist-dir> <version>", file=sys.stderr)
        return 2
    dist, ver = sys.argv[1], sys.argv[2]
    if not os.path.isdir(dist):
        print(f"no such dist dir: {dist}", file=sys.stderr)
        return 1
    files = []
    for name in sorted(os.listdir(dist)):
        if not name.startswith("dkproxy-"):
            continue
        p = os.path.join(dist, name)
        with open(p, "rb") as fh:
            raw = fh.read()
        files.append({"name": name, "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()})
    manifest = {
        "name": "dkproxy",
        "version": ver,
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "files": files,
    }
    out = os.path.join(dist, "release-manifest.json")
    with open(out, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
