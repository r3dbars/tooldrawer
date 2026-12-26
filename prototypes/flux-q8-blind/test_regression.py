"""CPU-only tests. Stand-in bytes exercise file binding without rendering images."""
import json
from contextlib import closing
from hashlib import sha256
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

import regression as reg


def cases():
    return [dict(id=f"{n+1:02}", prompt=f"Drawing number {n//2}", seed=n) for n in range(50)]


class Regression(unittest.TestCase):
    def test_fresh_inputs(self):
        history = [dict(prompt="Old case", seed=100)]
        reg.validate_cases(cases(), history)
        for change in [dict(prompt=" OLD-case!"), dict(seed=100), dict(seed=1),
                       dict(seed=True), dict(id="02"), dict(prompt="A different drawing")]:
            rows = cases()
            rows[0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                reg.validate_cases(rows, history)

    def test_shared_failures_and_repeated_losses_survive_net_win(self):
        votes = ["ref", "ref", "both"] + ["new"] * 3 + ["tie"] * 44
        report = reg.screen(cases(), votes, "new", "ref")
        self.assertEqual(report["flags"], ["lost_both_seeds", "shared_failure"])
        self.assertEqual(report["repeated_losses"], [["01", "02"]])
        self.assertEqual(report["inspect"], {"01": "ref", "02": "ref", "03": "both"})

    def test_separate_losses_and_all_ties(self):
        votes = ["tie"] * 50
        self.assertEqual(reg.screen(cases(), votes, "new", "ref")["flags"], [])
        votes[1] = votes[2] = "ref"
        self.assertEqual(reg.screen(cases(), votes, "new", "ref")["flags"],
                         ["more_losses_than_wins"])


class Packet(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = self.folder = Path(temp.name)
        plan = cases()
        (folder / "plan.json").write_text(json.dumps(plan))
        (folder / "history.json").write_text('[{"prompt":"Earlier","seed":52}]')
        packet = []
        for case in plan:
            row = dict(case, steps=4)
            pair = case.copy()
            for mode in ("new", "ref"):
                file = folder / f"{case['id']}-{mode}.png"
                data = file.name.encode()
                file.write_bytes(data)
                digest = sha256(data).hexdigest()
                row[mode] = dict(case, steps=4, width=512, height=512, mode=mode,
                                 noise=case["id"], deviceInfo="cpu", sha256=digest)
                pair[mode] = dict(hash=digest, size=512)
            packet.append(pair)
            (folder / f"{case['id']}.json").write_text(json.dumps(row))
        digest = sha256(json.dumps(packet, separators=(",", ":")).encode()).hexdigest()
        db = folder / "review.sqlite"
        with closing(sqlite3.connect(db)) as con:
            con.executescript("""
                CREATE TABLE session(digest);
                CREATE TABLE review(position,source,first,choice);
            """)
            con.execute("INSERT INTO session VALUES (?)", (digest,))
            con.executemany("INSERT INTO review VALUES (?,?,?,?)",
                            [(50-i, i, "new" if i % 2 else "ref",
                              ["B", "A", "A", "both"][i] if i < 4 else "tie")
                             for i in range(50)])
            con.commit()
        self.db, self.digest = db, digest

    def test_reveal_in_source_order(self):
        args = [sys.executable, "-B", Path(reg.__file__).resolve(), "plan.json",
                "history.json", "score", ".", self.db, "new", "ref"]
        result = subprocess.run(args, cwd=self.folder, text=True, capture_output=True)
        self.assertEqual(result.returncode, 2, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["counts"], {"new": 2, "ref": 1, "tie": 46, "both": 1})
        self.assertEqual(report["inspect"], {"03": "ref", "04": "both"})

    def test_invalid_ballots(self):
        original = self.db.read_bytes()
        for change in ["UPDATE session SET digest='other'",
                       "UPDATE review SET first='new' WHERE source=0",
                       "UPDATE review SET source=0 WHERE source=1",
                       "UPDATE review SET choice=NULL WHERE source=0",
                       "DELETE FROM review WHERE source=0"]:
            self.db.write_bytes(original)
            with closing(sqlite3.connect(self.db)) as con, con:
                con.execute(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                reg.read_ballot(self.db, self.digest, ("new", "ref"))

    def test_changed_image(self):
        (self.folder / "50-ref.png").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Changed image"):
            reg.fingerprint(self.folder, cases(), ("new", "ref"))

    def test_unmatched_noise(self):
        path = self.folder / "50.json"
        row = json.loads(path.read_bytes())
        row["new"]["noise"] = "different"
        path.write_text(json.dumps(row))
        with self.assertRaisesRegex(ValueError, "Unmatched render"):
            reg.fingerprint(self.folder, cases(), ("new", "ref"))


if __name__ == "__main__":
    unittest.main()
