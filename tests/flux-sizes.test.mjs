import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const read = (name) => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const engine = read("kernels.js") + "\n" + read("engine.js");
const shapes = JSON.parse(read("shapes.json"));

// Run the worker through PNG handoff with shape-only weights and GPU buffers.
// Only readbacks and the synthetic canvas need real pixel storage. No WGSL runs.
async function run(options, limit) {
  const shaders = [], readbacks = [];
  let result, requested, canvas, fetched = 0;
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
    createBindGroup: noop,
    createCommandEncoder: () => ({
      beginComputePass: () => pass, finish: noop,
      copyBufferToBuffer(src, from, dst, to, bytes) {
        assert.ok(from + bytes <= src.size && to + bytes <= dst.size);
      },
    }),
    createBuffer({ size }) {
      assert.ok(size > 0 && size % 4 === 0 && size <= requested.maxBufferSize);
      return {
        size, destroy: noop, mapAsync: noop, unmap: noop,
        getMappedRange() {
          readbacks.push(size);
          const data = new Float32Array(size / 4);
          data.set([-1, 0, 1], data.length - 3);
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
  const self = { location: { origin: "" } };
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
      putImageData({ data }) { assert.deepEqual([...data.slice(-4)], [0, 128, 255, 255]); }
      convertToBlob({ type }) { return { type }; }
    },
  });
  await self.onmessage({ data: { action: "generate", prompt: "fox", ...options } });
  return { result, requested, canvas, fetched, shaders, readbacks };
}

for (const [width, height, limit] of [
  [512, 512, 805306368], [1024, 1024, 2038431744],
  [768, 1024, 1233125376], [1024, 768, 1233125376],
  [576, 1024, 805306368], [1024, 576, 805306368],
]) {
  test(`FLUX worker plans native ${width} × ${height} through RGB readback`, async () => {
    const options = width === height ? { size: width } : { width, height, size: 512 };
    const { result, requested, canvas, shaders, readbacks } = await run(options, limit);
    assert.equal(result.error, undefined);
    assert.equal(requested.maxBufferSize, limit);
    assert.equal(requested.maxStorageBufferBindingSize, limit);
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
  const { result, requested } = await run({ width: 768, height: 1024 }, 1233125376 - 4);
  assert.match(result.error, /512 × 512/);
  assert.equal(requested, undefined);
});
