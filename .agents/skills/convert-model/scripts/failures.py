"""Look up an error in failures.json and say what to try next. failures.mjs does the same."""
import json
import re
from pathlib import Path

ROWS = json.loads(Path(__file__).with_name("failures.json").read_text())


def advise(stage, text):
    hits = [row for row in ROWS if stage in row["stages"] and re.search(row["match"], text, re.I)]
    return [step for row in hits for step in row["try"]] or [
        "No row in failures.json knows this error. Find the smallest input that shows it, fix it, then add a row so the next model skips this."]
