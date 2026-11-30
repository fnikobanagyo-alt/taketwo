"""scripts/compact_data.py on a temp fixture library (never real data)."""
from __future__ import annotations

import importlib.util
import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("compact_data", Path(__file__).resolve().parents[2] / "scripts" / "compact_data.py")
cd = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cd)


class CompactDataTests(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(prefix="taketwo-compact-script-")
        self.data = Path(self._t.name)
        con = sqlite3.connect(self.data / "voiceforge.db")
        con.executescript("CREATE TABLE profiles (id TEXT PRIMARY KEY, created REAL, doc TEXT);"
                          "CREATE TABLE generations (id TEXT PRIMARY KEY, created REAL, profile_id TEXT, doc TEXT);")
        # voice p1 names its v3 backup in its document; p2 does not
        for pid, doc in (("p1", {"id": "p1", "variants": [{"file": "ref_0.wav", "backup": "ref_0.v3.wav"}]}), ("p2", {"id": "p2", "variants": [{"file": "ref_0.wav"}]})):
            pdir = self.data / "profiles" / pid
            pdir.mkdir(parents=True)
            for n in ("ref_0.wav", "ref_0.v3.wav", "studio.wav", "original.mp3"):
                (pdir / n).write_bytes(b"x" * 1000)
            con.execute("INSERT INTO profiles VALUES (?,?,?)", (pid, 1, json.dumps(doc)))
        for gid, status, speed in (("done1", "done", 1.0), ("fast", "done", 1.25), ("busy", "running", 1.0)):
            g = self.data / "generations" / gid
            (g / "takes" / "000-1").mkdir(parents=True)
            for n in ("raw_chunk_000.wav", "chunk_000.wav", "master.wav", "final.wav", "final.mp3"):
                (g / n).write_bytes(b"A" * 500)
            (g / "takes" / "000-1" / "raw_chunk_000.wav").write_bytes(b"r" * 300)
            if gid == "fast":
                (g / "final.wav").write_bytes(b"B" * 400)
            doc = {"id": gid, "status": status, "speed": speed, "chunks": [{"i": 0, "raw_file": "raw_chunk_000.wav", "takes": [{"take": 1, "raw_file": "raw_chunk_000.wav"}]}]}
            con.execute("INSERT INTO generations VALUES (?,?,?,?)", (gid, 1, "p1", json.dumps(doc)))
        con.commit()
        con.close()

    def tearDown(self):
        self._t.cleanup()

    def _files(self):
        return sorted(str(p.relative_to(self.data)) for p in self.data.rglob("*") if p.is_file() and p.name != "voiceforge.db")

    def test_report_counts_and_dry_run_changes_nothing(self):
        before = self._files()
        plan = cd.scan(self.data)
        by = {c: sum(a["bytes"] for a in plan["actions"] if a["cat"] == c) for c in cd.CATEGORIES}
        self.assertEqual(by, {"raw_chunk": 500 + 300 + 500 + 300, "v3_backup": 1000, "final_link": 500})  # running narration and p1's named backup are left alone
        self.assertEqual(plan["kept_studio"], 2000)
        self.assertEqual(self._files(), before)
        with patch.dict(os.environ, {"TAKETWO_DATA": str(self.data)}), patch("sys.argv", ["compact_data.py"]):
            self.assertEqual(cd.main(), 0)
        self.assertEqual(self._files(), before)

    def test_apply_does_exactly_the_report_and_clears_documents(self):
        cd.apply(cd.scan(self.data), self.data)
        left = self._files()
        self.assertFalse([f for f in left if "raw_chunk" in f and not f.startswith("generations/busy")])
        self.assertIn("generations/busy/raw_chunk_000.wav", left)
        self.assertIn("profiles/p1/ref_0.v3.wav", left)
        self.assertNotIn("profiles/p2/ref_0.v3.wav", left)
        for keep in ("generations/done1/master.wav", "generations/done1/final.mp3", "generations/done1/chunk_000.wav", "profiles/p2/studio.wav", "profiles/p2/original.mp3", "profiles/p2/ref_0.wav"):
            self.assertIn(keep, left)
        g = self.data / "generations"
        self.assertEqual((g / "done1" / "final.wav").stat().st_ino, (g / "done1" / "master.wav").stat().st_ino)
        self.assertNotEqual((g / "fast" / "final.wav").stat().st_ino, (g / "fast" / "master.wav").stat().st_ino)
        con = sqlite3.connect(self.data / "voiceforge.db")
        done, busy = (json.loads(con.execute("SELECT doc FROM generations WHERE id=?", (i,)).fetchone()[0]) for i in ("done1", "busy"))
        self.assertIsNone(done["chunks"][0]["raw_file"])
        self.assertIsNone(done["chunks"][0]["takes"][0]["raw_file"])
        self.assertEqual(busy["chunks"][0]["raw_file"], "raw_chunk_000.wav")
        self.assertEqual(cd.scan(self.data)["actions"], [])  # a second run has nothing left to do

    def test_apply_refuses_while_the_engine_is_busy(self):
        before = self._files()
        with patch.dict(os.environ, {"TAKETWO_DATA": str(self.data)}), patch("sys.argv", ["compact_data.py", "--apply"]), \
             patch.object(cd, "engine_busy", return_value=True):
            self.assertEqual(cd.main(), 1)
        self.assertEqual(self._files(), before)


if __name__ == "__main__":
    unittest.main()
