import unittest

import numpy as np

from compare import MATRICES, measure, relative_l2, sample


class ComparisonTests(unittest.TestCase):
    def test_exact_signed_peaks_and_zero_groups(self):
        weights = np.zeros((2, 64), dtype=np.float32)
        weights[:, 0] = [889, -889]  # 7 * 127, exactly representable scales
        result = measure(weights, np.ones((2, 64)))
        for key, size in (("q8", 136), ("q4", 72)):
            self.assertEqual(result[key]["bytes"], size)
            self.assertEqual(result[key]["projectionMax"], 0)
            self.assertEqual(result[key]["weightRelativeL2"], 0)

    def test_undefined_scores_fail(self):
        for value in (0, np.nan, np.inf):
            with self.assertRaises(ValueError):
                relative_l2(np.array([value]), np.ones(1))
        with self.assertRaises(ValueError):
            relative_l2(np.ones(1), np.array([np.nan]))

    def test_repeated_bounded_windows(self):
        calls = []

        class Synthetic:
            def rows(self, name, start, count):
                calls.append((start, count))
                yield np.random.default_rng(start).standard_normal((count, 128), dtype=np.float32)

        result = sample(Synthetic(), MATRICES[2])
        self.assertEqual(calls, [(0, 8), (1532, 8), (3064, 8)])
        self.assertEqual(result, sample(Synthetic(), MATRICES[2]))
        self.assertLess(result["q8"]["projectionP95"], result["q4"]["projectionP95"])
        self.assertEqual(result["q8"]["bytes"] * 128, result["fullMatrixPayloadEstimate"]["q8"])


if __name__ == "__main__":
    unittest.main()
