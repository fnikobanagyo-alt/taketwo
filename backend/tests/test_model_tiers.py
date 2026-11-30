"""Model tiers are names for models; the default model setting only accepts listed models. Temporary library only."""
from __future__ import annotations

import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_data = tempfile.TemporaryDirectory(prefix="taketwo-tiers-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)

from fastapi.testclient import TestClient  # noqa: E402
from app import config, engines, main  # noqa: E402

if not config.DATA_DIR.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
    raise unittest.SkipTest("TAKETWO_DATA points at a real library; these tests write settings")

H = {"Origin": "http://127.0.0.1:8766"}


class TierTests(unittest.TestCase):
    def test_tier_ids_are_real_engines(self):
        src = (Path(__file__).resolve().parents[2] / "frontend/src/tiers.ts").read_text()
        ids = re.findall(r'^\s+"?([a-z0-9.-]+)"?: \{ name:', src, re.M)
        self.assertEqual(len(ids), 3)
        self.assertLessEqual(set(ids), {e.id for e in engines.BUILTIN_ENGINES})

    def test_default_engine_must_be_listed(self):
        c = TestClient(main.app, base_url="http://127.0.0.1:8766")
        self.assertEqual(c.put("/api/settings", json={"default_engine": "nope"}, headers=H).status_code, 400)
        r = c.put("/api/settings", json={"default_engine": "voxcpm2"}, headers=H)
        self.assertEqual((r.status_code, r.json()["default_engine"]), (200, "voxcpm2"))
        c.put("/api/settings", json={"default_engine": "qwen3-tts-1.7b"}, headers=H)


if __name__ == "__main__":
    unittest.main()
