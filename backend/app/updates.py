"""New-version check and in-place update from GitHub Releases.

The check asks GitHub once at launch whether a newer release exists (nothing about the user is sent).
The update runs as a worker job, so it waits for narrations ahead of it, then fast-forwards this
checkout to the release tag and runs `start.sh --setup`. If setup fails, the checkout goes back to
where it was. It refuses checkouts with local changes or commits, so a developer's tree is never touched.
The library (data/) is ignored by git and never changed.

The downloadable app has no git: with TAKETWO_INSTALLED=1 the same card is fed by install.py, which fetches
the engine bundle CI publishes on every merge to main (see install.py). No git command runs in that mode.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
import urllib.request

from . import config, db, install, worker

LATEST_URL = "https://api.github.com/repos/fnikobanagyo-alt/taketwo/releases/latest"  # fixed: never from settings or responses
RELEASES_URL = "https://github.com/fnikobanagyo-alt/taketwo/releases"
SETUP_CMD = ["./start.sh", "--setup"]
TAG = re.compile(r"^v(\d{1,4})\.(\d{1,4})\.(\d{1,4})$")

_lock = threading.Lock()
_check: dict | None = None  # last check result
_installed: str | None = None  # version installed and waiting for a restart


def installed_mode() -> bool:
    return os.environ.get("TAKETWO_INSTALLED") == "1"


def git_mode() -> bool:
    return not installed_mode() and (config.ROOT / ".git").exists()  # git itself can pop up an installer dialog on a bare Mac


def running_sha() -> str | None:
    try:
        return json.loads((config.ROOT / "VERSION.json").read_text()).get("sha")
    except (OSError, ValueError, AttributeError):
        return None


def parse(v: str) -> tuple[int, int, int] | None:
    m = TAG.match(v if v.startswith("v") else f"v{v}")
    return tuple(int(x) for x in m.groups()) if m else None


def _fetch_latest() -> dict:
    r = urllib.request.Request(LATEST_URL, headers={"User-Agent": "taketwo-update-check", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(r, timeout=8) as resp:
        return json.loads(resp.read())


def check() -> dict:
    """Ask GitHub for the latest release. Offline, no releases yet, or odd replies all mean "no update"."""
    global _check
    result = {"checked_at": time.time(), "latest": None, "notes": "", "url": RELEASES_URL, "error": None}
    if installed_mode():
        try:
            m = install.fetch_manifest()
            result.update(latest=m["sha"][:7], manifest=m)
        except install.InstallError as e:
            result["error"] = str(e)
        with _lock:
            _check = result
        return result
    try:
        rel = _fetch_latest()
        tag = str(rel.get("tag_name", ""))
        if parse(tag) and not rel.get("draft") and not rel.get("prerelease"):
            result.update(latest=tag[1:], notes=str(rel.get("body") or "")[:4000], tag=tag)
    except Exception as e:  # noqa: BLE001  (404 = no release published yet)
        result["error"] = e.__class__.__name__
    with _lock:
        _check = result
    return result


def check_in_background() -> None:
    if db.get_settings().get("check_updates", True):
        threading.Thread(target=check, name="update-check", daemon=True).start()


def _job() -> dict | None:
    jobs = [j for j in worker.jobs.values() if j["kind"] == "update"]
    return worker.public(max(jobs, key=lambda j: j["created"])) if jobs else None


def blocking_reason() -> str | None:
    """Why new narrations must wait: an update is queued, running, or installed but not yet restarted."""
    j = _job()
    if j and j["status"] in ("queued", "running"):
        return "TakeTwo is updating. Start this narration after the update, or cancel the update in the sidebar."
    if _installed:
        return "An update is installed. Restart TakeTwo, then start this narration."
    return None


def _head() -> str | None:
    if not git_mode():
        return None
    try:
        return _git("rev-parse", "HEAD", timeout=5)
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        return None


def new_changes() -> dict | None:
    """Commits that landed in this checkout after the engine started (an agent merging into main).
    `engine` says whether they touch backend/ (a restart picks those up); interface-only changes need a reload."""
    head = _head()
    if not (_boot and head and head != _boot):
        return None
    try:
        engine = bool(_git("diff", "--name-only", _boot, head, "--", "backend/", timeout=5))
        subjects = _git("log", "--format=%s", "-8", f"{_boot}..{head}", timeout=5).splitlines()
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        return None
    return {"subjects": subjects, "engine": engine}


def state() -> dict:
    with _lock:
        c = dict(_check) if _check else None
    latest = c and c.get("latest")
    if installed_mode():
        m = c and c.get("manifest")
        offer = bool(m and m["sha"] != running_sha() and m["sha"] not in install.bad() and not _installed)
        changes = {"subjects": m["subjects"], "engine": True, "pending": True} if offer else None
        return {"current": running_sha() and running_sha()[:7] or config.APP_VERSION, "check": c and {k: v for k, v in c.items() if k != "manifest"},
                "available": False, "dismissed": False, "installed": _installed, "job": _job(), "changes": changes}
    newer = bool(latest and parse(latest) and parse(latest) > parse(config.APP_VERSION))
    return {"current": config.APP_VERSION, "check": c, "available": newer and not _installed,
            "dismissed": db.get_settings().get("update_dismissed") == latest, "installed": _installed, "job": _job(),
            "changes": new_changes()}


# ------------------------------------------------------------------ the update itself
def _git(*args: str, timeout: float = 120) -> str:
    out = subprocess.run(["git", *args], cwd=config.ROOT, capture_output=True, text=True, timeout=timeout)
    if out.returncode:
        raise RuntimeError((out.stderr or out.stdout).strip()[-400:] or f"git {args[0]} failed")
    return out.stdout.strip()


_boot = _head()  # the commit this engine loaded its code from


def preflight() -> str | None:
    """A plain reason this copy can't update itself, or None."""
    if installed_mode():
        return None
    if not (config.ROOT / ".git").exists():
        return f"This copy wasn't installed with git. Download the new version from {RELEASES_URL}."
    try:
        if _git("rev-parse", "--abbrev-ref", "HEAD") != "main":
            return "This copy isn't on the main branch, so it isn't updated automatically."
        if _git("status", "--porcelain", "--untracked-files=no"):
            return "TakeTwo's own files have local changes, so the update would overwrite them. Nothing was changed."
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return f"Couldn't read this copy's git status: {e}"
    return None


def _run_update(tag: str, progress, cancel) -> None:
    global _installed
    reason = preflight()
    if reason:
        raise RuntimeError(reason)
    old = _git("rev-parse", "HEAD")
    progress(0.1, f"Downloading {tag[1:]}")
    _git("fetch", "--no-tags", "origin", f"refs/tags/{tag}:refs/tags/{tag}", timeout=300)
    if cancel():
        return
    try:
        _git("merge", "--ff-only", tag)  # refuses if this copy has its own commits
    except RuntimeError:
        raise RuntimeError("This copy has its own changes that aren't in the release, so it wasn't updated. Nothing was changed.") from None
    progress(0.35, "Installing parts (a few minutes)")
    try:
        out = subprocess.run(SETUP_CMD, cwd=config.ROOT, capture_output=True, text=True, timeout=1800)
        if out.returncode:
            raise RuntimeError((out.stderr or out.stdout).strip()[-400:] or "setup failed")
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        _git("reset", "--keep", old)  # back to the version that worked
        raise RuntimeError(f"Installing the new parts failed, so TakeTwo stayed on {config.APP_VERSION}. {e}") from None
    _installed = tag[1:]
    progress(1.0, f"{tag[1:]} is installed. Restart TakeTwo to use it.")


def _run_installed_update(progress, cancel) -> None:
    global _installed
    m = (_check or {}).get("manifest")
    if not m:
        raise RuntimeError("No update is known yet.")
    progress(0.05, "Downloading")
    sha = install.install_bundle(m, lambda line: line.startswith("@@") or progress(0.5, line[:120]))
    if cancel():
        return
    install.switch(sha, running_sha())
    _installed = sha[:7]
    progress(1.0, f"{_installed} is installed. Restart TakeTwo to use it.")


def restart_target() -> tuple[str, str] | None:
    """Installed mode: the python and folder of the engine to start next (None = unchanged)."""
    cur = install.current() if installed_mode() else None
    return (str(install.python_for(cur)), str(install.engine_dir(cur) / "backend")) if cur else None


def confirm_boot() -> None:
    """This engine started: it is no longer on trial, so it won't be rolled back."""
    if installed_mode() and (sha := running_sha()):
        install.confirm(sha)


_start_lock = threading.Lock()


def start() -> dict:
    with _start_lock:  # check and queue in one step, so two quick clicks queue one update
        s = state()
        if installed_mode():
            if not s["changes"]:
                raise ValueError("No newer version to install.")
        elif not s["available"]:
            raise ValueError("No newer version to install.")
        j = s["job"]
        if j and j["status"] in ("queued", "running"):
            return j
        if installed_mode():
            return worker.submit("update", _run_installed_update, ref="update", label="Updating TakeTwo")
        reason = preflight()
        if reason:
            raise ValueError(reason)
        tag = str(s["check"].get("tag") or "")
        if not TAG.match(tag):  # only a validated vX.Y.Z ever reaches git (an explicit check, not an assert)
            raise ValueError("The release tag isn't a version like v2.1.0, so it wasn't installed.")
        return worker.submit("update", lambda progress, cancel: _run_update(tag, progress, cancel), ref="update", label=f"Updating to {tag[1:]}")
