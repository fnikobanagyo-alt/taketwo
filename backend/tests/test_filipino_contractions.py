import unittest

from app.textproc import spoken_filipino


class FilipinoContractions(unittest.TestCase):
    def test_contractions_reach_the_model_joined(self):
        self.assertEqual(spoken_filipino("Pagod na pagod na 'ko."), "Pagod na pagod nako.")
        self.assertEqual(spoken_filipino("para sa'tin, gano'n kadali, sa’yo"), "para satin, ganon kadali, sayo")
        self.assertEqual(spoken_filipino("'Wag ka nang umalis, 'di ba?"), "Wag ka nang umalis, di ba?")
        self.assertEqual(spoken_filipino("Ikaw na 'kaw."), "Ikaw na kaw.")  # "nakaw" would mean "stolen"

    def test_plain_text_is_untouched(self):
        s = "Ano pang pag-uusapan natin, Marco? Lahat naman ng sasabihin ko."
        self.assertEqual(spoken_filipino(s), s)


if __name__ == "__main__":
    unittest.main()
