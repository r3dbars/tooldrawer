"""Offline paired PNG review. See README.md for input receipts and scoring."""
import argparse
import hashlib
import json
import secrets
from io import BytesIO
from pathlib import Path

from PIL import Image

CASES = json.loads(Path(__file__).with_name("prompts.json").read_text())
MODELS = ("bf16", "q8")
SIDES = ("A", "B")
AXES = ("prompt", "structure", "finish")
SIZE = (512, 512)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def write(path, data):
    with path.open("x") as file:
        json.dump(data, file, indent=2)
        file.write("\n")


def read(path):
    return json.loads(path.read_text())


def digest(data):
    return hashlib.sha256(data).hexdigest()


def decode(path):
    data = path.read_bytes()
    require(data.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82"), f"Missing PNG end in {path}")
    with Image.open(BytesIO(data), formats=["PNG"]) as image:
        require(image.size == SIZE and image.mode in ("RGB", "RGBA")
                and image.n_frames == 1, f"Unexpected PNG format or dimensions in {path}")
        require("transparency" not in image.info and "icc_profile" not in image.info,
                f"Use ordinary opaque sRGB exports for {path}")
        image.verify()
    with Image.open(BytesIO(data)) as image:
        image.load()
        if image.mode == "RGBA":
            require(image.getextrema()[3] == (255, 255), f"Transparent pixels in {path}")
        pixels = image.convert("RGB")
        require(any(lo != hi for lo, hi in pixels.getextrema()), f"Flat image in {path}")
        return Image.frombytes("RGB", SIZE, pixels.tobytes()), digest(data)


def receipt(source, model):
    run = read(source / model / "run.json")
    require(run["model"] == model and run["cases"] == CASES, f"Wrong cases or model in {model}")
    settings = run["settings"]
    require((settings["width"], settings["height"]) == SIZE and settings["steps"] == 4,
            "Expected 512 square, four steps")
    for key in ("device", "sampler", "decoder", "engine"):
        require(isinstance(settings[key], str) and settings[key].strip(), f"Missing {key}")
    return settings


def prepare(source, out):
    settings = receipt(source, "bf16")
    require(settings == receipt(source, "q8"), "Generation settings differ")
    cases = CASES.copy()
    rng = secrets.SystemRandom()
    rng.shuffle(cases)
    out.mkdir(mode=0o700)
    review = out / "review"
    review.mkdir()
    (review / "RUBRIC.md").write_bytes(Path(__file__).with_name("RUBRIC.md").read_bytes())
    key, ballot = [], []
    session = secrets.token_hex(16)
    for i, case in enumerate(cases, 1):
        pair = f"{i:02}"
        row = dict(pair=pair, prompt=case["prompt"], prefer=None, notes="")
        record = dict(pair=pair, case=case)
        for side, model in zip(SIDES, rng.sample(MODELS, 2)):
            original, source_hash = decode(source / model / (case["id"] + ".png"))
            path = review / f"{pair}-{side}.png"
            original.save(path)
            saved, saved_hash = decode(path)
            require(saved.tobytes() == original.tobytes(), "Saved pixels changed")
            record[side] = dict(model=model, source_sha256=source_hash, saved_sha256=saved_hash)
            row[side] = dict.fromkeys(AXES)
        key.append(record)
        ballot.append(row)
    write(out / "private.json", dict(session=session, settings=settings, pairs=key))
    write(review / "scores.json", dict(session=session, scores=ballot))


def reveal(out):
    key = read(out / "private.json")
    raw = (out / "review/scores.json").read_bytes()
    ballot = json.loads(raw)
    require(ballot["session"] == key["session"], "Wrong review session")
    scores = ballot["scores"]
    require(len(scores) == len(key["pairs"]) == len(CASES), "Incomplete review")
    require(sorted((p["case"] for p in key["pairs"]), key=lambda c: c["id"])
            == sorted(CASES, key=lambda c: c["id"]), "Cases changed")
    counts = dict(bf16=0, q8=0, tie=0)
    results = []
    for i, (entry, row) in enumerate(zip(key["pairs"], scores), 1):
        pair = f"{i:02}"
        require(entry["pair"] == row["pair"] == pair and entry["case"]["prompt"] == row["prompt"]
                and {entry[s]["model"] for s in SIDES} == set(MODELS), "Pair mismatch")
        require(row["prefer"] in (*SIDES, "tie") and isinstance(row["notes"], str)
                and row["notes"].strip(), f"Missing preference or notes for {pair}")
        result = dict(id=entry["case"]["id"], notes=row["notes"])
        for side in SIDES:
            grades = row[side]
            require(set(grades) == set(AXES) and all(type(g) is int and 1 <= g <= 5
                    for g in grades.values()), f"Invalid grade for {pair}-{side}")
            _, sha = decode(out / "review" / f"{pair}-{side}.png")
            require(sha == entry[side]["saved_sha256"], f"Image changed for {pair}-{side}")
            result[entry[side]["model"]] = grades
        winner = "tie" if row["prefer"] == "tie" else entry[row["prefer"]]["model"]
        counts[winner] += 1
        results.append(dict(result, preferred=winner))
    report = dict(preferences=counts, results=results, ballot_sha256=digest(raw))
    write(out / "report.json", report)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    prep = commands.add_parser("prepare")
    prep.add_argument("source", type=Path)
    prep.add_argument("out", type=Path)
    commands.add_parser("reveal").add_argument("out", type=Path)
    args = parser.parse_args()
    if args.command == "prepare":
        prepare(args.source, args.out)
        print(args.out / "review")
    else:
        print(json.dumps(reveal(args.out)["preferences"]))
