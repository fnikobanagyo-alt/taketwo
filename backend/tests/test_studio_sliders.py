"""The Speech page shows Stability only for engines with a temperature parameter. That rule must match the engines."""
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_data = tempfile.TemporaryDirectory(prefix="taketwo-slider-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)  # importing the app opens a library

from app import delivery, engines  # noqa: E402

UI = Path(__file__).resolve().parents[2] / "frontend/src"


class StudioSliderTests(unittest.TestCase):
    def test_stability_changes_a_parameter_only_where_there_is_a_temperature(self):
        for spec in engines.BUILTIN_ENGINES:
            variable, _ = delivery.resolve({"stability": 0.0}, spec, {}, {})
            stable, _ = delivery.resolve({"stability": 1.0}, spec, {}, {})
            self.assertEqual(variable != stable, any(p.key == "temperature" for p in spec.params), spec.id)

    def test_studio_has_no_temperature_and_qwen_does(self):
        keys = lambda i: {p.key for p in engines.get_spec(i).params}
        self.assertNotIn("temperature", keys("voxcpm2"))
        self.assertIn("temperature", keys("qwen3-tts-1.7b"))

    def test_speech_page_hides_stability_by_that_rule(self):
        self.assertIn('engine?.params.some((p) => p.key === "temperature")', (UI / "api.ts").read_text())
        self.assertIn('{showStability && <SliderRow label="Stability"', (UI / "pages/Speech.tsx").read_text())
        self.assertIn('hasTemperature(engines.find((e) => e.id === g.engine)) ? `stab ', (UI / "components/GenerationView.tsx").read_text())


if __name__ == "__main__":
    unittest.main()
