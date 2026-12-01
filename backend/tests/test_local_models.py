"""Models trained on this computer are listed beside Studio and load from their own folder. Temporary library, fake files."""
from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
_data = tempfile.TemporaryDirectory(prefix="taketwo-local-models-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)

from fastapi.testclient import TestClient  # noqa: E402
from app import config, engines, main  # noqa: E402
import install_model  # noqa: E402

if not config.DATA_DIR.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
    raise unittest.SkipTest("TAKETWO_DATA points at a real library; these tests write settings")

H = {"Origin": "http://127.0.0.1:8766"}
META = {"name": "Studio · Filipino", "base": "voxcpm2", "languages": ["tl", "en"], "license": "Apache-2.0"}


def model_folder(path: Path, meta=META, model_type="voxcpm2", weights=True) -> Path:
    path.mkdir(parents=True)
    (path / "config.json").write_text(json.dumps({"model_type": model_type}))
    if weights:
        (path / "model.safetensors").write_bytes(b"fake")
    if meta is not None:
        (path / "engine.json").write_text(meta if isinstance(meta, str) else json.dumps(meta))
    return path


class LocalModelTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="taketwo-local-models-")
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.models = self.tmp / "models"
        p = patch.object(config, "MODELS_DIR", self.models)
        p.start()
        self.addCleanup(p.stop)
        self.client = TestClient(main.app, base_url="http://127.0.0.1:8766")

    def listed(self) -> dict:
        with contextlib.redirect_stdout(io.StringIO()):
            return {e["id"]: e for e in self.client.get("/api/engines").json()}

    def test_no_folder_means_the_built_ins_only(self):
        listed = {i for i, e in self.listed().items() if not e["custom"]}  # other tests leave custom models behind
        self.assertEqual(listed, {e.id for e in engines.BUILTIN_ENGINES} | {engines.DESIGN_ENGINE.id})
        self.assertFalse(self.models.exists())

    def test_a_valid_folder_is_studio_with_its_own_weights(self):
        before = [e.public() for e in engines.BUILTIN_ENGINES]
        folder = model_folder(self.models / "studio-filipino")
        e = self.listed()["local-studio-filipino"]
        studio = self.listed()["voxcpm2"]
        self.assertEqual((e["name"], e["languages"], e["downloaded"], e["custom"], e["recommended"]),
                         ("Studio · Filipino", ["tl", "en"], True, False, False))
        self.assertEqual(e["repo"], "local:studio-filipino")  # how the app tells a trained model apart
        self.assertEqual(list(e), list(studio))  # same keys as before: the Rust engine's shape test compares them
        for key in ("family", "kind", "params", "follows_direction", "needs_ref_text"):
            self.assertEqual(e[key], studio[key], key)
        self.assertEqual(engines.local_path(e["repo"]), folder)
        self.assertEqual(engines.ensure_local(e["repo"]), folder)
        self.assertEqual([x.public() for x in engines.BUILTIN_ENGINES], before)
        self.addCleanup(self.client.put, "/api/settings", json={"default_engine": "qwen3-tts-1.7b"}, headers=H)  # shared library
        r = self.client.put("/api/settings", json={"default_engine": e["id"]}, headers=H)
        self.assertEqual(r.status_code, 200)

    def test_loading_reads_the_folder_and_never_the_network(self):
        folder = model_folder(self.models / "mine")
        load_model = MagicMock()
        self.addCleanup(engines._loaded.update, id=None, repo=None, model=None)
        with patch.dict(sys.modules, {"mlx_audio.tts.utils": MagicMock(load_model=load_model)}), \
                patch("huggingface_hub.snapshot_download", side_effect=AssertionError("no Hugging Face")):
            engines.load("local-mine")
            self.assertEqual(self.client.post("/api/engines/local-mine/download", headers=H).status_code, 200)
            engines.download("local:mine")
        load_model.assert_called_once_with(str(folder))

    def test_broken_folders_are_skipped_and_logged_once(self):
        model_folder(self.models / "good")
        broken = {
            "not-json": {"meta": "{"}, "a-list": {"meta": "[]"}, "no-meta": {"meta": None},
            "no-name": {"meta": {**META, "name": " "}}, "other-base": {"meta": {**META, "base": "qwen3"}},
            "no-languages": {"meta": {**META, "languages": []}}, "odd-language": {"meta": {**META, "languages": ["xx"]}},
            "nested-language": {"meta": {**META, "languages": [["tl"]]}}, "no-weights": {"weights": False},
            "other-model": {"model_type": "qwen3_tts"}, "dots..name": {},
        }
        for name, kw in broken.items():
            model_folder(self.models / name, **kw)
        (self.models / "stray.txt").write_text("x")
        engines._skipped.clear()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            for _ in range(2):
                self.assertEqual([e.id for e in engines.local_engines()], ["local-good"])
        for name in [*broken, "stray.txt"]:
            self.assertEqual(out.getvalue().count(repr(name)), 1, name)

    def test_an_id_cannot_leave_the_models_folder(self):
        model_folder(self.tmp / "outside")  # a complete model next to the models folder
        self.models.mkdir()
        for repo in ("local:../outside", "local:..", "local:", f"local:{self.tmp / 'outside'}"):
            self.assertIsNone(engines.local_path(repo), repo)
            with self.assertRaises(RuntimeError):
                engines.ensure_local(repo)

    def install(self, *args) -> int:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return install_model.main([str(a) for a in args])

    def test_install_copies_the_folder_and_never_replaces_one(self):
        source = model_folder(self.tmp / "mlx", meta=None)
        (self.tmp / "blob").write_bytes(b"linked")
        (source / "tokenizer.json").symlink_to(self.tmp / "blob")  # as in a Hugging Face snapshot
        self.assertEqual(self.install(source), 0)
        dest = self.models / "studio-filipino"
        self.assertEqual(json.loads((dest / "engine.json").read_text()), META)
        self.assertFalse((dest / "tokenizer.json").is_symlink())
        self.assertFalse((source / "engine.json").exists())
        (source / "model.safetensors").write_bytes(b"newer")
        self.assertEqual(self.install(source), 1)
        self.assertEqual((dest / "model.safetensors").read_bytes(), b"fake")

    def test_install_refuses_bad_input_and_leaves_nothing(self):
        source = model_folder(self.tmp / "mlx", meta=None)
        for args in ((source, "--id", "../x"), (source, "--id", "a..b"), (source, "--languages", "xx"),
                     (source, "--name", ""), (self.tmp / "missing",),
                     (model_folder(self.tmp / "other", meta=None, model_type="qwen3_tts"),)):
            self.assertEqual(self.install(*args), 1, args)
        with patch.object(engines.shutil, "copytree", side_effect=OSError("disk full")):
            self.assertEqual(self.install(source), 1)
        self.assertEqual(list(self.models.glob("*")), [])
        self.assertFalse((self.tmp / "x").exists())

    def test_a_removed_model_fails_in_plain_words(self):
        from app import db, pipeline
        gen = {"profile_id": "p", "settings": {}, "chunks": [], "engine": "local-gone"}
        with patch.object(db, "get_generation", return_value=gen), patch.object(db, "get_profile", return_value={"id": "p"}), \
             patch.object(pipeline.delivery, "backfill", return_value=False):
            with self.assertRaisesRegex(ValueError, "^This narration's model is no longer installed"):
                pipeline.run_generation("g", cancel=lambda: False)

    def test_a_trained_model_cannot_be_added_as_a_custom_model(self):
        r = self.client.post("/api/engines/custom", json={"repo": "local:mine"}, headers=H)
        self.assertEqual(r.status_code, 400)


if __name__ == "__main__":
    unittest.main()
