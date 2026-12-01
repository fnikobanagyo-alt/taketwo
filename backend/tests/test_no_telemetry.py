"""The engine must not report usage to anyone. ONNX Runtime (voice clean-up) does by default: just importing it
creates a device id and an upload queue for Microsoft. Run in a fresh process with a temporary HOME."""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
NO_NETWORK = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"]  # so a failing run sends nothing


@unittest.skipUnless(sys.platform == "darwin", "TakeTwo runs on macOS")
class TelemetryTests(unittest.TestCase):
    def test_voice_cleanup_library_reports_nothing(self):
        if subprocess.run([*NO_NETWORK, "/usr/bin/true"], capture_output=True).returncode:
            self.skipTest("this shell is already sandboxed, so the network can't be blocked")
        with tempfile.TemporaryDirectory(prefix="taketwo-telemetry-") as home:
            env = {k: v for k, v in os.environ.items() if k != "ORT_DISABLE_TELEMETRY"}
            env.update(HOME=home, TAKETWO_DATA=f"{home}/data")
            code = "import time, app.main, onnxruntime; time.sleep(2)"  # the engine's own import order
            run = subprocess.run([*NO_NETWORK, sys.executable, "-B", "-c", code], cwd=BACKEND, env=env,
                                 capture_output=True, text=True, timeout=120)
            self.assertEqual(run.returncode, 0, run.stderr[-2000:])
            self.assertEqual([str(p.relative_to(home)) for p in Path(home).rglob("*onnxruntime*")], [])


if __name__ == "__main__":
    unittest.main()
