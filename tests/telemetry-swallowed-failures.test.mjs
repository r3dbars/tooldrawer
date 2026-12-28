// Failures that used to vanish or look like a 120-second stall now report
// themselves: a broken prewarm, a cache write that fails every visit, a reply
// a worker cannot send and a lost WebGPU device. Fixed codes and stages only.
import test from "node:test";
import assert from "node:assert/strict";
import { claim, release } from "../src/tools/warm.js";
import { infer, prepareModel } from "../src/tools/inference.js";
import { createHash } from "node:crypto";
import { cachedModel } from "../src/tools/cached-model.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { createRuntime } from "../src/tools/engine-runtime.js";
import { createEngine } from "../src/tools/engine.js";
import { kittenRuntime } from "../src/tools/kitten.js";
import { phononRuntime } from "../src/tools/phonon.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import modelFiles from "../src/tools/model-files.json" with { type: "json" };

const tick = () => new Promise((r) => setTimeout(r, 0));

function capture(t) {
  const entries = [];
  const stop = onDiagnostic((e) => entries.push(e));
  t.after(stop);
  return {
    entries,
    loads: () => entries.filter((e) => e.event === "model_load"),
    errors: () => entries.filter((e) => e.event === "error"),
  };
}

// A worker with handlers and listeners, as a page sees it.
class FakeWorker extends EventTarget {
  constructor() { super(); this.sent = []; this.terminated = false; }
  postMessage(message) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  // The worker posts `data` to the page.
  reply(data) {
    this.onmessage?.({ data });
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

// prepareModel spawns a real Worker from a blob. Stand in for both.
function workers(t) {
  const made = [];
  const restore = { Worker: globalThis.Worker, url: URL.createObjectURL, revoke: URL.revokeObjectURL };
  globalThis.Worker = class extends FakeWorker { constructor() { super(); made.push(this); } };
  URL.createObjectURL = () => "blob:synthetic";
  URL.revokeObjectURL = () => {};
  t.after(() => {
    globalThis.Worker = restore.Worker;
    URL.createObjectURL = restore.url;
    URL.revokeObjectURL = restore.revoke;
  });
  return made;
}

test("a prewarm whose session fails is one model_load failure at its stage, and the next job gets a fresh worker", async (t) => {
  const log = capture(t);
  const made = workers(t);
  prepareModel("upscale", "upscale");
  await tick();
  const [worker] = made;
  assert.deepEqual(worker.sent, [{ type: "upscale", prepare: true }]);
  // Before: this message reached `onmessage = null` and was dropped.
  worker.reply({ prepare: true, errorName: "RangeError", errorStage: "model_session",
    error: "WebAssembly.Memory(): could not allocate memory for /Users/avery/photo.png" });
  const failed = log.loads().find((e) => e.action === "failed");
  assert.ok(failed, "the prepared load is timed");
  assert.deepEqual([failed.fields.tool, failed.fields.model_id, failed.fields.backend, failed.fields.err_code],
    ["upscale", "upscale", "wasm", "wasm_memory"]);
  assert.equal(failed.fields.runtime, "ort-1-23-2", "labels name the file that ran");
  const start = log.loads().find((e) => e.action === "start");
  assert.equal(start.fields.load, failed.fields.load, "one load ID");
  const [error] = log.errors();
  assert.equal(error.action, "model_session");
  assert.deepEqual([error.fields.tool, error.fields.model_id, error.fields.fallback, error.fields.err_code],
    ["upscale", "upscale", true, "wasm_memory"]);
  assert.doesNotMatch(JSON.stringify(log.entries.map((e) => ({ ...e, fields: { ...e.fields, err_msg: undefined } }))), /avery|photo/);
  // The broken worker is gone, so a job starts a fresh one instead of
  // stalling on it for 120 seconds.
  assert.equal(worker.terminated, true);
  assert.equal(claim("upscale"), undefined);
  assert.ok(!log.errors().some((e) => e.fields.err_code === "stalled"));
  release("upscale");
});

test("a prepared load is timed as a cache hit, and the first job result marks first_infer", async (t) => {
  const log = capture(t);
  const made = workers(t);
  prepareModel("cutout", "cutout");
  await tick();
  const [worker] = made;
  worker.reply({ prepare: true, loaded: true });
  assert.deepEqual(log.loads().map((e) => e.action), ["start", "cache_hit", "session_created", "ready"]);
  const ready = log.loads().at(-1).fields;
  assert.deepEqual([ready.tool, ready.backend, ready.cache, ready.model_variant], ["cutout", "wasm", true, "q8"]);
  assert.equal(typeof ready.session_ms, "number");
  // A job claims the prepared worker; its first result times the first inference.
  const ctx = { signal: new AbortController().signal, status() {}, tool: { id: "cutout" } };
  const job = infer({ ...ctx }, "cutout", new Uint8Array(4));
  await tick();
  worker.reply({ result: "done" });
  assert.equal(await job, "done");
  const first = log.loads().filter((e) => e.action === "first_infer");
  assert.equal(first.length, 1);
  assert.equal(first[0].fields.load, ready.load);
  release("cutout");
});

test("a prewarm that found nothing cached sends nothing, and a parked crash names its tool and model", async (t) => {
  const log = capture(t);
  const made = workers(t);
  prepareModel("upscale", "upscale");
  await tick();
  const [worker] = made;
  // The worker posts nothing for an empty cache (compactWorker below).
  assert.equal(log.entries.length, 0);
  worker.onerror({ preventDefault() {}, message: "Uncaught Error at blob:https://example.test/1" });
  const [crash] = log.errors();
  assert.equal(crash.action, "worker");
  assert.deepEqual([crash.fields.err_code, crash.fields.tool, crash.fields.model_id, crash.fields.fallback],
    ["worker_crashed", "upscale", "upscale", true]);
  assert.equal(worker.terminated, true);
  release("upscale");
});

// Run a serialized worker with mocked imports, cache and network.
const SAVED = new Uint8Array([1, 2, 3]);
const MODEL = { url: "https://example.test/model.onnx", bytes: SAVED.length,
  integrity: "sha256-" + createHash("sha256").update(SAVED).digest("base64") };
function harness(fn, imports, { cache }) {
  // cachedModel reads the global, as it would inside a worker.
  globalThis.caches = { open: async () => cache };
  const posted = [], self = {};
  self.postMessage = (message) => posted.push(message);
  const enlargeTiles = async (inp, ort, sess) => {
    await sess.run(inp);
    return new Uint8ClampedArray(16);
  };
  const source = fn.toString().replace(/await import\([^)]+\)/g, "await __imports()");
  new Function("__imports", "self", "caches", "fetch", "crypto", "Response", "enlargeTiles", "model", "cachedModel", "return (" + source + ")(model, cachedModel, enlargeTiles)")(
    async () => imports, self, { open: async () => cache },
    async () => new Response(new Uint8Array([1, 2, 3])), globalThis.crypto, Response, enlargeTiles, MODEL, cachedModel);
  return { self, posted };
}
const ort = (create) => ({
  env: { wasm: {} },
  Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } },
  InferenceSession: { create },
});
const session = async () => ({ run: async () => ({ output: { data: new Float32Array(4) } }) });
const input = { width: 2, height: 2, rgb: new Uint8ClampedArray(16).fill(9) };

test("an image worker says when its cache write fails, once, and still returns the result", async () => {
  const cache = {
    match: async () => undefined,
    put: async () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); },
  };
  const w = harness(compactWorker, ort(session), { cache });
  await w.self.onmessage({ data: { type: "upscale", input } });
  await w.self.onmessage({ data: { type: "upscale", input } });
  assert.deepEqual(w.posted.filter((m) => m.recovered), [{ recovered: { stage: "model_cache", code: "quota_exceeded", name: "QuotaExceededError" } }]);
  assert.ok(w.posted.some((m) => m.result), "the job still finishes");
});

test("an image worker reports a prepare that fails in the session, not one that found nothing cached", async () => {
  // Nothing cached: nothing posted.
  const empty = harness(compactWorker, ort(session), { cache: { match: async () => undefined, put: async () => {} } });
  await empty.self.onmessage({ data: { type: "upscale", prepare: true } });
  assert.deepEqual(empty.posted, []);
  // Cached, but the session cannot start: a prepare failure at model_session.
  const broken = harness(compactWorker, ort(async () => { throw new RangeError("could not allocate memory"); }),
    { cache: { match: async () => new Response(SAVED), put: async () => {} } });
  await broken.self.onmessage({ data: { type: "upscale", prepare: true } });
  assert.equal(broken.posted.length, 1);
  assert.deepEqual([broken.posted[0].prepare, broken.posted[0].errorStage, broken.posted[0].errorName], [true, "model_session", "RangeError"]);
  // A ready prepare says so.
  const ready = harness(compactWorker, ort(session), { cache: { match: async () => new Response(SAVED), put: async () => {} } });
  await ready.self.onmessage({ data: { type: "upscale", prepare: true } });
  assert.deepEqual(ready.posted, [{ prepare: true, loaded: true, cache: true }]);
});

test("a cache note from a job's worker is a model_cache recovery, not the job's result", async (t) => {
  const log = capture(t);
  const made = workers(t);
  const ctx = { signal: new AbortController().signal, status() {}, tool: { id: "upscale" } };
  const job = infer(ctx, "upscale", new Uint8Array(4));
  await tick();
  const worker = made.at(-1);
  worker.reply({ status: "Loading the local model…" });
  worker.reply({ recovered: { stage: "model_cache", code: "quota_exceeded", name: "QuotaExceededError" } });
  worker.reply({ loaded: true, cache: false });
  worker.reply({ result: "upscaled" });
  assert.equal(await job, "upscaled");
  const errors = log.errors();
  assert.equal(errors.length, 1);
  assert.deepEqual([errors[0].action, errors[0].fields.err_code, errors[0].fields.err_name, errors[0].fields.fallback, errors[0].fields.tool],
    ["model_cache", "quota_exceeded", "QuotaExceededError", true, "upscale"]);
});

test("a reply the worker cannot send fails the job at once with worker_failed", async (t) => {
  const log = capture(t);
  const made = workers(t);
  const ctx = { signal: new AbortController().signal, status() {}, tool: { id: "upscale" } };
  const job = infer(ctx, "upscale", new Uint8Array(4));
  for (let i = 0; i < 50 && !made.length; i++) await tick();
  const worker = made.at(-1);
  const began = Date.now();
  worker.onmessageerror(new MessageEvent("messageerror"));
  const error = await job.then(() => assert.fail("resolved"), (e) => e);
  assert.ok(Date.now() - began < 1000, "no 120-second stall");
  assert.deepEqual([error.code, error.stage], ["worker_failed", "worker"]);
  const reported = log.errors().filter((e) => e.fields.err_code === "worker_failed");
  assert.equal(reported.length, 1);
  assert.equal(reported[0].action, "worker");
  assert.equal(reported[0].fields.err_name, "DataCloneError");
});

// createRuntime's own source with a stand-in library, as in a worker.
function runtime({ lib, put, start = null, files = modelFiles, cache, locks }) {
  class WorkerGlobalScope {}
  const scope = Object.assign(new WorkerGlobalScope(), { crossOriginIsolated: false });
  class Cache {}
  Cache.prototype.put = put ?? (async () => {});
  let device;
  class GPUAdapter {}
  GPUAdapter.prototype.requestDevice = async function () {
    let lose;
    device = { lost: new Promise((r) => { lose = r; }), destroy: () => lose({ reason: "destroyed", message: "" }) };
    return device;
  };
  const caches = { open: async () => cache ?? { match: async () => undefined, delete: async () => {} } };
  const source = createRuntime.toString().replace(/await import\((?:[^()]|\([^()]*\))*\)/g, "await __imports()");
  const run = new Function("__imports", "self", "WorkerGlobalScope", "Cache", "GPUAdapter", "caches", "navigator",
    "return (" + source + ")")(async () => lib, scope, WorkerGlobalScope, Cache, GPUAdapter, caches, { locks })(
    files, start, (audio, rate) => ({ audio, rate }), null, {});
  return { run, device: () => device, GPUAdapter, Cache };
}
const kokoro = (generate, { put, hang } = {}) => ({
  env: {},
  KokoroTTS: {
    async from_pretrained(id, options) {
      // The library asks for a device, saves the weights and opens the session.
      await new GPUAdapterRef.current().requestDevice();
      if (put) await new CacheRef.current().put("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx", new Response("x"));
      if (hang) await new Promise(() => {});
      options.progress_callback({ status: "done", file: "onnx/model.onnx" });
      return { generate };
    },
  },
});
const GPUAdapterRef = {}, CacheRef = {};

test("a WebGPU device lost while the model runs fails the job at model_infer with webgpu_device_lost", async () => {
  const notes = [];
  const r = runtime({ lib: kokoro(() => new Promise(() => {})) });
  GPUAdapterRef.current = r.GPUAdapter;
  CacheRef.current = r.Cache;
  const job = r.run({ kind: "voice", gpu: true, input: { text: "Hello.", voice: "af_heart" } }, () => {}, () => true, (n) => notes.push(n));
  for (let i = 0; i < 20 && !r.device(); i++) await tick();
  await tick();
  // Before: generate() never returned and the job waited out the engine's stall timer.
  r.device().destroy();
  const error = await job.then(() => assert.fail("resolved"), (e) => e);
  assert.deepEqual([error.code, error.stage], ["webgpu_device_lost", "model_infer"]);
});

test("a WebGPU device lost while the session loads fails the load at model_session", async () => {
  const r = runtime({ lib: kokoro(async () => ({}), { hang: true }) });
  GPUAdapterRef.current = r.GPUAdapter;
  CacheRef.current = r.Cache;
  const job = r.run({ kind: "voice", gpu: true, input: { text: "Hello.", voice: "af_heart" } }, () => {}, () => true, () => {});
  for (let i = 0; i < 20 && !r.device(); i++) await tick();
  r.device().destroy();
  const error = await job.then(() => assert.fail("resolved"), (e) => e);
  assert.deepEqual([error.code, error.stage], ["webgpu_device_lost", "model_session"]);
});

test("a Kokoro ONNX weights write that fails is noted once as a model_cache recovery", async () => {
  const notes = [];
  const r = runtime({
    lib: kokoro(async () => ({ audio: new Float32Array(1), sampling_rate: 24000 }), { put: true }),
    put: async () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); },
  });
  GPUAdapterRef.current = r.GPUAdapter;
  CacheRef.current = r.Cache;
  const out = await r.run({ kind: "voice", gpu: false, input: { text: "Hello.", voice: "af_heart" } }, () => {}, () => true, (n) => notes.push(n));
  assert.ok(out.audio, "the voice still speaks");
  const errors = notes.filter((n) => n.kind === "error");
  assert.deepEqual(errors.map((n) => [n.stage, n.err.code, n.err.name, n.fields.fallback]),
    [["model_cache", "quota_exceeded", "QuotaExceededError", true]]);
});

test("Kokoro rechecks damaged voice data before deleting a different tab's repair", async () => {
  const voice = Uint8Array.of(3, 1, 4, 1);
  const pin = { parts: [createHash("sha256").update(voice).digest("base64")] };
  const files = { "Kokoro-82M-v1.0-ONNX": { files: { "voices/demo.bin": pin } } };
  for (const state of ["repaired", "damaged", "denied"]) {
    let held = false, deleted = false, requested;
    const locks = { async request(name, options, work) {
      requested = name;
      if (state === "denied") throw new DOMException("Blocked", "SecurityError");
      held = true;
      try { return await work(); } finally { held = false; }
    } };
    const cache = {
      async match() {
        return new Response(held && state === "repaired" ? voice : voice.with(0, 7));
      },
      async delete() { deleted = true; },
    };
    const lib = { KokoroTTS: { from_pretrained: async () => ({
      generate: async () => ({ audio: new Float32Array(1), sampling_rate: 24000 }),
    }) } };
    const { run } = runtime({ lib, cache, files, locks });
    await run({ kind: "voice", gpu: false, input: { text: "Hello.", voice: "demo" } }, () => {});
    assert.equal(requested, "tooldrawer:sha256-" + pin.parts[0]);
    assert.equal(deleted, state !== "repaired");
  }
});

// Kitten and Phonon reach the worker as text. Run that text with eight bytes for each pinned file.
const refuse = (name) => async () => { throw new DOMException("Not today", name); };
const empty = { match: async () => undefined, put: async () => {}, delete: async () => true };
const roomFor = (fits) => async () => ({ ...empty, put: async (url) => { if (!fits(url)) throw new DOMException("Not today", "QuotaExceededError"); } });
const { weights, tokenizer, config } = phononRuntime().phononAssets();
const voiceFiles = [
  ["kitten", kittenRuntime, kittenRuntime().kittenAssets().map(([url, sha256]) => ({ url, sha256 }))],
  ["phonon", phononRuntime, [weights, tokenizer, config]],
];
function voiceFixture(runtime, files) {
  const served = new Map(files.map((file, i) => [file.url, new Uint8Array(8).fill(i)]));
  let source = runtime.toString().replace(/\bimport\(/g, "__import(");
  for (const { url, sha256, bytes } of files) {
    source = source.replaceAll(sha256, createHash("sha256").update(served.get(url)).digest("hex"));
    if (bytes) source = source.replaceAll(String(bytes), "8");
  }
  const library = { env: { wasm: {} }, Tensor: class {}, InferenceSession: { create: async () => ({ outputNames: [] }) },
    default: async () => {}, Model: { load: async () => ({ sample_rate: () => 24000 }) } };
  return { served, source, library };
}

for (const [name, runtime, files] of voiceFiles) test(`${name} reuses another tab's repair before going online`, async () => {
  const { served, source, library } = voiceFixture(runtime, files);
  const saved = new Map(served), stale = new Set(served.keys()), notes = [], fetched = [];
  const open = async () => ({
    match: async url => {
      const data = saved.get(url);
      return data && new Response(stale.delete(url) ? data.with(0, 99) : data);
    },
    delete: async url => saved.delete(url),
    put: async () => { throw Error("Unexpected write"); },
  });
  const offline = async url => { fetched.push(url); return new Response(null, { status: 403 }); };
  const engine = new Function("__import", "fetch", "caches", "return (" + source + ")")(async () => library, offline, { open })(true, n => notes.push(n));
  await engine[name]();
  assert.deepEqual(saved, served);
  assert.equal(stale.size, 0);
  assert.deepEqual(fetched, []);
  assert.deepEqual(notes.filter(n => n.kind === "error").map(n => n.err.code), ["hash_mismatch"]);
  assert.equal(notes.filter(n => n.stage === "cache_hit").length, 1);
});

for (const [name, runtime, files] of voiceFiles) test(`${name} names each storage failure once and downloads the file instead`, async () => {
  const { served, source, library } = voiceFixture(runtime, files);
  for (const [what, open, ...expected] of [
    ["storage refused", refuse("SecurityError"), "model_cache", "cache_unavailable"],
    ["saved copy unreadable", async () => ({ ...empty, match: async () => ({ arrayBuffer: refuse("NotReadableError") }) }), "model_cache", "cache_unavailable"],
    ["saved copy damaged", async () => ({ ...empty, match: async () => new Response("damaged!") }), "model_verify", "hash_mismatch"],
    ["no room for the model", roomFor((url) => url !== files[0].url), "model_cache", "quota_exceeded"],
    ["room for the model only", roomFor((url) => url === files[0].url), "model_cache", "quota_exceeded"],
  ]) {
    const notes = [], downloaded = [];
    const fetch = async (url) => { downloaded.push(url); return new Response(served.get(url)); };
    const engine = new Function("__import", "fetch", "caches", "return (" + source + ")")(async () => library, fetch, { open })(true, (n) => notes.push(n));
    await engine[name]().catch((error) => assert.fail(what + " stopped the voice: " + error.name));
    assert.equal(downloaded.length, files.length, what);
    // The browser's own words stay on the device.
    assert.deepEqual(notes.filter((n) => n.kind === "error").map((n) => [n.stage, n.err.code, n.err.msg, n.fields.fallback]), [[...expected, "", true]], what);
  }
});

test("the Speech to Text download never steps back as its files start one after another", async () => {
  const files = Object.entries(modelFiles["moonshine-tiny-ONNX"].files).filter(([, f]) => f.bytes >= 1e6), seen = [];
  const start = () => () => {};
  const { run } = runtime({ start, lib: { env: { backends: { onnx: { wasm: { wasmPaths: {} } } } }, async pipeline() {
    for (const part of [0.3, 1]) for (const [name, { bytes }] of files) start.onBytes(name, Math.round(bytes * part), bytes, true);
    return async () => ({ text: "hello" });
  } } });
  await run({ kind: "transcribe", gpu: false, input: new Float32Array(16000) },
    e => { if (e.phase === "transfer") seen.push(e.transfer); }, () => true, () => {});
  const all = files.reduce((sum, [, f]) => sum + f.bytes, 0);
  assert.equal(seen.length, 2 * files.length);
  assert.ok(seen.every((t, i) => t.total === all && t.received >= (seen[i - 1]?.received ?? 0)));
  assert.equal(seen.at(-1).received, all);
});

// The engine side, with the fake Worker of tests/telemetry-engine.test.mjs.
function engineHarness(t, respond) {
  const adapter = { features: new Set(), info: { vendor: "intel" } };
  class Worker {
    constructor() { queueMicrotask(() => this.reply({ started: true })); }
    reply(data) { this.onmessage({ data }); }
    postMessage(data) { respond(this, data); }
    terminate() {}
  }
  for (const [name, value] of Object.entries({ navigator: { gpu: { requestAdapter: async () => adapter } }, Worker })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
}

test("the engine reports a device lost during inference at model_infer, then retries on the CPU", async (t) => {
  const log = capture(t);
  engineHarness(t, (w, { gpu }) => {
    if (!gpu) return w.reply({ result: "cpu" });
    w.reply({ progress: { phase: "ready", gpu: true } });
    w.reply({ error: "WebGPU device lost", errorCode: "webgpu_device_lost", errorStage: "model_infer" });
  });
  const engine = createEngine("voice");
  assert.equal(await engine.run({ text: "Hello.", voice: "af_heart" }), "cpu");
  const lost = log.errors().find((e) => e.fields.err_code === "webgpu_device_lost");
  // Before: the code alone mapped it to model_session.
  assert.equal(lost.action, "model_infer");
  assert.equal(lost.fields.backend, "webgpu");
  assert.equal(lost.fields.fallback, true, "the CPU retry rescued the job");
});

test("a recovered storage note does not hide the attempt's own failure", async (t) => {
  const log = capture(t);
  engineHarness(t, (w) => {
    w.reply({ type: "td", kind: "error", stage: "model_cache", fields: { fallback: true }, err: { name: "UnknownError", code: "cache_unavailable", msg: "" } });
    w.reply({ error: "Model download failed with HTTP 403", errorStatus: 403, errorStage: "model_fetch" });
  });
  const engine = createEngine("transcribe");
  await assert.rejects(engine.run(new Float32Array(4)));
  assert.deepEqual(log.errors().map((e) => [e.action, e.fields.err_code, e.fields.fallback]),
    [["model_cache", "cache_unavailable", true], ["model_fetch", "http_403", undefined]]);
});

test("a recovery noted by an engine that times itself does not hide the crash that follows", async (t) => {
  const log = capture(t);
  engineHarness(t, (w) => {
    w.reply({ type: "td", kind: "error", model_id: "moonshine", stage: "model_cache", fields: { fallback: true }, err: { name: "SecurityError", code: "cache_unavailable", msg: "" } });
    w.onerror({ preventDefault() {}, message: "out of memory" });
  });
  await assert.rejects(createEngine("transcribe").run(new Float32Array(4)));
  assert.deepEqual(log.errors().map((e) => [e.action, e.fields.err_code, e.fields.fallback]),
    [["model_cache", "cache_unavailable", true], ["worker", "worker_crashed", undefined]]);
});
