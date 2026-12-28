"""Check the Python half on tiny made-up models. No network, about half a minute.

  python selftest.py
"""
import json
import os
import pickle
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import save_file

HERE = Path(__file__).parent
sys.path[:0] = [str(HERE), str(HERE.parents[1] / "shrink-model/scripts")]
import casefile  # noqa: E402
import graph  # noqa: E402
import weights  # noqa: E402

RECIPE = '''
import numpy as np, torch
INPUTS = ["x"]; OUTPUTS = ["y"]; DYNAMIC = {"x": {0: "rows"}}
class M(torch.nn.Module):
    def __init__(self):
        super().__init__(); self.a = torch.nn.Linear(64, 64); self.b = torch.nn.Linear(64, 8)
    def forward(self, x):
        y = torch.relu(self.a(x))
        BODY
        return self.b(y)
def build(tensors, load): return load(M(), tensors)
def cases():
    r = np.random.default_rng(0)
    for i, n in enumerate([3, 5, 3]):
        yield {"name": f"case {i}", "split": "holdout" if i == 2 else "tune", "inputs": {"x": (r.standard_normal((n, 64)) * (-1) ** i).astype("f4")}}
'''


class Convert(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        torch.manual_seed(1)
        self.state = {"a.weight": torch.randn(64, 64), "a.bias": torch.randn(64), "b.weight": torch.randn(8, 64), "b.bias": torch.randn(8)}
        save_file(self.state, str(self.dir / "w.safetensors"))

    def tearDown(self):
        self.temp.cleanup()

    def export(self, body="pass", *more):
        (self.dir / "recipe.py").write_text(RECIPE.replace("BODY", body))
        subprocess.run([sys.executable, str(HERE / "export.py"), str(self.dir / "recipe.py"), str(self.dir / "w.safetensors"), str(self.dir / "out"),
                        "--model", "example/tiny", "--revision", "a" * 40, *more], capture_output=True, check=False)
        return json.loads((self.dir / "out/receipt.json").read_text())

    def test_reads_a_checkpoint_like_torch_does(self):
        for name, tree, part in [("plain", self.state, "."), ("nested", {"epoch": 3, "model": {"state_dict": self.state}, "optimizer": {"m": torch.zeros(9999)}}, "model.state_dict")]:
            path = self.dir / (name + ".pth")
            torch.save(tree, path)
            got, notes = weights.read(path)
            self.assertEqual(notes["part"], part)
            for key, value in self.state.items():
                np.testing.assert_array_equal(got[key], value.numpy())
        base = torch.arange(12.).reshape(3, 4)
        torch.save({"turned": base.t(), "slice": base[1:, 1:], "half": base.half(), "brain": base.bfloat16()}, self.dir / "views.pth")
        got, _ = weights.read(self.dir / "views.pth")
        np.testing.assert_array_equal(got["turned"], base.t().numpy())
        np.testing.assert_array_equal(got["slice"], base[1:, 1:].numpy())
        np.testing.assert_array_equal(got["brain"], base.numpy())

    def test_never_runs_what_a_checkpoint_asks_for(self):
        mark = self.dir / "ran"

        class Bad:
            def __reduce__(self):
                return os.system, (f"touch {mark}",)
        torch.save({"state": self.state, "extra": Bad()}, self.dir / "bad.pth")
        got, _ = weights.read(self.dir / "bad.pth")
        self.assertEqual(set(got), set(self.state))
        self.assertFalse(mark.exists())
        (self.dir / "old.pth").write_bytes(pickle.dumps(Bad()))
        with self.assertRaisesRegex(weights.Refused, "legacy pickle"):
            weights.read(self.dir / "old.pth")
        with zipfile.ZipFile(self.dir / "code.pt", "w") as z:
            z.writestr("m/data.pkl", b"")
            z.writestr("m/constants.pkl", b"")
        with self.assertRaisesRegex(weights.Refused, "TorchScript"):
            weights.read(self.dir / "code.pt")
        self.assertFalse(mark.exists())

    def test_asks_which_of_two_equal_weight_sets(self):
        torch.save({"g": self.state, "g_ema": {k: v + 1 for k, v in self.state.items()}}, self.dir / "two.pth")
        with self.assertRaisesRegex(weights.Refused, "several weight sets"):
            weights.read(self.dir / "two.pth")
        self.assertEqual(weights.read(self.dir / "two.pth", "g_ema")[1]["part"], "g_ema")

    def test_converts_and_matches_the_original(self):
        receipt = self.export()
        self.assertEqual(receipt["verdict"], "pass")
        self.assertEqual(casefile.digest(self.dir / "out/model.onnx"), receipt["sha256"])
        self.assertIn("free-size", [r["code"] for r in receipt["graph"]["risks"]])
        again = self.dir / "copy.onnx"
        again.write_bytes((self.dir / "out/model.onnx").read_bytes())
        self.assertEqual(self.export("pass", "--existing", str(again))["verdict"], "pass")
        # Another version of the model behind the same names must not pass.
        self.assertEqual(self.export("y = y * 1.01", "--existing", str(again))["verdict"], "blocked")

    def test_refuses_a_branch_the_export_would_freeze(self):
        receipt = self.export("y = y * 2 if y.sum() > 0 else y")
        self.assertEqual(receipt["verdict"], "blocked")
        self.assertEqual(len(receipt["attempts"]), 4)
        self.assertTrue(any("torch.where" in step for step in receipt["next"]))
        self.assertFalse((self.dir / "out/model.onnx").exists())

    def test_refuses_weights_that_do_not_fit_and_random_models(self):
        self.assertTrue(any("random" in s or "noise" in s for s in self.export("y = y + torch.randn_like(y)")["next"]))
        save_file({k: v for k, v in self.state.items() if k != "b.bias"}, str(self.dir / "w.safetensors"))
        self.assertIn("Missing key", self.export()["attempts"][0]["error"])

    def test_smaller_copies_load_and_need_a_yes(self):
        self.export()
        command = [sys.executable, str(HERE.parents[1] / "shrink-model/scripts/variants.py"), str(self.dir / "out/model.onnx"), str(self.dir / "small")]
        self.assertNotEqual(subprocess.run(command, capture_output=True, check=False).returncode, 0)
        self.assertFalse((self.dir / "small").exists())
        subprocess.run([*command, "--approved", "yes shrink it"], capture_output=True, check=True)
        report = json.loads((self.dir / "small/variants.json").read_text())
        self.assertEqual([v["variant"] for v in report["variants"]], ["full", "half", "eight"])
        # One large weight leaves mixed nothing to do, and this model has no plain matrix product.
        self.assertEqual([v["variant"] for v in report["skipped"]], ["mixed", "four"])
        import onnxruntime as ort
        full = report["variants"][0]["bytes"]
        for row in report["variants"][1:]:
            self.assertLess(row["bytes"], full)
            for case in casefile.load(self.dir / "out/cases")["cases"]:
                got = ort.InferenceSession(row["file"], providers=["CPUExecutionProvider"]).run(None, case["inputs"])[0]
                self.assertLess(casefile.distance(got, case["outputs"]["y"])["relative"], 0.2, row["variant"])

    def test_tap_and_fixed_sizes(self):
        self.export()
        model = str(self.dir / "out/model.onnx")
        self.assertTrue(graph.tap(model, str(self.dir / "tapped.onnx"))["layers"])
        graph.prepare(model, str(self.dir / "fixed.onnx"), {"rows": 3})
        facts = graph.inspect(str(self.dir / "fixed.onnx"))
        self.assertEqual(facts["unknownSizes"], 0)
        self.assertGreater(facts["peakLayerBytes"], 0)


if __name__ == "__main__":
    unittest.main()
