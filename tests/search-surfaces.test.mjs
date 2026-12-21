import test from "node:test";
import assert from "node:assert/strict";
import { SURFACES, loadSet, scoreSurface } from "./search-surfaces.mjs";

// Lowest acceptable scores on two sets kept out of the word model's training, a little
// under the last measured ones (docs/search-measurement.md). The training sets
// score 100% by construction, so only sets like these can show a regression.
const floors = {
  sealed: {
    hosted: { top1: 0.96, top3: 0.98, refused: 0.02, wrongOffer: 0.06 },
    "website and panel": { top1: 0.88, top3: 0.94, refused: 0.16, wrongOffer: 0.15 },
  },
  fresh: {
    hosted: { top1: 0.95, top3: 0.96, refused: 0.03, wrongOffer: 0.04 },
    "website and panel": { top1: 0.83, top3: 0.92, refused: 0.22, wrongOffer: 0.12 },
  },
};

for (const [set, surfaces] of Object.entries(floors)) {
  const queries = loadSet(set).filter((row) => row.kind !== "lang");
  for (const [name, floor] of Object.entries(surfaces)) {
    test(`${name} search keeps its score on the ${set} set`, () => {
      const s = scoreSurface(SURFACES[name], queries);
      const rates = { top1: s.top1 / s.doable, top3: s.top3 / s.doable, refused: s.refused / s.doable, wrongOffer: s.wrongOffer / s.impossible };
      for (const key of ["top1", "top3"]) assert.ok(rates[key] >= floor[key], `${key} ${rates[key].toFixed(3)} is under ${floor[key]}`);
      for (const key of ["refused", "wrongOffer"]) assert.ok(rates[key] <= floor[key], `${key} ${rates[key].toFixed(3)} is over ${floor[key]}`);
    });
  }
}
