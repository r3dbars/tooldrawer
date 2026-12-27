import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { functions, samples, reference, errors } from "../../tests/flux-attention-bench.mjs";
import { withCachedQueries } from "./candidate.mjs";
import { page } from "./bench.mjs";

const original = functions("op", "att");
const candidate = withCachedQueries(original);
function plan(source, { n = 33, h = 3, dim = 128, valid, enabled, variant, short } = {}) {
  const calls = [], sizes = [];
  const att = new Function("self", "valid", "buf", "dispatch", source + "\nreturn att;")(
    { FLUX_CACHE_Q: enabled, FLUX_ATTENTION: variant }, valid,
    size => { sizes.push(size); return { size }; },
    (...args) => calls.push(args),
  );
  const size = n * (valid ? 8 : h) * dim * 4;
  att({ size: n * h * dim * 4 }, { size }, { size: short ? size - 4 : size }, n, h, dim, !!valid);
  return { calls, sizes };
}

test("actual kernel composes once and fails closed on source drift", () => {
  const source = readFileSync(new URL("../../public/flux/kernels.js", import.meta.url), "utf8");
  const composed = withCachedQueries(source);
  new Function(composed);
  assert.ok(composed.includes(candidate.slice(candidate.indexOf("  function att("))));
  assert.throws(() => withCachedQueries(composed));
  assert.throws(() => withCachedQueries(original.replace("queries[pos]", "queries[0]")));
});

test("fallback dispatches are unchanged and invalid buffers are rejected", () => {
  for (const options of [{}, { enabled: "true" }, { n: 16 }, { dim: 512 }, { dim: 64 },
    { h: 32, valid: 17 }, { variant: "original" }]) {
    const config = { enabled: true, ...options };
    if (!Object.keys(options).length) delete config.enabled;
    assert.deepEqual(plan(candidate, config), plan(original, config));
  }
  assert.throws(() => plan(candidate, { enabled: true, short: true }), /Invalid attention/);
});

test("one output, unchanged grid, query reads outside the key loop", () => {
  for (const n of [17, 1536, 4608, 8704]) {
    const { calls, sizes } = plan(candidate, { enabled: true, n, h: 24 });
    assert.deepEqual(sizes, [n * 24 * 128 * 4]);
    assert.equal(calls.length, 1);
    const [, body, x, y] = calls[0];
    assert.deepEqual([x, y], [Math.ceil(n / 16), 24]);
    const [setup, loop] = body.split("for (var base");
    assert.match(setup, /queries: array<vec4f, 528>/);
    assert.match(setup, /queries\[qstart \+ column\] = vec4f\(a\[qi\]/);
    assert.doesNotMatch(loop, /\ba\[/);
    assert.match(loop, /queries\[qstart \+ part \* 16u \+ j\]/);
    assert.match(loop, /if \(part == 0u\) \{ workgroupBarrier/);
  }
});

test("padded cache indexing preserves all query channels across heads and tail rows", () => {
  const shape = { n: 33, h: 3, dim: 128, stress: true };
  const [q, k, v] = samples(shape);
  const restored = new Float32Array(q.length);
  for (let base = 0; base < shape.n; base += 16) for (let head = 0; head < shape.h; head++) {
    const cache = new Float32Array(528 * 4).fill(NaN);
    const offset = y => (Math.min(base + y, shape.n - 1) * shape.h + head) * 128;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) for (let p = 0; p < 2; p++) {
      const col = p * 16 + x;
      const i = offset(y) + col * 4;
      cache.set(q.subarray(i, i + 4), (y * 33 + col) * 4);
    }
    for (let y = 0; y < 16; y++) for (let part = 0; part < 2; part++) for (let j = 0; j < 16; j++) {
      const i = (y * 33 + part * 16 + j) * 4;
      restored.set(cache.subarray(i, i + 4), offset(y) + part * 64 + j * 4);
    }
  }
  assert.deepEqual(restored, q);
  assert.equal(errors(reference(shape, [restored, k, v]), reference(shape, [q, k, v])).maxAbs, 0);
});

test("standalone setup reads back, propagates session errors and releases buffers", async () => {
  const script = page().split("<script>")[1].split("</script>")[0];
  new Function(script);
  const setup = new Function(script.split("window.attentionResults")[0] + "return setup;")();
  const buffers = new Set();
  const device = {
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, end() {}, dispatchWorkgroups() {} }),
      copyBufferToBuffer() {}, finish() {},
    }),
    createShaderModule: ({ code }) => { assert.match(code, /queries: array<vec4f, 528>/); },
    createComputePipeline: () => ({ getBindGroupLayout() {} }),
    createBindGroup() {},
    createBuffer({ size }) {
      const b = { size, destroy: () => buffers.delete(b), mapAsync() {}, unmap() {},
        getMappedRange: () => new ArrayBuffer(size) };
      buffers.add(b);
      return b;
    },
    queue: { writeBuffer() {}, submit() {}, onSubmittedWorkDone() {} },
  };
  const shape = { n: 17, h: 2, dim: 128 };
  const session = {};
  const run = setup(device, { FLUX_CACHE_Q: true }, shape, samples(shape), session);
  assert.equal((await run(true)).length, 17 * 2 * 128);
  await run(false);
  assert.equal(buffers.size, 3);
  session.error = Error("test device error");
  await assert.rejects(run(true), /test device error/);
  run.close();
  assert.equal(buffers.size, 0);
});
