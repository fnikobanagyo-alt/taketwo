"""Data-growth rules: raw part takes are dropped after the final check, final.wav links to master.wav at 1.0x. Temp library only."""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_data = tempfile.TemporaryDirectory(prefix="taketwo-compact-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)

from app import config, pipeline  # noqa: E402

if not config.DATA_DIR.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
    raise unittest.SkipTest("TAKETWO_DATA points at a real library; these tests write and delete files")

SR = 24000


def tone(sec: float) -> np.ndarray:
    return (0.3 * np.sin(2 * np.pi * 220 * np.arange(int(sec * SR)) / SR)).astype(np.float32)


class RawTakeTests(unittest.TestCase):
    def _gen(self, gid: str) -> tuple[dict, Path]:
        gdir = config.GENERATIONS_DIR / gid
        gdir.mkdir(parents=True, exist_ok=True)
        sf.write(gdir / "raw_chunk_000.wav", tone(1), SR, subtype="FLOAT")
        return {"id": gid, "chunks": [{"i": 0, "raw_file": "raw_chunk_000.wav"}, {"i": 1, "raw_file": None}]}, gdir

    def test_raw_file_is_deleted_and_cleared_after_the_check(self):
        gen, gdir = self._gen("rawdrop")
        with patch.dict(os.environ, {"TAKETWO_SAVE_RAW_CHUNKS": ""}):
            pipeline.drop_raw_takes(gen)
        self.assertFalse((gdir / "raw_chunk_000.wav").exists())
        self.assertIsNone(gen["chunks"][0]["raw_file"])

    def test_env_flag_keeps_raw_files(self):
        gen, gdir = self._gen("rawkeep")
        with patch.dict(os.environ, {"TAKETWO_SAVE_RAW_CHUNKS": "1"}):
            pipeline.drop_raw_takes(gen)
        self.assertTrue((gdir / "raw_chunk_000.wav").exists())
        self.assertEqual(gen["chunks"][0]["raw_file"], "raw_chunk_000.wav")

    def test_stored_cut_off_survives_without_a_raw_file(self):
        gen, gdir = self._gen("rawgone")
        x = tone(2)
        sf.write(gdir / "chunk_000.wav", x, SR, subtype="PCM_16")
        sf.write(gdir / "final.wav", x, SR, subtype="PCM_16")
        gen["chunks"] = [{"i": 0, "raw_file": None, "file": "chunk_000.wav", "issues": ["cut_off"]}]
        gen["timeline"] = [{"i": 0, "start": 0.0, "end": 2.0}]
        self.assertEqual(pipeline.final_scan(gen), [0])
        self.assertIn("cut_off", gen["chunks"][0]["final_issues"])

    def test_archived_take_never_points_at_a_raw_file(self):
        gen, gdir = self._gen("rawtake")
        sf.write(gdir / "chunk_000.wav", tone(1), SR, subtype="PCM_16")
        ch = gen["chunks"][0]
        ch["file"] = "chunk_000.wav"
        take = pipeline._archive_take("rawtake", ch)
        self.assertIsNone(take["raw_file"])
        self.assertFalse((pipeline._take_dir("rawtake", 0, 1) / "raw_chunk_000.wav").exists())


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is needed for the export")
class FinalLinkTests(unittest.TestCase):
    def test_final_links_to_master_at_1x_and_is_separate_at_other_speeds(self):
        gdir = config.GENERATIONS_DIR / "linkgen"
        gdir.mkdir(parents=True, exist_ok=True)
        sf.write(gdir / "master.wav", tone(2), SR, subtype="PCM_16")
        master_bytes = (gdir / "master.wav").read_bytes()
        ino = lambda n: (gdir / n).stat().st_ino  # noqa: E731
        pipeline.apply_speed(gdir, 1.0)
        self.assertEqual(ino("final.wav"), ino("master.wav"))
        pipeline.apply_speed(gdir, 1.25)
        self.assertNotEqual(ino("final.wav"), ino("master.wav"))
        self.assertEqual((gdir / "master.wav").read_bytes(), master_bytes)
        self.assertAlmostEqual(sf.info(gdir / "final.wav").duration, 2 / 1.25, delta=0.05)
        pipeline.apply_speed(gdir, 1.0)
        self.assertEqual(ino("final.wav"), ino("master.wav"))
        self.assertAlmostEqual(au_duration(gdir / "final.mp3"), 2.0, delta=0.15)
        self.assertEqual(list(gdir.glob("*.tmp.*")), [])

    def test_a_new_master_published_by_replace_leaves_a_linked_final_alone(self):
        gdir = config.GENERATIONS_DIR / "linkgen2"
        gdir.mkdir(parents=True, exist_ok=True)
        sf.write(gdir / "master.wav", tone(1), SR, subtype="PCM_16")
        pipeline.apply_speed(gdir, 1.0)
        before = (gdir / "final.wav").read_bytes()
        sf.write(gdir / "master.tmp.wav", tone(2), SR, subtype="PCM_16")
        os.replace(gdir / "master.tmp.wav", gdir / "master.wav")
        self.assertEqual((gdir / "final.wav").read_bytes(), before)


def au_duration(p: Path) -> float:
    return pipeline.au.load(p)[0].shape[0] / pipeline.au.load(p)[1]


if __name__ == "__main__":
    unittest.main()
