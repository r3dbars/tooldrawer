import assert from "node:assert/strict";
import { test } from "node:test";
import { functions, html, reference, samples } from "./flux-attention-bench.mjs";

// Record the real engine's allocations and dispatches without a device.
function plan({ n, h, dim, valid, variant = "tiled", short = false }) {
  const calls = [], sizes = [];
  const buf = size => {
    sizes.push(size);
    return { size };
  };
  const worker = variant ? { FLUX_ATTENTION: variant } : {};
  const att = new Function("self", "valid", "buf", "dispatch",
    functions("op", "att") + "\nreturn att;",
  )(worker, valid, buf, (inputs, body, x, y = 1) => calls.push({ inputs, body, x, y }));
  const causal = valid !== undefined;
  const q = { size: n * h * dim * 4 };
  const k = { size: n * (causal ? 8 : h) * dim * 4 };
  const v = { size: k.size - (short ? 4 : 0) };
  const out = att(q, k, v, n, h, dim, causal);
  return { calls, sizes, q, k, v, out };
}

test("tiled runs use only an output allocation even with reference tokens and 1024 decoder", () => {
  for (const [n, h, dim, valid] of [
    [512, 32, 128, 31], [1536, 24, 128], [4608, 24, 128], [8704, 24, 128],
    [4096, 1, 512], [16384, 1, 512], [33, 3, 128],
  ]) {
    const { calls, sizes, q, k, v, out } = plan({ n, h, dim, valid });
    assert.deepEqual(sizes, [q.size]);
    assert.equal(calls.length, 1);
    [q, k, v, out].forEach((b, i) => assert.equal(calls[0].inputs[i], b));
    assert.equal(calls[0].x, Math.ceil(n / 16));
    assert.equal(calls[0].y, h);
  }
});

test("original dispatch remains selectable and covers other head widths", () => {
  for (const [variant, dim, valid] of [["original", 128, 23], ["original", 512], ["tiled", 64]]) {
    const n = 64, h = valid ? 32 : 1;
    const { sizes, calls } = plan({ n, h, dim, valid, variant });
    const scores = n * h * (valid ?? n) * 4;
    assert.deepEqual(sizes, [scores, scores, n * h * dim * 4]);
    assert.equal(calls.length, 3);
  }
});

test("reject mismatched buffers, invalid lengths, GQA shapes and dispatch overflow", () => {
  for (const patch of [
    { short: true }, { valid: 0 }, { valid: 33 }, { valid: 1.5 }, { h: 8 },
    { dim: 0 }, { n: 65536 * 16 }, { h: 65536, valid: undefined },
    { n: 100000, variant: "original", valid: undefined },
  ]) {
    assert.throws(() => plan({ n: 32, h: 32, dim: 128, valid: 17, ...patch }), /attention/i);
  }
});

test("benchmark CPU oracle distinguishes causal GQA padding from full reference attention", () => {
  const shape = { n: 3, h: 32, dim: 128, valid: 2 };
  const inputs = samples(shape);
  inputs[0].fill(0);
  const v = inputs[2];
  for (let i = 0; i < v.length; i++) v[i] = Math.floor(i / 128);
  const result = reference(shape, inputs);
  for (let i = 0; i < result.length; i++) {
    const r = Math.floor(i / 128);
    assert.equal(result[i], Math.floor((r % 32) / 4) + (r < 32 ? 0 : 4));
  }
  const full = { n: 33, h: 1, dim: 512 };
  const tensors = samples(full);
  tensors[0].fill(0);
  tensors[2].fill(0);
  tensors[2].fill(33, 32 * full.dim);
  assert.ok(reference(full, tensors).every(x => x === 1));
});

test("standalone harness dispatches both variants and frees the buffers", async () => {
  const source = html().split("<script>")[1].split("</script>")[0];
  new Function(source);
  const setup = new Function(source.split("window.attentionResults")[0] + "return setup;")();
  const buffers = new Set(), calls = [];
  const device = {
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline() {}, setBindGroup() {}, end() {},
        dispatchWorkgroups: (...dims) => calls.push(dims),
      }),
      finish() {},
    }),
    createShaderModule: ({ code }) => code,
    createComputePipeline: () => ({ getBindGroupLayout() {} }),
    createBindGroup() {},
    createBuffer({ size }) {
      const b = { size, destroy: () => buffers.delete(b) };
      buffers.add(b);
      return b;
    },
    queue: { writeBuffer() {}, submit() {}, onSubmittedWorkDone() {} },
  };
  const shape = { n: 17, h: 2, dim: 128 };
  for (const variant of ["original", "tiled"]) {
    const run = setup(device, { FLUX_ATTENTION: variant }, shape, samples(shape));
    await run(false);
    assert.equal(buffers.size, 3);
    run.close();
    assert.equal(buffers.size, 0);
  }
  assert.deepEqual(calls, [[5, 1, 1], [1, 1, 1], [34, 1, 1], [2, 2, 1]]);
});
