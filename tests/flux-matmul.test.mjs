// node --test tests/flux-matmul.test.mjs
// node tests/flux-matmul.test.mjs --webgpu > /path/to/bench.js
// Evaluate bench.js as an expression in a secure browser context and await
// its result. Only synthetic data is used. No worker, server or model needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const engine = source("engine.js") + "\n" + source("kernels.js");
const kernels = engine.slice(
  engine.indexOf("  function dispatch("),
  engine.indexOf("  if (!self.fluxKernels)"),
) + engine.slice(engine.indexOf("  function mm("), engine.indexOf("  function att("));

// Record the worker's real bindings, dispatch grid and complete WGSL without
// initializing the tokenizer, storage or GPU.
function record({ M, O, C, K = 1, width, stride, bias }, baseline = false) {
  const passes = [];
  const weights = new Map([["x.weight", "B"]]);
  if (bias) weights.set("x.bias", "bias");
  let count = 0;
  const mm = vm.runInNewContext(kernels + "\nmm", {
    self: { name: baseline ? "mm-baseline" : "" },
    meta: { "x.weight": [[O, C, K, K]] },
    weights, w: key => weights.get(key),
    buf(size) {
      assert.equal(size, M * O * 4);
      return "Y" + ++count;
    },
    cache: new Map(),
    d: {
      createShaderModule: ({ code }) => code,
      createComputePipeline: ({ compute }) => ({ code: compute.module, getBindGroupLayout() {} }),
      createBindGroup: ({ entries }) => Array.from(entries, e => e.resource.buffer),
    },
    enc: {
      beginComputePass() {
        const pass = {};
        passes.push(pass);
        return {
          setPipeline(p) { pass.code = p.code; },
          setBindGroup(_, names) { pass.names = names; },
          dispatchWorkgroups(...grid) { pass.grid = grid; },
          end() {},
        };
      },
    },
  });
  const output = mm("A", "x", M, width, stride);
  assert.equal(output, bias ? "Y2" : "Y1");
  assert.deepEqual(passes[0].names, ["A", "B", "Y1"]);
  if (bias) assert.deepEqual(passes[1].names, ["Y1", "bias", "Y2"]);
  return passes;
}

const cases = [
  { M: 128, O: 128, C: 48, bias: true },
  { M: 35, O: 37, C: 19 },
  { M: 1, O: 64, C: 32 },
  { M: 64, O: 64, C: 32, width: 8, bias: true },
  { M: 45, O: 3, C: 32, K: 3, width: 5, bias: true },
  { M: 45, O: 35, C: 3, K: 3, width: 9, bias: true },
  { M: 35, O: 33, C: 3, K: 3, width: 7, stride: 2 },
  { M: 64, O: 64, C: 27 },
  { M: 15, O: 3, C: 5, width: 5, stride: 2 },
  { M: 512, O: 4096, C: 2560, time: true },
  { M: 1536, O: 3072, C: 3072, time: true },
];

// Exact dyadic products remove fused vs unfused rounding ambiguity.
// Use full-precision activations and independently pack weights for upload.
function fixture({ M, O, C, K = 1, stride = 1 }) {
  let seed = 19;
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 16;
  }
  const A = Float32Array.from({ length: M * C * stride ** 2 }, () => (next() - 32768) / 32768);
  const values = n => Float32Array.from({ length: n }, () => ((next() % 511) - 255) / 256);
  function pack(v) {
    const src = new Uint32Array(v.buffer);
    const words = new Uint16Array(v.length + v.length % 2);
    for (let i = 0; i < src.length; i++) words[i] = src[i] >>> 16;
    return words;
  }
  const B = values(O * C * K * K), bias = values(O);
  return { A, B, bias, upload: { A, B: pack(B), bias: pack(bias) } };
}

function reference({ M, O, C, width = M, K = 1, stride = 1, bias }, data, index) {
  const row = Math.floor(index / O), col = index % O;
  const pad = stride === 1 ? Math.floor(K / 2) : 0;
  let sum = 0, w = col * C * K * K;
  for (let channel = 0; channel < C; channel++) {
    for (let dy = 0; dy < K; dy++) {
      const y = Math.floor(row / width) * stride + dy - pad;
      for (let dx = 0; dx < K; dx++, w++) {
        const x = (row % width) * stride + dx - pad;
        if (x < 0 || x >= width * stride || y < 0 || y >= M / width * stride) continue;
        const input = data.A[(y * width * stride + x) * C + channel];
        sum = Math.fround(sum + input * data.B[w]);
      }
    }
  }
  return bias ? Math.fround(sum + data.bias[col]) : sum;
}

async function benchmark(plans, makeData, expected) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error("Hardware WebGPU required");
  const device = await adapter.requestDevice();
  const results = [];
  try {
    for (const { shape, variants } of plans) {
      const data = makeData(shape);
      const size = shape.M * shape.O * 4;
      const buffers = {};
      device.pushErrorScope("validation");
      for (const [name, src] of Object.entries(data.upload)) {
        buffers[name] = device.createBuffer({ size: src.byteLength, usage: 136 });
        device.queue.writeBuffer(buffers[name], 0, src);
      }
      for (const name of shape.bias ? ["Y1", "Y2"] : ["Y1"])
        buffers[name] = device.createBuffer({ size, usage: 140 });
      const out = buffers[shape.bias ? "Y2" : "Y1"];
      const read = device.createBuffer({ size, usage: 9 });
      const runs = [];
      for (const passes of variants) {
        const steps = [];
        for (const { code, grid, names } of passes) {
          const pipeline = await device.createComputePipelineAsync({
            layout: "auto", compute: { module: device.createShaderModule({ code }) },
          });
          const group = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: names.map((name, binding) => ({ binding, resource: { buffer: buffers[name] } })),
          });
          steps.push({ pipeline, group, grid });
        }
        runs.push(async (copy) => {
          const encoder = device.createCommandEncoder();
          if (copy) {
            encoder.clearBuffer(buffers.Y1);
            if (buffers.Y2) encoder.clearBuffer(buffers.Y2);
          }
          for (const { pipeline, group, grid } of steps) {
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, group);
            pass.dispatchWorkgroups(...grid);
            pass.end();
          }
          if (copy) encoder.copyBufferToBuffer(out, 0, read, 0, size);
          const commands = encoder.finish();
          const start = performance.now();
          device.queue.submit([commands]);
          await device.queue.onSubmittedWorkDone();
          return performance.now() - start;
        });
      }
      let first;
      for (const run of runs) {
        await run(true);
        await read.mapAsync(1);
        const actual = new Float32Array(read.getMappedRange()).slice();
        read.unmap();
        for (let i = 0; i < actual.length; i++) {
          if (!Number.isFinite(actual[i]) || (first && actual[i] !== first[i]))
            throw Error(JSON.stringify({ shape, i, actual: actual[i], baseline: first?.[i] }));
          if (!first && (!shape.time || i % 8191 === 0 || i === actual.length - 1)) {
            const want = expected(shape, data, i);
            if (actual[i] !== want) throw Error(JSON.stringify({ shape, i, actual: actual[i], want }));
          }
        }
        first = actual;
      }
      const ms = [[], []];
      if (shape.time) {
        for (let i = 0; i < 6; i++)
          for (const j of i % 2 ? [1, 0] : [0, 1]) ms[j].push(await runs[j](false));
      }
      const error = await device.popErrorScope();
      if (error) throw Error(error.message);
      results.push({ shape, checked: first.length, baselineMs: ms[0], candidateMs: ms[1] });
      for (const b of [...Object.values(buffers), read]) b.destroy();
    }
    return results;
  } finally {
    device.destroy();
  }
}

if (process.argv.includes("--webgpu")) {
  const plans = cases.map(shape => ({ shape, variants: [record(shape, true), record(shape)] }));
  console.log(`(${benchmark})(${JSON.stringify(plans)}, ${fixture}, ${reference})`);
} else {
  test("dense projections use 64x64 tiles, named baseline uses 32x32", () => {
    for (const shape of [cases[0], ...cases.filter(c => c.time)]) {
      const { M, O } = shape;
      assert.deepEqual(record(shape)[0].grid, [O / 64, M / 64, 1]);
      assert.deepEqual(record(shape, true)[0].grid, [O / 32, M / 32, 1]);
    }
  });
  test("convolutions, single rows and partial tiles use guarded dispatch", () => {
    for (const shape of cases.slice(1).filter(c => !c.time)) {
      const { M, O } = shape;
      const passes = record(shape);
      assert.deepEqual(passes[0].grid, [Math.ceil(O / 32), Math.ceil(M / 32), 1]);
      assert.deepEqual(passes, record(shape, true));
    }
  });
  test("all target grids and the largest decoder dispatch fit WebGPU limits", () => {
    for (const [width, height] of [[512, 512], [1024, 1024], [768, 1024], [576, 1024]]) {
      const N = (width / 16) * (height / 16);
      for (const M of [N, N + 512]) {
        const [projection] = record({ M, O: 27648, C: 3072 });
        assert.deepEqual(projection.grid, [432, M / 64, 1]);
      }
      for (const w of [width, height]) {
        const M = width * height;
        const [rgb] = record({ M, O: 3, C: 128, K: 3, width: w });
        assert.deepEqual(rgb.grid, [1, M / 32, 1]);
        assert.ok(rgb.grid[1] <= 65535);
      }
    }
  });
  test("rectangular RGB sampling and BF16 packing have independent known answers", () => {
    const shape = { M: 6, width: 3, C: 3, O: 1, K: 3, stride: 2 };
    const data = fixture(shape);
    const packed = new Uint32Array(data.upload.B.buffer);
    assert.equal(packed.length, 14);
    for (let i = 0; i < 27; i++) {
      const word = packed[i >> 1] >>> ((i % 2) * 16);
      assert.equal(new Float32Array(Uint32Array.of(word << 16).buffer)[0], data.B[i]);
    }
    data.A.fill(1);
    data.B.fill(1);
    const sums = () => Array.from({ length: 6 }, (_, i) => reference(shape, data, i));
    assert.deepEqual(sums(), [27, 27, 18, 18, 18, 12]);
    shape.stride = 1;
    assert.deepEqual(sums(), [12, 18, 12, 12, 18, 12]);
  });
}
