// git show d86ef7cdf:public/flux/kernels.js | node tests/flux-matmul-source.test.mjs --bench
// Serial CPU-only comparison. No shader compilation, GPU execution or model files.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";

const current = readFileSync(new URL("../public/flux/kernels.js", import.meta.url), "utf8");
const meta = {
  "q.weight": [[2560, 2560]],
  "o.weight": [[2560, 2560]],
  "k.weight": [[1024, 2560]],
  "down.weight": [[2560, 9728]],
  "up.weight": [[9728, 2560]],
};
function load(source) {
  const self = {};
  compileFunction(source, ["self"])(self);
  return dispatch => self.fluxKernels({
    meta, dispatch, weights: new Set(["o.bias"]), W: key => key,
    buf: size => ({ size }), bf: () => "bias",
    op: (size, inputs) => ({ size, inputs }),
  }).mm;
}

function trace(job) {
  const calls = [];
  const mm = job((...args) => calls.push(args));
  const q = mm("first", "q", 512);
  mm("second", "k", 512);
  mm("third", "down", 512);
  const o = mm("fourth", "o", 256);
  mm("partial", "q", 33);
  return { calls, q, o };
}

if (!process.argv.includes("--bench")) {
  test("repeated tiled projections reuse only shape-dependent source", () => {
    const job = load(current);
    const { calls, q, o } = trace(job);
    const [first, k, down, last, partial] = calls;
    assert.equal(first[1], last[1]);
    assert.notEqual(first[1], k[1]);
    assert.notEqual(first[1], down[1]);
    assert.notEqual(first[1], partial[1]);
    assert.deepEqual(first[0], ["first", "q.weight", q]);
    assert.deepEqual(last[0], ["fourth", "o.weight", { size: 256 * 2560 * 4 }]);
    assert.deepEqual(o.inputs, [last[0][2], "o.bias"]);
    assert.deepEqual(calls.map(call => call.slice(2)), [[40, 8], [16, 8], [40, 8], [40, 4], [80, 2]]);
    for (const [inputs, body, x, y] of calls) {
      const fresh = job((_, source, cols, rows) => assert.deepEqual([source, cols, rows], [body, x, y]));
      fresh(inputs[0], inputs[1].split(".")[0], inputs[2].size / (4 * meta[inputs[1]][0][0]));
    }
  });
} else {
  const jobs = [load(readFileSync(0, "utf8")), load(current)];
  assert.deepEqual(trace(jobs[1]), trace(jobs[0]));
  const projections = ["q", "k", "k", "o", "up", "up", "down"];
  function measure(job) {
    let checksum = 0;
    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      const mm = job((_, body, x, y) => { checksum += body.length + x + y; });
      for (let layer = 0; layer < 32; layer++)
        for (const name of projections) mm("input", name, 512);
    }
    return { ms: performance.now() - start, checksum };
  }
  const samples = [[], []];
  for (let round = 0; round < 14; round++) {
    const pair = [];
    for (const i of round % 2 ? [1, 0] : [0, 1]) {
      pair[i] = measure(jobs[i]);
      if (round >= 3) samples[i].push(pair[i].ms);
    }
    assert.equal(pair[0].checksum, pair[1].checksum);
  }
  const median = samples.map(times => times.sort((a, b) => a - b)[5]);
  console.log(JSON.stringify({ node: process.version, callsPerSample: 4480,
    baselineMedianMs: median[0], candidateMedianMs: median[1], samples }));
}
