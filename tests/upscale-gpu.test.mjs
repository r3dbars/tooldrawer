// The Image Upscaler's GPU path: the tiles, the worker, the choice between GPU and CPU,
// and the way back to the CPU.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { keepColor, realUpscale, tilePlan, webUpscaler } from "../src/tools/real-upscale.js";
import { compactScript } from "../src/tools/compact-worker.js";
import { colorScript } from "../src/tools/last-steps.js";
import { downloadPinned } from "../src/tools/pinned-download.js";
import { CHECK, upscaleGpu, upscaleGpuScript } from "../src/tools/upscale-gpu.js";

// ---- Tiles. ----
test("tiles share one length, cover each pixel once and keep 34 px of context", () => {
  for (const largest of [160, 324, 388]) for (let size = 1; size <= 1024; size++) {
    const { length, tiles } = tilePlan(size, largest);
    assert.ok(length <= largest && length <= size);
    let next = 0;
    for (const { start, from, to } of tiles) {
      assert.equal(from, next, "no gap and no overlap");
      assert.ok(to > from && start >= 0 && start + length <= size);
      // A tile may only keep pixels next to its own edge where the photo ends too.
      assert.ok(start === 0 || from - start >= 34, `${size}: left`);
      assert.ok(start + length === size || start + length - to >= 34, `${size}: right`);
      next = to;
    }
    assert.equal(next, size);
  }
});

const photo = (width, height) => ({ width, height, rgb: Uint8ClampedArray.from({ length: width * height * 4 }, (_, k) => Math.imul(k + 1, 2654435761) >>> 13 & 255) });
// What a network that repeats each pixel 4 by 4 makes of a photo.
function repeated({ width, height, rgb }) {
  const out = new Uint8ClampedArray(width * height * 48);
  for (let y = 0, to = 0; y < 4 * height; y++) for (let x = 0; x < 4 * width; x++) for (let c = 0; c < 3; c++)
    out[to++] = rgb[4 * ((y >> 2) * width + (x >> 2)) + c];
  return Buffer.from(out.buffer);
}

test("the CPU path joins the same picture from its tiles", async () => {
  let live = 0;
  class Tensor { constructor(type, data, dims) { assert.equal(type, "float32"); live++; Object.assign(this, { data, dims }); } dispose() { live--; } }
  const session = { inputNames: ["input"], outputNames: ["output"], run: async ({ input: { data, dims: [, , high, wide] } }) => {
    const n = high * wide, out = new Float32Array(48 * n);
    for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * high; y++) for (let x = 0; x < 4 * wide; x++)
      out[16 * c * n + y * 4 * wide + x] = data[c * n + (y >> 2) * wide + (x >> 2)];
    live++;
    return { output: { data: out, dispose() { live--; } } };
  } };
  for (const [width, height, tiles] of [[1, 1, 1], [240, 160, 1], [388, 388, 1], [400, 90, 2], [400, 700, 4]]) {
    const input = photo(width, height), steps = [];
    const out = await realUpscale(input, { Tensor }, session, (tile, total) => steps.push(tile + "/" + total), tilePlan);
    assert.ok(Buffer.from(out.buffer).equals(repeated(input)), `${width}x${height}`);
    assert.deepEqual(steps, Array.from({ length: tiles }, (_, i) => i + 1 + "/" + tiles));
    assert.equal(live, 0, `${width}x${height} tensors are let go`);
  }
});

test("the website's CPU worker program stands alone", t => {
  globalThis.__SITE_BUILD__ = true;
  t.after(() => { delete globalThis.__SITE_BUILD__; });
  const program = compactScript(4, colorScript());
  // With the last step on color, and without it when that code could not load.
  for (const code of [program, compactScript(4)]) {
    const scope = {};
    new Function("self", code)(scope);
    assert.equal(typeof scope.onmessage, "function");
  }
  assert.ok([webUpscaler.url, webUpscaler.object, "function tilePlan", "function downloadPinned"].every(part => program.includes(part)));
});

// ---- The worker, with the runtime mocked. ----
// A stand-in network repeats each pixel 4 by 4. On the self-check's pattern, the first run,
// it gives the CPU's answers.
function worker({ check = CHECK, create, cached = true, network, down = () => false, wasm = {}, runtime = new Uint8Array(20000), throwOnRun } = {}) {
  const posted = [], shapes = [], self = { postMessage: (m, transfer = []) => posted.push(transfer.length ? { ...m, transfer } : m) };
  let sessions = 0, live = 0, released = 0, options;
  const hold = obj => {
    live++;
    const drop = obj.dispose;
    obj.dispose = () => {
      if (obj.dropped) return;
      obj.dropped = true;
      live--;
      drop?.call(obj);
    };
    return obj;
  };
  // A GPU whose next run can lose the device, hang or cause an error.
  const gpu = { error: {} }, scopes = [], asked = [];
  const device = {
    lost: new Promise(resolve => { gpu.lose = resolve; }),
    pushErrorScope: kind => scopes.push(kind),
    popErrorScope: async () => gpu.error[scopes.pop()] ?? null,
  };
  const ort = {
    env: { wasm: {}, webgpu: { device: Promise.resolve(device) } },
    Tensor: class { constructor(type, data, dims) { assert.equal(type, "float32"); Object.assign(this, { data, dims }); hold(this); } dispose() {} },
    InferenceSession: { create: async (_model, given) => {
      sessions++;
      options = given;
      create?.();
      return { inputNames: ["input"], outputNames: ["output"], release: async () => { released++; }, run: async ({ input: { data, dims: [, , high, wide] } }) => {
        if (throwOnRun) throw Object.assign(Error("run failed"), { code: "webgpu_validation" });
        const n = high * wide, out = new Float32Array(48 * n), first = !shapes.length;
        shapes.push([wide, high]);
        for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * high; y++) for (let x = 0; x < 4 * wide; x++)
          out[16 * c * n + y * 4 * wide + x] = data[c * n + (y >> 2) * wide + (x >> 2)];
        if (first) check.forEach((level, i) => {
          const k = i + 1, big = 4 * wide;
          out[(k % 3) * big * big + (k * 811 % big) * big + k * 397 % big] = level / 255;
        });
        return { output: hold({ getData: async () => (await gpu.wait, network?.(out) ?? out), dispose() {} }) };
      } };
    } },
  };
  const load = async (url, integrity, size, signal, download, bucket) => {
    assert.equal(bucket, "tooldrawer-compact-v1", "the CPU path's saved copy");
    return cached ? new Uint8Array(size) : download();
  };
  const bytes = new Uint8Array(5000).fill(3), integrity = "sha256-" + createHash("sha256").update(bytes).digest("base64"), fetched = [];
  const fetch = async url => { fetched.push(url); if (down(url)) return new Response("", { status: 503 }); return new Response(/\.wasm$/.test(url) ? runtime : bytes); };
  const source = upscaleGpu.toString().replace(/await import\(/g, "await __import(");
  const copy = new Function("fetch", "return " + downloadPinned.toString())(fetch);
  new Function("self", "__import", "fetch", "WebAssembly", "return (" + source + ")")(self, async url => (asked.push(url.split("/").at(-1)), ort), fetch, wasm)(
    { url: "https://example.test/model.onnx", object: "https://ours.test/model.bin", integrity, bytes: 5000, runtime: "runtime@1", builds: [{ module: "small.mjs", wasm: "small.wasm", bytes: 20000 }, { module: "usual.mjs", wasm: "usual.wasm", bytes: 20000 }], check: CHECK }, load, tilePlan, copy, keepColor);
  return { self, posted, shapes, fetched, asked, gpu, scopes, sessions: () => sessions, counts: () => ({ live, released, sessions }), options: () => options, send: data => self.onmessage({ data }) };
}

test("a photo comes back 4 times as large, joined from its tiles", async () => {
  const w = worker();
  await w.send({ preload: true });
  for (const [width, height] of [[1, 1], [50, 20], [400, 90], [330, 700]]) {
    const input = photo(width, height), seen = w.shapes.length;
    await w.send({ input });
    const { result, transfer } = w.posted.at(-1);
    assert.ok(Buffer.from(result.buffer).equals(repeated(input)), `${width}x${height}`);
    assert.deepEqual(transfer, [result.buffer], "moved to the page, not copied");
    assert.equal(new Set(w.shapes.slice(seen).map(String)).size, 1, "one tile size per photo");
  }
  assert.equal(w.sessions(), 1);
  assert.equal(w.counts().live, 0);
  assert.equal(w.counts().released, 0);
  assert.deepEqual(w.options(), { executionProviders: [{ name: "webgpu", storageBufferCacheMode: "lazyRelease" }] });
  const progress = w.posted.filter(m => m.status).slice(-6);
  assert.ok(progress.every(m => m.status === "Enlarging photo" && m.fraction >= 0 && m.fraction < 1));
});

test("a preload answers once the GPU is ready, and again when it already was", async () => {
  const w = worker();
  await w.send({ preload: true });
  await w.send({ preload: true });
  assert.deepEqual(w.posted, [{ status: "Preparing model…" }, { loaded: true, cache: true }, { loaded: true, cache: true }]);
  assert.equal(w.shapes.length, 1);
});

test("a first visit downloads the model and the runtime together, with one count", async () => {
  const w = worker({ cached: false });
  await w.send({ input: photo(8, 8) });
  assert.deepEqual(w.fetched, ["https://cdn.jsdelivr.net/npm/runtime@1/dist/usual.wasm", "https://ours.test/model.bin.gz"]);
  const counts = w.posted.filter(m => m.transfer?.total).map(m => m.transfer);
  assert.ok(counts.length && counts.every(c => c.total === 25000 && c.received <= 25000));
  assert.equal(w.posted.find(m => m.loaded).cache, false);
  assert.ok(w.posted.at(-1).result);
});

test("a runtime copy that arrives after the model started never reports loading again", async () => {
  let rest;
  const w = worker({ cached: false, runtime: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10000)); rest = () => { c.enqueue(new Uint8Array(10000)); c.close(); }; } }) });
  await w.send({ input: photo(8, 8) });
  const seen = w.posted.length;
  rest();
  await new Promise(done => setTimeout(done, 20));
  assert.deepEqual(w.posted.slice(seen), []);
});

test("a load of the saved copy downloads nothing, and a missing copy ends it", async () => {
  const saved = worker(), missing = worker({ cached: false });
  await saved.send({ preload: true, cached: true });
  assert.deepEqual([saved.posted.at(-1), saved.fetched], [{ loaded: true, cache: true }, []]);
  await missing.send({ preload: true, cached: true });
  assert.deepEqual([missing.posted.at(-1).errorStage, missing.posted.at(-1).errorCode, missing.fetched], ["model_fetch", "cancelled", []]);
});

test("a model from the backup host says why on the note that ends the load", async () => {
  const w = worker({ cached: false, down: url => url.startsWith("https://ours.test/") });
  await w.send({ preload: true });
  assert.deepEqual(w.fetched.slice(1), ["https://ours.test/model.bin.gz", "https://ours.test/model.bin", "https://example.test/model.onnx"]);
  assert.deepEqual(w.posted.at(-1), { loaded: true, cache: false, fallback_reason: "mirror_http_5xx" });
});

test("only a browser that can pause WebAssembly gets the smaller runtime", async () => {
  const Suspending = class {}, promising = () => {}, validate = () => true;
  for (const [wasm, name] of [[{ Suspending, promising, validate }, "small"], [{ promising, validate }, "usual"], [{ Suspending, validate }, "usual"],
    [{ Suspending, promising, validate: () => false }, "usual"]]) {
    const w = worker({ wasm, cached: false });
    await w.send({ preload: true });
    assert.deepEqual([w.asked, w.fetched[0].split("/").at(-1)], [[name + ".mjs"], name + ".wasm"]);
  }
});

test("a tile the GPU could not finish is an error, never a black patch", async t => {
  const cases = {
    "memory ran out": [g => { g.error = { "out-of-memory": { message: "" } }; }, "webgpu_oom"],
    "a command was refused": [g => { g.error = { validation: { message: "Invalid buffer" } }; }, "webgpu_validation"],
    "the device is lost and the run never ends": [g => { g.wait = new Promise(() => {}); g.lose({ reason: "unknown" }); }, "webgpu_device_lost"],
  };
  for (const [name, [fail, code]] of Object.entries(cases)) await t.test(name, async () => {
    const w = worker();
    await w.send({ preload: true });
    assert.deepEqual(w.scopes, [], "every error scope is closed");
    fail(w.gpu);
    await w.send({ input: photo(8, 8) });
    assert.deepEqual([w.posted.at(-1).errorStage, w.posted.at(-1).errorCode], ["model_infer", code]);
    assert.equal(w.posted.some(m => m.result), false);
    assert.equal(w.counts().live, 0);
    assert.equal(w.counts().released, 1);
    assert.deepEqual(w.scopes, [], "error scopes close even when the run throws");
  });
});

test("a tile run that throws before it answers still frees its input tensor and session", async () => {
  const w = worker({ throwOnRun: true });
  await w.send({ input: photo(8, 8) });
  assert.equal(w.posted.at(-1).errorStage, "model_session");
  assert.equal(w.counts().live, 0);
  assert.equal(w.counts().released, 1);
  assert.deepEqual(w.scopes, []);
});

test("wrong numbers and a missing device both stop before a photo is enlarged", async () => {
  const cases = [
    // Layers that give nothing: the photo's own pixels, repeated.
    [{ check: [] }, "webgpu_validation"],
    [{ network: out => out.fill(NaN) }, "webgpu_validation"],
    [{ network: out => out.map(v => v * 0.98) }, "webgpu_validation"],
    [{ network: out => out.subarray(1) }, "webgpu_validation"],
    [{ create: () => { throw Object.assign(Error("no device"), { code: "webgpu_no_adapter" }); } }, "webgpu_no_adapter"],
  ];
  for (const [options, code] of cases) {
    const w = worker(options);
    await w.send({ preload: true });
    assert.deepEqual([w.posted.at(-1).errorStage, w.posted.at(-1).errorCode], ["model_session", code]);
    assert.equal(w.counts().live, 0);
    await w.send({ input: photo(8, 8) });
    assert.deepEqual([w.posted.at(-1).errorStage, w.posted.at(-1).errorCode], ["model_session", code]);
    assert.equal(w.posted.some(m => m.result), false);
    assert.equal(w.counts().live, 0);
  }
});

test("the worker program stands alone, on the runtime the Background Remover uses", () => {
  const program = upscaleGpuScript(colorScript());
  for (const code of [program, upscaleGpuScript()]) {
    const scope = {};
    new Function("self", code)(scope);
    assert.equal(typeof scope.onmessage, "function");
  }
  const [mine, theirs] = ["upscale-gpu.js", "cutout-gpu.js"].map(file => readFileSync(new URL("../src/tools/" + file, import.meta.url), "utf8"));
  const shared = code => [/onnxruntime-web@[\w.-]+/, /ort\.jspi\.min\.mjs/, /ort\.webgpu\.min\.mjs/, /\[0, 97, 115, 109[\d, ]+\]/].map(part => code.match(part)?.[0]);
  assert.deepEqual(shared(mine), shared(theirs));
  assert.ok(shared(mine).every(Boolean));
  assert.ok([webUpscaler.url, webUpscaler.object].every(part => program.includes(part)), "the file the CPU path uses");
});

// ---- The page's choice of GPU or CPU. ----
const gpuModule = new URL("../src/tools/upscale-gpu.js", import.meta.url).href;
const inferenceModule = new URL("../src/tools/inference.js", import.meta.url).href;
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140";
function page(t, { fallback = false, adapter = true, ...nav } = {}) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const gpu = { requestAdapter: async () => adapter ? { features: new Set(), info: { vendor: "apple", isFallbackAdapter: fallback } } : null };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0, deviceMemory: 16, hardwareConcurrency: 8, gpu, ...nav } });
  globalThis.__SITE_BUILD__ = true;
  t.after(() => { Object.defineProperty(globalThis, "navigator", old); delete globalThis.__SITE_BUILD__; });
}
let fresh = 0;
const choose = async () => (await import(gpuModule + "?" + ++fresh)).upscaleRunner("upscale");
const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", platform: "iPhone" };

test("only computers with a hardware adapter use the GPU", async t => {
  const cases = [
    [{}, "upscale-gpu"], [{ fallback: true }, "upscale"], [{ adapter: false }, "upscale"],
    [{ gpu: undefined }, "upscale"], [{ deviceMemory: 4 }, "upscale"], [{ connection: { saveData: true } }, "upscale"], [IPHONE, "upscale"],
    [{ userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel)", platform: "Linux armv8l" }, "upscale"],
    [{ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0" }, "upscale"],
    [{ maxTouchPoints: 5 }, "upscale"], [{ userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux x86_64" }, "upscale"],
  ];
  for (const [device, expected] of cases) await t.test(JSON.stringify(device), async t => {
    page(t, device);
    assert.equal(await choose(), expected);
  });
  await t.test("chat panels stay on the CPU", async t => {
    page(t);
    delete globalThis.__SITE_BUILD__;
    assert.equal(await choose(), "upscale");
  });
});

test("a slow network keeps only the photos chosen during it on the CPU", async t => {
  const connection = { effectiveType: "3g" };
  page(t, { connection });
  const { upscaleRunner } = await import(gpuModule + "?" + ++fresh);
  assert.equal(await upscaleRunner("upscale"), "upscale");
  connection.effectiveType = "4g";
  assert.equal(await upscaleRunner("upscale"), "upscale-gpu");
  // Once on the GPU, a slow moment changes nothing.
  connection.effectiveType = "3g";
  assert.equal(await upscaleRunner("upscale"), "upscale-gpu");
});

test("the CPU path uses up to four threads on computers and one on phones", async t => {
  const { upscaleThreads } = await import(inferenceModule);
  const threads = (hardwareConcurrency, more) => upscaleThreads({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0, hardwareConcurrency, ...more });
  assert.deepEqual([undefined, 2, 4, 6, 8, 18].map(n => threads(n)), [2, 2, 2, 3, 4, 4]);
  assert.deepEqual([threads(6, IPHONE), threads(8, { userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel)" }), threads(8, { maxTouchPoints: 5 })], [1, 1, 1]);
});

// One worker per answer. Each answer is the reply to one photo.
function workers(t, answers) {
  const made = [], old = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { made.push(this); this.sent = []; }
    addEventListener() {}
    postMessage(message, transfer) { this.sent.push([message, transfer]); const data = answers.shift(); queueMicrotask(() => this.onmessage?.({ data })); }
    terminate() { this.dead = true; }
  };
  t.after(() => { globalThis.Worker = old; });
  return made;
}
const context = () => ({ tool: { id: "upscale" }, signal: new AbortController().signal, status() {} });
// inference.js keeps its choice for the page, so these run in order on one copy.
test("a GPU failure sends the same photo to the CPU, and the page stays there", async t => {
  page(t);
  const { enlargePhoto, preload } = await import(inferenceModule);
  const { hold, release } = await import("../src/tools/warm.js");
  const input = photo(4, 4), result = new Uint8ClampedArray(768), failed = { error: "Device lost", errorName: "Error", errorStage: "model_infer", errorCode: "webgpu_device_lost" };
  hold("upscale");
  t.after(() => release("upscale"));
  await t.test("loading before there is a photo warms the worker the photo uses", async t => {
    const made = workers(t, [{ loaded: true, cache: true }, { result }]);
    await preload({ ...context(), preloadOnly: true }, "upscale");
    assert.equal(await enlargePhoto(context(), input), result);
    assert.deepEqual(made.map(w => w.sent.map(([m]) => m)), [[{ type: "upscale-gpu", preload: true }, { type: "upscale-gpu", input }]]);
    release("upscale");
    hold("upscale");
  });
  await t.test("a saved copy that is missing ends quietly, and the CPU does not try it again", async t => {
    const made = workers(t, [{ error: "Not cached", errorStage: "model_fetch", errorCode: "cancelled" }]), reports = [];
    const { onDiagnostic } = await import("../src/ui/metrics.js"), stop = onDiagnostic(e => reports.push(e));
    await assert.rejects(preload({ ...context(), preloadOnly: true, savedOnly: true }, "upscale"), { stage: "model_fetch" });
    stop();
    assert.deepEqual(made.map(w => w.sent.map(([m]) => m)), [[{ type: "upscale-gpu", preload: true, cached: true }]]);
    assert.deepEqual(reports.filter(e => e.event === "error" || e.action === "failed"), []);
  });
  await t.test("a failed model download is the photo's error, not the GPU's", async t => {
    workers(t, [{ error: "Model download failed", errorStage: "model_fetch", errorCode: "timeout" }]);
    await assert.rejects(enlargePhoto(context(), input), { stage: "model_fetch" });
  });
  await t.test("Cancel during the download stops the worker, and the CPU does not start it again", async t => {
    const made = workers(t, [{ status: "Downloading model…", transfer: { received: 1, total: 2 } }]), stop = new AbortController();
    const job = enlargePhoto({ ...context(), signal: stop.signal, status: () => stop.abort() }, input);
    await assert.rejects(job, { name: "AbortError" });
    assert.deepEqual(made.map(w => [w.sent.length, w.dead]), [[1, true]]);
  });
  await t.test("one warm worker crash reports one recovery before returning the photo", async t => {
    t.after(() => { release("upscale"); hold("upscale"); });
    const made = workers(t, [{ loaded: true, cache: true }, { result }]);
    await preload({ ...context(), preloadOnly: true }, "upscale");
    made[0].postMessage = () => queueMicrotask(() => made[0].onerror({ preventDefault() {} }));
    const errors = [];
    const { onDiagnostic } = await import("../src/ui/metrics.js");
    t.after(onDiagnostic(e => { if (e.event === "error") errors.push(e); }));
    assert.equal(await enlargePhoto(context(), input), result);
    assert.equal(made.length, 2);
    assert.deepEqual(errors.map(e => [e.action, e.fields.err_code, e.fields.fallback]),
      [["worker", "worker_failed", true]]);
  });
  await t.test("a new worker that fails hands the photo to the CPU", async t => {
    const made = workers(t, [failed, { result }, { result }]), ctx = context();
    assert.equal(await enlargePhoto(ctx, input), result);
    assert.equal(ctx.gpuFailed, "gpu_lost");
    assert.equal(await enlargePhoto(context(), input), result);
    assert.deepEqual(made.map(w => w.sent.map(([m, transfer]) => [m.type, m.input === input, transfer.length])),
      [[["upscale-gpu", true, 0]], [["upscale", true, 0], ["upscale", true, 0]]], "the photo's pixels stay on the page for the second try");
  });
});
