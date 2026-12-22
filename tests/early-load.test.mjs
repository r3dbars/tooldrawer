// Pressing Choose starts the model load while the person finds their file.
// Opening a tool still reads only what the device has saved, and phones and
// slow or metered connections wait for the file.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadsEarly } from "../src/tools/capabilities.js";
import { cachedModel } from "../src/tools/cached-model.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { fetchModel, infer, prepareModel } from "../src/tools/inference.js";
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

test("the image worker answers a preload even when its model is ready", async (t) => {
  const w = worker(t), preload = { type: "upscale", preload: true };
  w.answer();
  await w.send(preload);
  await w.send(preload);
  assert.deepEqual(w.posted.filter((m) => m.loaded).map((m) => m.cache), [false, false]);
  assert.deepEqual([w.asked, w.sessions], [1, 1]);
  assert.equal(w.posted.some((m) => m.result), false);
});
