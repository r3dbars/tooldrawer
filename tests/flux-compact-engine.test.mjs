import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { compactWorker } from "../scripts/flux-compact-worker.mjs";
import { expectedTensors } from "../scripts/flux-compact-loader.mjs";
import { fluxCompact } from "../src/tools/flux-compact.js";

const read = name => JSON.parse(readFileSync(new URL("../public/flux/" + name, import.meta.url)));
const shapes = read("shapes.json"), original = read("manifest.json");
class GPUOutOfMemoryError extends Error {}

// Run the served worker from message to PNG with real tensor shapes and buffer
// sizes. No weights, no shader runs and no browser storage.
function engine(pack, { limit = 2 ** 31 } = {}) {
  const raw = Buffer.from("{}"), pin = createHash("sha256").update(raw).digest("hex");
  const devices = [], messages = [], shaders = [], uploads = [], canvases = [], timers = new Map();
  let live = 0, peak = 0, seeds = 0, prepares = 0;
  const adapter = {
    limits: { maxBufferSize: limit, maxStorageBufferBindingSize: limit },
    requestDevice({ requiredLimits }) {
      const max = requiredLimits.maxBufferSize, buffers = new Set(), lost = Promise.withResolvers();
      assert.equal(requiredLimits.maxStorageBufferBindingSize, max);
      assert.ok(max <= limit);
      const drop = b => { if (buffers.delete(b)) live -= b.size; };
      const d = {
        max, buffers, lost: lost.promise, lose: lost.resolve, bound: 0, limits: requiredLimits,
        destroy() { d.destroyed = true; buffers.forEach(drop); lost.resolve(); },
        createBuffer({ size }) {
          assert.ok(size > 0 && size % 4 === 0 && size <= max);
          const b = {
            size, destroy: () => drop(b), mapAsync() {}, unmap() {},
            getMappedRange: () => new ArrayBuffer(size),
          };
          buffers.add(b);
          peak = Math.max(peak, live += size);
          return b;
        },
        queue: { submit() {}, onSubmittedWorkDone() {}, writeBuffer() {} },
        createCommandEncoder: () => ({
          finish() {},
          copyBufferToBuffer(a, from, b, to, bytes) {
            assert.ok(buffers.has(a) && buffers.has(b) && from + bytes <= a.size && to + bytes <= b.size);
          },
          beginComputePass: () => ({
            setPipeline() {}, setBindGroup() {}, end() {},
            dispatchWorkgroups(...n) { assert.ok(n.every(x => Number.isInteger(x) && x > 0 && x <= 65535)); },
          }),
        }),
        createShaderModule({ code }) { shaders.push(code); return code; },
        createComputePipeline: ({ compute }) => ({ getBindGroupLayout: () => compute.module }),
        createBindGroup({ layout, entries }) {
          for (const { resource: { buffer } } of entries) {
            assert.ok(buffers.has(buffer) && buffer.size <= max);
            d.bound = Math.max(d.bound, buffer.size);
          }
          const weight = entries[1]?.resource.buffer;
          if (weight?.bits !== undefined) assert.equal(layout.includes("fn readPacked("), weight.bits > 0);
        },
      };
      devices.push(d);
      return d;
    },
  };
  const ctx = vm.createContext({
    self: { location: { origin: "http://127.0.0.1:1" } }, TextEncoder, GPUOutOfMemoryError,
    navigator: { locks: { request: (_name, _options, task) => task({}) } },
    crypto: { getRandomValues: a => a.fill(++seeds) }, postMessage: m => messages.push(m),
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout: fn => timers.delete(fn),
    OffscreenCanvas: class {
      constructor(...size) { canvases.push(size.join("x")); }
      getContext() { return { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }; }
      convertToBlob() { return { png: seeds }; }
    },
  });
  vm.runInContext(compactWorker(pack, raw, pin), ctx);
  const expected = expectedTensors(shapes, original, pack.bits);
  const files = { expected, "tokenizer/tokenizer.json": { text: () => JSON.stringify({
    model: { merges: [], vocab: Object.fromEntries(Array.from({ length: 512 }, (_, i) => [String.fromCodePoint(i), i])) },
    added_tokens: [{ content: "<think>", id: 1000 }, { content: "</think>", id: 1001 }],
  }) } };
  ctx.uploadTensor = async (d, files, name) => {
    const { bytes, bits = 0 } = files.expected.get(name);
    uploads.push(name);
    return Object.assign(d.createBuffer({ size: Math.ceil(bytes / 4) * 4 }), { bits });
  };
  // Storage has its own tests. Keep the size and binding checks prepare() makes.
  ctx.prepare = async data => {
    prepares++;
    const grid = ctx.imageGrid(data);
    await ctx.generate(data.prompt, files, adapter, grid, ctx.sizeLimit(grid));
  };
  return {
    devices, messages, shaders, uploads, canvases, timers, expected, files, counts: () => ({ peak, prepares, live }),
    async job(options) {
      await ctx.self.onmessage({ data: { action: "generate", prompt: "fox", retain: true, ...options } });
      return messages.at(-1);
    },
  };
}

const sizes = [[512, 512], [1024, 1024], [1024, 768], [768, 1024], [1024, 576], [576, 1024]];
for (const pack of Object.values(fluxCompact)) for (const [width, height] of sizes)
  test(`${pack.id} draws ${width} × ${height} from packed weights and loads each tensor once`, async t => {
    const e = engine(pack), result = await e.job({ width, height });
    // Q8 with a larger picture would need more than the original at its largest.
    const stays = pack.id === "q4" || width * height === 512 * 512;
    assert.equal(result.error, undefined);
    assert.deepEqual([result.width, result.height, result.model, result.reused, result.resident], [width, height, pack.id, false, stays]);
    assert.deepEqual(e.canvases, [width + "x" + height]);
    assert.deepEqual(e.uploads.toSorted(), [...e.expected.keys()].toSorted());
    assert.ok(e.devices[0].bound <= Math.max(805306368, width * height * 1024));
    assert.ok(e.counts().peak < 9_000_000_000, "no more than the original's largest text picture");
    assert.equal(e.counts().live > 0, stays);
    assert.equal(result.pressure, false);
    t.diagnostic(`modeled peak ${e.counts().peak}, idle ${e.counts().live} bytes`);
  });

test("progress reports keep the wording and counts the activity picture reads", async () => {
  const e = engine(fluxCompact.q4), steps = [
    "Reading your description · 9/27", "Reading your description · 18/27", "Reading your description · 27/27",
    "Preparing image…", ...[1, 2, 3, 4].map(i => `Drawing · Step ${i} of 4`), "Finishing image…",
  ];
  const run = async options => {
    e.messages.length = 0;
    await e.job(options);
    const said = e.messages.map(m => m.status).filter(Boolean);
    assert.deepEqual(said.filter(s => s !== "Reading your description…"), steps);
  };
  await run({ width: 512, height: 512 });
  await run({ width: 576, height: 1024 });
});

test("a new size or prompt keeps the weights and draws the new shape", async () => {
  const e = engine(fluxCompact.q4);
  for (const [width, height] of [...sizes, ...sizes.toReversed()]) {
    const result = await e.job({ width, height, prompt: "fox " + width });
    assert.equal(result.error, undefined);
    assert.deepEqual([result.width, result.height, result.reused], [width, height, e.messages.filter(m => m.blob).length > 1]);
    assert.equal(e.canvases.at(-1), width + "x" + height);
    assert.equal(e.counts().live, e.files.expected.values().reduce((n, t) => n + Math.ceil(t.bytes / 4) * 4, 0), "only weights stay");
  }
  assert.deepEqual([e.devices.length, e.counts().prepares, e.uploads.length], [1, 1, e.expected.size]);
  assert.equal(e.devices[0].max, 2 ** 30);
  const [[expire, ms]] = e.timers;
  assert.deepEqual([e.timers.size, ms], [1, 60_000]);
  expire();
  assert.ok(e.devices[0].destroyed && e.messages.at(-1).released && !e.counts().live);
  assert.equal((await e.job({ width: 512, height: 512 })).reused, false);
});

test("a warm picture has the same shaders as a cold one of that size", async () => {
  const warm = engine(fluxCompact.q4), cold = engine(fluxCompact.q4);
  await warm.job({ width: 1024, height: 576 });
  warm.shaders.length = 0;
  await warm.job({ width: 768, height: 1024 });
  await cold.job({ width: 768, height: 1024 });
  assert.deepEqual(new Set(warm.shaders), new Set(cold.shaders));
});

test("Q8 keeps its weights for 512 and lets go before a larger picture", async () => {
  const e = engine(fluxCompact.q8);
  await e.job({ width: 512, height: 512 });
  assert.equal((await e.job({ width: 512, height: 512 })).reused, true);
  const large = await e.job({ width: 1024, height: 1024 });
  assert.deepEqual([large.reused, large.resident, large.pressure, e.timers.size], [false, false, false, 0]);
  assert.ok(e.devices.every(d => d.destroyed));
});

test("a smaller GPU asks only for what it has and stays warm across the sizes it can draw", async () => {
  const e = engine(fluxCompact.q4, { limit: 805306368 });
  await e.job({ width: 512, height: 512 });
  assert.equal((await e.job({ width: 1024, height: 768 })).reused, true);
  assert.equal(e.devices[0].max, 805306368);
});

test("running out of GPU memory retries once in stages and says so", async () => {
  const e = engine(fluxCompact.q4);
  await e.job({ width: 512, height: 512 });
  const [d] = e.devices;
  d.queue.submit = () => d.onuncapturederror({ error: new GPUOutOfMemoryError() });
  const result = await e.job({ width: 1024, height: 1024 });
  assert.deepEqual([result.error, result.resident, result.pressure, result.reused], [undefined, false, true, false]);
  assert.ok(e.devices.length === 2 && e.devices.every(d => d.destroyed) && !e.timers.size);
  assert.equal((await e.job({ width: 512, height: 512 })).pressure, false);
});

test("a missing tensor never returns a picture", async () => {
  const e = engine(fluxCompact.q4), load = e.files.expected;
  e.files.expected = new Map([...load, ["encoder.extra", {}]]);
  const result = await e.job({ width: 512, height: 512 });
  assert.match(result.error, /engine stopped/);
  assert.ok(!e.messages.some(m => m.blob) && e.devices.every(d => d.destroyed));
});

for (const pack of Object.values(fluxCompact)) test(pack.id + " refuses references and unknown sizes before it opens the model", async () => {
  const e = engine(pack);
  await e.job({ width: 512, height: 512 });
  const before = e.counts().prepares;
  const refused = await e.job({ width: 512, height: 512, reference: new Blob(["x"]), allowDownload: true });
  assert.deepEqual({ ...refused }, { code: "edit_unavailable", error: "Choose Original to edit a picture." });
  for (const size of [{ width: 1024, height: 512 }, { width: 768, height: 768 }, { width: 2048, height: 2048 }, { width: 1024 }])
    assert.match((await e.job(size)).error, /supported image size/);
  assert.equal(e.counts().prepares, before);
});
