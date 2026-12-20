import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { runInNewContext } from "node:vm";
import { compactScript, compactWorker } from "../src/tools/compact-worker.js";

const sha = (data) => createHash("sha256").update(data).digest();
const entryOf = (data) => ({ bytes: data.length, parts: [sha(data).toString("base64")], sha256: sha(data).toString("hex") });
const R2 = "https://models.tooldrawer.app/v1/";
const PINNED = "https://huggingface.co/andraniksargsyan/migan/resolve/406830d0fa60666da0071c342ad2fbc8f30c5c64/migan_pipeline_v2.onnx";

// A small stand-in model: a header, 256 float weights and a trailer. Its compact
// form stores the weights as fp16 (exact for these values), like the erase file.
function fixture() {
  const head = Buffer.from("synthetic graph header ".repeat(3)), tail = Buffer.from("trailer");
  const weights = new Float32Array(256).map((_, i) => (i - 128) / 64);
  const original = Buffer.concat([head, Buffer.from(weights.buffer), tail]);
  const half = new Uint16Array(256).map((_, i) => {
    const v = (i - 128) / 64;
    if (v === 0) return 0;
    const e = Math.floor(Math.log2(Math.abs(v)));
    return (v < 0 ? 0x8000 : 0) | ((e + 15) << 10) | Math.round((Math.abs(v) / 2 ** e - 1) * 1024);
  });
  const skel = Buffer.concat([head, tail]);
  const json = Buffer.from(JSON.stringify({ v: 1, onnx: original.length, skel: skel.length, side: 512, words: 0, t: [[1, head.length, 256, 0]] }));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(json.length);
  const meta = deflateRawSync(Buffer.concat([len, json, skel, Buffer.from(half.buffer)]));
  const ml = Buffer.alloc(4);
  ml.writeUInt32LE(meta.length);
  const compact = Buffer.concat([Buffer.from("TDK1"), ml, meta]);
  const file = { ...entryOf(original), compact: { ...entryOf(compact), decoded: sha(original).toString("hex") } };
  return { original, compact, models: { migan: { revision: "406830d0fa60666da0071c342ad2fbc8f30c5c64", repo: "andraniksargsyan/migan", files: { "migan_pipeline_v2.onnx": file } } } };
}

// Run a worker program with only worker globals: fetch resolves through self.
function run(script, { serve, cached = new Map(), heads = new Map(), secure = true }) {
  const fetched = [], posted = [], loaded = [], options = [];
  const ort = {
    env: { wasm: {} },
    Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } },
    InferenceSession: { create: async (bytes) => { loaded.push(Buffer.from(bytes)); return { run: async () => ({ result: { data: new Uint8Array(3) } }) }; } },
  };
  const sandbox = {
    fetch: async (url, opts) => { fetched.push(String(url)); options.push(opts); return serve(String(url)); },
    postMessage: (message) => posted.push(message),
    caches: { open: async () => ({
      match: async (url) => (cached.has(url) ? new Response(cached.get(url), { headers: heads.get(url) ?? {} }) : undefined),
      put: async (url, response) => {
        heads.set(url, Object.fromEntries(response.headers));
        cached.set(url, Buffer.from(await response.arrayBuffer()));
      },
      keys: async (url) => (cached.has(url) ? [url] : []),
      delete: async (url) => cached.delete(url),
    }) },
    crypto: secure ? globalThis.crypto : {},
    __imports: async () => ort,
    Response, Headers, Blob, ReadableStream, DecompressionStream, TextDecoder, performance, btoa,
    AbortController, setTimeout, clearTimeout, Uint8Array, Uint16Array, Uint32Array, Float32Array, Float64Array,
  };
  sandbox.self = sandbox;
  runInNewContext(script.replace(/await import\([^)]+\)/g, "await __imports()"), sandbox);
  const job = { type: "erase", input: { width: 1, height: 1, rgb: new Uint8ClampedArray(4), mask: new Uint8Array(1) } };
  return { sandbox, fetched, posted, loaded, cached, heads, job, options };
}
// A plain copy: the note comes from the worker sandbox.
const loadedNote = w => ({ ...w.posted.find(m => m.loaded) });

test("compact tools without a delivery entry keep the plain pinned worker", () => {
  const plain = "(" + compactWorker.toString() + ")()";
  assert.equal(compactScript("erase", null), plain);
  assert.equal(compactScript("erase", { "ormbg-ONNX": {} }), plain);
  assert.equal(compactScript("trace", fixture().models), plain);
});

test("erase downloads the compact file, decodes it and caches it under the pinned URL", async () => {
  const { original, compact, models } = fixture();
  const file = models.migan.files["migan_pipeline_v2.onnx"];
  const w = run(compactScript("erase", models), {
    serve: (url) => (url === R2 + file.compact.sha256 + ".bin" ? new Response(compact) : new Response(null, { status: 404 })),
  });
  await w.sandbox.onmessage({ data: { type: "erase", prepare: true } });
  assert.deepEqual(w.fetched, [], "preparing never downloads");
  await w.sandbox.onmessage({ data: w.job });
  assert.deepEqual(w.fetched, [R2 + file.compact.sha256 + ".bin"]);
  assert.deepEqual(w.loaded, [original], "the session gets the verified decoded file");
  assert.deepEqual([...w.cached.keys()], [PINNED]);
  assert.ok(w.posted.at(-1).result);
  // Telemetry: the page labels this load `compact`, and the cache entry remembers it.
  assert.deepEqual(loadedNote(w), { loaded: true, cache: false, compact: true });
  assert.equal(w.heads.get(PINNED)["x-tooldrawer-variant"], "compact");

  // A returning visitor's cached weights still load with no download.
  const again = run(compactScript("erase", models), { serve: () => assert.fail("no download"), cached: w.cached, heads: w.heads });
  await again.sandbox.onmessage({ data: again.job });
  assert.deepEqual(again.loaded, [original]);
  assert.deepEqual(loadedNote(again), { loaded: true, cache: true, compact: true });
});

test("erase reports the original file, and an older cache entry is hashed to tell which file it holds", async () => {
  const { original, models } = fixture();
  // Lossy compact weights: the decoded digest is not the original file's.
  models.migan.files["migan_pipeline_v2.onnx"].compact.decoded = "0".repeat(64);
  const file = models.migan.files["migan_pipeline_v2.onnx"];
  const w = run(compactScript("erase", models), {
    serve: (url) => (url === R2 + file.sha256 + ".bin" ? new Response(original) : new Response(null, { status: 503 })),
  });
  await w.sandbox.onmessage({ data: w.job });
  assert.deepEqual(w.loaded, [original]);
  assert.equal(loadedNote(w).compact, false);
  assert.equal(w.heads.get(PINNED)["x-tooldrawer-variant"], "original");
  // An entry saved by an older build has no variant header.
  const legacy = run(compactScript("erase", models), { serve: () => assert.fail("no download"), cached: new Map([[PINNED, original]]) });
  await legacy.sandbox.onmessage({ data: legacy.job });
  assert.deepEqual(legacy.loaded, [original]);
  assert.deepEqual(loadedNote(legacy), { loaded: true, cache: true, compact: false });
});

test("a bad compact file falls back to the original mirror, then the pinned source", async () => {
  const { original, compact, models } = fixture();
  const file = models.migan.files["migan_pipeline_v2.onnx"];
  const corrupt = Buffer.from(compact);
  corrupt[corrupt.length - 1] ^= 1;
  const w = run(compactScript("erase", models), {
    serve: (url) => new Response(url.includes(file.compact.sha256) ? corrupt : url === PINNED ? original : null, { status: url.startsWith(R2 + file.sha256) ? 503 : 200 }),
  });
  await w.sandbox.onmessage({ data: w.job });
  assert.deepEqual(w.fetched, [R2 + file.compact.sha256 + ".bin", R2 + file.sha256 + ".bin", PINNED]);
  assert.deepEqual(w.loaded, [original]);
});

test("without Web Crypto the erase worker fetches the pinned file directly, with its integrity", async () => {
  const { original, models } = fixture();
  const w = run(compactScript("erase", models), { secure: false, serve: () => new Response(original) });
  await w.sandbox.onmessage({ data: w.job });
  assert.deepEqual(w.fetched, [PINNED]);
  assert.equal(w.options[0].integrity, "sha256-" + sha(original).toString("base64"));
  assert.deepEqual(w.loaded, [original]);

  // A short copy is never cached or loaded.
  const short = run(compactScript("erase", models), { secure: false, serve: () => new Response(original.subarray(1)) });
  await short.sandbox.onmessage({ data: short.job });
  assert.deepEqual(short.loaded, []);
  assert.equal(short.cached.size, 0);
  assert.match(short.posted.at(-1).error, /Download/);
});

test("a cached copy that fails its size or checksum is deleted and downloaded again", async () => {
  const { original, compact, models } = fixture();
  const file = models.migan.files["migan_pipeline_v2.onnx"];
  const serve = (url) => (url === R2 + file.compact.sha256 + ".bin" ? new Response(compact) : new Response(null, { status: 404 }));
  for (const bad of [Buffer.from(original).fill(1, 0, 4), original.subarray(1)]) {
    const w = run(compactScript("erase", models), { serve, cached: new Map([[PINNED, bad]]) });
    // Preparing loads only verified cached weights, so it removes the bad copy.
    await w.sandbox.onmessage({ data: { type: "erase", prepare: true } });
    assert.deepEqual(w.loaded, []);
    assert.equal(w.cached.size, 0);
    await w.sandbox.onmessage({ data: w.job });
    assert.deepEqual(w.fetched, [R2 + file.compact.sha256 + ".bin"]);
    assert.deepEqual(w.loaded, [original]);
    assert.deepEqual(w.cached.get(PINNED), original);
    assert.equal(w.posted.find((m) => m.loaded).cache, false);
  }
});

test("manifest pins the compact Erase file and its decoded hash", async () => {
  const { default: lock } = await import("../src/tools/model-files.json", { with: { type: "json" } });
  const erase = lock.migan.files["migan_pipeline_v2.onnx"], { compact } = erase;
  assert.equal(lock.migan.repo + "@" + lock.migan.revision, "andraniksargsyan/migan@406830d0fa60666da0071c342ad2fbc8f30c5c64");
  assert.equal(erase.sha256, "6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b");
  assert.equal(erase.bytes, 28079181);
  assert.equal(compact.sha256, "0fd6231ad2d293d1032fa054679e14f9e930ec73ce810e91e7d0dcbfb36eb00e");
  assert.equal(compact.decoded, "3649207bbf6108c4f1b01d53ac6a8687b4cb380b1b91c36ffc888262e6ab4d4e");
  assert.deepEqual(Object.keys(compact).sort(), ["bytes", "decoded", "parts", "sha256"]);
  assert.notEqual(compact.decoded, erase.sha256, "decoded weights are lossy, so never the original hash");
  assert.equal(compact.parts.length, Math.ceil(compact.bytes / 4194304));
  assert.equal(erase.parts.length, Math.ceil(erase.bytes / 4194304));
  assert.ok(compact.bytes < erase.bytes * 0.85);
  // Cutout keeps its original file until a compact copy is approved.
  assert.equal(lock["ormbg-ONNX"].files["onnx/model_quantized.onnx"].compact, undefined);
});

// Image Upscaler: the compact model through delivery, the small model as its fallback.
const UP_PINNED = "https://huggingface.co/vlad-grig/realesr-general-x4v3-onnx/resolve/0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231/onnx/model.onnx";
const SMALL = "https://huggingface.co/onnxmodelzoo/super-resolution-10/resolve/395472c4b6b92f788357237983d83fd913cfe7e3/super-resolution-10.onnx";
function upscaleRun(serve, cached) {
  const weights = Buffer.from("stand-in compact upscale weights ".repeat(4));
  const models = { "realesr-general-x4v3": { revision: "0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231", repo: "vlad-grig/realesr-general-x4v3-onnx", files: { "onnx/model.onnx": entryOf(weights) } } };
  const w = run(compactScript("upscale", models), { serve: url => serve(url, weights), cached });
  // A 2 x 2 opaque image; the stand-in sessions return flat output of the right size.
  w.job = { type: "upscale", input: { width: 2, height: 2, rgb: new Uint8ClampedArray(16).fill(255) } };
  const create = w.sandbox.__imports;
  w.sandbox.__imports = async () => {
    const ort = await create();
    ort.InferenceSession.create = async (bytes) => {
      w.loaded.push(Buffer.from(bytes));
      return { run: async ({ input }) => ({ output: { data: new Float32Array(input.dims[1] === 3 ? 48 * input.dims[2] * input.dims[3] : 672 * 672) } }) };
    };
    return ort;
  };
  return { w, weights, file: models["realesr-general-x4v3"].files["onnx/model.onnx"] };
}

test("upscale loads the compact model from the mirror, then its pinned source", async () => {
  let up = upscaleRun((url, weights) => new Response(url.startsWith(R2) ? weights : null, { status: url.startsWith(R2) ? 200 : 404 }));
  await up.w.sandbox.onmessage({ data: { type: "upscale", prepare: true } });
  assert.deepEqual(up.w.fetched, [], "preparing never downloads");
  await up.w.sandbox.onmessage({ data: up.w.job });
  assert.deepEqual(up.w.fetched, [R2 + up.file.sha256 + ".bin"]);
  assert.deepEqual(up.w.loaded, [up.weights]);
  assert.deepEqual([up.w.posted.at(-1).result.model, up.w.posted.at(-1).result.backend], ["enhance", "wasm"]);
  assert.equal(up.w.posted.filter(m => m.loaded).length, 1);
  // A second job in the same worker is warm: no loading status, no load mark.
  const before = up.w.posted.length;
  await up.w.sandbox.onmessage({ data: up.w.job });
  const later = up.w.posted.slice(before);
  assert.deepEqual(later.filter(m => m.loaded || /^Loading/.test(m.status ?? "")), []);
  assert.equal(later.at(-1).result.model, "enhance");

  // Not on the mirror yet: the pinned source serves the same verified bytes.
  up = upscaleRun((url, weights) => new Response(url === UP_PINNED ? weights : null, { status: url === UP_PINNED ? 200 : 404 }));
  await up.w.sandbox.onmessage({ data: up.w.job });
  assert.deepEqual(up.w.fetched, [R2 + up.file.sha256 + ".bin", UP_PINNED]);
  assert.deepEqual(up.w.loaded, [up.weights]);
  assert.equal(up.w.posted.at(-1).result.model, "enhance");
  assert.equal(up.w.posted.find(m => m.loaded).fallback_reason, "mirror_http_4xx");
});

test("upscale falls back to the small model when no copy of the compact one verifies", async () => {
  const small = Buffer.from("small model");
  const up = upscaleRun((url, weights) => {
    if (url === SMALL) return new Response(small);
    // Every copy of the compact file is altered.
    const bad = Buffer.from(weights);
    bad[0] ^= 1;
    return new Response(url.startsWith(R2) || url === UP_PINNED ? bad : null, { status: 200 });
  });
  await up.w.sandbox.onmessage({ data: up.w.job });
  assert.deepEqual(up.w.loaded, [small], "the altered compact file never reaches a session");
  const { result } = up.w.posted.at(-1);
  assert.deepEqual([result.model, result.backend, result.fallback], ["quick", "wasm", true]);
  assert.equal(result.pixels.length, 2 * 2 * 9);
});

test("upscale reports a prepared cache hit once and keeps the session for the job", async () => {
  const { w, weights } = upscaleRun(() => assert.fail("unexpected download"));
  w.cached.set(UP_PINNED, weights);
  await w.sandbox.onmessage({ data: { type: "upscale", prepare: true } });
  assert.deepEqual(loadedNote(w), { prepare: true, loaded: true });
  await w.sandbox.onmessage({ data: w.job });
  assert.equal(w.posted.at(-1).result.model, "enhance");
  assert.equal(w.posted.filter(m => m.loaded).length, 1);
  assert.equal(w.loaded.length, 1);
});
