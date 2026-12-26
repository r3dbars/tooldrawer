import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image, PngImagePlugin

import blind


class Review(unittest.TestCase):
    def setUp(self):
        scratch = Path.home() / "tooldrawer-lab/flux/wire/10"
        scratch.mkdir(parents=True, exist_ok=True)
        folder = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.out = self.root / "trial"
        self.review = self.out / "review"
        self.scores = self.review / "scores.json"
        settings = dict(width=512, height=512, steps=4, sampler="fixed",
                        device="test", decoder="test", engine="fixture")
        for model in blind.MODELS:
            directory = self.root / model
            directory.mkdir()
            blind.write(directory / "run.json", dict(model=model, settings=settings, cases=blind.CASES))
            metadata = PngImagePlugin.PngInfo()
            metadata.add_text("Comment", model)
            for index, case in enumerate(blind.CASES):
                image = Image.new("RGBA", blind.SIZE, "white")
                image.putpixel((0, 0), (index, int(model == "q8"), 0, 255))
                image.save(directory / (case["id"] + ".png"), pnginfo=metadata)

    def complete(self):
        ballot = blind.read(self.scores)
        for i, row in enumerate(ballot["scores"]):
            row.update(prefer="A" if i else "tie", notes="Edges look clean.")
            for side in blind.SIDES:
                row[side] = dict.fromkeys(blind.AXES, 4 if side == "A" else 3)
        self.scores.write_text(json.dumps(ballot))

    def test_round_trip(self):
        blind.prepare(self.root, self.out)
        key = blind.read(self.out / "private.json")
        self.assertEqual(len(list(self.review.iterdir())), 2 * len(blind.CASES) + 2)
        for model in blind.MODELS:
            self.assertNotIn(model, self.scores.read_text().lower())
        self.complete()
        report = blind.reveal(self.out)
        self.assertEqual(report, blind.read(self.out / "report.json"))
        self.assertEqual(report["preferences"]["tie"], 1)
        for i, (entry, result) in enumerate(zip(key["pairs"], report["results"])):
            self.assertEqual(result["preferred"], entry["A"]["model"] if i else "tie")
            for side in blind.SIDES:
                model = entry[side]["model"]
                with Image.open(self.review / f"{i+1:02}-{side}.png") as saved:
                    self.assertEqual(saved.info, {})
                    self.assertEqual(saved.getpixel((0, 0)),
                                     (blind.CASES.index(entry["case"]), int(model == "q8"), 0))
                self.assertEqual(result[model]["prompt"], 4 if side == "A" else 3)
        with self.assertRaises(FileExistsError):
            blind.prepare(self.root, self.out)

    def test_incomplete_or_modified(self):
        blind.prepare(self.root, self.out)
        with self.assertRaises(ValueError):
            blind.reveal(self.out)
        self.complete()
        saved = self.scores.read_text()
        for bad in (saved.replace('"prompt": 4', '"prompt": true'),
                    saved.replace('"session": "', '"session": "other')):
            self.scores.write_text(bad)
            with self.assertRaises(ValueError):
                blind.reveal(self.out)
        self.scores.write_text(saved)
        (self.review / "01-A.png").write_bytes((self.review / "01-B.png").read_bytes())
        with self.assertRaisesRegex(ValueError, "Image changed"):
            blind.reveal(self.out)
        self.assertFalse((self.out / "report.json").exists())

    def test_receipts(self):
        path = self.root / "q8/run.json"
        for field, value in (("settings", "sampler"), ("cases", 0)):
            run = blind.read(self.root / "bf16/run.json")
            run["model"] = "q8"
            run[field][value] = "changed"
            path.write_text(json.dumps(run))
            with self.assertRaises(ValueError):
                blind.prepare(self.root, self.out)

    def test_bad_exports(self):
        path = self.root / "bf16/count.png"
        path.write_bytes(path.read_bytes()[:-1])
        with self.assertRaises(ValueError):
            blind.decode(path)
        for size, color in [((10, 10), "white"), (blind.SIZE, "white"), (blind.SIZE, "transparent")]:
            Image.new("RGBA", size, color if color != "transparent" else (0, 0, 0, 0)).save(path)
            with self.assertRaises(ValueError):
                blind.decode(path)
