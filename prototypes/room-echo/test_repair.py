"""Focused CPU checks. Run with python3 -B prototypes/room-echo/test_repair.py."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from proof import convolve, rooms, roundtrip, scores
from repair import CANDIDATES, RATE, overlap_add


class RoomEchoTests(unittest.TestCase):
    def setUp(self):
        # Irregular bursts, a soft ending and a one-second tail scoring window.
        self.dry = np.zeros(2 * RATE + 17)
        rng = np.random.default_rng(51)
        self.dry[80:5180] = rng.normal(0, 0.06, 5100)
        self.dry[9000:13500] = rng.normal(0, 0.04, 4500)
        self.dry[13500:RATE + 17] = rng.normal(0, 0.003, RATE + 17 - 13500)

    def test_silence_and_short_clip(self):
        for repair in CANDIDATES.values():
            for length in (1, 313, RATE):
                np.testing.assert_array_equal(repair(np.zeros(length)), np.zeros(length))

    def test_overlap_add_keeps_edges_and_timing(self):
        x = self.dry.copy()
        x[0], x[-1] = 0.5, -0.5
        np.testing.assert_allclose(overlap_add(x, lambda z: z), x, atol=1e-12)

    def test_one_echo_at_unseen_delay_and_negative_gain(self):
        echo = np.zeros(1072)
        echo[0], echo[-1] = 1, -0.38
        wet = convolve(self.dry, echo)
        y = CANDIDATES["single"](wet)
        self.assertGreater(scores(self.dry, wet, y)["siSdrGainDb"], 15)
        np.testing.assert_array_equal(CANDIDATES["single"](self.dry), self.dry)

    def test_diffuse_reflections_and_dry_controls(self):
        wet = convolve(self.dry, dict(rooms())["office"])
        for name in ("prediction", "spectral"):
            repair = CANDIDATES[name]
            row = scores(self.dry, wet, repair(wet))
            self.assertGreater(row["activeSiSdrGainDb"], 0)
            clean = scores(self.dry, self.dry, repair(self.dry))
            self.assertLess(abs(clean["activeLevelDb"]), 1)
            if name == "spectral":
                self.assertGreater(row["tailReductionDb"], 1)
            else:
                self.assertLess(clean["dryErrorDb"], -20)

    def test_turning_down_the_volume_earns_no_credit(self):
        wet = convolve(self.dry, dict(rooms())["hall"])
        row = scores(self.dry, wet, wet / 10)
        for key in ("siSdrGainDb", "activeSiSdrGainDb", "tailReductionDb", "pauseReductionDb"):
            self.assertAlmostEqual(row[key], 0)
        for bad in (np.zeros_like(wet), wet[:-1], np.full_like(wet, np.nan)):
            with self.assertRaises(ValueError):
                scores(self.dry, wet, bad)

    def test_saved_wav_and_invalid_samples(self):
        with TemporaryDirectory() as d:
            path = Path(d) / "test.wav"
            for bad in (1.1, np.inf, np.nan):
                with self.assertRaises(ValueError):
                    roundtrip(path, np.array([bad]))
                self.assertFalse(path.exists())
            np.testing.assert_allclose(roundtrip(path, self.dry), self.dry, atol=1 / 32767)


if __name__ == "__main__":
    unittest.main()
