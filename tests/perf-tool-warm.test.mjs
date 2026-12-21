import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare, prepareEngine, hold, claim, keep, release } from "../src/tools/warm.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { upscaleTiles } from "../src/tools/upscale-tiles.js";
import { inference } from "../src/tools/inference.js";
import { diagnosticLog } from "../src/ui/metrics.js";

class MockWorker {
  constructor() { this.sent = []; this.terminated = false; }
  postMessage(message) { this.sent.push(message); }
  terminate() { this.terminated = true; }
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("warm pool keeps one prepared worker per open tool and discards it on release", async () => {
  prepare("a", () => new MockWorker(), { prepare: true });
  prepare("a", () => assert.fail("prepared twice"), {});
  await tick();
  const first = claim("a");
  assert.deepEqual(first.sent, [{ prepare: true }]);
  assert.equal(claim("a"), undefined, "a claimed worker is not shared");
  // A second concurrent job gets a fresh worker. Only one goes back to the pool.
  const second = new MockWorker();
  assert.equal(keep("a", first), true);
  assert.equal(keep("a", second), false);
  assert.equal(claim("a"), first);
  release("a");
  assert.equal(keep("a", first), false, "a closed tool keeps nothing");
  // Tools that were never prepared keep nothing, so their workers stay single-use.
  assert.equal(keep("b", new MockWorker()), false);
  // Releasing before the worker exists terminates it on arrival.
  const late = new MockWorker();
  prepare("c", () => late, {});
  release("c");
  await tick();
  assert.equal(late.terminated, true);
  assert.equal(claim("c"), undefined);
  // An idle worker that fails is dropped without affecting the tool.
  const broken = new MockWorker();
  prepare("d", () => broken, {});
  await tick();
  broken.onerror({ preventDefault() {}, message: "Uncaught Error: cannot read /Users/robin/Avery plan.pdf" });
  assert.equal(broken.terminated, true);
  const crash = diagnosticLog().findLast((e) => e.event === "error" && e.action === "worker");
  assert.deepEqual([crash.fields.err_name, crash.fields.err_code, crash.fields.err_msg], ["ErrorEvent", "worker_crashed", undefined]);
  assert.doesNotMatch(JSON.stringify(diagnosticLog()), /Avery|robin/);
  assert.equal(claim("d"), undefined);
  release("d");
});

// A library-managed engine (OCR): an object with `ready` and terminate().
function engine(fails = false) {
  const e = { terminated: false, terminate() { e.terminated = true; } };
  e.ready = fails ? Promise.reject(new Error("not cached")) : Promise.resolve(e);
  e.ready.catch(() => {});
  return e;
}

test("engine slots keep one engine per open tool, even when nothing was prepared", async () => {
  // Never opened: nothing is prepared or kept.
  prepareEngine("ocr:x", () => assert.fail("prepared a closed tool"));
  assert.equal(keep("ocr:x", engine()), false);
  // Opened without preparing (data saver): a finished job keeps its engine.
  hold("ocr:x");
  const first = engine();
  assert.equal(keep("ocr:x", first), true);
  assert.equal(first.onerror, undefined, "the library watches its own worker");
  prepareEngine("ocr:x", () => assert.fail("prepared over an idle engine"));
  assert.equal(claim("ocr:x"), first);
  assert.equal(claim("ocr:x"), undefined);
  // Preparing parks the engine while it loads, so a job can claim and wait.
  const prepared = engine();
  prepareEngine("ocr:x", () => prepared);
  assert.equal(claim("ocr:x"), prepared);
  assert.equal(keep("ocr:x", prepared), true);
  // Closing the tool terminates the idle engine and keeps nothing afterwards.
  release("ocr:x");
  assert.equal(prepared.terminated, true);
  assert.equal(keep("ocr:x", first), false);
  // A preparation that fails frees the slot for the next job.
  hold("ocr:y");
  const failed = engine(true);
  prepareEngine("ocr:y", () => failed);
  await tick();
  assert.equal(claim("ocr:y"), undefined);
  // Declining to start leaves the slot open.
  prepareEngine("ocr:y", () => undefined);
  assert.equal(keep("ocr:y", engine()), true);
  release("ocr:y");
});

test("a job that started before the prepared worker arrived replaces it, keeping its loaded model", async () => {
  const prepared = new MockWorker(), early = new MockWorker();
  prepare("e", () => prepared, { prepare: true });
  assert.equal(claim("e"), undefined, "the first tap lands before the prepared worker exists");
  await tick();
  assert.equal(keep("e", early), true);
  assert.equal(prepared.terminated, true);
  assert.equal(claim("e"), early);
  // A worker that has run a job is not replaced by a later concurrent one.
  assert.equal(keep("e", early), true);
  assert.equal(keep("e", new MockWorker()), false);
  assert.equal(claim("e"), early);
  release("e");
});

// Run a serialized worker with mocked imports, cache and network.
function harness(fn, imports, { cached = new Map(), digest, args = [] } = {}) {
  const posted = [], fetched = [], self = {};
  const fetch = async (url) => {
    fetched.push(String(url));
    return new Response(new Uint8Array([1, 2, 3]));
  };
  self.fetch = fetch;
  self.postMessage = (message) => posted.push(message);
  const caches = {
    open: async () => ({
      match: async (url) => (cached.has(url) ? new Response(cached.get(url)) : undefined),
      put: async (url, response) => cached.set(url, new Uint8Array(await response.arrayBuffer())),
      keys: async (url) => (cached.has(url) ? [{ url }] : []),
      delete: async () => {},
    }),
  };
  const source = fn.toString().replace(/await import\([^)]+\)/g, "await __imports()");
  new Function("__imports", "self", "caches", "fetch", "crypto", "Response", "OffscreenCanvas",
    "...__args", "return (" + source + ")(...__args)")(async () => imports, self, caches, fetch,
    { subtle: { digest: digest || (async (b) => crypto.subtle.digest("SHA-256", b)) } }, Response,
    class { getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(512 * 512 * 4) }) }; } }, ...args);
  return { self, posted, fetched, cached };
}

test("compactWorker prepares only from cached weights and reuses one session", async () => {
  let sessions = 0;
  const ort = {
    env: { wasm: {} },
    Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } },
    InferenceSession: {
      create: async () => {
        sessions++;
        return { run: async () => ({ output: { data: new Float32Array(672 * 672).fill(0.5) } }) };
      },
    },
  };
  const input = { width: 4, height: 4, rgb: new Uint8ClampedArray(64).fill(9) };
  // Nothing cached: preparing downloads nothing and reports nothing.
  const cold = harness(compactWorker, ort, { args: [null, undefined, upscaleTiles] });
  await cold.self.onmessage({ data: { type: "upscale", prepare: true } });
  assert.deepEqual(cold.fetched, []);
  assert.deepEqual(cold.posted, []);
  assert.equal(sessions, 0);
  // The job then loads normally.
  await cold.self.onmessage({ data: { type: "upscale", input } });
  assert.equal(cold.fetched.length, 1);
  const expected = cold.posted.at(-1).result;
  assert.equal(sessions, 1);

  // Cached: the prepared session serves both jobs with identical results.
  sessions = 0;
  const warm = harness(compactWorker, ort, { cached: cold.cached, args: [null, undefined, upscaleTiles] });
  const preparing = warm.self.onmessage({ data: { type: "upscale", prepare: true } });
  const job = warm.self.onmessage({ data: { type: "upscale", input } });
  await Promise.all([preparing, job]);
  await warm.self.onmessage({ data: { type: "upscale", input } });
  assert.deepEqual(warm.fetched, []);
  assert.equal(sessions, 1);
  const results = warm.posted.filter((m) => m.result).map((m) => m.result);
  assert.deepEqual(results, [expected, expected]);
});

test("inference worker prepares only from cached weights and keeps the pipeline", async () => {
  // The library reads Cache Storage first. A miss while only cached models are
  // allowed fails, as the delivery layer does before any download.
  let built = 0, cachedWeights = false;
  const lib = {
    env: { backends: { onnx: { wasm: { wasmPaths: {} } } } },
    // The worker runs the pipeline's processor and model itself to keep the 1024 px mask.
    RawImage: {
      read: async (input) => ({ input, clone: () => ({ putAlpha: () => ({ toBlob: async () => "cutout of " + input }) }) }),
      fromTensor: () => ({ resize: async () => ({}) }),
    },
    pipeline: async () => {
      if (self.onlyCachedModels && !cachedWeights) throw Error("Skipped uncached model download");
      cachedWeights = true;
      built++;
      const item = { data: new Float32Array(1), mul_() { return this; }, to: () => ({ dims: [1, 1, 1], data: new Uint8Array(1) }) };
      return {
        processor: async () => ({ pixel_values: {} }),
        model: Object.assign(async () => ({ alphas: [item] }), { sessions: { model: { inputNames: ["pixel_values"], outputNames: ["alphas"] } } }),
      };
    },
  };
  const results = (posted) => posted.filter((m) => "result" in m).map((m) => m.result);
  const cold = harness(inference, lib, { args: ["onnx-community/ormbg-ONNX", true] });
  globalThis.self = cold.self;
  try {
    // Nothing cached: preparing builds nothing and reports nothing.
    await cold.self.onmessage({ data: { prepare: true } });
    assert.deepEqual(cold.posted, []);
    assert.equal(built, 0);
    assert.ok(!cold.self.onlyCachedModels, "a job after a failed preparation may download");
    // The job loads normally, and the next job reuses its pipeline.
    await cold.self.onmessage({ data: { input: "blob:a" } });
    await cold.self.onmessage({ data: { input: "blob:b" } });
    assert.equal(built, 1);
    assert.deepEqual(results(cold.posted), ["cutout of blob:a", "cutout of blob:b"]);

    // Cached: a job sent during preparation waits for it and shares the pipeline.
    built = 0;
    const warm = harness(inference, lib, { args: ["onnx-community/ormbg-ONNX", true] });
    globalThis.self = warm.self;
    await Promise.all([
      warm.self.onmessage({ data: { prepare: true } }),
      warm.self.onmessage({ data: { input: "blob:a" } }),
    ]);
    assert.equal(built, 1);
    assert.deepEqual(results(warm.posted), ["cutout of blob:a"]);
    assert.ok(!warm.posted.some((m) => "error" in m));

    // A job that arrives while a cold preparation fails still loads normally.
    built = 0;
    cachedWeights = false;
    const racing = harness(inference, lib, { args: ["onnx-community/ormbg-ONNX", true] });
    globalThis.self = racing.self;
    await Promise.all([
      racing.self.onmessage({ data: { prepare: true } }),
      racing.self.onmessage({ data: { input: "blob:c" } }),
    ]);
    assert.equal(built, 1);
    assert.deepEqual(results(racing.posted), ["cutout of blob:c"]);
  } finally {
    delete globalThis.self;
  }
});
