"""Voice language (detected or chosen) and the accent label. Temporary library only; no model is loaded."""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_data = tempfile.TemporaryDirectory(prefix="taketwo-language-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)

from fastapi.testclient import TestClient  # noqa: E402
from app import audio as au, config, db, main, ml, reference  # noqa: E402

if not config.DATA_DIR.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
    raise unittest.SkipTest("TAKETWO_DATA points at a real library; these tests write and delete files")

LOCAL = "http://127.0.0.1:8766"
H = {"Origin": LOCAL}


def analysis(language):
    """What reference.analyze returns, as far as the analyze job reads it."""
    unread = ("duration", "snr_db", "denoised", "self_similarity", "usable_speech_seconds", "tips",
              "transcript", "studio", "room_echo_db", "room_echo_after_db")
    return {**dict.fromkeys(unread), "language": language, "variants": [], "utterances": [{"dur": 2.0, "n_words": 5}]}


def run_now(kind, fn, **_):
    """The analyze job runs inside the request; previews are never made."""
    if kind == "analyze":
        try:
            fn(lambda *a: None, lambda: False)
        except Exception:  # noqa: BLE001 - the job records the failure on the voice
            pass
    return {"id": "job"}


class VoiceCase(unittest.TestCase):
    def setUp(self):
        self.c = TestClient(main.app, base_url=LOCAL)
        self.patch(main.worker, "submit", run_now)

    def patch(self, target, name, new):
        p = patch.object(target, name, new)
        p.start()
        self.addCleanup(p.stop)

    def clone(self, **form):
        r = self.c.post("/api/profiles", data={"name": "Ana", **form},
                        files={"file": ("a.wav", b"RIFF", "audio/wav")}, headers=H)
        if r.status_code == 200:
            self.addCleanup(self.c.delete, f"/api/profiles/{r.json()['id']}", headers=H)
        return r


class LanguageTests(VoiceCase):
    def setUp(self):
        super().setUp()
        self.asked, self.detects, self.fails = [], "es", False
        self.during = lambda pid: None

        def fake_analyze(src, out_dir, language="en", **_):
            self.asked.append(language)
            self.during(out_dir.name)
            if self.fails:
                raise ValueError("No speech found in the sample.")
            return analysis(self.detects)

        self.patch(reference, "analyze", fake_analyze)

    def reanalyze(self, pid, **body):
        return self.c.post(f"/api/profiles/{pid}/reanalyze", json=body, headers=H)

    def test_detect_saves_the_detected_language(self):
        for form in ({}, {"language": ""}):
            p = db.get_profile(self.clone(**form).json()["id"])
            self.assertEqual((self.asked[-1], p["language"], p["status"]), (None, "es", "ready"))

    def test_a_chosen_language_is_not_overwritten(self):
        pid = self.clone(language="fr").json()["id"]
        self.assertEqual((self.asked, db.get_profile(pid)["language"]), (["fr"], "fr"))

    def test_no_detection_result_stores_english(self):
        self.detects = None
        pid = self.clone().json()["id"]
        self.assertEqual(db.get_profile(pid)["language"], "en")

    def test_a_language_chosen_while_detecting_wins(self):
        self.during = lambda pid: db.put_profile({**db.get_profile(pid), "language": "de"})
        pid = self.clone().json()["id"]
        self.assertEqual(db.get_profile(pid)["language"], "de")

    def test_failed_analysis_stays_undetected_and_never_sends_auto(self):
        self.fails = True
        pid = self.clone().json()["id"]
        self.assertEqual(self.reanalyze(pid).status_code, 200)
        p = db.get_profile(pid)
        self.assertEqual((self.asked, p["language"], p["status"]), ([None, None], "", "error"))

    def test_reanalyze_changes_the_language(self):
        pid = self.clone(language="en").json()["id"]
        self.assertEqual(self.reanalyze(pid, language="de").status_code, 200)
        self.assertEqual((self.asked[-1], db.get_profile(pid)["language"]), ("de", "de"))
        self.assertEqual(self.reanalyze(pid).status_code, 200)  # omitted: untouched
        self.assertEqual((self.asked[-1], db.get_profile(pid)["language"]), ("de", "de"))
        self.assertEqual(self.reanalyze(pid, language="").status_code, 200)  # detect again
        self.assertEqual((self.asked[-1], db.get_profile(pid)["language"]), (None, "es"))

    def test_reanalyze_refuses_a_bad_code_and_changes_nothing(self):
        pid = self.clone(language="en").json()["id"]
        for bad in ("auto", "english", "EN", "e", "e1", "en\n"):
            self.assertEqual(self.reanalyze(pid, language=bad).status_code, 400, bad)
        p = db.get_profile(pid)
        self.assertEqual((self.asked, p["language"], p["status"]), (["en"], "en", "ready"))


class AccentTests(VoiceCase):
    def setUp(self):
        super().setUp()
        self.patch(reference, "analyze", lambda *a, **k: analysis("en"))

    def test_accent_is_set_cleared_and_limited(self):
        pid = self.clone(language="en").json()["id"]
        edit = lambda **body: self.c.patch(f"/api/profiles/{pid}", json=body, headers=H)
        self.assertEqual(edit(accent="  British ").json()["accent"], "British")
        self.assertEqual(edit(accent="x" * 41).status_code, 400)
        self.assertEqual(db.get_profile(pid)["accent"], "British")
        self.assertEqual(edit(name="Bea").json()["accent"], "British")  # omitted: untouched
        self.assertEqual(edit(accent="").json()["accent"], "")
        self.assertEqual(edit(category=" Narration ").json()["category"], "Narration")
        self.assertEqual(edit(category="x" * 41).json()["detail"], "Category can be at most 40 characters")

    def test_patch_never_changes_the_language(self):
        pid = self.clone(language="en").json()["id"]
        r = self.c.patch(f"/api/profiles/{pid}", json={"language": "fr", "accent": "Irish"}, headers=H)
        self.assertEqual((r.status_code, r.json()["language"]), (200, "en"))

    def test_clone_saves_an_accent_and_refuses_a_long_one_before_writing(self):
        pid = self.clone(language="en", accent="Scottish").json()["id"]
        self.assertEqual(db.get_profile(pid)["accent"], "Scottish")
        before = sorted(config.PROFILES_DIR.iterdir())
        self.assertEqual(self.clone(language="en", accent="x" * 41).status_code, 400)
        self.assertEqual(sorted(config.PROFILES_DIR.iterdir()), before)


class WhisperLanguageTests(VoiceCase):
    """The real analysis up to speech recognition, which is replaced: what language does Whisper get?"""

    def test_chosen_language_reaches_transcribe_as_before_and_detect_sends_none(self):
        asked = []

        def heard(a, sr, language="en", words=False):
            asked.append((language, words))
            raise ValueError("stop before any model is needed")

        def decode(src, out, sr, seconds):
            au.save(out, (0.2 * np.sin(np.arange(sr * 4) * 0.06)).astype(np.float32), sr)

        self.patch(ml, "transcribe", heard)
        self.patch(au, "decode_to_wav", decode)
        self.clone(language="en", studio="false")
        self.clone(studio="false")
        self.assertEqual(asked, [("en", True), (None, True)])

    def test_transcribe_returns_the_code_whisper_detected(self):
        asked = []

        def generate(x, language=None, **_):
            asked.append(language)
            return SimpleNamespace(segments=[], text="hola", language=language or "es")

        self.patch(ml, "stt_model", lambda: SimpleNamespace(generate=generate))
        silence = np.zeros(16000, dtype=np.float32)
        self.assertEqual(ml.transcribe(silence, 16000, language=None)["language"], "es")
        self.assertEqual(ml.transcribe(silence, 16000, language="en")["language"], "en")
        self.assertEqual(asked, [None, "en"])


if __name__ == "__main__":
    unittest.main()
