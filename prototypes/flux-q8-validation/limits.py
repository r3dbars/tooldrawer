"""Synthetic BF16 peaks only. Import the converter without constructing a Source."""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "flux-quant"))
from packed import pack, unpack


class Limits(unittest.TestCase):
    def test_all_bf16_peak_magnitudes(self):
        peaks = (np.arange(0x7f80, dtype=np.uint32) << 16).view(np.float32)
        # Binary16 rounds ties to even at zero and overflows at 65520.
        valid = (peaks == 0) | ((peaks > 127 * 2.0**-25) & (peaks < 127 * 65520))
        # One group per peak with both signs, exact BF16 fractions and zeros.
        values = peaks[valid, None] * np.array([1, -1, .5, -.5, .25, -.25, 0, 0], np.float32)
        x = np.tile(values, (1, 4))
        if len(x) % 2:
            x = np.vstack((x, x[:1]))
        data = pack(x, 8)
        records = np.frombuffer(data, np.uint8).reshape(-1, 68)
        steps = records[:, :4].copy().view("<f2").reshape(-1, 1).astype(np.float64)
        np.testing.assert_array_equal(steps[:, 0], (x[:, 0].astype(np.float64) / 127).astype("<f2"))
        self.assertTrue((records[:, 4:] > 0).all())
        y = unpack(data, 8).reshape(x.shape).astype(np.float64)
        error = np.abs(x - y)
        # Even the nearest integer can clip at 127 when the stored step rounds down.
        bound = np.maximum(steps / 2, x[:, :1] - 127 * steps)
        self.assertTrue((error <= bound).all())
        self.assertTrue((error > steps / 2).any())
        self.assertTrue((np.abs(y) > 65504).any())
        print(f"BF16 peak magnitudes accepted: {valid.sum()} / {len(peaks)}")
        print(f"Smallest positive and largest accepted peaks: {peaks[valid][1]}, {peaks[valid][-1]}")
        with np.errstate(over="ignore"):
            for peak in [*peaks[~valid], np.nan, np.inf, -np.inf]:
                with self.assertRaises(ValueError, msg=str(peak)):
                    pack(np.full((2, 32), peak, np.float32), 8)

    def test_ties_and_zero_group(self):
        x = np.zeros((2, 32), np.float32)
        x[0, :7] = [127, -.5, .5, -1.5, 1.5, -2.5, 2.5]
        data = pack(x, 8)
        self.assertEqual(data[:4], bytes.fromhex("003c0000"))
        self.assertEqual(data[4:11], bytes([255, 128, 128, 126, 130, 126, 130]))
        self.assertEqual(data[11:], bytes([128]) * 57)


if __name__ == "__main__":
    unittest.main()
