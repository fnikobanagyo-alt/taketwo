import unittest
from unittest.mock import patch

from app import pipeline


class EllipsisCoverage(unittest.TestCase):
    def test_trailing_ellipsis_is_not_a_missing_last_word(self):
        # Whisper's normalizer turns "sa'yo..." into "sa yo ." : the bare "." must not count as an unspoken word
        norm = {"Hindi pera ang hinihingi ko sa'yo...": "hindi pera ang hinihingi ko sa yo .",
                "Hindi pera ang hinihingi ko sayo.": "hindi pera ang hinihingi ko sayo"}
        with patch.object(pipeline.ml, "normalize_for_wer", side_effect=norm.__getitem__):
            cov = pipeline._word_coverage("Hindi pera ang hinihingi ko sa'yo...", "Hindi pera ang hinihingi ko sayo.")
        self.assertTrue(cov[-1])


if __name__ == "__main__":
    unittest.main()
