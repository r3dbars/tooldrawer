import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { existsSync, openAsBlob, readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { expectedEncoder, openEncoder, verifyEncoder } from "../scripts/flux-compact-encoder.mjs";
import { compactWorker, openCompact } from "../scripts/flux-compact-worker.mjs";
import { expectedTensors, hex, uploadTensor } from "../scripts/flux-compact-loader.mjs";
import { fluxCompact } from "../src/tools/flux-compact.js";

const source = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const read = name => JSON.parse(source(name));
const digest = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);
const shapes = read("shapes.json"), original = read("manifest.json");
class GPUOutOfMemoryError extends Error {}

// Run the served worker from message to PNG with real tensor shapes and buffer
// sizes. No weights, no shader runs and no browser storage.
function engine(pack, { limit = 2 ** 31, encoder = null, raw = Buffer.from("{}"), globals = {} } = {}) {
  const pin = digest(raw);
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
    ...globals,
  });
  ctx.adapter = adapter;
  vm.runInContext(compactWorker(pack, raw, pin, encoder), ctx);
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
  // These tests skip storage. The edit tests below run the real prepare().
  if (!encoder) ctx.prepare = async data => {
    prepares++;
    const grid = ctx.imageGrid(data);
    await ctx.generate(data.prompt, files, adapter, grid, ctx.sizeLimit(grid));
  };
  return {
    ctx, devices, messages, shaders, uploads, canvases, timers, expected, files, counts: () => ({ peak, prepares, live }),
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

test("a warm job still checks the model revision", async () => {
  const e = engine(fluxCompact.q4), size = { width: 512, height: 512 };
  await e.job({ ...size, revision: original.revision });
  assert.equal((await e.job({ ...size, revision: original.revision })).reused, true);
  assert.equal((await e.job(size)).reused, true);
  assert.match((await e.job({ ...size, revision: "old" })).error, /Invalid model revision/);
  assert.equal(e.messages.filter(m => m.blob).length, 3);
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

const block = 4 * 1024 ** 2;
const describe = bytes => ({
  bytes: bytes.length, sha256: digest(bytes),
  parts: Array.from({ length: Math.ceil(bytes.length / block) }, (_, i) =>
    digest(bytes.subarray(i * block, (i + 1) * block), "base64")),
});
const picture = (width, height) => Object.assign(new Blob(["picture"]), { width, height });

// Run the real storage, consent and edit code with small made-up files. The
// tensors keep their real names and sizes. Blocks arrive from memory.
function preview(pack, options = {}) {
  const missing = () => Object.assign(Error(), { name: "NotFoundError" });
  let clock = 1;
  function folder(attached = () => true) {
    const items = new Map();
    const get = (name, create, make) => {
      if (!items.has(name)) { if (!create) throw missing(); items.set(name, make()); }
      return items.get(name);
    };
    return {
      items, async *keys() { yield* [...items.keys()]; },
      getDirectoryHandle: async (name, { create } = {}) => get(name, create, () => {
        const child = folder(() => attached() && items.get(name) === child);
        return child;
      }),
      async getFileHandle(name, { create } = {}) {
        const entry = get(name, create, () => ({ bytes: Buffer.alloc(0), at: clock++ }));
        const write = (view, at) => {
          entry.beforeWrite?.(at);
          const next = Buffer.alloc(Math.max(entry.bytes.length, at + view.length));
          entry.bytes.copy(next); next.set(view, at);
          Object.assign(entry, { bytes: next, at: clock++ });
          return view.length;
        };
        return {
          async getFile() {
            // A warm worker reopens its handles after another tab may have
            // deleted the file, its encoder folder or the entire model.
            if (!attached() || items.get(name) !== entry) throw missing();
            options.checkAccess?.();
            return new SavedFile([entry.bytes], name, { lastModified: entry.at });
          },
          createSyncAccessHandle: async () => ({
            getSize: () => entry.bytes.length, flush() {}, close() {},
            truncate(n) { entry.bytes = entry.bytes.subarray(0, n); },
            read: (view, { at }) => { reads.push(name); return entry.bytes.copy(view, 0, at, at + view.length); },
            write: (view, { at }) => write(view, at),
          }),
          createWritable: async () => ({ write: async text => write(Buffer.from(text), 0), close: async () => {}, abort: async () => {} }),
        };
      },
      async removeEntry(name, { recursive } = {}) {
        if (!items.has(name)) throw missing();
        assert.ok(recursive || !items.get(name).items);
        items.delete(name);
      },
    };
  }
  // Count whole-block reads. Receipts are read as text and do not count.
  const reads = [];
  class SavedFile extends File {
    slice(...range) { reads.push(this.name); return super.slice(...range); }
  }
  const root = options.root ?? folder(), requests = [];
  const held = new Set();
  const locks = options.locks ?? {
    async request(name, { ifAvailable }, task) {
      assert.equal(ifAvailable, true);
      if (held.has(name)) return task(null);
      held.add(name);
      try { return await task({ name }); } finally { held.delete(name); }
    },
  };
  const data = {
    "text.bin": Buffer.alloc(block + 5, 1), "transformer.bin": Buffer.alloc(9, 2), "vae.bin": Buffer.alloc(7, 3),
    "tokenizer.json": Buffer.from(JSON.stringify({
      model: { merges: [], vocab: Object.fromEntries(Array.from({ length: 512 }, (_, i) => [String.fromCodePoint(i), i])) },
      added_tokens: [{ content: "<think>", id: 1000 }, { content: "</think>", id: 1001 }],
    })),
  };
  const extra = options.extra ?? Buffer.alloc(block * 2 + 11, 4);
  const raw = Buffer.from(JSON.stringify({ revision: original.revision,
    files: Object.fromEntries(Object.entries(data).map(([name, bytes]) => [name, describe(bytes)])) }));
  let failAt = Infinity;
  const e = engine(pack, { raw, limit: options.limit, encoder: { raw: Buffer.from("{}"), pin: describe(extra) }, globals: {
    AbortSignal, Blob, File, TextDecoder, btoa, performance, URL,
    crypto: { subtle: webcrypto.subtle, getRandomValues: a => a.fill(7) },
    navigator: {
      locks,
      storage: {
        getDirectory: async () => { options.checkAccess?.(); return root; },
        estimate: async () => ({ quota: 1e12, usage: 0 }),
      },
      gpu: { requestAdapter: async () => e.ctx.adapter },
    },
    createImageBitmap: async ({ width, height }) => {
      if (!width) throw Error("secret-name.png");
      return { width, height, close() {} };
    },
    OffscreenCanvas: class {
      constructor(width, height) { Object.assign(this, { width, height }); }
      getContext() { return this; }
      fillRect() {} drawImage() {} putImageData() {}
      createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; }
      getImageData(_x, _y, w, h) { return this.createImageData(w, h); }
      convertToBlob() { return { png: this.width + "x" + this.height }; }
    },
    fetch: async url => {
      const [, id, kind, name, part] = /^http:\/\/127\.0\.0\.1:1\/flux\/(q\d)\/(files|encoder)\/([\w.]+)\?part=(\d+)$/.exec(url);
      assert.deepEqual([id, kind === "encoder"], [pack.id, name === "encoder.bin"]);
      requests.push(name + part);
      if (requests.length > failAt) throw Error("offline");
      return new Response((name === "encoder.bin" ? extra : data[name]).subarray(part * block, (Number(part) + 1) * block));
    },
  } });
  const { expected } = e, encoded = expectedEncoder(shapes, original);
  e.ctx.verifyPackage = async ({ files }) => ({ blobs: files, expected, tensors: {}, "tokenizer/tokenizer.json": files["tokenizer.json"] });
  e.ctx.verifyEncoder = async ({ file }) => {
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), extra);
    return { expected: encoded, tensors: {} };
  };
  // Reports are plain messages, so compare copies from this realm.
  const send = async message => {
    requests.length = reads.length = 0;
    const at = e.messages.length;
    await e.ctx.self.onmessage({ data: message });
    return structuredClone({ ...e.messages.slice(at).findLast(m => !m.status && !m.transfer) });
  };
  return {
    ...e, root, locks, requests, reads, encoded, extraSize: extra.length, encoderFile: digest(extra), send,
    modelFile: digest(data["text.bin"]),
    saved: () => root.items.get(pack.directory)?.items,
    failAfter(n) { failAt = n; },
    job: options => send({ action: "generate", prompt: "fox", retain: true, width: 512, height: 512, ...options }),
  };
}
const modelBlocks = ["text.bin0", "text.bin1", "transformer.bin0", "vae.bin0", "tokenizer.json0"];
const encoderBlocks = ["encoder.bin0", "encoder.bin1", "encoder.bin2"];

for (const pack of Object.values(fluxCompact)) test(pack.id + " asks for the model and the picture encoder separately", async () => {
  const p = preview(pack), reference = picture(64, 48), edit = { total: p.extraSize, stored: 0, ready: false };
  const empty = await p.send({ action: "inspect" });
  assert.deepEqual([empty.stored, empty.ready, empty.edit], [0, false, edit]);
  for (const consent of [{}, { allowEditDownload: true }]) {
    assert.equal((await p.job({ reference, ...consent })).code, "needs_download");
    assert.deepEqual(p.requests, []);
  }
  const refused = await p.job({ reference, allowDownload: true });
  assert.deepEqual([refused.code, refused.edit], ["needs_edit_download", edit]);
  assert.deepEqual(p.requests, [], "nothing transfers until both parts are approved");

  assert.ok((await p.job({ allowDownload: true })).blob);
  assert.deepEqual(p.requests, modelBlocks, "a text picture never fetches the encoder");
  const base = await p.send({ action: "inspect" });
  assert.deepEqual([base.ready, base.edit], [true, edit]);
  assert.equal((await p.job({ reference, allowDownload: true })).code, "needs_edit_download");
  assert.deepEqual(p.requests, []);

  const done = await p.job({ reference, allowEditDownload: true });
  assert.ok(done.blob, done.error);
  assert.deepEqual(p.requests, encoderBlocks);
  assert.deepEqual(done.edit, { total: p.extraSize, stored: p.extraSize, ready: true });
  const transfers = p.messages.filter(m => m.transfer?.edit).map(m => m.transfer);
  assert.deepEqual({ ...transfers.at(-1) }, { received: p.extraSize, total: p.extraSize, edit: true });
  assert.ok((await p.job({ reference })).blob);
  assert.deepEqual(p.requests, [], "a saved encoder is reused");
  const whole = await p.send({ action: "inspect" });
  assert.deepEqual([whole.total, whole.stored, whole.edit.ready], [base.total, base.stored, true]);
});

test("both parts can be approved at once, and the model comes first", async () => {
  const p = preview(fluxCompact.q4);
  assert.ok((await p.job({ reference: picture(64, 64), allowDownload: true, allowEditDownload: true })).blob);
  assert.deepEqual(p.requests, [...modelBlocks, ...encoderBlocks]);
});

test("a stopped, damaged or outdated encoder never touches text pictures", async () => {
  const p = preview(fluxCompact.q4), reference = picture(64, 64);
  await p.job({ allowDownload: true });
  p.failAfter(1);
  assert.match((await p.job({ reference, allowEditDownload: true })).error, /Retry to resume/);
  p.failAfter(Infinity);
  assert.equal((await p.job()).edit.stored, block);
  assert.deepEqual(p.requests, []);
  assert.equal((await p.send({ action: "inspect" })).ready, true);
  assert.ok((await p.job({ reference, allowEditDownload: true })).blob);
  assert.deepEqual(p.requests, encoderBlocks.slice(1), "only the missing blocks");

  const folder = p.saved().get("encoder").items;
  folder.get(p.encoderFile).bytes[block] ^= 1;
  await p.send({ action: "inspect" });
  assert.ok((await p.job()).blob);
  assert.deepEqual(p.requests, []);
  const damaged = await p.job({ reference, allowDownload: true });
  assert.deepEqual([damaged.code, p.requests.length], ["needs_edit_download", 0]);
  assert.ok((await p.job({ reference, allowEditDownload: true })).blob);
  assert.deepEqual(p.requests, ["encoder.bin1"]);

  // The page now pins another encoder. The saved one no longer counts.
  const next = preview(fluxCompact.q4, { root: p.root, extra: Buffer.alloc(block + 1, 9) });
  assert.deepEqual((await next.send({ action: "inspect" })).edit, { total: block + 1, stored: 0, ready: false });
  assert.equal((await next.job({ reference, allowDownload: true })).code, "needs_edit_download");
  assert.deepEqual([next.requests.length, folder.has(p.encoderFile)], [0, true]);
  assert.ok((await next.job({ reference, allowEditDownload: true })).blob);
  assert.deepEqual([...folder.keys()], [next.encoderFile]);
});

test("damaged model blocks are repaired only with their own approval", async () => {
  const p = preview(fluxCompact.q4), reference = picture(64, 64);
  await p.job({ allowDownload: true });
  p.saved().get(describe(Buffer.alloc(9, 2)).sha256).bytes[0] ^= 1;
  assert.equal((await p.job({ reference, allowEditDownload: true })).code, "needs_download");
  assert.deepEqual(p.requests, []);
});

test("each model removes its own files, or just its encoder", async () => {
  const q4 = preview(fluxCompact.q4), q8 = preview(fluxCompact.q8, { root: q4.root }), reference = picture(64, 64);
  for (const p of [q4, q8]) await p.job({ reference, allowDownload: true, allowEditDownload: true });
  const only = await q4.send({ action: "remove", part: "encoder" });
  assert.deepEqual([only.ready, only.edit.stored, q4.saved().has("encoder")], [true, 0, false]);
  assert.ok((await q4.job()).blob);
  assert.deepEqual(q4.requests, []);
  assert.equal((await q4.job({ reference })).code, "needs_edit_download", "weights left on the GPU do not outlive removal");
  await q4.send({ action: "remove" });
  assert.deepEqual([...q4.root.items.keys()], [fluxCompact.q8.directory]);
  assert.ok(q8.saved().has("encoder"));
  assert.deepEqual((await q4.send({ action: "remove", part: "encoder" })).edit.ready, false);
});

function failWriteAt(offset) {
  return at => {
    if (at === offset) throw new DOMException("quota", "QuotaExceededError");
  };
}

for (const pack of Object.values(fluxCompact)) {
  test(pack.id + " blocks removal during a warm render and drops the weights after another tab deletes the model", async () => {
    const p = preview(pack), other = preview(pack, { root: p.root, locks: p.locks });
    assert.ok((await p.job({ allowDownload: true })).resident);
    const [device] = p.devices;
    // Try deleting just before the first tab finishes its second picture.
    let removal;
    const canvas = p.ctx.OffscreenCanvas.prototype, encode = canvas.convertToBlob;
    canvas.convertToBlob = async function () {
      removal = await other.send({ action: "remove" });
      return encode.call(this);
    };
    assert.equal((await p.job()).reused, true);
    assert.match(removal.error, /Another tab/);
    assert.deepEqual([p.requests, p.reads], [[], []]);
    assert.equal((await other.send({ action: "remove" })).stored, 0);
    assert.equal(p.saved(), undefined);

    const start = p.messages.length;
    assert.equal((await p.job()).code, "needs_download");
    assert.ok(device.destroyed && !p.timers.size && !p.counts().live);
    assert.ok(!p.messages.slice(start).some(m => m.ready || m.blob));
    assert.deepEqual([p.requests, other.requests], [[], []]);
  });

  test(pack.id + " needs new edit permission after another tab removes just the encoder", async () => {
    const p = preview(pack), other = preview(pack, { root: p.root, locks: p.locks });
    const reference = picture(64, 64);
    const first = await p.job({ reference, allowDownload: true, allowEditDownload: true });
    assert.ok(first.blob);
    assert.equal(first.resident, pack.id === "q4");
    const removed = await other.send({ action: "remove", part: "encoder" });
    assert.deepEqual([removed.ready, removed.edit.stored], [true, 0]);
    const denied = await p.job({ reference, allowDownload: true, allowEditDownload: "true" });
    assert.deepEqual([denied.code, denied.edit.stored, p.requests], ["needs_edit_download", 0, []]);
    assert.ok(p.devices[0].destroyed && !p.counts().live);
    const text = await p.job();
    assert.ok(text.blob && !text.reused && !text.edit.ready);
    assert.deepEqual(p.requests, []);
  });

  test(pack.id + " releases a warm session on storage revocation and rechecks the saved bytes after access returns", async () => {
    let denied = false;
    const p = preview(pack, { checkAccess() {
      if (denied) throw new DOMException("private-path", "NotAllowedError");
    } });
    assert.ok((await p.job({ allowDownload: true })).resident);
    denied = true;
    const start = p.messages.length;
    const result = await p.job();
    assert.ok(result.error && p.devices[0].destroyed && !p.timers.size);
    assert.doesNotMatch(JSON.stringify(p.messages.slice(start)), /private-path/);
    assert.ok(!p.messages.slice(start).some(m => m.ready || m.blob));
    assert.deepEqual(p.requests, []);
    denied = false;
    const next = await p.job();
    assert.ok(next.blob && !next.reused && p.reads.includes(p.modelFile));
    assert.deepEqual(p.requests, []);
  });

  test(pack.id + " keeps a repaired block through quota failure and asks again for the truncated tail", async () => {
    const p = preview(pack), approved = { allowDownload: true };
    assert.ok((await p.job(approved)).blob);
    const file = p.saved().get(p.modelFile), receipt = "verified-" + p.modelFile;
    file.bytes = file.bytes.subarray(0, block + 2);
    file.bytes[0] ^= 1;
    const partial = await p.send({ action: "inspect" });
    assert.deepEqual([partial.ready, partial.total - partial.stored], [false, 3]);
    // Two bytes free for three missing bytes. A repair also needs to
    // replace the first block, but that does not grow the file.
    const storage = p.ctx.navigator.storage, estimate = storage.estimate;
    storage.estimate = async () => ({ quota: 102, usage: 100 });
    assert.match((await p.job(approved)).error, /disk space/);
    assert.deepEqual([p.requests, file.bytes[0], file.bytes.length], [[], 0, block + 2]);
    storage.estimate = estimate;
    file.beforeWrite = failWriteAt(block);
    const start = p.messages.length;
    assert.match((await p.job(approved)).error, /disk space/);
    assert.deepEqual(p.requests, ["text.bin0", "text.bin1"]);
    assert.equal(p.saved().has(receipt), false);
    assert.ok(!p.messages.slice(start).some(m => m.ready || m.blob));
    assert.equal(file.bytes.length, block + 2);
    assert.equal(file.bytes[0], 1);

    delete file.beforeWrite;
    const retry = preview(pack, { root: p.root, locks: p.locks });
    assert.equal((await retry.job({ allowEditDownload: true })).code, "needs_download");
    assert.deepEqual(retry.requests, []);
    assert.ok((await retry.job(approved)).blob);
    assert.deepEqual(retry.requests, ["text.bin1"]);
    assert.equal(digest(file.bytes), p.modelFile);
    assert.equal((await retry.send({ action: "inspect" })).ready, true);
  });

  test(pack.id + " resumes only the missing encoder tail after a repair runs out of space", async () => {
    const p = preview(pack), reference = picture(64, 64), edit = { reference, allowEditDownload: true };
    assert.ok((await p.job({ ...edit, allowDownload: true })).blob);
    const file = p.saved().get("encoder").items.get(p.encoderFile);
    file.bytes = file.bytes.subarray(0, 2 * block + 1);
    file.bytes[block] ^= 1;
    file.beforeWrite = failWriteAt(2 * block);
    const start = p.messages.length;
    assert.match((await p.job(edit)).error, /disk space/);
    assert.deepEqual(p.requests, encoderBlocks.slice(1));
    assert.ok(!p.messages.slice(start).some(m => m.ready || m.blob));
    delete file.beforeWrite;
    const text = await p.job();
    assert.ok(text.blob && !text.edit.ready);
    assert.equal(text.edit.stored, 2 * block + 1);
    assert.deepEqual(p.requests, []);
    assert.equal((await p.job({ reference })).code, "needs_edit_download");
    assert.deepEqual(p.requests, []);
    assert.ok((await p.job(edit)).blob);
    assert.deepEqual(p.requests, ["encoder.bin2"]);
    assert.equal(digest(file.bytes), p.encoderFile);
  });
}

test("Q4 keeps its weights between edits and text, at any size and reference", async t => {
  const p = preview(fluxCompact.q4), all = p.expected.size + p.encoded.size;
  await p.job({ allowDownload: true });
  const first = await p.job({ reference: picture(64, 48), allowEditDownload: true });
  assert.deepEqual([first.reused, first.resident], [false, true], "text weights alone cannot edit");
  assert.deepEqual([p.uploads.length, new Set(p.uploads).size], [p.expected.size + all, all]);
  for (const [width, height] of sizes) for (const reference of [picture(1024, 1024), undefined, picture(640, 480)]) {
    p.shaders.length = 0;
    const result = await p.job({ width, height, reference });
    assert.deepEqual([result.error, result.reused, result.width, result.height], [undefined, true, width, height]);
    assert.equal(p.shaders.some(code => code.includes("let coord=b[t*4u+h/32u]")), !!reference, "each job uses only its own reference");
  }
  assert.equal(p.uploads.length, p.expected.size + all);
  assert.ok(p.counts().peak < 9_000_000_000);
  t.diagnostic("modeled peak " + p.counts().peak);
});

test("Q8 edits load in stages and leave nothing on the GPU", async t => {
  const p = preview(fluxCompact.q8);
  await p.job({ allowDownload: true, retain: false });
  const result = await p.job({ width: 1024, height: 1024, reference: picture(1024, 1024), allowEditDownload: true });
  assert.deepEqual([result.error, result.resident, result.pressure, p.counts().live], [undefined, false, false, 0]);
  assert.ok(p.counts().peak < 9_000_000_000);
  t.diagnostic("modeled peak " + p.counts().peak);
});

test("a reference that needs too large a GPU buffer stops before any transfer, warm or cold", async () => {
  const p = preview(fluxCompact.q4, { limit: 805306368 }), big = { width: 768, height: 1024, reference: picture(1024, 1024) };
  const refused = async () => {
    assert.match((await p.job({ ...big, allowEditDownload: true })).error, /too large for this GPU/);
    assert.deepEqual([p.requests, p.reads], [[], []]);
  };
  await refused();
  assert.ok(p.saved().values().every(f => !f.items && !f.bytes.length), "nothing was saved");
  await p.job({ allowDownload: true });
  await refused();
  assert.ok((await p.job({ ...big, width: 512, height: 512, allowEditDownload: true })).blob);
  const devices = p.devices.length;
  await refused();
  assert.equal(p.devices.length, devices);
});

for (const pack of Object.values(fluxCompact)) test(pack.id + " needs exactly the combined buffer for each size with a one-megapixel reference", async () => {
  for (const [width, height] of sizes) {
    const need = Math.max(805306368, width * height * 1024, (512 + width * height / 256 + 4096) * 9 * 3072 * 4);
    const edit = { width, height, reference: picture(1024, 1024), allowDownload: true, allowEditDownload: true };
    const small = preview(pack, { limit: need - 4 });
    assert.match((await small.job(edit)).error, need > 805306368 ? /too large for this GPU/ : /768 MiB/);
    assert.deepEqual([small.requests, small.reads, small.devices], [[], [], []]);
    const enough = preview(pack, { limit: need });
    assert.ok((await enough.job(edit)).blob);
    assert.equal(enough.devices[0].max, need);
  }
});

test("running out of GPU memory in an edit retries in stages without permission to download", async () => {
  const p = preview(fluxCompact.q4), reference = picture(64, 64);
  await p.job({ reference, allowDownload: true, allowEditDownload: true });
  const exhaust = damage => {
    const d = p.devices.at(-1);
    d.queue.submit = () => { damage?.(); d.onuncapturederror({ error: new GPUOutOfMemoryError() }); };
  };
  const consent = { reference, allowDownload: true, allowEditDownload: true };
  exhaust();
  const result = await p.job(consent);
  assert.deepEqual([result.error, result.pressure, result.resident, p.requests], [undefined, true, false, []]);
  for (const [name, code] of [["encoder", "needs_edit_download"], [describe(Buffer.alloc(9, 2)).sha256, "needs_download"]]) {
    await p.job({ reference });
    exhaust(() => { p.saved().delete(name); });
    assert.equal((await p.job(consent)).code, code);
    assert.deepEqual(p.requests, []);
    await p.job(consent);
  }
});

test("an unreadable reference reports fixed words and fetches nothing", async () => {
  const p = preview(fluxCompact.q4);
  await p.job({ allowDownload: true });
  const result = await p.job({ reference: new Blob(["x"]), allowEditDownload: true });
  assert.deepEqual(result, { code: "bad_reference", error: "Couldn’t read that picture. Try another PNG or JPEG." });
  assert.deepEqual(p.requests, []);
  assert.ok((await p.job()).blob);
});

// Both need private local files. See docs/flux-dev.md.
const packages = process.env.TOOLDRAWER_FLUX_PACKAGES;
test("the real encoder uploads every tensor intact", {
  skip: !process.env.TOOLDRAWER_FLUX_ENCODER && "needs the private encoder; set TOOLDRAWER_FLUX_ENCODER",
}, async t => {
  const { raw, path } = await openEncoder(), file = await openAsBlob(path);
  const { expected, tensors } = await verifyEncoder({ manifest: new Blob([raw]), file }, await hex(raw), shapes, original);
  const usage = globalThis.GPUBufferUsage;
  globalThis.GPUBufferUsage = { STORAGE: 128, COPY_DST: 8 };
  t.after(() => { globalThis.GPUBufferUsage = usage; });
  const device = { createBuffer: ({ size }) => ({ data: Buffer.alloc(size), destroy() {} }),
    queue: { writeBuffer: (b, at, bytes) => b.data.set(bytes, at) } };
  for (const [name, { sha256 }] of Object.entries(tensors)) {
    const b = await uploadTensor(device, { blobs: { "encoder.bin": file }, expected, tensors }, name);
    assert.equal(digest(b.data.subarray(0, tensors[name].bytes)), sha256);
  }
  assert.equal(expected.size, 108);
});

test("the preview starts without edits when the encoder is missing or wrong", {
  skip: !(packages && existsSync(packages)) && "needs the private model packages; set TOOLDRAWER_FLUX_PACKAGES",
}, async t => {
  const q4 = packages + "/q4pack/artifacts", q8 = packages + "/package/artifacts", warnings = [];
  t.mock.method(console, "warn", text => warnings.push(text));
  for (const encoder of [packages + "/none", q4]) {
    const compact = await openCompact({ q4, q8, encoder });
    assert.equal(compact.part("/flux/q4/encoder/encoder.bin?part=0"), null);
    assert.match(compact.engines.get("/flux/q4/engine.js"), /const compactEncoder = null;/);
    assert.ok(compact.part("/flux/q4/files/text.bin?part=0"));
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^Reference edits are off\. /);
});

// Problems the storage tests above exposed: a full disk, and files removed elsewhere.
for (const pack of Object.values(fluxCompact)) {
  test(pack.id + " encoder-only download respects a full disk", async () => {
    const p = preview(pack);
    assert.ok((await p.job({ allowDownload: true })).blob);
    p.ctx.navigator.storage.estimate = async () => ({ quota: 100, usage: 100 });
    // Mirror a real full disk at the first write too. Only count requests before failure.
    const dir = await p.root.getDirectoryHandle(pack.directory);
    const encoder = await dir.getDirectoryHandle("encoder", {create: true});
    await encoder.getFileHandle(p.encoderFile, {create: true});
    encoder.items.get(p.encoderFile).beforeWrite = () => { throw new DOMException("full", "QuotaExceededError"); };
    const result = await p.job({reference: picture(64,64), allowEditDownload: true});
    assert.match(result.error, /disk space/);
    assert.deepEqual(p.requests, []);
  });

  test(pack.id + " warm text reflects another tab deleting editing files", async () => {
    const p = preview(pack), other = preview(pack, {root: p.root, locks: p.locks});
    const reference = picture(64,64);
    assert.ok((await other.job({reference, allowEditDownload: true, allowDownload: true, retain: false})).blob);
    const text = await p.job();
    assert.ok(text.resident && text.edit.ready);
    const removed = await other.send({action: "remove", part: "encoder"});
    assert.ok(removed.ready && !removed.edit.ready && !p.saved().has("encoder"));
    const next = await p.job();
    const edit = await p.job({reference});
    assert.ok(next.blob);
    assert.equal(edit.code, "needs_edit_download");
    assert.deepEqual(p.requests, []);
    assert.equal(next.edit?.ready ?? false, false);
  });
}
