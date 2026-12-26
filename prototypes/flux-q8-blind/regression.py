"""Offline regression screen for 25 prompts × two seeds. See REGRESSION.md."""
import argparse
from collections import defaultdict
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
import unicodedata


def require(ok, message):
    if not ok:
        raise ValueError(message)


def normalized(prompt):
    return "".join(c for c in unicodedata.normalize("NFKC", prompt).casefold() if c.isalnum())


def validate_cases(cases, history):
    require(len(cases) == 50 and history, "Expected 50 cases and prior inputs")
    old = {normalized(row["prompt"]) for row in history}
    seeds = {row["seed"] for row in history}
    prompts = defaultdict(list)
    for i, case in enumerate(cases, 1):
        prompt, seed = case["prompt"], case["seed"]
        require(case["id"] == f"{i:02}", "Expected ordered IDs 01–50")
        key = normalized(prompt)
        require(key and key not in old, f"Empty or reused prompt at {i}")
        require(type(seed) is int and 0 <= seed < 2**32 and seed not in seeds,
                f"Invalid or reused seed at {i}")
        seeds.add(seed)
        prompts[key].append(prompt)
    require(len(prompts) == 25 and all(len(p) == 2 and p[0] == p[1] for p in prompts.values()),
            "Expected 25 distinct prompts, each repeated exactly twice")


def fingerprint(folder, cases, models):
    # Match the ordered, path-free JSON hashed by flux-blind-ballot (919232682).
    packet = []
    noises = set()
    device = None
    for case in cases:
        key = case["id"]
        row = json.loads((folder / f"{key}.json").read_bytes())
        pair = {k: case[k] for k in ("id", "prompt", "seed")}
        require(all(row[k] == v for k, v in pair.items()) and row["steps"] == 4,
                f"Wrong case or steps at {key}")
        noise = row[models[0]]["noise"]
        require(noise and noise not in noises, f"Missing or reused noise at {key}")
        noises.add(noise)
        for model in models:
            info = row[model]
            if device is None:
                device = info["deviceInfo"]
            require(device and info["deviceInfo"] == device and info["mode"] == model
                    and info["width"] == info["height"] == 512 and info["steps"] == 4
                    and info["prompt"] == case["prompt"] and info["seed"] == case["seed"]
                    and info["noise"] == noise, f"Unmatched render at {key}")
            digest = sha256((folder / f"{key}-{model}.png").read_bytes()).hexdigest()
            require(digest == info["sha256"] == info.get("pngSha256", digest),
                    f"Changed image at {key}")
            pair[model] = {"hash": digest, "size": 512}
        packet.append(pair)
    data = json.dumps(packet, ensure_ascii=False, separators=(",", ":")).encode()
    return sha256(data).hexdigest()


def read_ballot(database, digest, models):
    with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        require(db.execute("SELECT digest FROM session").fetchall() == [(digest,)],
                "Wrong ballot for packet")
        rows = db.execute("SELECT position,source,first,choice FROM review ORDER BY source").fetchall()
    require(sorted(r[0] for r in rows) == list(range(1, 51))
            and [r[1] for r in rows] == list(range(50)), "Incomplete or duplicate cases")
    require(all(sum(r[2] == model for r in rows) == 25 for model in models), "Unbalanced sides")
    results = []
    for _, _, first, choice in rows:
        require(choice in ("A", "B", "tie", "both"), "Incomplete or invalid vote")
        second = models[1] if first == models[0] else models[0]
        results.append({"A": first, "B": second}.get(choice, choice))
    return results


def screen(cases, results, candidate, reference):
    require(len(cases) == len(results) == 50, "Expected a complete ballot")
    groups = defaultdict(list)
    for case, winner in zip(cases, results):
        groups[case["prompt"]].append((case["id"], winner))
    counts = {label: results.count(label) for label in (candidate, reference, "tie", "both")}
    require(sum(counts.values()) == 50, "Unexpected vote or model label")
    repeat_losses = [[key for key, _ in pair] for pair in groups.values()
                     if all(winner == reference for _, winner in pair)]
    flags = []
    if counts[reference] > counts[candidate]:
        flags.append("more_losses_than_wins")
    if repeat_losses:
        flags.append("lost_both_seeds")
    if counts["both"]:
        flags.append("shared_failure")
    return dict(candidate=candidate, reference=reference, counts=counts,
                repeated_losses=repeat_losses, flags=flags,
                inspect={case["id"]: winner for case, winner in zip(cases, results)
                         if winner in (reference, "both")})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases", type=Path)
    parser.add_argument("history", type=Path)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("check")
    score = sub.add_parser("score")
    score.add_argument("folder", type=Path)
    score.add_argument("database", type=Path)
    score.add_argument("candidate")
    score.add_argument("reference")
    args = parser.parse_args()
    raw = args.cases.read_bytes()
    cases = json.loads(raw)
    validate_cases(cases, json.loads(args.history.read_bytes()))
    report = dict(cases_sha256=sha256(raw).hexdigest(), pairs=len(cases))
    if args.action == "score":
        models = (args.candidate, args.reference)
        reserved = {"tie", "both", "id", "prompt", "seed", "steps"}
        require(len(set(models)) == 2 and reserved.isdisjoint(models)
                and all(re.fullmatch(r"[a-z][a-z0-9_-]*", m) for m in models),
                "Invalid model labels")
        digest = fingerprint(args.folder, cases, models)
        results = read_ballot(args.database, digest, models)
        report.update(packet_sha256=digest, **screen(cases, results, *models))
    print(json.dumps(report, indent=2))
    return 2 if report.get("flags") else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, sqlite3.Error, KeyError, TypeError, ValueError) as error:
        raise SystemExit(f"Invalid review inputs. {error}") from None
