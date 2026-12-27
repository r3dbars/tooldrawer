import base64
from hashlib import sha256
import io
from unittest import TestCase, main, mock

import numpy as np

import packed


class PackedTest(TestCase):
    def test_integer_grid_and_order(self):
        for bits in (4, 8):
            limit = 2 ** (bits - 1) - 1
            x = np.zeros((2, 32), dtype=np.float32)
            x[0, :6] = [-limit, limit, 0, 0.5, 1.5, 2.5]
            x[1, 0] = -limit * 2
            data = packed.pack(x, bits)
            self.assertEqual(len(data), 4 + 8 * bits)
            self.assertEqual(data[:4], bytes.fromhex("003c0040"))
            self.assertEqual(data[4], 0xf1 if bits == 4 else 1)
            x[0, 3:6] = [0, 2, 2]
            np.testing.assert_array_equal(packed.unpack(data, bits), x.ravel())
            blank = np.zeros_like(x)
            np.testing.assert_array_equal(packed.unpack(packed.pack(blank, bits), bits), blank.ravel())

    def test_bad_inputs(self):
        for bad in (np.nan, np.inf, 1e-30):
            with self.assertRaises(ValueError):
                packed.pack(np.full((1, 64), bad, np.float32), 4)
        with self.assertRaises(ValueError):
            packed.pack(np.zeros((3, 32), np.float32), 8)

    def test_verified_reads_cross_blocks_and_reject_corruption(self):
        raw = b"header" + np.arange(64, dtype=np.float32).view("<u4").__rshift__(16).astype("<u2").tobytes()
        parts = [base64.b64encode(sha256(raw[i:i+50]).digest()) for i in range(0, len(raw), 50)]
        pins = {"files": {"mock": {"bytes": len(raw), "parts": parts}}}
        with mock.patch.object(packed, "PART", 50), mock.patch.dict(
            packed.META, {"fake": ([2, 32], "BF16", "mock", 6, 128)}
        ), mock.patch("pathlib.Path.open", side_effect=lambda _: io.BytesIO(raw)):
            rows = list(packed.Source(pins=pins).rows("fake", 1, 1))
            np.testing.assert_array_equal(rows[0][0], np.arange(32, 64))
            raw = raw[:-1] + b"\xff"
            with self.assertRaisesRegex(ValueError, "bad block"):
                list(packed.Source(pins=pins).rows("fake"))


if __name__ == "__main__":
    main()
