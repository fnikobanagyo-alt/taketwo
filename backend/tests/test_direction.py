"""Direction tags and the direction line. No model is loaded; synthesis and ASR are stubbed."""
from __future__ import annotations

import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

_data = tempfile.TemporaryDirectory(prefix="taketwo-direction-tests-")
os.environ.setdefault("TAKETWO_DATA", _data.name)
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from app import config, db, direction as dirn, engines, main, pipeline, tools  # noqa: E402
from app.textproc import chunk_text, clean_text, unrespell  # noqa: E402

if not config.DATA_DIR.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
    raise unittest.SkipTest("TAKETWO_DATA points at a real library; these tests write and delete files")

SR = 24000
S = {**config.DEFAULT_SETTINGS}


def parts(script, line=""):
    marked, warnings = dirn.mark(script)
    return dirn.plan(chunk_text(clean_text(marked), 220), line), warnings


class ParserTests(unittest.TestCase):
    def test_tag_free_script_chunks_are_identical(self):
        script = "The tide came in. It was cold!\n\nShe waited[1] and then left, quietly. Dr. Lee [2,3] agreed."
        before = chunk_text(clean_text(script), 220)
        after = dirn.plan(chunk_text(clean_text(dirn.mark(script)[0]), 220))
        self.assertEqual([(c.text, c.pause_after) for c in before], [(c.text, c.pause_after) for c in after])
        self.assertTrue(all(c.direction is None and c.pause_ms is None for c in after))

    def test_no_tag_reaches_the_text(self):
        got, warnings = parts("[whispers] Come closer. [pause] Now [excited] listen to this. [long pause]\n\n[sad]\n\nIt ended[1].  [music] Wait.")
        for c in got:
            self.assertNotRegex(c.text, r"[\[\]<>-]|whisper|excited|pause|music")
        self.assertTrue(got and all(c.text.strip() for c in got))
        self.assertEqual(len(warnings), 1)
        self.assertIn("[music] was left out", warnings[0])
        self.assertNotIn("[1]", " ".join(c.text for c in got))
        self.assertEqual(dirn.clean("Hi [whispers]there [pause]now [music]ok [1]"), "Hi there now ok")

    def test_splits_at_direction_change_and_scope_ends_with_the_sentence(self):
        got, _ = parts("Plain start. [whispers] Quiet bit. Back to normal now.")
        self.assertEqual([(c.text, c.direction) for c in got],
                         [("Plain start.", None), ("Quiet bit.", "whispering, soft and breathy"), ("Back to normal now.", None)])
        mid, _ = parts("He leaned in [whispers] and told me the secret. Then he left.")
        self.assertEqual([(c.text, c.direction) for c in mid][1:],
                         [("and told me the secret.", "whispering, soft and breathy"), ("Then he left.", None)])
        self.assertEqual(mid[0].pause_ms, 150)  # a short join inside one sentence

    def test_pause_is_the_join_after_the_part(self):
        got, _ = parts("First part here. [pause] Second part here. [long pause] Third part here.")
        self.assertEqual([c.pause_ms for c in got], [800, 1600, None])
        lead, _ = parts("[pause] Only part.")
        self.assertEqual([c.pause_ms for c in lead], [None])

    def test_short_orphan_does_not_join_across_a_direction_change(self):
        got, _ = parts("A fairly long first sentence that sets the scene for the listener here. [angry] No!")
        self.assertEqual([c.text for c in got], ["A fairly long first sentence that sets the scene for the listener here.", "No!"])
        self.assertEqual(got[1].direction, "angry, intense")

    def test_direction_line_combines_with_a_tag(self):
        got, _ = parts("Calm words here. [whispers] Soft words.", line="warm storyteller")
        self.assertEqual([c.direction for c in got], ["warm storyteller", "warm storyteller; whispering, soft and breathy"])


class RicherDirectionTests(unittest.TestCase):
    def test_descriptive_tags_become_the_direction(self):
        got, w = parts("[low, gravelly voice] Come closer now. [soft chuckle] It's fine.")
        self.assertEqual([(c.text, c.direction) for c in got],
                         [("Come closer now.", "low, gravelly voice"), ("It's fine.", "soft chuckle")])
        self.assertEqual(w, [])
        self.assertEqual(parts("[Quiet, reflective narration] Hello there.")[0][0].direction, "quiet, reflective narration")

    def test_stacked_tags_combine_in_order(self):
        got, _ = parts("[annoyed] [under his breath] Fine, whatever.")
        self.assertEqual(got[0].direction, "annoyed, under his breath")
        got, _ = parts("[whispers] [slow] Listen.")
        self.assertEqual(got[0].direction, "whispering, soft and breathy, slower, deliberate")

    def test_long_stack_is_trimmed_with_a_warning(self):
        got, w = parts("[a very long winded descriptive tag] [another quite long descriptive tag] [and a third long descriptive one] Hi there.")
        self.assertLessEqual(len(got[0].direction), 80)
        self.assertTrue(got[0].direction.startswith("a very long winded descriptive tag"))
        self.assertEqual(len(w), 1)
        self.assertIn("trimmed", w[0])

    def test_short_pause(self):
        got, _ = parts("First part here. [short pause] Second part here.")
        self.assertEqual([c.pause_ms for c in got], [400, None])

    def test_sound_effects_and_stage_directions_are_left_out(self):
        got, w = parts("He stopped. [door slams] Then [Footsteps] nothing [sfx] more.")
        self.assertEqual(" ".join(c.text for c in got), "He stopped. Then nothing more.")
        self.assertEqual(len(w), 3)
        self.assertIn("Sound effects and stage directions aren't spoken; [door slams] was left out.", w)

    def test_citations_and_maths_are_never_tags(self):
        for script in ("A claim[1] and more[2,3] and [x+1] too.", "See [4-6] and [a=b] here."):
            self.assertEqual(dirn.mark(script), (script, []))
            self.assertFalse(dirn.has_tags(script))

    def test_spoken_words_never_change(self):
        corpus = [
            ("[low, steady voice] I waited. [short pause] Then left.", "I waited. Then left."),
            ("She said [sighs] okay... [frustrated sigh] fine, FINE.", "She said okay... fine, FINE."),
            ("[annoyed] [under his breath] Not again. [music] Really.", "Not again. Really."),
            ("Plain words only, nothing else.", "Plain words only, nothing else."),
        ]
        for script, want in corpus:
            self.assertEqual(dirn.clean(script), want)
            self.assertEqual(" ".join(c.text for c in parts(script)[0]), want)


class PunctuationTests(unittest.TestCase):
    def test_ellipsis_and_caps_survive_into_part_text(self):
        got = chunk_text(clean_text("Well... I NEVER said that. It was\u2026 NOT me!"), 220)
        text = " ".join(c.text for c in got)
        self.assertIn("Well...", text)
        self.assertIn("NEVER", text)
        self.assertIn("NOT me!", text)
        self.assertIn("was...", text)  # the single "\u2026" character is written as three dots, which models read the same


class PronunciationTests(unittest.TestCase):
    def test_respelling_maps_back_to_the_written_word(self):
        pron = [{"from": "quinoa", "to": "keen-wah"}]
        self.assertEqual(clean_text("We ate Quinoa today.", pron), "We ate keen-wah today.")
        self.assertEqual(unrespell("We ate keen-wah today.", pron), "We ate quinoa today.")
        self.assertEqual(unrespell("No change here.", pron), "No change here.")
        self.assertEqual(unrespell("Same text.", None), "Same text.")


class AdapterTests(unittest.TestCase):
    def kw(self):
        return dict(text="Hello.", ref_audio="ref.wav", prompt_audio="ref.wav", prompt_text="ref ", cfg_value=2.0)

    def test_voxcpm2_direction_uses_reference_only_mode(self):
        kw = engines.apply_direction("voxcpm2", self.kw(), "whispering, soft and breathy", Path("ref.wav"))
        self.assertEqual(kw["text"], "(whispering, soft and breathy)Hello.")
        self.assertEqual(kw["ref_audio"], "ref.wav")
        self.assertNotIn("prompt_audio", kw)
        self.assertNotIn("prompt_text", kw)

    def test_without_direction_nothing_changes(self):
        self.assertEqual(engines.apply_direction("voxcpm2", self.kw(), None, Path("ref.wav")), self.kw())

    def test_fish_gets_instruct_and_others_ignore_it(self):
        self.assertEqual(engines.apply_direction("fish", {"text": "Hi"}, "calm", Path("r.wav")), {"text": "Hi", "instruct": "calm"})
        for fam in ("qwen3", "omnivoice", "chatterbox", "generic"):
            self.assertEqual(engines.apply_direction(fam, {"text": "Hi"}, "calm", Path("r.wav")), {"text": "Hi"})

    def test_engines_say_whether_they_follow_direction(self):
        self.assertEqual({e.id for e in engines.BUILTIN_ENGINES if e.follows_direction}, {"voxcpm2", "fish-s2-pro"})
        self.assertIn("follows_direction", engines.get_spec("voxcpm2").public())


def voiced(seconds=3.0):
    t = np.arange(int(seconds * SR)) / SR
    return (0.3 * np.sin(2 * np.pi * 180 * t) * np.exp(-t / 20)).astype(np.float32)


class CheckTests(unittest.TestCase):
    text = "We walked through the old village before returning home."

    def evaluate(self, heard, directed, sim=0.2, audio=None):
        a = voiced() if audio is None else audio
        words = [{"word": w, "start": i * 0.3, "end": i * 0.3 + 0.25} for i, w in enumerate(heard.split())]
        with patch.object(pipeline.ml, "transcribe", return_value={"text": heard, "segments": [{"words": words}]}), \
             patch.object(pipeline.ml, "normalize_for_wer", side_effect=lambda t: re.sub(r"[^\w\s]", "", t.lower()).strip()), \
             patch.object(pipeline.ml, "speaker_embedding", return_value=np.ones(1)), \
             patch.object(pipeline.ml, "cosine", return_value=sim):
            return pipeline.evaluate(a, SR, self.text, np.ones(1), 1.0, 2.5, S, "en", directed=directed)

    def test_low_similarity_is_advisory_for_a_directed_part_and_flagged_for_a_neutral_one(self):
        neutral, directed = self.evaluate(self.text, False), self.evaluate(self.text, True)
        self.assertIn("voice_drift", neutral["issues"])
        self.assertNotIn("voice_drift", directed["issues"])
        self.assertEqual(directed["advisory"], ["voice_drift"])
        self.assertGreater(neutral["score"], directed["score"])

    def test_words_and_length_still_flag_a_directed_part(self):
        ev = self.evaluate("something else entirely different", True)
        self.assertIn("wrong_words", ev["issues"])
        ev = self.evaluate(self.text, True, audio=voiced(9.0))
        self.assertIn("too_long", ev["issues"])

    def test_pitch_and_liveliness_are_advisory_and_ignored_in_the_pick(self):
        a = voiced(2.0)
        ev = lambda: {"audio": a.copy(), "raw_audio": a, "sr": SR, "issues": [], "advisory": [], "score": 0.0, "wer": 0, "sim": 1.0,
                      "max_gap": 0, "dur": 2.0, "heard": "x", "ending": {}}
        gen = {"id": "dir1", "engine": "voxcpm2", "language": "en", "params": {}, "profile_id": "p",
               "chunks": [{"i": 0, "text": "One small nudge.", "pause_after": "end", "status": "pending", "direction": "whispering, soft and breathy"}]}
        (config.GENERATIONS_DIR / "dir1").mkdir(parents=True, exist_ok=True)
        seen = []
        import types
        with patch.object(pipeline.engines, "get_spec", return_value=types.SimpleNamespace(family="voxcpm2", follows_direction=True)), \
             patch.object(pipeline.delivery, "resolve", return_value=({}, {})), \
             patch.object(pipeline.delivery, "pick_variant", return_value=0), \
             patch.object(pipeline, "profile_assets", return_value=(Path("ref.wav"), "ref", np.ones(1), 1, 1)), \
             patch.object(pipeline, "noise_limit", return_value=.1), patch.object(pipeline, "_ref_pitch", return_value=150.0), \
             patch.object(pipeline.engines, "synthesize", side_effect=lambda *x, **k: (seen.append(k.get("direction")), (a, SR))[1]), \
             patch.object(pipeline.engines, "synthesis_report", return_value={}), \
             patch.object(pipeline.ending_guard, "synthesis_text", return_value=("x", False)), \
             patch.object(pipeline, "evaluate", side_effect=lambda *a_, **k: ev()), \
             patch.object(pipeline.delivery, "prosody", return_value={"pitch_st": 0.5, "pitch_hz": 200.0}), \
             patch.object(pipeline.au, "normalize_lufs", side_effect=lambda x, *args, **kw: x):
            ch = pipeline.render_chunk(gen, 0, {"pitch_hz": 150.0}, S)
        self.assertEqual(seen, ["whispering, soft and breathy"])
        self.assertEqual(ch["status"], "ok")
        self.assertEqual(ch["issues"], [])
        self.assertEqual(sorted(ch["advisory"]), ["flat", "off_pitch"])
        self.assertIsNone(ch["pitch_hz"])


class ApiTests(unittest.TestCase):
    H = {"Origin": "http://127.0.0.1:8766"}

    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(main.app, base_url="http://127.0.0.1:8766")
        db.put_profile({"id": "v1", "name": "Fixture", "status": "ready", "language": "en"})

    def post(self, **extra):
        with patch.object(main.worker, "submit", return_value={"id": "j"}):
            return self.client.post("/api/generations", headers=self.H, json={"profile_id": "v1", "text": "Hello there. [whispers] Quiet now.", **extra})

    def test_direction_line_validation(self):
        self.assertEqual(self.post(direction="x" * 81).status_code, 400)
        self.assertEqual(self.post(direction="warm (soft)").status_code, 400)
        self.assertEqual(self.post(direction="[calm]").status_code, 400)

    def test_tagged_script_is_stored_with_directions_and_never_spoken_text(self):
        r = self.post(direction="warm storyteller, unhurried")
        self.assertEqual(r.status_code, 200, r.text)
        g = r.json()
        self.assertEqual(g["direction"], "warm storyteller, unhurried")
        self.assertIn("[whispers]", g["script_tagged"])
        self.assertEqual([c.get("direction") for c in g["chunks"]],
                         ["warm storyteller, unhurried", "warm storyteller, unhurried; whispering, soft and breathy"])
        self.assertTrue(all("[" not in c["text"] for c in g["chunks"]))
        self.assertEqual(g["cleaned_text"], "Hello there. Quiet now.")

    def test_unspoken_tag_warns_and_captions_hold_no_tag(self):
        with patch.object(main.worker, "submit", return_value={"id": "j"}):
            g = self.client.post("/api/generations", headers=self.H, json={"profile_id": "v1", "text": "Go home now. [music] Right away. [pause] Then rest."}).json()
        self.assertEqual(len(g["direction_warnings"]), 1)
        g["timeline"] = [{"i": c["i"], "start": i * 2.0, "end": i * 2.0 + 1.9} for i, c in enumerate(g["chunks"])]
        caps = " ".join(c["text"] for c in tools.generation_captions(g))
        self.assertNotRegex(caps, r"[\[\]<>]|music|pause")


if __name__ == "__main__":
    unittest.main()
