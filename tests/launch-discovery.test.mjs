import assert from "node:assert/strict";
import test from "node:test";
import { TRAINING_SETS } from "../scripts/build-search-model.mjs";
import { websiteApps } from "../src/website.js";
import { searchTools } from "../src/worker/find-tool-search.js";
import { loadFixtures } from "./discovery-bench.mjs";

// Whole-catalog averages can hide a regression in one homepage job. Keep
// sealed evaluations separate so they cannot be diluted by training hits.
const sets = TRAINING_SETS.map(folder => ({ folder, ...loadFixtures(folder) }));

for (const id of Object.keys(websiteApps)) {
  test(`find_tool ranks the homepage job ${id} against the full catalog`, t => {
    let first = 0, topThree = 0, total = 0;
    for (const { folder, fixtures } of sets) {
      const queries = fixtures.get(id);
      assert.ok(queries?.length, `Missing ${id} requests in ${folder}`);
      for (const query of queries) {
        const { liveMatches } = searchTools(query);
        if (liveMatches[0]?.id === id) first++;
        if (liveMatches.slice(0, 3).some(tool => tool.id === id)) topThree++;
        total++;
      }
    }
    t.diagnostic(`${id} training requests: ${first}/${total} first, ${topThree}/${total} in the first three`);
    assert.ok(first / total >= 0.98, `${id} fell below 98% first-choice accuracy`);
    assert.ok(topThree / total >= 0.99, `${id} fell below 99% top-three accuracy`);
  });
}
