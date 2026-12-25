// The discovery fixture sets: each is a folder of tests/<set>/<tool id>.json files.
// The one list of them. This file only imports Node built-ins, so check and check:fast can read it when the
// catalog or the search code does not parse.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Minimum first-choice and top-three rates per set, checked by --check. Each
// floor sits at or just under the score measured when the set was added, so a
// drop shows up. Which sets were seen during tuning is in docs/search-measurement.md.
export const DISCOVERY_SETS = {
  queries: { top1: 0.98, top3: 0.99 },
  holdout: { top1: 0.98, top3: 0.99 },
  "adversarial-dev": { top1: 0.98, top3: 0.99 },
  "dev-2": { top1: 0.98, top3: 0.99, minPerTool: 5 },
  "dev-3": { top1: 0.97, top3: 0.98, minPerTool: 5 },
  "holdout-v2": { top1: 0.98, top3: 0.99 },
  adversarial: { top1: 0.98, top3: 0.99 },
  // The second sealed round. Exact duplicates of training phrases dropped, so 5 to 10 per tool.
  "holdout-v3": { top1: 0.96, top3: 0.98, minPerTool: 5 },
  "adversarial-v2": { top1: 0.95, top3: 0.97, minPerTool: 5 },
  // Plain requests written between rounds two and three, scored once, then trained on.
  "dev-4": { top1: 0.98, top3: 0.99 },
  // Plain (dev-5) and agent-style (dev-6) requests, scored once, then trained on.
  "dev-5": { top1: 0.95, top3: 0.97, minPerTool: 5 },
  "dev-6": { top1: 0.95, top3: 0.97, minPerTool: 5 },
  // Plain requests written as different people, near duplicates of other sets dropped.
  "dev-7": { top1: 0.98, top3: 0.99 },
  "dev-8": { top1: 0.98, top3: 0.99 },
  "dev-9": { top1: 0.98, top3: 0.99 },
  // Jobs the five tools took over when others were retired (subtitles, audiobooks), plus
  // short, misspelled and indirect requests. Written for training, never an independent score.
  "dev-10": { top1: 0.98, top3: 0.99 },
};

// Opt in only after a set has been retired from independent evaluation.
// A newly registered set stays empty in scaffolds and out of the word model.
export const TRAINING_SETS = Object.freeze([
  "queries", "holdout", "adversarial-dev", "dev-2", "dev-3", "holdout-v2", "adversarial",
  "dev-4", "dev-5", "dev-6", "dev-7", "dev-8", "dev-9", "dev-10",
]);
export const HELD_OUT_SETS = Object.freeze(Object.keys(DISCOVERY_SETS).filter(set => !TRAINING_SETS.includes(set)));

export function phraseKey(text) {
  return text.normalize("NFKD").toLowerCase().replace(/[\p{M}\p{Cf}]/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function discoverySealed() {
  return (process.env.LOOP_FIX_SEALED || "").split(",").some(path => {
    const dir = path.trim().replace(/^\.\//, "").replace(/\/+$/, "");
    return dir === "tests" || HELD_OUT_SETS.some(set => dir === set || dir === `tests/${set}` || dir.startsWith(`tests/${set}/`));
  });
}

// Keep the overlap check outside feature extraction. Only the training rows
// escape this function. Never print a guard phrase, including on malformed JSON.
export function trainingInputs(root, sets = TRAINING_SETS) {
  if (!Array.isArray(sets) || !sets.length || sets.some(set => !TRAINING_SETS.includes(set)) || new Set(sets).size !== sets.length) {
    throw new Error("Choose distinct discovery training sets only");
  }
  if (discoverySealed()) throw new Error("Cannot audit discovery inputs while guards are sealed");
  const reserved = new Set();
  const inputs = [];
  for (const set of [...HELD_OUT_SETS, ...sets]) {
    const heldOut = HELD_OUT_SETS.includes(set);
    const dir = join(root, "tests", set);
    const seen = new Set();
    for (const file of readdirSync(dir).filter(name => name.endsWith(".json")).sort()) {
      let queries;
      try {
        queries = JSON.parse(readFileSync(join(dir, file), "utf8"));
      } catch {
        throw new Error(`Cannot read discovery phrases in tests/${set}/${file}`);
      }
      if (!Array.isArray(queries) || queries.some(q => typeof q !== "string" || !q.trim())) {
        throw new Error(`Expected nonempty strings in tests/${set}/${file}`);
      }
      for (const query of queries) {
        const key = phraseKey(query);
        if (reserved.has(key)) throw new Error(`Duplicate held-out discovery phrase in tests/${set}/${file}`);
        if (!key || seen.has(key)) throw new Error(`Empty or duplicate discovery phrase in tests/${set}/${file}`);
        seen.add(key);
        if (heldOut) reserved.add(key);
      }
      if (!heldOut) inputs.push({ id: file.slice(0, -5), queries });
    }
  }
  return inputs;
}
