"""The language catalog, per-engine language lists and the narration Language control. No model is loaded."""
from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_data = tempfile.TemporaryDirectory(prefix="taketwo-morelang-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)

from fastapi.testclient import TestClient  # noqa: E402
from app import config, db, engines, languages, main  # noqa: E402

if not config.DATA_DIR.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
    raise unittest.SkipTest("TAKETWO_DATA points at a real library; these tests write and delete files")

LOCAL = "http://127.0.0.1:8766"
H = {"Origin": LOCAL}


class CatalogTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec("mlx_audio"), "mlx-audio is macOS-only")
    def test_every_code_is_a_whisper_language(self):
        from mlx_audio.stt.models.whisper.tokenizer import LANGUAGES as WHISPER

        self.assertEqual(set(languages.LANGUAGES) - set(WHISPER), set())

    def test_filipino_is_tl_and_omnivoice_calls_it_fil(self):
        self.assertEqual(languages.LANGUAGES["tl"], "Filipino")
        self.assertEqual(languages.engine_code("tl", "omnivoice"), "fil")
        self.assertEqual(languages.engine_code("tl", "voxcpm2"), "tl")
        self.assertEqual(languages.engine_code("de", "omnivoice"), "de")

    def test_endpoint_lists_filipino_with_english_first(self):
        r = TestClient(main.app, base_url=LOCAL).get("/api/languages").json()
        self.assertEqual(r[0], {"code": "en", "name": "English"})
        self.assertIn({"code": "tl", "name": "Filipino"}, r)

    def test_engine_lists_are_inside_the_catalog(self):
        for e in engines.BUILTIN_ENGINES:
            self.assertLessEqual(set(e.languages), set(languages.LANGUAGES), e.id)

    def test_engines_that_speak_filipino(self):
        has = {e.id: "tl" in e.languages for e in engines.BUILTIN_ENGINES}
        self.assertFalse(has["qwen3-tts-1.7b"] or has["qwen3-tts-0.6b"] or has["chatterbox-multilingual"] or has["chatterbox"])
        self.assertTrue(has["omnivoice"] and has["voxcpm2"] and has["fish-s2-pro"])


class GenerateTests(unittest.TestCase):
    def setUp(self):
        self.c = TestClient(main.app, base_url=LOCAL)
        db.put_profile({"id": "morelangvoice", "name": "Test", "status": "ready", "language": "tl",
                        "variants": [{"index": 0, "file": "r.wav", "text": "r"}], "active_variant": 0})
        self.addCleanup(lambda: db.delete_profile("morelangvoice"))
        p = patch.object(main.worker, "submit", lambda *a, **k: {"id": "job"})
        p.start()
        self.addCleanup(p.stop)

    def post(self, **kw):
        return self.c.post("/api/generations", json={"profile_id": "morelangvoice", "text": f"Kumusta ka {os.urandom(3).hex()}.", **kw}, headers=H)

    def test_unknown_language_is_refused(self):
        self.assertEqual(self.post(engine="omnivoice", language="xx").status_code, 400)

    def test_unsupported_engine_is_allowed_but_marked(self):
        r = self.post(engine="qwen3-tts-1.7b", language="tl")
        self.assertEqual((r.status_code, r.json()["language_supported"], r.json()["language"]), (200, False, "tl"))

    def test_supported_engine_is_not_marked(self):
        r = self.post(engine="omnivoice", language="tl")
        self.assertEqual((r.status_code, r.json()["language_supported"]), (200, True))

    def test_language_defaults_to_the_voices(self):
        self.assertEqual(self.post(engine="omnivoice").json()["language"], "tl")


class SynthesizeTests(unittest.TestCase):
    def test_omnivoice_receives_fil_for_filipino(self):
        import numpy as np

        seen = {}

        class Model:
            sample_rate = 24000

            def generate(self, **kw):
                seen.update(kw)
                return [type("R", (), {"audio": np.zeros(240, dtype=np.float32), "sample_rate": 24000, "token_count": 0})()]

        mx = types.ModuleType("mlx.core")
        mx.random = types.SimpleNamespace(seed=lambda seed: None)
        utils = types.ModuleType("mlx_audio.utils")
        utils.load_audio = lambda *a, **k: np.ones(10)
        modules = {"mlx": types.ModuleType("mlx"), "mlx.core": mx,
                   "mlx_audio": types.ModuleType("mlx_audio"), "mlx_audio.utils": utils}
        with patch.dict(sys.modules, modules), patch.object(engines, "load", lambda _id: Model()), patch.object(engines, "_omni_duration", lambda *a: 2.0):
            engines.synthesize("omnivoice", "Kumusta", Path("r.wav"), "r", "tl", {}, 1, 2.0)
        self.assertEqual(seen["language"], "fil")


if __name__ == "__main__":
    unittest.main()
