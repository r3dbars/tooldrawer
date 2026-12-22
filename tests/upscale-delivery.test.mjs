// The upscale worker program, with only worker globals: where its model comes
// from, what it caches and when the small model takes over.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { compactScript, UPSCALE_MODEL } from "../src/tools/compact-worker.js";

const sha = (data) => createHash("sha256").update(data).digest();
const entryOf = (data) => ({ bytes: data.length, parts: [sha(data).toString("base64")], sha256: sha(data).toString("hex") });
const R2 = "https://models.tooldrawer.app/v1/";

// Run a worker program with only worker globals: fetch resolves through self.
function run(script, { serve, cached = new Map(), heads = new Map(), secure = true }) {
  const fetched = [], posted = [], loaded = [], options = [];
  const ort = {
    env: { wasm: {} },
    Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } },
    InferenceSession: { create: async (bytes) => { loaded.push(Buffer.from(bytes)); return { run: async ({ input }) => ({ output: { data: new Float32Array(input.dims[1] === 3 ? 48 * input.dims[2] * input.dims[3] : 672 * 672) } }) }; } },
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
  // A 2 x 2 opaque image; the stand-in sessions return flat output of the right size.
  const job = { type: "upscale", input: { width: 2, height: 2, rgb: new Uint8ClampedArray(16).fill(255) } };
  return { sandbox, fetched, posted, loaded, cached, heads, job, options };
}
// A plain copy: the note comes from the worker sandbox.
const loadedNote = w => ({ ...w.posted.find(m => m.loaded) });

// Image Upscaler: the compact model through delivery, the small model as its fallback.
const UP_PINNED = "https://huggingface.co/vlad-grig/realesr-general-x4v3-onnx/resolve/0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231/onnx/model.onnx";
const SMALL = "https://huggingface.co/onnxmodelzoo/super-resolution-10/resolve/395472c4b6b92f788357237983d83fd913cfe7e3/super-resolution-10.onnx";
const smallModel = Buffer.from("small model");
// The worker program, its small model pinned to the stand-in above.
const withSmall = (script) => script.replace(JSON.stringify({ bytes: UPSCALE_MODEL.bytes, integrity: UPSCALE_MODEL.integrity,
  sha256: Buffer.from(UPSCALE_MODEL.integrity.slice(7), "base64").toString("hex") }), JSON.stringify({ bytes: smallModel.length,
  integrity: "sha256-" + sha(smallModel).toString("base64"), sha256: sha(smallModel).toString("hex") }));
function upscaleRun(serve, { cached, secure } = {}) {
  const weights = Buffer.from("stand-in compact upscale weights ".repeat(4));
  const models = { "realesr-general-x4v3": { revision: "0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231", repo: "vlad-grig/realesr-general-x4v3-onnx", files: { "onnx/model.onnx": entryOf(weights) } } };
  const w = run(withSmall(compactScript("upscale", models)), { serve: url => serve(url, weights), cached, secure });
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
  const up = upscaleRun((url, weights) => {
    if (url === SMALL) return new Response(smallModel);
    // Every copy of the compact file is altered.
    const bad = Buffer.from(weights);
    bad[0] ^= 1;
    return new Response(url.startsWith(R2) || url === UP_PINNED ? bad : null, { status: 200 });
  });
  await up.w.sandbox.onmessage({ data: up.w.job });
  assert.deepEqual(up.w.loaded, [smallModel], "the altered compact file never reaches a session");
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

test("without Web Crypto the upscale worker fetches the pinned file directly, with its integrity", async () => {
  const up = upscaleRun((url, weights) => new Response(url === UP_PINNED ? weights : null, { status: url === UP_PINNED ? 200 : 404 }), { secure: false });
  await up.w.sandbox.onmessage({ data: up.w.job });
  assert.deepEqual(up.w.fetched, [UP_PINNED]);
  assert.equal(up.w.options[0].integrity, "sha256-" + sha(up.weights).toString("base64"));
  assert.deepEqual(up.w.loaded, [up.weights]);

  // A short copy is never cached or loaded; the small model takes over.
  const short = upscaleRun((url, weights) => new Response(url === SMALL ? smallModel : weights.subarray(1)), { secure: false });
  await short.w.sandbox.onmessage({ data: short.w.job });
  assert.deepEqual(short.w.loaded, [smallModel]);
  assert.deepEqual([...short.w.cached.keys()], [SMALL]);
  assert.equal(short.w.posted.at(-1).result.fallback, true);
});

test("a cached copy that fails its size or checksum is deleted and downloaded again", async () => {
  for (const damage of [(b) => Buffer.from(b).fill(1, 0, 4), (b) => b.subarray(1)]) {
    const up = upscaleRun((url, weights) => new Response(url.startsWith(R2) ? weights : null, { status: url.startsWith(R2) ? 200 : 404 }));
    up.w.cached.set(UP_PINNED, damage(up.weights));
    // Preparing loads only verified cached weights, so it removes the bad copy.
    await up.w.sandbox.onmessage({ data: { type: "upscale", prepare: true } });
    assert.deepEqual(up.w.loaded, []);
    assert.equal(up.w.cached.size, 0);
    await up.w.sandbox.onmessage({ data: up.w.job });
    assert.deepEqual(up.w.fetched, [R2 + up.file.sha256 + ".bin"]);
    assert.deepEqual(up.w.loaded, [up.weights]);
    assert.deepEqual(up.w.cached.get(UP_PINNED), up.weights);
    assert.equal(up.w.posted.find((m) => m.loaded).cache, false);
  }
});

test("the small model is always checked, and one brief failure is retried", async () => {
  const none = () => new Response(null, { status: 404 });
  const quick = (w) => ({ ...w.job, input: { ...w.job.input, quick: true } });
  const altered = upscaleRun((url) => url === SMALL ? new Response(Buffer.from("smell model")) : none());
  // The mock fetch does not check integrity, so make sure the worker asks the browser to.
  await altered.w.sandbox.onmessage({ data: quick(altered.w) });
  assert.equal(altered.w.options.at(-1).integrity, "sha256-" + sha(smallModel).toString("base64"));
  let calls = 0;
  const flaky = upscaleRun((url) => url === SMALL && calls++ ? new Response(smallModel) : new Response(null, { status: 503 }));
  await flaky.w.sandbox.onmessage({ data: quick(flaky.w) });
  assert.deepEqual(flaky.w.fetched, [SMALL, SMALL]);
  assert.equal(flaky.w.posted.at(-1).result.model, "quick");
  // A saved copy with the wrong bytes is dropped and downloaded again.
  const saved = upscaleRun((url) => url === SMALL ? new Response(smallModel) : none());
  saved.w.cached.set(SMALL, Buffer.from("smell model"));
  await saved.w.sandbox.onmessage({ data: quick(saved.w) });
  assert.deepEqual(saved.w.loaded, [smallModel]);
  assert.deepEqual({ ...saved.w.posted.find(m => m.recovered).recovered }, { stage: "model_verify", code: "hash_mismatch", name: "Error" });
});
