#!/usr/bin/env python3
"""Reclaim disk in the data library. Dry run unless --apply.

Reclaims: raw part takes of finished narrations (kept only for the final check, which has run),
v3 reference backups no voice document names, and final.wav copies of master.wav at 1.0x (replaced
by a hardlink, so nothing is lost). studio.wav is reported but kept: the Voices page plays it.
Never touches originals, ref_*.wav, chunk_*.wav, master.wav or mp3s. --apply refuses while the
engine reports a running or queued job."""
from __future__ import annotations

import argparse
import filecmp
import json
import os
import sqlite3
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CATEGORIES = ("raw_chunk", "v3_backup", "final_link")


def data_dir() -> Path:  # same lookup as backend/app/config.py, without its side effect of creating folders
    return Path(os.environ.get("TAKETWO_DATA") or os.environ.get("VOICEFORGE_DATA") or ROOT / "data")


def _docs(db: Path, table: str, readonly: bool = True) -> dict[str, dict]:
    con = sqlite3.connect(f"file:{db}?mode={'ro' if readonly else 'rw'}", uri=True)
    try:
        return {i: json.loads(d) for i, d in con.execute(f"SELECT id, doc FROM {table}")}
    finally:
        con.close()


def scan(data: Path) -> dict:
    """What compaction would do. Reads only. Returns {"actions": [...], "kept_studio": bytes}."""
    db = data / "voiceforge.db"
    gens, profiles = _docs(db, "generations"), _docs(db, "profiles")
    actions: list[dict] = []
    for gid, g in gens.items():
        gdir = data / "generations" / gid
        if g.get("status") != "done" or not gdir.is_dir():
            continue  # unfinished narrations still need their raw takes
        for f in sorted(gdir.glob("raw_chunk_*.wav")) + sorted(gdir.glob("takes/*/raw_chunk_*.wav")):
            actions.append({"cat": "raw_chunk", "op": "delete", "path": f, "bytes": f.stat().st_size, "gid": gid})
        final, master = gdir / "final.wav", gdir / "master.wav"
        if (abs(float(g.get("speed") or 1.0) - 1.0) < 1e-3 and final.is_file() and master.is_file()
                and final.stat().st_ino != master.stat().st_ino and filecmp.cmp(final, master, shallow=False)):
            actions.append({"cat": "final_link", "op": "link", "path": final, "master": master, "bytes": final.stat().st_size, "gid": gid})
    studio = 0
    for pid, p in profiles.items():
        pdir = data / "profiles" / pid
        if not pdir.is_dir():
            continue
        text = json.dumps(p)
        for f in sorted(pdir.glob("ref_*.v3.wav")):
            if f.name not in text:
                actions.append({"cat": "v3_backup", "op": "delete", "path": f, "bytes": f.stat().st_size})
        if (pdir / "studio.wav").is_file():
            studio += (pdir / "studio.wav").stat().st_size
    return {"actions": actions, "kept_studio": studio}


def report(plan: dict, data: Path) -> str:
    mb = lambda b: f"{b / 1e6:,.1f} MB"  # noqa: E731
    lines = [f"Data library: {data}"]
    total = 0
    for cat in CATEGORIES:
        sel = [a for a in plan["actions"] if a["cat"] == cat]
        b = sum(a["bytes"] for a in sel)
        total += b
        lines.append(f"  {cat:<11} {len(sel):>5} files  {mb(b):>12}")
    lines.append(f"  {'TOTAL':<11} {len(plan['actions']):>5} files  {mb(total):>12} reclaimable")
    lines.append(f"  studio.wav kept (the Voices page plays it): {mb(plan['kept_studio'])}")
    return "\n".join(lines)


def engine_busy(url: str = "http://127.0.0.1:8766") -> bool:
    """True when the engine reports a running or queued job. An engine that is not running is not busy."""
    try:
        with urllib.request.urlopen(f"{url}/api/status", timeout=3) as r:
            s = json.load(r)
    except OSError:
        return False
    return bool(s.get("running") or s.get("queued"))


def apply(plan: dict, data: Path) -> dict:
    done = {c: 0 for c in CATEGORIES}
    freed = {c: 0 for c in CATEGORIES}
    cleared: set[str] = set()
    for a in plan["actions"]:
        try:
            if a["op"] == "delete":
                a["path"].unlink()
            else:  # link to a temp name, then replace: final.wav is never missing
                tmp = a["path"].with_name("final.compact.tmp")
                tmp.unlink(missing_ok=True)
                os.link(a["master"], tmp)
                os.replace(tmp, a["path"])
        except OSError as e:
            print(f"skipped {a['path']}: {e}", file=sys.stderr)
            continue
        done[a["cat"]] += 1
        freed[a["cat"]] += a["bytes"]
        if a["cat"] == "raw_chunk":
            cleared.add(a["gid"])
    if cleared:
        con = sqlite3.connect(data / "voiceforge.db")
        try:
            for gid in cleared:
                row = con.execute("SELECT doc FROM generations WHERE id=?", (gid,)).fetchone()
                doc = json.loads(row[0])
                for ch in doc.get("chunks", []):
                    ch["raw_file"] = None
                    for t in ch.get("takes", []):
                        t["raw_file"] = None
                con.execute("UPDATE generations SET doc=? WHERE id=?", (json.dumps(doc), gid))
            con.commit()
        finally:
            con.close()
    return {"done": done, "freed": freed}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--apply", action="store_true", help="do it (default: report only)")
    ap.add_argument("--engine-url", default="http://127.0.0.1:8766")
    args = ap.parse_args()
    data = data_dir()
    plan = scan(data)
    print(report(plan, data))
    if not args.apply:
        print("Dry run: nothing changed. Re-run with --apply to do exactly this.")
        return 0
    if engine_busy(args.engine_url):
        print("The engine has a running or queued job. Nothing changed; try again when it is idle.", file=sys.stderr)
        return 1
    res = apply(plan, data)
    print("Done: " + ", ".join(f"{c} {res['done'][c]} ({res['freed'][c] / 1e6:,.1f} MB)" for c in CATEGORIES))
    return 0


if __name__ == "__main__":
    sys.exit(main())
