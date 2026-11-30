"""The app's engine installer and its updater mode, with no network: bundles are served from a folder (file:// URLs)."""
from __future__ import annotations

import hashlib
import io
import json
import os
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_data = tempfile.TemporaryDirectory(prefix="taketwo-install-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)

from app import install, updates  # noqa: E402


def make_bundle(root: Path, sha: str, lock: str = "fastapi==1\n", subject: str = "A change", extra=None, tamper=False) -> dict:
    """Write taketwo-engine.tar.gz + manifest.json into root, like scripts/pack_engine.py."""
    root.mkdir(parents=True, exist_ok=True)
    tar = root / "taketwo-engine.tar.gz"
    with tarfile.open(tar, "w:gz") as t:
        for name, data in {"backend/requirements.lock": lock.encode(), "backend/app/x.py": b"x = 1\n",
                           "VERSION.json": json.dumps({"sha": sha}).encode(), **(extra or {})}.items():
            ti = tarfile.TarInfo(name)
            ti.size = len(data)
            t.addfile(ti, io.BytesIO(data))
    raw = tar.read_bytes()
    m = {"sha": sha, "created": "2026-01-01T00:00:00Z", "subjects": [subject], "size": len(raw),
         "sha256": hashlib.sha256(b"other" if tamper else raw).hexdigest(), "lock_sha256": hashlib.sha256(lock.encode()).hexdigest()}
    (root / "manifest.json").write_text(json.dumps(m))
    return m


A, B = "a" * 40, "b" * 40


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = Path(self.tmp.name)
        self.srv, self.home = t / "srv", t / "home"
        self.env = patch.dict(os.environ, {"TAKETWO_HOME": str(self.home), "TAKETWO_RELEASE_BASE": self.srv.as_uri()})
        self.env.start()
        self.runs: list[list[str]] = []

        def fake_run(cmd, progress=None):  # stands in for uv: a venv gets a python file, sync does nothing
            self.runs.append(cmd)
            if "venv" in cmd:
                py = Path(cmd[-1]) / "bin" / "python"
                py.parent.mkdir(parents=True)
                py.write_text("")
        self.run = patch.object(install, "_run", fake_run)
        self.uv = patch.object(install, "_uv", lambda: "uv")
        self.run.start(); self.uv.start()

    def tearDown(self):
        self.run.stop(); self.uv.stop(); self.env.stop()
        self.tmp.cleanup()

    def sync_calls(self):
        return [c for c in self.runs if "sync" in c]

    def test_first_install_unpacks_and_switches(self):
        make_bundle(self.srv, A)
        self.assertEqual(install.install_latest(lambda *_: None), A)
        self.assertEqual(install.current(), A)
        self.assertTrue((install.engine_dir(A) / "backend" / "app" / "x.py").exists())
        self.assertTrue((install.venv_dir(A) / ".installed").exists())

    def test_phases_are_announced_and_kept_out_of_the_update_message(self):
        make_bundle(self.srv, A)
        lines: list[str] = []
        install.install_latest(lines.append)
        self.assertEqual([x for x in lines if x.startswith("@@")], ["@@phase engine", "@@phase libraries", "@@phase check"])
        m, shown = make_bundle(self.srv, B, lock="fastapi==2\n"), []
        with patch.object(updates, "_check", {"manifest": m}):
            updates._run_installed_update(lambda _p, msg: shown.append(msg), lambda: True)
        self.assertTrue(shown)
        self.assertFalse([x for x in shown if x.startswith("@@")])

    def test_wrong_checksum_is_refused(self):
        make_bundle(self.srv, A, tamper=True)
        with self.assertRaisesRegex(install.InstallError, "checksum"):
            install.install_latest(lambda *_: None)
        self.assertIsNone(install.current())
        self.assertFalse(install.engine_dir(A).exists())

    def test_path_traversal_is_refused(self):
        make_bundle(self.srv, A, extra={"../../escape.txt": b"no"})
        with self.assertRaisesRegex(install.InstallError, "unsafe"):
            install.install_latest(lambda *_: None)
        self.assertFalse((self.home / "escape.txt").exists() or (self.home.parent / "escape.txt").exists())
        self.assertIsNone(install.current())

    def test_a_sha_that_is_not_hex_is_refused(self):
        m = make_bundle(self.srv, A)
        for bad_sha in ("../../etc", "A" * 40, "a" * 39, "a" * 40 + "/x"):
            (self.srv / "manifest.json").write_text(json.dumps({**m, "sha": bad_sha}))
            with self.assertRaises(install.InstallError):
                install.install_latest(lambda *_: None)
        self.assertFalse((self.home / "engine").exists())

    def test_oversized_manifest_is_refused(self):
        m = make_bundle(self.srv, A)
        (self.srv / "manifest.json").write_text(json.dumps({**m, "size": install.MAX_BYTES + 1}))
        with self.assertRaisesRegex(install.InstallError, "larger"):
            install.fetch_manifest()

    def test_failed_sync_leaves_current_unchanged(self):
        make_bundle(self.srv, A)
        install.install_latest(lambda *_: None)
        make_bundle(self.srv, B, lock="fastapi==2\n")

        def boom(cmd, progress=None):
            if "sync" in cmd:
                raise install.InstallError("sync failed")
            Path(cmd[-1], "bin").mkdir(parents=True)
        with patch.object(install, "_run", boom):
            with self.assertRaises(install.InstallError):
                install.install_latest(lambda *_: None)
        self.assertEqual(install.current(), A)
        self.assertFalse(any(p.name.startswith(".new") for p in (self.home / "engine").iterdir()))

    def test_unchanged_lock_does_not_reinstall(self):
        make_bundle(self.srv, A)
        install.install_latest(lambda *_: None)
        self.assertEqual(len(self.sync_calls()), 1)
        make_bundle(self.srv, B, subject="Interface only")
        install.install_latest(lambda *_: None)
        self.assertEqual(install.current(), B)
        self.assertEqual(len(self.sync_calls()), 1)  # the same venv is reused

    def test_rollback_marks_the_new_engine_bad_and_it_is_not_offered_again(self):
        make_bundle(self.srv, A)
        install.install_latest(lambda *_: None)
        make_bundle(self.srv, B)
        install.install_latest(lambda *_: None)
        self.assertEqual(install.rollback(), A)
        self.assertEqual(install.current(), A)
        self.assertEqual(install.bad(), {B})
        with self.assertRaisesRegex(install.InstallError, "isn't offered again"):
            install.install_latest(lambda *_: None)
        with patch.dict(os.environ, {"TAKETWO_INSTALLED": "1"}), patch.object(updates, "running_sha", return_value=A):
            updates._check = None
            updates.check()
            self.assertIsNone(updates.state()["changes"])

    def test_a_confirmed_engine_is_not_rolled_back(self):
        make_bundle(self.srv, A)
        install.install_latest(lambda *_: None)
        install.confirm(A)
        self.assertIsNone(install.rollback())
        self.assertEqual(install.current(), A)

    def test_only_two_engines_are_kept(self):
        for sha in (A, B, "c" * 40):
            make_bundle(self.srv, sha, lock=f"p=={sha[0]}\n")
            install.install_latest(lambda *_: None)
        self.assertEqual({p.name for p in (self.home / "engine").iterdir()}, {B, "c" * 40})
        self.assertEqual(len(list(self.home.glob("venv-*"))), 2)


class InstalledUpdaterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.srv = Path(self.tmp.name) / "srv"
        make_bundle(self.srv, B, subject="Fresh change")
        self.p = [patch.dict(os.environ, {"TAKETWO_INSTALLED": "1", "TAKETWO_HOME": self.tmp.name + "/home", "TAKETWO_RELEASE_BASE": self.srv.as_uri()}),
                  patch.object(updates, "running_sha", return_value=A)]
        for p in self.p:
            p.start()
        updates._check = None
        updates._installed = None

    def tearDown(self):
        for p in self.p:
            p.stop()
        updates._check = None
        self.tmp.cleanup()

    def test_new_sha_is_offered_as_a_restart_with_its_subjects(self):
        updates.check()
        s = updates.state()
        self.assertEqual(s["changes"], {"subjects": ["Fresh change"], "engine": True, "pending": True})
        self.assertNotIn("manifest", s["check"])

    def test_same_sha_is_not_offered(self):
        with patch.object(updates, "running_sha", return_value=B):
            updates.check()
            self.assertIsNone(updates.state()["changes"])

    def test_check_updates_off_makes_no_request(self):
        with patch.object(updates.db, "get_settings", return_value={"check_updates": False}), patch.object(install, "fetch_manifest") as f:
            updates.check_in_background()
        f.assert_not_called()

    def test_installed_mode_never_runs_git(self):
        with patch("subprocess.run") as run:
            self.assertIsNone(updates._head())
            self.assertIsNone(updates.new_changes())
            self.assertIsNone(updates.preflight())
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
