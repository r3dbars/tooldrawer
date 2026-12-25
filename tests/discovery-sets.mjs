// The discovery fixture sets: each is a folder of tests/<set>/<tool id>.json files.
// The one list of them. This file imports nothing, so check and check:fast can read it when the
// catalog or the search code does not parse.
//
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
