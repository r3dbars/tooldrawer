// Pressing Choose starts the model load while the person finds their file.
// Opening a tool still reads only what the device has saved, and phones and
// slow or metered connections wait for the file.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadsEarly } from "../src/tools/capabilities.js";
import { cachedModel } from "../src/tools/cached-model.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { cutoutOnGpu, fetchModel, infer, inference, prepareModel } from "../src/tools/inference.js";
import { release } from "../src/tools/warm.js";
import { onDiagnostic } from "../src/ui/metrics.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
const MAC = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 };

test("only computers on an ordinary connection load before a file is chosen", () => {
  assert.equal(loadsEarly(MAC), true);
  assert.equal(loadsEarly({ ...MAC, connection: { effectiveType: "4g" } }), true);
  assert.equal(loadsEarly({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 10 }), true);
  for (const nav of [
    { ...MAC, connection: { saveData: true } },
    { ...MAC, connection: { effectiveType: "3g" } },
    { ...MAC, connection: { effectiveType: "slow-2g" } },
    { userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)", platform: "Linux x86_64", maxTouchPoints: 0, connection: { effectiveType: "4g", type: "cellular" } },
    { userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux armv81", maxTouchPoints: 5 }, // an Android tablet asking for desktop pages
    { ...MAC, maxTouchPoints: 5 }, // an iPad asking for desktop pages
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 },
    { userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel)", platform: "Linux armv8l", maxTouchPoints: 5 },
  ]) assert.equal(loadsEarly(nav), false, JSON.stringify(nav));
});

class FakeWorker extends EventTarget {
  constructor() { super(); this.sent = []; }
  postMessage(message) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  reply(data) {
    this.onmessage?.({ data });
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}
function page(t) {
  const made = [], entries = [], saved = [globalThis.Worker, URL.createObjectURL, URL.revokeObjectURL];
  globalThis.Worker = class extends FakeWorker { constructor() { super(); made.push(this); } };
  URL.createObjectURL = () => "blob:synthetic";
  URL.revokeObjectURL = () => {};
  const stop = onDiagnostic((e) => entries.push(e));
  t.after(() => {
    stop();
    release("upscale");
    release("cutout");
    [globalThis.Worker, URL.createObjectURL, URL.revokeObjectURL] = saved;
  });
  return { made, loads: () => entries.filter((e) => e.event === "model_load") };
}
const OPEN = { type: "upscale", prepare: true }, CHOOSE = { ...OPEN, fetch: true };

test("opening a tool never asks for a download, and Choose asks the same worker once it may", async (t) => {
  const { made } = page(t);
  prepareModel("upscale", "upscale");
  await tick();
  assert.deepEqual(made[0].sent, [OPEN]);
  fetchModel("upscale", "upscale");
  await tick();
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].sent, [OPEN, CHOOSE]);
});

test("Choose before the tool's worker exists still loads, once, and the request does not outlive it", async (t) => {
  const { made } = page(t);
  prepareModel("upscale", "upscale");
  fetchModel("upscale", "upscale");
  await tick();
  assert.deepEqual(made.map((w) => w.sent), [[CHOOSE]]);
  release("upscale");
  prepareModel("upscale", "upscale");
  await tick();
  assert.deepEqual(made[1].sent, [OPEN]);
});

test("a load that finished before the file is one download, and the job is warm", async (t) => {
  const { made, loads } = page(t);
  fetchModel("upscale", "upscale");
  await tick();
  made[0].reply({ prepare: true, fetching: true });
  made[0].reply({ prepare: true, loaded: true, cache: false });
  assert.deepEqual(loads().map((e) => e.action), ["start", "cache_miss", "session_created", "ready"]);
  const ctx = { signal: new AbortController().signal, status() {}, tool: { id: "upscale" } };
  const job = infer(ctx, "upscale", new Uint8Array(4));
  await tick();
  assert.equal(made.length, 1);
  made[0].reply({ result: "done" });
  assert.equal(await job, "done");
  assert.equal(ctx.warm, true);
  assert.equal(loads().filter((e) => e.action === "start").length, 1);
  assert.equal(loads().at(-1).action, "first_infer");
});

test("a job that joins a load in progress shows it and times it once", async (t) => {
  const { made, loads } = page(t);
  fetchModel("upscale", "upscale");
  await tick();
  made[0].reply({ prepare: true, fetching: true });
  const said = [], ctx = { signal: new AbortController().signal, status: (s) => said.push(s), tool: { id: "upscale" } };
  const job = infer(ctx, "upscale", new Uint8Array(4));
  await tick();
  assert.equal(made.length, 1);
  made[0].reply({ status: "Loading the local model…" });
  made[0].reply({ prepare: true, loaded: true, cache: false });
  made[0].reply({ loaded: true, cache: false });
  made[0].reply({ result: "done" });
  assert.equal(await job, "done");
  assert.deepEqual(said, ["Loading the local model…"]);
  assert.equal(ctx.warm, false);
  const actions = loads().map((e) => e.action);
  for (const once of ["start", "ready", "first_infer"]) assert.equal(actions.filter((a) => a === once).length, 1, once);
  assert.ok(actions.includes("cache_miss") && !actions.includes("cache_hit"), actions.join());
});

const context = (id = "upscale", signal = new AbortController().signal) => ({ signal, status() {}, tool: { id } });
const count = (list, action) => list.filter((e) => e.action === action).length;

test("Choose tries again after a failed load or a cancelled job, and never makes a later visit download", async (t) => {
  const { made } = page(t);
  const reopened = async () => {
    release("upscale");
    prepareModel("upscale", "upscale");
    await tick();
    assert.deepEqual(made.at(-1).sent, [OPEN], "opening the tool again asks for no download");
  };
  fetchModel("upscale", "upscale");
  await tick();
  made[0].reply({ prepare: true, fetching: true });
  made[0].reply({ prepare: true, error: "Failed to fetch", errorName: "TypeError", errorStage: "model_fetch" });
  assert.equal(made[0].terminated, true);
  fetchModel("upscale", "upscale");
  await tick();
  assert.deepEqual(made.map((w) => w.sent), [[CHOOSE], [CHOOSE]]);
  // A job joins that load and is cancelled. That stops the download.
  const stop = new AbortController(), job = infer(context("upscale", stop.signal), "upscale", new Uint8Array(4));
  await tick();
  stop.abort();
  await assert.rejects(job);
  assert.equal(made[1].terminated, true);
  fetchModel("upscale", "upscale");
  await tick();
  assert.deepEqual(made[2]?.sent, [CHOOSE]);
  await reopened();
  // Failed again, then closed without another try.
  fetchModel("upscale", "upscale");
  made.at(-1).reply({ prepare: true, error: "Failed to fetch", errorName: "TypeError", errorStage: "model_fetch" });
  await reopened();
});

test("Choose, then closing the tool before its worker exists, loads nothing now or on the next open", async (t) => {
  const { made } = page(t);
  prepareModel("upscale", "upscale");
  fetchModel("upscale", "upscale");
  release("upscale");
  prepareModel("upscale", "upscale");
  await tick();
  const live = made.filter((w) => !w.terminated);
  assert.deepEqual(live.map((w) => w.sent), [[OPEN]]);
  assert.ok(made.every((w) => w === live[0] || !w.sent.length));
});

test("a job right after Choose waits for the worker on its way instead of loading a second copy", async (t) => {
  const { made, loads } = page(t);
  fetchModel("upscale", "upscale");
  const job = infer(context(), "upscale", new Uint8Array(4));
  await tick();
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].sent.map((m) => !!m.prepare), [true, false]);
  made[0].reply({ prepare: true, fetching: true });
  made[0].reply({ status: "Loading the local model…" });
  made[0].reply({ prepare: true, loaded: true, cache: false });
  made[0].reply({ loaded: true, cache: false });
  made[0].reply({ result: "done" });
  assert.equal(await job, "done");
  assert.deepEqual([count(loads(), "start"), count(loads(), "ready")], [1, 1]);
});

test("a load is timed from Choose, not from opening the tool, and names a switch to the backup host", async (t) => {
  const { made, loads } = page(t);
  const real = performance.now.bind(performance);
  let skipped = 0;
  t.mock.method(performance, "now", () => real() + skipped);
  prepareModel("upscale", "upscale");
  await tick();
  skipped = 60_000; // The person reads the page for a minute.
  fetchModel("upscale", "upscale");
  made[0].reply({ prepare: true, fetching: true });
  skipped += 2000;
  made[0].reply({ prepare: true, loaded: true, cache: false, fallback_reason: "mirror_http_5xx" });
  const ready = loads().find((e) => e.action === "ready").fields;
  assert.ok(ready.load_ms >= 2000 && ready.load_ms < 10_000, "load_ms " + ready.load_ms);
  assert.deepEqual([ready.mirror_fallback, ready.fallback_reason], [true, "mirror_http_5xx"]);
});

test("a job that waited only for the model to start was not warm", async (t) => {
  const { made, loads } = page(t);
  fetchModel("upscale", "upscale");
  await tick();
  made[0].reply({ prepare: true, fetching: true });
  const ctx = context(), job = infer(ctx, "upscale", new Uint8Array(4));
  await tick();
  // The bytes had arrived, so no "Loading" status reached this job.
  made[0].reply({ prepare: true, loaded: true, cache: false });
  made[0].reply({ loaded: true, cache: false });
  made[0].reply({ result: "done" });
  await job;
  assert.equal(ctx.warm, false);
  assert.deepEqual([count(loads(), "start"), count(loads(), "ready"), count(loads(), "first_infer")], [1, 1, 1]);
});

// The CPU cutout worker, with a stand-in library that asks for its weights as the real one does.
test("a photo sent while the cache is still being read joins the Choose download", async (t) => {
  const posted = [], self = { postMessage: (m) => posted.push(m) }, before = globalThis.self;
  let downloads = 0, arrive, giveUp;
  const refused = new Promise((r) => { giveUp = r; }), weights = new Promise((r) => { arrive = r; });
  const lib = {
    env: { backends: { onnx: { wasm: { wasmPaths: {} } } } },
    RawImage: { read: async () => ({}) },
    pipeline: async () => {
      if (self.onlyCachedModels) {
        await refused;
        throw Object.assign(Error("Skipped uncached model download"), { code: "cancelled" });
      }
      downloads++;
      await weights;
      return async () => [{ toBlob: async () => "cutout" }];
    },
  };
  globalThis.self = self;
  t.after(() => { globalThis.self = before; });
  const source = inference.toString().replace(/await import\([^)]+\)/g, "await __import()");
  new Function("__import", "self", `(${source})("synthetic", true)`)(async () => lib, self);
  const send = (data) => self.onmessage({ data });
  self.tdDelivery = { download_ms: 5, mirror_fallback: true, fallback_reason: "mirror_timeout" };
  // The look in the empty cache has been refused but has not ended. Choose, Choose again and a photo wait on it.
  const look = send({ prepare: true });
  await tick();
  const all = [look, send({ prepare: true, fetch: true }), send({ prepare: true, fetch: true }), send({ input: "photo" })];
  giveUp();
  await tick();
  arrive();
  await Promise.all(all);
  assert.equal(downloads, 1);
  assert.equal(posted.filter((m) => m.result).length, 1);
  assert.equal(posted.find((m) => m.prepare && m.loaded).fallback_reason, "mirror_timeout");
});

// The image worker itself, with a stand-in runtime, cache and network.
const SAVED = new Uint8Array([1, 2, 3]);
const MODEL = { url: "https://example.test/model.onnx", bytes: SAVED.length,
  integrity: "sha256-" + createHash("sha256").update(SAVED).digest("base64") };
function worker(t) {
  const posted = [], store = new Map(), self = { postMessage: (m) => posted.push(m) }, before = globalThis.caches;
  globalThis.caches = { open: async () => ({
    match: async (url) => store.get(String(url?.url ?? url))?.clone(),
    put: async (url, response) => void store.set(String(url?.url ?? url), response),
    delete: async (url) => store.delete(String(url?.url ?? url)),
  }) };
  t.after(() => { globalThis.caches = before; });
  let sessions = 0, asked = 0, answer;
  const network = new Promise((resolve) => { answer = () => resolve(new Response(SAVED)); });
  const ort = { env: { wasm: {} }, InferenceSession: { create: async () => { sessions++; return {}; } } };
  const source = compactWorker.toString().replace(/await import\([^)]+\)/g, "await __import()");
  new Function("__import", "self", "fetch", "model", "cachedModel", "enlarge", `(${source})(model, cachedModel, enlarge)`)(
    async () => ort, self, async () => { asked++; return (await network).clone(); }, MODEL, cachedModel,
    async () => new Uint8ClampedArray(16));
  return { posted, answer, send: (data) => self.onmessage({ data }), get sessions() { return sessions; }, get asked() { return asked; } };
}

test("the image worker downloads only when told to, and a waiting job joins that download", async (t) => {
  const w = worker(t);
  await w.send(OPEN);
  assert.deepEqual([w.posted, w.asked], [[], 0]);
  const load = w.send(CHOOSE);
  await tick();
  assert.deepEqual(w.posted, [{ prepare: true, fetching: true }]);
  const job = w.send({ type: "upscale", input: {} });
  await tick();
  assert.equal(w.posted.at(-1).status, "Loading the local model…");
  w.answer();
  await Promise.all([load, job]);
  assert.deepEqual([w.asked, w.sessions], [1, 1]);
  assert.ok(w.posted.some((m) => m.prepare && m.loaded && m.cache === false));
  assert.ok(w.posted.some((m) => !m.prepare && m.loaded && m.cache === false));
  assert.equal(w.posted.filter((m) => m.result).length, 1);
  // Choosing the next file finds the model ready.
  w.posted.length = 0;
  await w.send(CHOOSE);
  assert.deepEqual([w.posted, w.asked, w.sessions], [[], 1, 1]);
});

// Last: a GPU failure turns the GPU off for the rest of this module's life.
test("a GPU that fails once the weights arrive is not tried again before the CPU takes the photo", async (t) => {
  const { made, loads } = page(t);
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator"), bitmap = globalThis.createImageBitmap;
  const gpu = { requestAdapter: async () => ({ features: new Set(["shader-f16"]), info: { vendor: "apple" } }) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { ...MAC, deviceMemory: 16, gpu } });
  globalThis.createImageBitmap = async () => ({});
  globalThis.__SITE_BUILD__ = true;
  t.after(() => {
    Object.defineProperty(globalThis, "navigator", nav);
    globalThis.createImageBitmap = bitmap;
    delete globalThis.__SITE_BUILD__;
  });
  const until = async (done) => { for (let i = 0; i < 100 && !done(); i++) await tick(); };
  fetchModel("cutout", "cutout");
  await until(() => made.length);
  made[0].reply({ prepare: true, fetching: true });
  const ctx = context("cutout"), job = cutoutOnGpu(ctx, {});
  await until(() => made[0].sent.length > 1);
  made[0].reply({ status: "Loading model · 23 MB" });
  const broken = { error: "No device", errorName: "Error", errorStage: "model_session", errorCode: "webgpu_no_adapter" };
  made[0].reply({ prepare: true, ...broken });
  made[0].reply({ status: "Loading model…" });
  made[0].reply(broken);
  await until(() => made.length > 1);
  made[1]?.reply(broken);
  assert.equal(await job, undefined, "the CPU takes over");
  assert.equal(made.length, 1, "GPU workers started");
  assert.equal(ctx.gpuFailed, "gpu_init_failed");
  assert.deepEqual([count(loads(), "start"), count(loads(), "failed")], [1, 1]);
});
