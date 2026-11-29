#!/usr/bin/env python3
"""Pack the engine bundle that the downloadable app installs: taketwo-engine.tar.gz and manifest.json.

CI runs this on every push to main (after `npm run build` in frontend/). The bundle holds only what the
engine needs at run time: backend/app, backend/requirements.lock, frontend/dist, mcp, LICENSE, NOTICE and
VERSION.json. No tests, rust/, docs or data.

    python3 scripts/pack_engine.py --out DIR [--sha SHA] [--since SHA] [--subject TEXT ...] [--root DIR]
"""
import argparse
import datetime
import hashlib
import json
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path

PARTS = ["backend/app", "backend/requirements.lock", "frontend/dist", "mcp", "LICENSE", "NOTICE"]


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, check=True).stdout.strip()


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", required=True)
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[1]))
    ap.add_argument("--sha", help="default: git HEAD")
    ap.add_argument("--since", help="the previous edge sha: its commits become the 'what's new' lines")
    ap.add_argument("--subject", action="append", help="use these lines instead of reading git (tests)")
    a = ap.parse_args()
    root, out = Path(a.root), Path(a.out)
    sha = a.sha or git(root, "rev-parse", "HEAD")
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise SystemExit("sha must be 40 lowercase hex characters")
    subjects = a.subject
    if subjects is None:
        try:  # the commits since the previous edge, or just the head commit when that isn't known
            rng = f"{a.since}..{sha}" if a.since and re.fullmatch(r"[0-9a-f]{40}", a.since) else "-1"
            subjects = git(root, "log", "--format=%s", "-8", *([rng] if rng != "-1" else [sha, "-1"])).splitlines()
        except subprocess.CalledProcessError:
            subjects = git(root, "log", "--format=%s", "-1", sha).splitlines()
    created = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    version = {"sha": sha, "created": created, "subjects": subjects[:8]}
    for p in PARTS:
        if not (root / p).exists():
            raise SystemExit(f"missing {p} (build the interface first: cd frontend && npm ci && npm run build)")
    out.mkdir(parents=True, exist_ok=True)
    tar = out / "taketwo-engine.tar.gz"

    def clean(ti):  # no caches, and the same bytes for the same files
        if "__pycache__" in ti.name or ti.name.endswith(".pyc"):
            return None
        ti.uid = ti.gid = 0
        ti.uname = ti.gname = ""
        ti.mtime = 0
        return ti

    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "VERSION.json").write_text(json.dumps(version, indent=1))
        with tarfile.open(tar, "w:gz") as t:
            for p in PARTS:
                t.add(root / p, arcname=p, filter=clean)
            t.add(Path(tmp) / "VERSION.json", arcname="VERSION.json", filter=clean)
    manifest = {**version, "size": tar.stat().st_size, "sha256": sha256(tar), "lock_sha256": sha256(root / "backend/requirements.lock")}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"{tar} {manifest['size']} bytes, {sha[:7]}")


if __name__ == "__main__":
    main()
