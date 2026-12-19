import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare, prepareEngine, hold, claim, keep, release } from "../src/tools/warm.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { visualWorker, sources, sourceFiles } from "../src/tools/visual-model.js";
import { workflowModels } from "../src/tools/workflow-models.js";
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
        return { run: async (feeds) => ({ edges: { data: Float32Array.from(feeds.image.data.slice(0, 4)) } }) };
      },
    },
  };
  const input = { width: 2, height: 2, rgb: new Uint8ClampedArray(16).fill(9) };
  // Nothing cached: preparing downloads nothing and reports nothing.
  const cold = harness(compactWorker, ort);
  await cold.self.onmessage({ data: { type: "trace", prepare: true } });
  assert.deepEqual(cold.fetched, []);
  assert.deepEqual(cold.posted, []);
  assert.equal(sessions, 0);
  // The job then loads normally.
  await cold.self.onmessage({ data: { type: "trace", input } });
  assert.equal(cold.fetched.length, 1);
  const expected = cold.posted.at(-1).result;
  assert.equal(sessions, 1);

  // Cached: the prepared session serves both jobs with identical results.
  sessions = 0;
  const warm = harness(compactWorker, ort, { cached: cold.cached });
  const preparing = warm.self.onmessage({ data: { type: "trace", prepare: true } });
  const job = warm.self.onmessage({ data: { type: "trace", input } });
  await Promise.all([preparing, job]);
  await warm.self.onmessage({ data: { type: "trace", input } });
  assert.deepEqual(warm.fetched, []);
  assert.equal(sessions, 1);
  const results = warm.posted.filter((m) => m.result).map((m) => m.result);
  assert.deepEqual(results, [expected, expected]);
});

test("visualWorker prepares only from cached weights and keeps the compiled model", async () => {
  let compiled = 0;
  const rt = {
    loadLiteRt: async () => {},
    loadAndCompile: async () => {
      compiled++;
      return { run: async () => [{ data: async () => new Float32Array([compiled]), delete() {} }] };
    },
    Tensor: class { delete() {} },
  };
  const [url, sha] = sources.attention;
  const digest = async () => Uint8Array.from(sha.match(/../g), (h) => parseInt(h, 16)).buffer;
  const image = () => ({ width: 4, height: 4, close() {} });
  const cold = harness(visualWorker, rt, { digest });
  await cold.self.onmessage({ data: { id: "attention", source: sources.attention, prepare: true } });
  assert.deepEqual(cold.fetched, []);
  assert.deepEqual(cold.posted, []);
  await cold.self.onmessage({ data: { id: "attention", source: sources.attention, image: image() } });
  assert.deepEqual(cold.fetched, [url]);

  compiled = 0;
  const warm = harness(visualWorker, rt, { digest, cached: cold.cached });
  await warm.self.onmessage({ data: { id: "attention", source: sources.attention, prepare: true } });
  for (let i = 0; i < 2; i++)
    await warm.self.onmessage({ data: { id: "attention", source: sources.attention, image: image() } });
  assert.deepEqual(warm.fetched, []);
  assert.equal(compiled, 1);
  // Load-progress messages ride alongside results; prepare still only reads the cache.
  assert.ok(warm.posted.some((m) => m.load === "cache_hit"));
  assert.ok(!warm.posted.some((m) => m.load === "fetch_start" || "fail" in m || "error" in m));
  assert.deepEqual(warm.posted.filter((m) => "result" in m).map((m) => [...m.result]), [[1], [1]]);
});

test("workflowModels answers Transformers' main-revision file checks from the pinned cached revision", async () => {
  const hub = "https://huggingface.co/Xenova/opus-mt-es-en/resolve/";
  const pinned = hub + "eadfd7c658a9d8929ac3b8e996b68a68e2c7d480/";
  const seen = [];
  const lib = {
    env: { backends: { onnx: { wasm: {} } } },
    pipeline: async () => {
      // The library probes tokenizer_config.json at "main" before loading the pinned files.
      seen.push(await (await self.fetch(hub + "main/tokenizer_config.json", { headers: { Range: "bytes=0-0" } })).text());
      await self.fetch(hub + "main/onnx/encoder_model_quantized.onnx", { headers: { Range: "bytes=0-0" } });
      return async (text) => [{ translation_text: text }];
    },
  };
  const { self, posted, fetched } = harness(workflowModels, lib, { cached: new Map([[pinned + "tokenizer_config.json", new TextEncoder().encode("{}")]]) });
  globalThis.self = self;
  try {
    await self.onmessage({ data: { type: "translate-subtitles", input: ["hola"] } });
    // The cached pinned file answers the check made at main.
    assert.deepEqual(seen, ["{}"]);
    // A file that is not cached is checked at the pinned revision, never at main.
    assert.deepEqual(fetched, [pinned + "onnx/encoder_model_quantized.onnx"]);
    assert.deepEqual(posted.filter((m) => "result" in m).map((m) => m.result), [["hola"]]);
    // Other models and revisions pass through untouched.
    await self.fetch("https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/main/config.json");
    assert.equal(fetched.at(-1), "https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/main/config.json");
  } finally {
    delete globalThis.self;
  }
});

// Grab: every pinned file is cached as its own URL, and the digest mock returns
// that file's pinned SHA-256, so the worker verifies each one.
function grabFiles() {
  const cached = new Map(), shas = new Map();
  for (const [url, sha] of sourceFiles("grab")) {
    cached.set(url, new TextEncoder().encode(url));
    shas.set(url, sha);
  }
  const digest = async (algorithm, bytes) => {
    const sha = shas.get(new TextDecoder().decode(bytes));
    return Uint8Array.from(sha.match(/../g), (h) => parseInt(h, 16)).buffer;
  };
  return { cached, digest };
}
const tap = (photo, x = 0.25, y = 0.5) => ({
  id: "grab",
  source: sources.grab,
  image: { width: 2048, height: 1024, close() {} },
  strokes: [{ point: [{ x, y }], brushMode: 1, isCompleted: true }],
  photo,
});

test("visualWorker grab encodes each photo once, decodes every tap and keeps the best mask", async () => {
  const runs = { encoder: 0, decoder: [] };
  const grid = 256 * 256;
  const ort = {
    env: { wasm: {} },
    Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } },
    InferenceSession: {
      create: async (graph, { externalData: [{ path }] }) =>
        path.startsWith("vision_encoder")
          ? { run: async () => (runs.encoder++, { "image_embeddings.0": 0, "image_embeddings.1": 1, "image_embeddings.2": 2 }) }
          : {
              run: async (feeds) => {
                runs.decoder.push(feeds);
                // Mask 1 scores highest and covers the left half; the others cover nothing or everything.
                const masks = new Float32Array(3 * grid).fill(-10);
                masks.fill(10, 2 * grid);
                for (let y = 0; y < 256; y++) masks.fill(10, grid + y * 256, grid + y * 256 + 128);
                return { iou_scores: { data: Float32Array.of(0.4, 0.9, 0.7) }, pred_masks: { data: masks }, object_score_logits: { data: [3] } };
              },
            },
    },
  };
  const { cached, digest } = grabFiles();
  const cold = harness(visualWorker, ort, { digest });
  await cold.self.onmessage({ data: { ...tap(1), prepare: true } });
  assert.deepEqual(cold.fetched, [], "preparing never downloads");
  assert.deepEqual(cold.posted, []);

  const warm = harness(visualWorker, ort, { digest, cached });
  for (const data of [tap(1), tap(1, 0.75, 0.5), tap(2)]) await warm.self.onmessage({ data });
  assert.deepEqual(warm.fetched, []);
  assert.equal(runs.encoder, 2, "one encoding per photo");
  assert.equal(runs.decoder.length, 3, "one decode per tap");
  const [first, second] = runs.decoder;
  assert.deepEqual([...first.input_points.data], [256, 512]);
  assert.deepEqual(first.input_points.dims, [1, 1, 1, 2]);
  assert.deepEqual([...first.input_labels.data], [1n]);
  assert.deepEqual([...second.input_points.data], [768, 512]);
  assert.equal(first["image_embeddings.2"], 2);
  const [result] = warm.posted.filter((m) => "result" in m).map((m) => m.result);
  assert.deepEqual([result.width, result.height], [1024, 512], "longest side capped at 1024");
  assert.ok(result.alpha[256 * 1024 + 100] > 0.99, "inside the chosen mask");
  assert.ok(result.alpha[256 * 1024 + 900] < 0.01, "outside the chosen mask");
  assert.ok(!warm.posted.some((m) => m.load === "fallback" || "error" in m));
});

test("visualWorker grab falls back to MagicTouch when EdgeTAM cannot start", async () => {
  let setImage = 0;
  const imports = {
    env: { wasm: {} },
    InferenceSession: { create: async () => { throw new Error("no available backend found"); } },
    FilesetResolver: { forVisionTasks: async () => ({}) },
    InteractiveSegmenter: {
      createFromModelBuffer: async () => ({
        setImage: () => setImage++,
        segment: () => ({ width: 2, height: 1, getAsFloat32Array: () => Float32Array.of(1, 0), close() {} }),
      }),
    },
  };
  const { cached, digest } = grabFiles();
  const w = harness(visualWorker, imports, { digest, cached });
  await w.self.onmessage({ data: tap(7) });
  await w.self.onmessage({ data: tap(7, 0.6, 0.6) });
  assert.equal(setImage, 1, "the fallback also reuses the photo");
  const stages = w.posted.filter((m) => m.load).map((m) => m.load);
  assert.deepEqual(stages.slice(0, 5), ["start", "cache_hit", "fetch_done", "verify_done", "fallback"]);
  assert.equal(stages.filter((s) => s === "start").length, 1, "one load timeline");
  assert.deepEqual(w.posted.filter((m) => "result" in m).map((m) => [...m.result.alpha]), [[1, 0], [1, 0]]);
});

test("workflowModels blocks model downloads while preparing and reuses the pipeline", async () => {
  let built = 0;
  const lib = {
    env: { backends: { onnx: { wasm: {} } } },
    RawImage: { read: async () => ({ data: new Uint8Array(12).fill(255), width: 2, height: 2, channels: 3 }) },
    pipeline: async () => {
      // A cache miss in the library becomes a network request.
      await self.fetch("https://huggingface.co/Xenova/opus-mt-es-en/resolve/x/config.json");
      built++;
      return async (text) => [{ translation_text: text.toUpperCase() }];
    },
  };
  const { self, posted, fetched } = harness(workflowModels, lib);
  globalThis.self = self;
  try {
    await self.onmessage({ data: { type: "translate-subtitles", prepare: true } });
    assert.deepEqual(fetched, [], "preparing must not download");
    assert.equal(built, 0);
    await self.onmessage({ data: { type: "translate-subtitles", input: ["hola"] } });
    await self.onmessage({ data: { type: "translate-subtitles", input: ["adiós"] } });
    assert.equal(built, 1);
    assert.equal(fetched.length, 1);
    assert.deepEqual(posted.filter((m) => "result" in m).map((m) => m.result), [["HOLA"], ["ADIÓS"]]);
  } finally {
    delete globalThis.self;
  }
});

test("a failed handwriting preparation never downloads, even from loads it left running", async () => {
  const root = "https://huggingface.co/Xenova/trocr-small-handwritten/resolve/02bea33ca09a70e2e2d91140a7e6e1a729606a5b/";
  let built = 0, late;
  const lib = {
    env: { backends: { onnx: { wasm: {} } } },
    RawImage: { read: async () => ({ data: new Uint8Array(12).fill(0), width: 2, height: 2, channels: 3 }) },
    pipeline: async () => {
      built++;
      // One file is missing, so the pipeline fails. A sibling request that
      // was still checking the cache tries the network afterwards.
      late = new Promise((r) => setTimeout(r, 5)).then(() => self.fetch(root + "config.json")).then(() => "fetched", () => "blocked");
      await self.fetch(root + "tokenizer.json");
      return async () => [{ generated_text: "ok" }];
    },
  };
  // With no cached weights a preparation does not even start the pipeline.
  let { self, fetched } = harness(workflowModels, lib);
  await self.onmessage({ data: { type: "handwriting", prepare: true } });
  assert.equal(built, 0);
  assert.deepEqual(fetched, []);

  const cached = new Map([root + "onnx/encoder_model_quantized.onnx", root + "onnx/decoder_model_merged_quantized.onnx"].map((k) => [k, new Uint8Array(1)]));
  ({ self, fetched } = harness(workflowModels, lib, { cached }));
  await self.onmessage({ data: { type: "handwriting", prepare: true } });
  assert.equal(built, 1);
  assert.equal(await late, "blocked");
  assert.deepEqual(fetched, []);
  // A job then loads normally.
  const posted = [];
  self.postMessage = (m) => posted.push(m);
  await self.onmessage({ data: { type: "handwriting", input: "blob:x" } });
  assert.equal(built, 2);
  assert.deepEqual(posted.at(-1), { result: "ok" });
  assert.ok(fetched.length > 0);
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
