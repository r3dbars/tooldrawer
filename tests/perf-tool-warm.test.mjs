import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare, prepareEngine, hold, claim, keep, release } from "../src/tools/warm.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cachedModel } from "../src/tools/cached-model.js";
import { compactWorker, UPSCALE_MODEL } from "../src/tools/compact-worker.js";
import { upscaleTiles } from "../src/tools/upscale-tiles.js";
import { cutoutThreads, inference } from "../src/tools/inference.js";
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

test("an open tool gives its model back after five minutes without a job", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const minutes = (n) => t.mock.timers.tick(n * 60_000);
  hold("f");
  const first = new MockWorker();
  keep("f", first);
  minutes(4);
  // A job in between starts the wait again, and a running one is never stopped.
  assert.equal(claim("f"), first);
  minutes(2);
  assert.equal(first.terminated, false);
  keep("f", first);
  minutes(4);
  assert.equal(first.terminated, false);
  minutes(1);
  assert.equal(first.terminated, true);
  // The next job starts its own worker, which the open tool keeps again.
  assert.equal(claim("f"), undefined);
  const second = new MockWorker();
  assert.equal(keep("f", second), true);
  // Closing and opening the tool in between: the old wait does not end the new worker.
  minutes(3);
  release("f");
  hold("f");
  const third = new MockWorker();
  keep("f", third);
  minutes(3);
  assert.equal(third.terminated, false);
  assert.equal(claim("f"), third);
  release("f");
});

// Run a serialized worker with mocked imports, cache and network.
function harness(fn, imports, { cached = new Map(), digest, args = [], network } = {}) {
  const posted = [], fetched = [], self = {};
  const fetch = async (url, options) => {
    fetched.push(String(url));
    if (network) return network(url, options);
    return new Response(new Uint8Array([1, 2, 3]));
  };
  self.fetch = fetch;
  self.postMessage = (message) => posted.push(message);
  const caches = {
    open: async () => ({
      match: async (url) => (cached.has(url) ? new Response(cached.get(url)) : undefined),
      put: async (url, response) => cached.set(url, new Uint8Array(await response.arrayBuffer())),
      keys: async (url) => (cached.has(url) ? [{ url }] : []),
      delete: async (url) => cached.delete(url),
    }),
  };
  // cachedModel reads the global, as it would inside a worker.
  globalThis.caches = caches;
  const source = fn.toString().replace(/await import\(([^)]+)\)/g, "await __imports($1)");
  new Function("__imports", "self", "caches", "fetch", "crypto", "Response", "OffscreenCanvas",
    "...__args", "return (" + source + ")(...__args)")(async (url) => typeof imports === "function" ? imports(url) : imports, self, caches, fetch,
    { subtle: { digest: digest || ((name, b) => crypto.subtle.digest(name, b)) } }, Response,
    class { getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(512 * 512 * 4) }) }; } }, ...args);
  return { self, posted, fetched, cached };
}

// The pin of the three bytes the mocked network answers with.
const FAKE = new Uint8Array([1, 2, 3]);
const fakeModel = { url: "https://example.test/model.onnx", bytes: FAKE.length,
  integrity: "sha256-" + createHash("sha256").update(FAKE).digest("base64") };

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
  const cold = harness(compactWorker, ort, { args: [fakeModel, cachedModel, upscaleTiles] });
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
  const warm = harness(compactWorker, ort, { cached: cold.cached, args: [fakeModel, cachedModel, upscaleTiles] });
  const preparing = warm.self.onmessage({ data: { type: "upscale", prepare: true } });
  const job = warm.self.onmessage({ data: { type: "upscale", input } });
  await Promise.all([preparing, job]);
  await warm.self.onmessage({ data: { type: "upscale", input } });
  assert.deepEqual(warm.fetched, []);
  assert.equal(sessions, 1);
  const results = warm.posted.filter((m) => m.result).map((m) => m.result);
  assert.deepEqual(results, [expected, expected]);
});

test("the Upscaler worker keeps one session, for the size of tile it used last", async () => {
  const made = [], released = [];
  const ort = {
    env: { wasm: {} },
    Tensor: class { constructor(type, data, dims) { Object.assign(this, { dims }); } },
    InferenceSession: { create: async (graph) => {
      if (graph[0] === 99) throw new RangeError("could not allocate memory");
      const id = made.push([...graph]) - 1;
      return { release: async () => { released.push(id); }, run: async ({ input: { dims: [, , h, w] } }) => ({ output: { data: new Float32Array(w * h * 9).fill(0.5) } }) };
    } },
  };
  // Stands in for resizeUpscaler: the tile's size is all the graph holds.
  const w = harness(compactWorker, ort, { args: [fakeModel, cachedModel, upscaleTiles, 1, (graph, width, height) => new Uint8Array([width, height])] });
  const run = async (width, height) => {
    await w.self.onmessage({ data: { type: "upscale", input: { width, height, rgb: new Uint8ClampedArray(width * height * 4) } } });
    return w.posted.at(-1);
  };
  assert.equal((await run(20, 10)).result.length, 1800);
  assert.ok((await run(20, 10)).result);
  assert.deepEqual([made, released], [[[1, 2, 3], [30, 20]], [0]], "a second photo of the same size reuses it");
  assert.ok((await run(40, 10)).result);
  assert.deepEqual([made.at(-1), released], [[50, 20], [0, 1]]);
  // One that cannot be made says so, and the worker still has the last one.
  const failed = await run(89, 10);
  assert.deepEqual([failed.errorName, failed.errorStage], ["RangeError", "model_session"]);
  assert.ok((await run(40, 10)).result);
  assert.equal(made.length, 3);
});

// Finds its .wasm file the way the pinned runtime (onnxruntime-web 1.23.2) does. With threads it runs a
// blob: copy of its module, and a runtime given wasmBinary still looks for the file beside that module.
function strictRuntime(network) {
  const wasm = {}, name = "ort-wasm-simd-threaded.wasm", read = [];
  return { read, env: { wasm }, InferenceSession: { create: async () => {
    const paths = wasm.wasmPaths;
    const module = wasm.numThreads > 1 ? "blob:https://tooldrawer.app/copy" : paths.mjs ?? paths + "ort-wasm-simd-threaded.mjs";
    const address = wasm.wasmBinary ? new URL(name, module).href : paths.wasm ?? paths + name;
    const bytes = wasm.wasmBinary ?? await (address.startsWith("blob:") ? fetch(address) : network(address)).then((r) => r.arrayBuffer());
    read.push([...new Uint8Array(bytes)]);
    return {};
  } } };
}

test("the website's Upscaler starts its runtime on one thread and on four, from the bytes it downloaded", async () => {
  const RUNTIME = new Uint8Array([0, 97, 115, 109, 1]), done = new Uint8ClampedArray(16);
  for (const [isolated, threads] of [[false, 1], [true, 4]]) {
    const network = async (url) => new Response(String(url).endsWith(".wasm") ? RUNTIME : FAKE);
    const ort = strictRuntime(network);
    const w = harness(compactWorker, ort, { network,
      args: [{ ...fakeModel, runtimeBytes: RUNTIME.length }, cachedModel, async () => done, 4] });
    w.self.crossOriginIsolated = isolated;
    await w.self.onmessage({ data: { type: "upscale", input: { width: 2, height: 2 } } });
    assert.equal(ort.env.wasm.numThreads, threads);
    assert.deepEqual(w.posted.filter((m) => m.error), [], `${threads} thread(s)`);
    assert.equal(w.posted.at(-1).result, done);
    assert.deepEqual(ort.read, [[...RUNTIME]], "the runtime reads the downloaded bytes");
    assert.equal(w.fetched.filter((url) => url.endsWith(".wasm")).length, 1, "one runtime download");
  }
});

test("the Upscaler pins the same file as the package", () => {
  const { "super-resolution-10": pin } = JSON.parse(readFileSync(new URL("../packages/tooldrawer/src/core/origin-models.json", import.meta.url)));
  const [[name, file]] = Object.entries(pin.files);
  assert.deepEqual(UPSCALE_MODEL, {
    url: `https://huggingface.co/${pin.repo}/resolve/${pin.revision}/${name}`,
    bytes: file.bytes,
    integrity: "sha256-" + Buffer.from(file.sha256, "hex").toString("base64"),
  });
});

test("a damaged saved Upscaler model is replaced by a good one, before or during a job", async () => {
  const graphs = [];
  const ort = {
    env: { wasm: {} },
    Tensor: class {},
    InferenceSession: { create: async (graph) => {
      graphs.push([...graph]);
      return { run: async () => ({ output: { data: new Float32Array(672 * 672) } }) };
    } },
  };
  const input = { width: 4, height: 4, rgb: new Uint8ClampedArray(64) };
  const notes = (w) => w.posted.filter((m) => m.recovered).map((m) => m.recovered);
  // Right length, wrong bytes: only the hash tells.
  const swapped = harness(compactWorker, ort, { cached: new Map([[fakeModel.url, new Uint8Array([9, 9, 9])]]), args: [fakeModel, cachedModel, upscaleTiles] });
  await swapped.self.onmessage({ data: { type: "upscale", input } });
  assert.deepEqual(notes(swapped), [{ stage: "model_verify", name: "Error", code: "hash_mismatch" }]);
  assert.deepEqual([...swapped.cached.get(fakeModel.url)], [1, 2, 3], "the good copy is saved");
  assert.ok(swapped.posted.at(-1).result);
  // A preparation drops the damaged copy, downloads nothing and starts no session.
  const opened = harness(compactWorker, ort, { cached: new Map([[fakeModel.url, new Uint8Array(4096).fill(7)]]), args: [fakeModel, cachedModel, upscaleTiles] });
  await opened.self.onmessage({ data: { type: "upscale", prepare: true } });
  assert.deepEqual(notes(opened), [{ stage: "model_verify", name: "Error", code: "size_mismatch" }]);
  assert.equal(opened.posted.length, 1);
  assert.deepEqual(opened.fetched, []);
  assert.equal(opened.cached.size, 0);
  await opened.self.onmessage({ data: { type: "upscale", input } });
  assert.ok(opened.posted.at(-1).result);
  assert.deepEqual(graphs, [[1, 2, 3], [1, 2, 3]], "a session only ever sees verified bytes");
});

test("a download that fails twice names its cause, and one brief failure is retried", async () => {
  const ort = { env: { wasm: {} }, Tensor: class {}, InferenceSession: { create: async () => ({ run: async () => ({ output: { data: new Float32Array(672 * 672) } }) }) } };
  const input = { width: 4, height: 4, rgb: new Uint8ClampedArray(64) };
  const job = async (...replies) => {
    let calls = 0;
    const w = harness(compactWorker, ort, { args: [fakeModel, cachedModel, upscaleTiles], network: async (url, options) => {
      assert.equal(options.integrity, fakeModel.integrity);
      return replies[calls++]();
    } });
    await w.self.onmessage({ data: { type: "upscale", input } });
    return { calls, last: w.posted.at(-1) };
  };
  const drop = () => { throw new TypeError("Failed to fetch"); };
  const good = () => new Response(FAKE), status = (n) => () => new Response("", { status: n });
  assert.ok((await job(drop, good)).last.result);
  assert.ok((await job(status(503), good)).last.result);
  const blocked = await job(drop, drop);
  assert.deepEqual([blocked.calls, blocked.last.errorName, blocked.last.errorStage], [2, "TypeError", "model_fetch"]);
  const refused = await job(status(403));
  assert.deepEqual([refused.calls, refused.last.errorStatus], [1, 403]);
});

// The worker runs the pipeline's processor and model itself, so stand in for those.
const cutoutImage = { read: async () => ({ clone: () => ({ putAlpha: () => ({ toBlob: async () => "cutout" }) }) }), fromTensor: () => ({ resize: async () => ({}) }) };
const cutoutPipe = () => {
  const item = { data: new Float32Array(1), mul_() { return this; }, to: () => ({ dims: [1, 1, 1], data: new Uint8Array(1) }) };
  return { processor: async () => ({ pixel_values: {} }),
    model: Object.assign(async () => ({ alphas: [item] }), { sessions: { model: { inputNames: ["pixel_values"], outputNames: ["alphas"] } } }) };
};

test("a damaged saved Background Remover model is replaced within the same job, in a fresh copy of the library", async () => {
  // The library keeps its first failed session, so each copy that met the damaged file stays broken.
  let damaged = true;
  const asked = [], broken = new Set();
  const library = (url) => {
    asked.push(url);
    return {
      env: { backends: { onnx: { wasm: { wasmPaths: {} } } } },
      RawImage: cutoutImage,
      pipeline: async (task, model, { progress_callback }) => {
        progress_callback({ status: "done", file: "onnx/model_quantized.onnx" });
        if (damaged) broken.add(url);
        if (broken.has(url)) throw Error("Can't create a session.");
        return cutoutPipe();
      },
    };
  };
  const repair = async () => { const found = damaged; damaged = false; return found; };
  const start = () => harness(inference, library, { args: ["onnx-community/ormbg-ONNX", true, undefined, undefined, 2, repair] });
  const previous = globalThis.self;
  try {
    for (const messages of [[{ input: "blob:a" }], [{ prepare: true }, { input: "blob:a" }]]) {
      damaged = true;
      asked.length = 0;
      broken.clear();
      const w = start();
      globalThis.self = w.self;
      await Promise.all(messages.map((data) => w.self.onmessage({ data })));
      assert.equal(w.posted.at(-1).result, "cutout");
      assert.equal(asked.length, 2);
      assert.notEqual(asked[0], asked[1]);
    }
    // A download that fails is not the library's fault: no new copy, no loop.
    damaged = false;
    asked.length = 0;
    const offline = harness(inference, (url) => ({ ...library(url), pipeline: async () => { throw TypeError("Failed to fetch"); } }),
      { args: ["onnx-community/ormbg-ONNX", true, undefined, undefined, 2, repair] });
    globalThis.self = offline.self;
    await offline.self.onmessage({ data: { input: "blob:a" } });
    await offline.self.onmessage({ data: { input: "blob:a" } });
    assert.equal(asked.length, 2);
    assert.equal(asked[0], asked[1]);
    assert.equal(offline.posted.at(-1).error, "Failed to fetch");
  } finally { globalThis.self = previous; }
});

test("both image workers move to the backup code host, module and WASM together", async () => {
  const cdn = "https://cdn.jsdelivr.net/", backup = "https://fastly.jsdelivr.net/";
  for (const [fn, data, lib] of [
    [compactWorker, { type: "upscale", input: { width: 4, height: 4, rgb: new Uint8ClampedArray(64) } },
      () => ({ env: { wasm: {} }, Tensor: class {}, InferenceSession: { create: async () => ({ run: async () => ({ output: { data: new Float32Array(672 * 672) } }) }) } })],
    [inference, { input: "blob:a" }, () => ({
      env: { backends: { onnx: { wasm: { wasmPaths: { mjs: cdn + "npm/ort/a.asyncify.mjs", wasm: cdn + "npm/ort/a.asyncify.wasm" } } } } },
      RawImage: cutoutImage, pipeline: async () => cutoutPipe() })],
  ]) {
    const asked = [], library = lib();
    const w = harness(fn, (url) => {
      asked.push(url);
      if (url.startsWith(cdn)) throw new TypeError("Failed to fetch dynamically imported module: " + url);
      return library;
    }, { args: fn === compactWorker ? [fakeModel, cachedModel, upscaleTiles] : ["onnx-community/ormbg-ONNX", true] });
    const previous = globalThis.self;
    globalThis.self = w.self;
    try { await w.self.onmessage({ data }); } finally { globalThis.self = previous; }
    assert.ok(w.posted.at(-1).result, fn.name);
    assert.deepEqual(asked, [asked[0], asked[0].replace(cdn, backup)]);
    const paths = (library.env.wasm ?? library.env.backends.onnx.wasm).wasmPaths;
    for (const path of typeof paths === "string" ? [paths] : Object.values(paths)) {
      assert.ok(path.startsWith(backup), path);
      assert.doesNotMatch(path, /asyncify/);
    }
  }
});

test("cutout uses up to 4 threads on a computer, never fewer than before, and 2 on phones and tablets", () => {
  const mac = { userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 0 };
  for (const [cores, threads] of [[undefined, 2], [1, 2], [2, 2], [4, 2], [6, 3], [8, 4], [18, 4]])
    assert.equal(cutoutThreads({ ...mac, hardwareConcurrency: cores }), threads, cores + " cores");
  // A touch laptop is a computer. An iPad says it is a Mac.
  assert.equal(cutoutThreads({ userAgent: "Mozilla/5.0 (Windows NT 10.0)", platform: "Win32", maxTouchPoints: 10, hardwareConcurrency: 8 }), 4);
  assert.equal(cutoutThreads({ ...mac, maxTouchPoints: 5, hardwareConcurrency: 8 }), 2);
  for (const userAgent of ["iPhone", "Linux; Android 16; Pixel 9"])
    assert.equal(cutoutThreads({ userAgent, platform: "", maxTouchPoints: 5, hardwareConcurrency: 8 }), 2);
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
