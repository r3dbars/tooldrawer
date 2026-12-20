import assert from "node:assert/strict";
import test from "node:test";
import { normalizeDepth, depthConfig } from "../src/tools/depth-map.js";
import { depthScene, depthScore } from "../scripts/bench/tasks/depth-pop.mjs";
import reference from "../scripts/bench/references/depth-pop.json" with { type: "json" };
import { SHIPPED, TOOL_METRICS } from "../scripts/bench/tool-metrics.mjs";
import { quality } from "../scripts/bench/scorecard.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { SHARED, sharedProblems, unmappedThresholds } from "../scripts/bench/metric-bar.mjs";

const task = "depth-pop";

test("seed changes the scene and truth together, with more edges on the slatted plane", () => {
  const edges = reference.cases.map(spec => {
    const scene = depthScene(spec);
    assert.deepEqual(scene, depthScene(spec));
    const changed = depthScene({ ...spec, seed: spec.seed + 7 });
    assert.notDeepEqual(scene.mask, changed.mask);
    assert.notDeepEqual(scene.pixels, changed.pixels);
    return scene.mask.reduce((n, v, i) => n + Number(i > 0 && v !== scene.mask[i - 1]), 0);
  });
  assert.ok(edges[1] > edges[0] * 5);
});

test("depth contrast penalizes flat and reversed output and rejects incomplete maps", () => {
  for (const spec of reference.cases) {
    const { mask } = depthScene(spec);
    const { bytes } = normalizeDepth(Float32Array.from(mask));
    assert.equal(depthScore(mask, bytes).contrast, 1);
    assert.equal(depthScore(mask, bytes.map(v => 255 - v)).contrast, -1);
    assert.equal(depthScore(mask, bytes.fill(17)).contrast, 0);
    assert.throws(() => depthScore(mask, bytes.slice(1)), /Invalid depth/);
    assert.throws(() => depthScore(mask, new Float32Array(mask.length).fill(NaN)), /Invalid depth/);
  }
});

test("the panel and benchmark share depth-map.js and ship one seeded gate per scene", () => {
  assert.ok(depthConfig.url.includes(reference.model + "/resolve/" + reference.revision));
  assert.deepEqual(SHARED[task].flatMap(row => sharedProblems(row)), []);
  assert.deepEqual(unmappedThresholds(TOOL_METRICS[task]), []);
  const scores = reference.cases.map(({ name, seed }) => ({ name, seed, contrast: 0.6 }));
  const result = { task, id: SHIPPED[task], scores };
  assert.match(quality(result), /foreground-card 0.600 .*two-planes 0.600/);
  const records = benchScores(result);
  for (const { name, seed } of reference.cases) {
    const row = records.find(r => r.metric === "depth_contrast." + name);
    assert.equal(row.check, "bench.depth-pop");
    assert.equal(row.seed, seed);
    assert.equal(row.value, 0.6);
    assert.equal(row.better, "higher");
    assert.equal(row.threshold.op, ">=");
  }
});
