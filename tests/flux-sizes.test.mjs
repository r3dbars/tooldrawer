import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const read = (name) => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const engine = read("kernels.js") + "\n" + read("edit.js") + "\n" + read("engine.js");
const shapes = JSON.parse(read("shapes.json"));

// Run the worker through PNG handoff with shape-only weights and GPU buffers.
// Only readbacks and the synthetic canvas need real pixel storage. No WGSL runs.
async function run(options, limit, variant) {
  let live = 0, peak = 0, largestBinding = 0;
  const check = (b) => assert.ok(b && !b.destroyed);
  const shaders = [], readbacks = [];
  let result, requested, canvas, rgba, fetched = 0;
  const noop = () => {};
  const pass = {
    setPipeline: noop, setBindGroup: noop, end: noop,
    dispatchWorkgroups(...counts) {
      for (const n of counts) assert.ok(Number.isInteger(n) && n > 0 && n <= 65535);
    },
  };
  const device = {
    lost: new Promise(noop),
    queue: { writeBuffer: noop, submit: noop, onSubmittedWorkDone: noop },
    destroy: noop,
    createShaderModule({ code }) { shaders.push(code); },
    createComputePipeline: () => ({ getBindGroupLayout: noop }),
    createBindGroup({ entries }) {
      for (const { resource: { buffer } } of entries) {
        check(buffer);
        assert.ok(buffer.size <= requested.maxStorageBufferBindingSize);
        largestBinding = Math.max(largestBinding, buffer.size);
      }
    },
    createCommandEncoder: () => ({
      beginComputePass: () => pass, finish: noop,
      copyBufferToBuffer(src, from, dst, to, bytes) {
        check(src); check(dst);
        assert.ok(from + bytes <= src.size && to + bytes <= dst.size);
      },
    }),
    createBuffer({ size }) {
      assert.ok(size > 0 && size % 4 === 0 && size <= requested.maxBufferSize);
      live += size;
      peak = Math.max(peak, live);
      return {
        size,
        destroy() {
          check(this);
          this.destroyed = true;
          live -= size;
        },
        mapAsync() { check(this); }, unmap: noop,
        getMappedRange() {
          readbacks.push(size);
          const data = new Float32Array(size / 4);
          // Model the RGB readback with shadows, midtones, highlights and clipping.
          const pixels = (options.width ?? options.size) * (options.height ?? options.size);
          if (data.length === pixels * 3)
            data.set([-1.1, -0.875, -0.5, -0.25, 0.25, 0.5, 0.875, 0.98, 1.1, -1, 0, 1], data.length - 12);
          return data.buffer;
        },
      };
    },
  };
  const adapter = {
    limits: { maxBufferSize: limit, maxStorageBufferBindingSize: limit },
    requestDevice({ requiredLimits }) { requested = requiredLimits; return device; },
  };
  const file = {
    size: 1,
    slice: (start, end) => ({ arrayBuffer: () => ({ byteLength: end - start }) }),
    text: () => JSON.stringify({
      model: { merges: [], vocab: Object.fromEntries(Array.from("userĊfoxaitn", (c, i) => [c, i])) },
      added_tokens: [{ content: "<think>", id: 20 }, { content: "</think>", id: 21 }],
    }),
  };
  const files = Object.fromEntries(
    [...Object.values(shapes).map((v) => v[2]), "tokenizer/tokenizer.json"]
      .map((name) => [name, { bytes: 1, parts: ["bjQLnP+zepicpUTmu3gKLHiQHT+zNzh2hRGjBhevoB0="] }]),
  );
  const directory = {
    getDirectoryHandle: () => directory,
    getFileHandle: () => ({
      getFile: () => file,
      createSyncAccessHandle: () => ({ getSize: () => 1, read: () => 1, flush: noop, close: noop }),
    }),
  };
  const self = { FLUX_ATTENTION: variant, location: { origin: "" } };
  runInNewContext(engine, {
    self, clearTimeout, setTimeout, TextEncoder, crypto, btoa, performance,
    postMessage(message) { result = message; },
    fetch(path) {
      fetched++;
      assert.ok(["/flux/manifest.json", "/flux/shapes.json"].includes(path));
      return { json: () => path.endsWith("shapes.json") ? shapes : { files, revision: "fixture" } };
    },
    navigator: {
      locks: { request: (_, _opts, fn) => fn(true) },
      gpu: { requestAdapter: () => adapter },
      storage: { getDirectory: () => directory, estimate: () => ({ quota: 1, usage: 0 }) },
    },
    OffscreenCanvas: class {
      constructor(w, h) { canvas = [w, h]; }
      getContext() { return this; }
      createImageData(w, h) {
        assert.deepEqual([w, h], canvas);
        return { data: new Uint8ClampedArray(w * h * 4) };
      }
      putImageData({ data }) { rgba = [...data.slice(-16)]; }
      convertToBlob({ type }) { return { type }; }
    },
  });
  if (options.reference) {
    self.importScripts = (path) => assert.equal(path, "/flux/edit.js");
    self.fluxEdit.prepare = ({ width, height }) => ({
      width, height, rgb: { byteLength: width * height * 12 },
    });
  }
  await self.onmessage({ data: { action: "generate", prompt: "fox", ...options } });
  assert.equal(live, 0);
  if (result.blob) assert.deepEqual(rgba, [
    0, 16, 64, 255, 96, 159, 191, 255, 239, 252, 255, 255, 0, 128, 255, 255,
  ]);
  return { result, requested, canvas, fetched, shaders, readbacks, peak, largestBinding };
}

for (const [width, height, limit] of [
  [512, 512, 805306368], [1024, 1024, 1073741824],
  [768, 1024, 805306368], [1024, 768, 805306368],
  [576, 1024, 805306368], [1024, 576, 805306368],
]) {
  test(`FLUX worker plans native ${width} × ${height} through RGB readback`, async () => {
    const options = width === height ? { size: width } : { width, height, size: 512 };
    const { result, requested, canvas, shaders, readbacks, largestBinding, peak } = await run(options, limit);
    assert.equal(result.error, undefined);
    assert.equal(requested.maxBufferSize, limit);
    assert.equal(requested.maxStorageBufferBindingSize, limit);
    assert.equal(largestBinding, Math.max(777912320, width * height * 256 * 4));
    if (width === 1024 && height === 1024) assert.ok(peak < 9_000_000_000);
    assert.deepEqual(canvas, [width, height]);
    assert.equal(result.width, width);
    assert.equal(result.height, height);
    assert.equal(result.size, width === height ? width : undefined);
    assert.equal(result.blob.type, "image/png");
    const pixels = width * height;
    assert.equal(readbacks.at(-1), pixels * 3 * 4);
    for (const bytes of readbacks.slice(0, -1))
      assert.equal(bytes, pixels / 256 * 128 * 4);

    // Check actual generated shader constants, including both axes at each VAE scale.
    const bounds = new Set();
    for (const code of shaders) {
      const match = code.match(/x>=(\d+)u *\|\| *y>=(\d+)u/);
      if (match) bounds.add([+match[1], +match[2]].join("x"));
    }
    assert.deepEqual(bounds, new Set([8, 4, 2, 1].map((d) => width / d + "x" + height / d)));
    const rope = shaders.find((code) => code.includes("let axis="));
    assert.ok(rope.includes(`coord=p/${width / 16}u`) && rope.includes(`coord=p%${width / 16}u`));
  });
}

test("FLUX defaults to 512 and accepts explicit squares over a legacy size", () => {
  const imageGrid = runInNewContext(engine + "\nimageGrid", { self: {} });
  assert.deepEqual({ ...imageGrid({}) }, {
    width: 512, height: 512, gridWidth: 32, gridHeight: 32, N: 1024,
  });
  for (const [side, size] of [[512, 1024], [1024, 512]]) {
    const pair = imageGrid({ width: side, height: side, size });
    assert.deepEqual(pair, imageGrid({ size: side }));
  }
});

test("FLUX rejects partial or unsupported pairs before model access", async () => {
  for (const options of [
    { width: 1024 }, { height: 768 }, { width: "768", height: 1024 },
    { width: 1024, height: 577 }, { width: 0, height: 1024 }, { width: 1024, height: 2048 },
  ]) {
    const { result, fetched } = await run(options, 2038431744);
    assert.match(result.error, /supported image size/);
    assert.equal(fetched, 0);
  }
});

test("FLUX rejects insufficient storage binding before requesting a device", async () => {
  const { result, requested } = await run({ size: 1024 }, 2 ** 30 - 4);
  assert.match(result.error, /512 × 512/);
  assert.equal(requested, undefined);
});

test("the fused projection can exceed the decoder binding with a reference", async () => {
  const reference = { width: 1024, height: 1024 };
  const options = { width: 768, height: 1024, reference };
  const bytes = (512 + 3072 + 4096) * 9 * 3072 * 4;
  const rejected = await run(options, bytes - 4);
  assert.match(rejected.result.error, /512 × 512/);
  assert.equal(rejected.requested, undefined);
  const edit = await run(options, bytes);
  assert.equal(edit.result.blob.type, "image/png");
  assert.equal(edit.largestBinding, bytes);
  assert.equal(edit.requested.maxBufferSize, bytes);
  assert.equal(edit.requested.maxStorageBufferBindingSize, bytes);
  const square = await run({ size: 1024, reference }, 2 ** 30);
  assert.equal(square.result.blob.type, "image/png");
  assert.equal(square.largestBinding, 2 ** 30);
  // Staged simulation previously peaked at 10,552,036,352 live bytes.
  assert.ok(square.peak < 10_000_000_000);
});

test("dense benchmark still reserves its full score matrix", async () => {
  const bytes = 24 * 4608 ** 2 * 4;
  const dense = await run({ size: 1024 }, bytes, "original");
  assert.equal(dense.result.blob.type, "image/png");
  assert.equal(dense.largestBinding, bytes);
  assert.equal(dense.requested.maxBufferSize, bytes);
  assert.equal(dense.requested.maxStorageBufferBindingSize, bytes);
  const rejected = await run({ width: 768, height: 1024 }, 1233125376 - 4, "original");
  assert.match(rejected.result.error, /512 × 512/);
  assert.equal(rejected.requested, undefined);
});

test("SwiGLU reads the same gate and value pairs as packed rows without packing the MLP", async t => {
  const k = 3 * 3072;
  for (const reference of [undefined, { width: 512, height: 512 }]) {
    const { result, shaders, peak } = await run({ size: 512, reference }, 805306368);
    assert.equal(result.error, undefined);
    t.diagnostic(`512 square, reference=${!!reference}, modeled peak ${peak} bytes`);
    assert.ok(peak < (reference ? 8_450_000_000 : 8_200_000_000));
    const rows = 512 + 1024 + (reference ? 1024 : 0);
    const layouts = new Set();
    for (const code of shaders.filter(s => s.includes("silu(a[j])*a[j+"))) {
      // Evaluate the emitted unsigned index math at both ends of every row.
      const match = code.match(/if\(i>=(\d+)u\)\{return;\}let j=i\/(\d+)u\*(\d+)u\+(\d+)u\+i%(\d+)u; b\[i\]=silu\(a\[j\]\)\*a\[j\+(\d+)u\]/);
      assert.ok(match);
      const [count, divisor, stride, prefix, modulus, gap] = match.slice(1).map(Number);
      layouts.add(prefix);
      if (prefix) assert.equal(count, rows * k);
      for (let row = 0; row < count / k; row++) {
        for (const col of [0, 1, k - 1]) {
          const i = row * k + col;
          const j = Math.floor(i / divisor) * stride + prefix + i % modulus;
          const gate = row * (prefix ? 3 * k : 2 * k) + (prefix ? k : 0) + col;
          assert.equal(j, gate);
          assert.equal(j + gap, gate + k);
        }
      }
    }
    assert.deepEqual(layouts, new Set([0, k]));
  }
});
