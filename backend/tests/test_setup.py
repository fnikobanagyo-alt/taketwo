"""First-run setup: packs name real models, existing libraries skip it, helper downloads fetch only their files.
Temporary library only; every download and cache lookup is mocked, so nothing is fetched."""
from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_data = tempfile.TemporaryDirectory(prefix="taketwo-setup-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)

from fastapi.testclient import TestClient  # noqa: E402
from huggingface_hub import _CACHED_NO_EXIST  # noqa: E402
from huggingface_hub._tree_cache import TreeCacheEntry, write_tree_cache  # noqa: E402
from app import config, db, engines, main, studio  # noqa: E402

if not config.DATA_DIR.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
    raise unittest.SkipTest("TAKETWO_DATA points at a real library; these tests write settings")

H = {"Origin": "http://127.0.0.1:8766"}
PACKS = (Path(__file__).resolve().parents[2] / "frontend/src/packs.ts").read_text()


def quoted(text: str) -> list[str]:
    return re.findall(r'"([a-z0-9.-]+)"', text)


class PackTests(unittest.TestCase):
    def test_pack_voices_are_real_models(self):
        lists = [quoted(m) for m in re.findall(r"voices: \[([^\]]*)\]", PACKS)]
        self.assertEqual(len(lists), 4)
        clone = {e.id for e in engines.BUILTIN_ENGINES if e.kind == "clone"}
        for ids in lists:
            self.assertTrue(ids)
            self.assertLessEqual(set(ids), clone)
        self.assertEqual(set(lists[-1]), clone, "Everything must list every built-in clone model")

    def test_pack_helpers_match_the_backend(self):
        named = set(re.findall(r'^  "([a-z-]+)": \{ name:', PACKS, re.M))
        self.assertEqual(named, set(engines.SETUP_PARTS))
        used = {i for m in re.findall(r"(?:PARTS =|parts:) \[([^\]]*)\]", PACKS) for i in quoted(m)}
        self.assertEqual(used, set(engines.SETUP_PARTS))


class HalfDownloadTests(unittest.TestCase):
    """A fake Hugging Face cache: the small tokenizer weights have arrived, the main ones may not have."""
    REV = "a" * 40
    SMALL = "speech_tokenizer/model.safetensors"

    def downloaded(self, *, main_weights: bool = False, partial: str = "", file_list: bool = False) -> bool:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        repo = Path(tmp.name) / "models--t--model"
        snap = repo / "snapshots" / self.REV
        for d in (repo / "refs", repo / "blobs", snap / "speech_tokenizer"):
            d.mkdir(parents=True)
        (repo / "refs" / "main").write_text(self.REV)
        files = {"config.json": "c", self.SMALL: "s", **({"model.safetensors": "m"} if main_weights else {})}
        for name, blob in files.items():
            (repo / "blobs" / blob).write_text("{}")
            (snap / name).symlink_to(repo / "blobs" / blob)
        if partial:  # named after the file it will become: "m" is the main weights
            (repo / "blobs" / f"{partial}.1234abcd.incomplete").write_text("half")
        if file_list:
            write_tree_cache(str(repo), self.REV, {n: TreeCacheEntry(size=2, blob_id="x", lfs_sha256=None, lfs_size=None, xet_hash=None)
                                                   for n in ("config.json", self.SMALL, "model.safetensors")})
        with patch("huggingface_hub.constants.HF_HUB_CACHE", tmp.name):
            return engines.is_downloaded("t/model")

    def test_an_unfinished_main_file_is_not_a_downloaded_model(self):
        self.assertFalse(self.downloaded(partial="m"))

    def test_a_leftover_partial_beside_its_finished_file_is_ignored(self):
        self.assertTrue(self.downloaded(main_weights=True, partial="m"))

    def test_a_file_list_decides_when_there_is_one(self):
        self.assertFalse(self.downloaded(file_list=True), "main weights not started yet: no partial to see")
        self.assertTrue(self.downloaded(main_weights=True, file_list=True))

    def test_a_partial_of_a_file_since_changed_upstream_does_not_hide_a_complete_model(self):
        self.assertTrue(self.downloaded(main_weights=True, file_list=True, partial="old"))


class SetupApiTests(unittest.TestCase):
    def setUp(self):
        self.c = TestClient(main.app, base_url="http://127.0.0.1:8766")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.settings = Path(tmp.name) / "settings.json"
        self.start(patch.object(db, "SETTINGS_PATH", self.settings))

    def start(self, p):
        p.start()
        self.addCleanup(p.stop)

    def done(self, *, models: bool, voices: list) -> bool:
        with patch.object(engines, "is_downloaded", return_value=models), patch.object(db, "list_profiles", return_value=voices):
            return self.c.get("/api/settings").json()["setup_done"]

    def test_new_library_needs_setup_and_an_existing_one_does_not(self):
        self.assertIs(self.done(models=False, voices=[]), False)
        self.assertIs(self.done(models=True, voices=[]), True)
        self.assertIs(self.done(models=False, voices=[{"id": "x"}]), True)
        self.assertFalse(self.settings.exists(), "reading settings must not write them")

    def test_finishing_setup_is_saved(self):
        self.assertEqual(self.c.put("/api/settings", json={"setup_done": "yes"}, headers=H).status_code, 400)
        self.assertEqual(self.c.put("/api/settings", json={"setup_done": True}, headers=H).status_code, 200)
        self.assertIs(self.done(models=False, voices=[]), True)

    def test_reading_and_saving_report_the_same_setup_state(self):
        for models, voices, expected in ((False, [], False), (True, [], True), (False, [{"id": "x"}], True)):
            with patch.object(engines, "is_downloaded", return_value=models), patch.object(db, "list_profiles", return_value=voices):
                put = self.c.put("/api/settings", json={"check_updates": False}, headers=H).json()
                self.assertEqual((put["setup_done"], self.c.get("/api/settings").json()["setup_done"]), (expected, expected))
        self.assertIs(json.loads(self.settings.read_text())["setup_done"], False, "the computed answer must not be saved")

    def test_an_unreadable_library_counts_as_set_up(self):
        with patch.object(db, "list_profiles", side_effect=OSError("database is locked")):
            for r in (self.c.get("/api/settings"), self.c.put("/api/settings", json={"check_updates": True}, headers=H)):
                self.assertEqual((r.status_code, r.json()["setup_done"]), (200, True))

    def test_a_failed_download_gives_a_plain_message_and_keeps_the_raw_one(self):
        self.addCleanup(main._downloads.pop, "voice-cleanup", None)
        with patch.object(engines, "download_part", side_effect=OSError("[Errno 8] nodename nor servname provided")), \
                patch.object(engines, "part_downloaded", return_value=False), patch.object(engines, "repo_cache_bytes", return_value=0):
            self.c.post("/api/setup/voice-cleanup/download", headers=H)
            for _ in range(100):
                p = self.c.get("/api/setup/voice-cleanup/download").json()
                if p["status"] != "running":
                    break
                time.sleep(0.02)
        self.assertEqual((p["status"], p["error"]), ("error", "Download failed. Check your internet connection and try again."))
        self.assertIn("nodename", p["detail"])

    def test_a_file_cached_as_missing_is_not_downloaded(self):
        with patch.object(engines, "is_downloaded", return_value=True), \
                patch("huggingface_hub.try_to_load_from_cache", return_value=_CACHED_NO_EXIST):
            self.assertFalse(engines.part_downloaded("speech-check"))

    def test_a_part_is_downloaded_only_when_every_file_is_there(self):
        with patch.object(engines, "is_downloaded", return_value=True):
            with patch("huggingface_hub.try_to_load_from_cache", return_value="/cached"):
                self.assertTrue(engines.part_downloaded("speech-check"))
            with patch("huggingface_hub.try_to_load_from_cache", side_effect=lambda r, f: None if f == "ve.safetensors" else "/cached"):
                self.assertFalse(engines.part_downloaded("speech-check"))

    def test_helpers_fetch_only_their_listed_files(self):
        with patch.object(engines, "download") as whole, patch.object(studio, "_download") as one:
            for part in engines.SETUP_PARTS:
                engines.download_part(part)
        self.assertEqual([c.args[0] for c in whole.call_args_list], [config.STT_REPO])
        files = [c.args for c in one.call_args_list]
        self.assertIn((config.VOICE_ENCODER_REPO, "ve.safetensors"), files)
        self.assertEqual([f for r, f in files if r == studio.FE_REPO], ["preprocessor_config.json"])
        self.assertFalse([f for r, f in files if r == config.STT_PROCESSOR_REPO and f.endswith(".safetensors")])

    def test_a_second_start_joins_the_running_download(self):
        release, calls = threading.Event(), []

        def slow(part):
            calls.append(part)
            release.wait(5)

        self.addCleanup(main._downloads.pop, "voice-cleanup", None)
        self.addCleanup(release.set)
        with patch.object(engines, "download_part", slow), patch.object(engines, "part_downloaded", return_value=False), \
                patch.object(engines, "repo_cache_bytes", return_value=100):
            for _ in range(2):
                r = self.c.post("/api/setup/voice-cleanup/download", headers=H)
                self.assertEqual((r.status_code, r.json()["status"]), (200, "running"))
            p = self.c.get("/api/setup/voice-cleanup/download").json()
            self.assertEqual((p["status"], p["bytes"], p["downloaded"], p["size_gb"]), ("running", 200, False, 0.5))
            release.set()
            for _ in range(100):
                if main._downloads["voice-cleanup"]["status"] == "done":
                    break
                time.sleep(0.02)
        self.assertEqual((calls, main._downloads["voice-cleanup"]["status"]), (["voice-cleanup"], "done"))

    def test_unknown_setup_item(self):
        self.assertEqual(self.c.post("/api/setup/nope/download", headers=H).status_code, 404)
        self.assertEqual(self.c.get("/api/setup/nope/download").status_code, 404)

    def test_system_check(self):
        with patch.object(engines, "repo_cache_bytes", return_value=0):
            s = self.c.get("/api/system").json()
        self.assertEqual((s["gpu"], s["library_dir"], s["models_gb"]), ("Metal", str(config.DATA_DIR), 0))
        self.assertGreater(s["models_free_gb"], 0)


if __name__ == "__main__":
    unittest.main()
