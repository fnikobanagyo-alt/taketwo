from __future__ import annotations

import os
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from app import engines, ml


class VoxCpmRefCacheTests(unittest.TestCase):
    def test_caches_by_path_mtime_size_and_padding_mode(self):
        calls = []

        class FakeVox:
            def _encode_wav(self, audio_input, padding_mode="right", trim_silence_vad=False):
                calls.append((audio_input, padding_mode, trim_silence_vad))
                return ("feat", len(calls))

        m = FakeVox()
        engines._install_voxcpm2_ref_cache(m, max_entries=2)

        with tempfile.TemporaryDirectory() as td:
            wav = Path(td) / "ref.wav"
            wav.write_bytes(b"RIFF1234")

            # First right + left encode run once each; repeated takes reuse both
            r1 = m._encode_wav(str(wav), padding_mode="right")
            l1 = m._encode_wav(str(wav), padding_mode="left")
            r2 = m._encode_wav(str(wav), padding_mode="right")
            l2 = m._encode_wav(str(wav), padding_mode="left")
            self.assertEqual((r1, l1), (r2, l2))
            self.assertEqual(len(calls), 2)

            # Updating the file invalidates the cache entry
            wav.write_bytes(b"RIFF12345678")
            os.utime(wav, ns=(wav.stat().st_atime_ns, wav.stat().st_mtime_ns + 1_000_000))
            r3 = m._encode_wav(str(wav), padding_mode="right")
            self.assertNotEqual(r3, r1)
            self.assertEqual(len(calls), 3)

            # Non-string array inputs bypass the file cache
            m._encode_wav(np.zeros(16, dtype=np.float32), padding_mode="right")
            self.assertEqual(len(calls), 4)


class WhisperTemperatureTests(unittest.TestCase):
    def test_transcribe_forwards_temperature_only_when_specified(self):
        seen = []

        class FakeStt:
            def generate(self, x, **kw):
                seen.append(kw)
                return types.SimpleNamespace(text="hello", segments=[], language="en")

        with mock.patch.object(ml, "stt_model", return_value=FakeStt()):
            ml.transcribe(np.zeros(1600, dtype=np.float32), 16000, language="en", words=True)
            ml.transcribe(
                np.zeros(1600, dtype=np.float32),
                16000,
                language="en",
                words=True,
                temperature=(0.0, 0.2),
            )

        self.assertNotIn("temperature", seen[0])
        self.assertEqual(seen[1]["temperature"], (0.0, 0.2))


if __name__ == "__main__":
    unittest.main()
