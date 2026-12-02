import unittest

import numpy as np

from app import studio


def _band_peak_db(a, sr, lo=5000, hi=10000, frame=0.02):
    n = int(frame * sr)
    f = np.fft.rfftfreq(n, 1 / sr)
    m = (f >= lo) & (f < hi)
    peaks = [np.sum(np.abs(np.fft.rfft(a[i:i + n]))[m] ** 2) for i in range(0, len(a) - n, n)]
    return 10 * np.log10(max(peaks) + 1e-12)


class FinishOrderTests(unittest.TestCase):
    def test_compress_first_leaves_less_harsh_s(self):
        sr = 24000
        t = np.arange(int(1.5 * sr)) / sr
        rng = np.random.default_rng(0)
        voice = 0.3 * np.sin(2 * np.pi * 180 * t) * (1 + 0.5 * np.sin(2 * np.pi * 3 * t))
        s = np.zeros_like(t)
        burst = slice(int(0.6 * sr), int(0.75 * sr))
        s[burst] = np.convolve(rng.standard_normal(burst.stop - burst.start), [1, -1], "same") * 0.25  # a hissy "s"
        a = (voice + s).astype(np.float32)
        old = studio.master_chain(a, sr)
        new = studio.master_chain(a, sr, compress_first=True)
        old, new = old / np.sqrt(np.mean(old**2)), new / np.sqrt(np.mean(new**2))  # same loudness, so louder can't win
        self.assertLess(_band_peak_db(new, sr), _band_peak_db(old, sr))


if __name__ == "__main__":
    unittest.main()
