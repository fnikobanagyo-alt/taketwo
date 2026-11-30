"""Installs and updates the TakeTwo engine for the downloadable app (stdlib only).

One implementation for the first install (run by the app's shell with its bundled `uv`) and for updates
(run inside the engine). It downloads the engine bundle that CI publishes to the `edge` release on every
push to main, checks it against the manifest, unpacks it to engine/<sha>/ and builds a Python environment
venv-<lock hash>/ for it. `current` only moves after all of that worked, so a failure changes nothing.

    python install.py first-install | update | rollback | status
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path

RELEASE = "https://github.com/fnikobanagyo-alt/taketwo/releases/download/edge"  # fixed: a URL never comes from the manifest
MAX_BYTES = 200 * 1024 * 1024
SHA = re.compile(r"^[0-9a-f]{40}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")


class InstallError(Exception):
    """A plain-language reason nothing was installed."""


def base() -> str:
    return (os.environ.get("TAKETWO_RELEASE_BASE") or RELEASE).rstrip("/")  # the env override is for tests only


def home() -> Path:
    # Not ".../TakeTwo": that is the desktop shell's own profile folder.
    return Path(os.environ.get("TAKETWO_HOME") or Path.home() / "Library" / "Application Support" / "TakeTwo Engine")


def say(msg: str) -> None:
    print(msg, flush=True)


# ------------------------------------------------------------------ pointers
def _read(name: str) -> str:
    try:
        return (home() / name).read_text().strip()
    except OSError:
        return ""


def _write(name: str, text: str) -> None:
    h = home()
    h.mkdir(parents=True, exist_ok=True)
    tmp = h / f".{name}.tmp"
    tmp.write_text(text)
    os.replace(tmp, h / name)  # atomic: a reader sees the old or the new pointer, never half of one


def current() -> str | None:
    s = _read("current")
    return s if SHA.match(s) and engine_dir(s).is_dir() else None


def bad() -> set[str]:
    return {s for s in _read("bad").split() if SHA.match(s)}


def engine_dir(sha: str) -> Path:
    if not SHA.match(sha):
        raise InstallError("The update has an odd version id, so it was refused.")
    return home() / "engine" / sha


def venv_dir(sha: str) -> Path:
    lock = engine_dir(sha) / "backend" / "requirements.lock"
    return home() / f"venv-{hashlib.sha256(lock.read_bytes()).hexdigest()[:16]}"


def python_for(sha: str) -> Path:
    return venv_dir(sha) / "bin" / "python"


# ------------------------------------------------------------------ manifest and download
def validate(m: object) -> dict:
    if not isinstance(m, dict):
        raise InstallError("The update list isn't in the expected form, so it was refused.")
    ok = (isinstance(m.get("sha"), str) and SHA.match(m["sha"]) and isinstance(m.get("sha256"), str) and SHA256.match(m["sha256"])
          and isinstance(m.get("lock_sha256"), str) and SHA256.match(m["lock_sha256"])
          and isinstance(m.get("size"), int) and not isinstance(m["size"], bool) and 0 < m["size"])
    if not ok:
        raise InstallError("The update list isn't in the expected form, so it was refused.")
    if m["size"] > MAX_BYTES:
        raise InstallError("The update is larger than expected, so it was refused.")
    subjects = m.get("subjects") if isinstance(m.get("subjects"), list) else []
    return {**m, "subjects": [str(s)[:200] for s in subjects[:8]]}


def fetch_manifest() -> dict:
    try:
        with urllib.request.urlopen(base() + "/manifest.json", timeout=15) as r:
            return validate(json.loads(r.read(1_000_000)))
    except InstallError:
        raise
    except Exception as e:  # noqa: BLE001  (offline, 404, bad JSON)
        raise InstallError(f"Couldn't reach the update server ({e.__class__.__name__}).") from None


def _download(dest: Path, want_sha256: str) -> None:
    h = hashlib.sha256()
    n = 0
    with urllib.request.urlopen(base() + "/taketwo-engine.tar.gz", timeout=30) as r, open(dest, "wb") as f:
        while chunk := r.read(1 << 20):
            n += len(chunk)
            if n > MAX_BYTES:
                raise InstallError("The download is larger than expected, so it was stopped.")
            h.update(chunk)
            f.write(chunk)
    if h.hexdigest() != want_sha256:
        raise InstallError("The download doesn't match its checksum, so it was refused.")


def _run(cmd: list[str], progress=say) -> None:
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail: list[str] = []
    for line in p.stdout:  # type: ignore[union-attr]
        line = line.rstrip()
        if line:
            tail = (tail + [line])[-6:]
            progress(line)
    if p.wait():
        raise InstallError("Installing the Python packages failed: " + " | ".join(tail[-3:]))


def _uv() -> str:
    uv = os.environ.get("TAKETWO_UV") or os.environ.get("UV") or shutil.which("uv")
    if not uv:
        raise InstallError("The installer tool (uv) wasn't found.")
    return uv


def ensure_venv(sha: str, progress=say) -> Path:
    """The packages for this engine's lock file; reused when an earlier engine had the same lock."""
    v = venv_dir(sha)
    if (v / ".installed").exists() and (v / "bin" / "python").exists():
        return v
    shutil.rmtree(v, ignore_errors=True)  # an earlier install that didn't finish
    uv = _uv()
    progress("@@phase libraries")  # "@@" lines are for the app's setup screen, not for people
    progress("Installing Python packages (about 1 GB, once)…")
    _run([uv, "venv", "--seed", "--python", "3.11", str(v)], progress)  # --seed: the Models page runs `python -m pip`
    _run([uv, "pip", "sync", "--python", str(v / "bin" / "python"), str(engine_dir(sha) / "backend" / "requirements.lock")], progress)
    (v / ".installed").write_text(sha)
    return v


# ------------------------------------------------------------------ install, switch, roll back
def install_bundle(m: dict, progress=say) -> str:
    """Download, check and unpack the bundle, and build its environment. Does not switch to it."""
    m = validate(m)
    sha = m["sha"]
    dest = engine_dir(sha)
    h = home()
    tmp_tar, tmp_dir = h / f".dl-{sha}.tar.gz", h / "engine" / f".new-{sha}"
    try:
        if not dest.is_dir():
            h.mkdir(parents=True, exist_ok=True)
            progress("Downloading the engine…")
            _download(tmp_tar, m["sha256"])
            shutil.rmtree(tmp_dir, ignore_errors=True)
            tmp_dir.mkdir(parents=True)
            try:
                with tarfile.open(tmp_tar) as t:
                    t.extractall(tmp_dir, filter="data")  # refuses absolute paths, .. and links that escape
            except tarfile.TarError as e:
                raise InstallError(f"The download has an unsafe or damaged file list ({e.__class__.__name__}), so it was refused.") from None
            lock = tmp_dir / "backend" / "requirements.lock"
            if not lock.is_file() or hashlib.sha256(lock.read_bytes()).hexdigest() != m["lock_sha256"]:
                raise InstallError("The package list doesn't match the update list, so it was refused.")
            os.replace(tmp_dir, dest)
        ensure_venv(sha, progress)
    except InstallError:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    except Exception as e:  # noqa: BLE001
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise InstallError(f"The install didn't finish ({e.__class__.__name__}: {e}).") from None
    finally:
        tmp_tar.unlink(missing_ok=True)
    return sha


def switch(sha: str, running: str | None = None) -> None:
    """Make an installed engine the one to start. `trial` stays until it has started once."""
    engine_dir(sha)
    old = current()
    if old and old != sha:
        _write("previous", old)
    _write("trial", sha)
    _write("current", sha)
    keep = {s for s in (sha, old, running) if s and engine_dir(s).is_dir()}  # the running engine is never deleted under itself
    for d in (home() / "engine").glob("*"):
        if d.name not in keep and not d.name.startswith("."):
            shutil.rmtree(d, ignore_errors=True)
    used = {venv_dir(s).name for s in keep}
    for d in home().glob("venv-*"):
        if d.name not in used:
            shutil.rmtree(d, ignore_errors=True)


def confirm(sha: str) -> None:
    if _read("trial") == sha:
        (home() / "trial").unlink(missing_ok=True)


def rollback() -> str | None:
    """The engine on trial didn't start: never offer it again and go back to the one before."""
    t, prev = _read("trial"), _read("previous")
    if not t or t != _read("current"):
        return None
    _write("bad", " ".join(sorted(bad() | {t})))
    (home() / "trial").unlink(missing_ok=True)
    if SHA.match(prev) and engine_dir(prev).is_dir():
        _write("current", prev)
        return prev
    return None


def install_latest(progress=say, running: str | None = None) -> str:
    """First install or update: whatever the edge manifest says, unless that one already failed here."""
    progress("@@phase engine")
    m = fetch_manifest()
    if m["sha"] in bad():
        raise InstallError("The newest version didn't start on this Mac, so it isn't offered again.")
    sha = install_bundle(m, progress)
    progress("@@phase check")
    switch(sha, running)
    return sha


def status() -> dict:
    c = current()
    return {"home": str(home()), "current": c, "previous": _read("previous") or None, "trial": _read("trial") or None,
            "bad": sorted(bad()), "python": str(python_for(c)) if c else None}


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else ""
    try:
        if cmd == "first-install":
            if current() and python_for(current()).exists():  # type: ignore[arg-type]
                say("Already installed.")
            else:
                install_latest()
        elif cmd == "update":
            install_latest()
        elif cmd == "rollback":
            say(json.dumps({"rolled_back_to": rollback()}))
        elif cmd == "status":
            say(json.dumps(status()))
        else:
            say("usage: install.py first-install | update | rollback | status")
            return 2
    except InstallError as e:
        say(f"error: {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
