// One load per model, whichever started first: opening the tool, pressing
// Choose, a sample or a file. The model line (model-note.js) owns the early
// ones, studio.js lets a job join them and the image workers keep the result.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadsEarly } from "../src/tools/capabilities.js";
import { cachedModel } from "../src/tools/cached-model.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { infer, preload, prepareModel } from "../src/tools/inference.js";
import { deferModel } from "../src/tools/model-storage.js";
import { webUpscaler } from "../src/tools/real-upscale.js";
import { mountDrawer } from "../src/tools/studio.js";
import { hold, release } from "../src/tools/warm.js";
import { onDiagnostic, startMetrics } from "../src/ui/metrics.js";
import { loadModel, showModelNote, stopModelDownloads } from "../src/ui/model-note.js";
import { checkReports } from "./reports.mjs";

const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(check()); };
const MAC = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 };

test("only computers on an ordinary connection load on Choose", () => {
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
  checkReports(t, "upscale");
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
  return { made, entries, loads: () => entries.filter((e) => e.event === "model_load") };
}
const early = () => ({ signal: new AbortController().signal, status() {}, tool: { id: "upscale" }, preloadOnly: true });
const later = () => ({ signal: new AbortController().signal, status() {}, tool: { id: "upscale" } });

test("a load that finished before the file is one download, and the job is warm", async (t) => {
  const { made, loads } = page(t);
  hold("upscale");
  const loading = preload(early(), "upscale");
  await tick();
  assert.deepEqual(made[0].sent, [{ type: "upscale", preload: true }]);
  made[0].reply({ status: "Preparing model…" });
  made[0].reply({ loaded: true, cache: false });
  await loading;
  const ctx = later(), job = infer(ctx, "upscale", new Uint8Array(4));
  await tick();
  assert.equal(made.length, 1);
  made[0].reply({ result: "done" });
  assert.equal(await job, "done");
  assert.equal(ctx.warm, true);
  assert.deepEqual(loads().map((e) => e.action),
    ["start", "fetch_start", "cache_miss", "fetch_done", "session_created", "ready", "first_infer"]);
  assert.equal(new Set(loads().map((e) => e.fields.load)).size, 1);
  assert.ok(loads()[0].fields.load);
});

test("an early load that fails is a recovery, and the job starts a fresh one", async (t) => {
  const { made, entries } = page(t);
  hold("upscale");
  const loading = assert.rejects(preload(early(), "upscale"));
  await tick();
  made[0].reply({ error: "Failed to fetch", errorName: "TypeError", errorStage: "model_fetch" });
  await loading;
  const failed = entries.filter((e) => e.event === "error");
  assert.deepEqual(failed.map((e) => [e.action, e.fields.fallback]), [["model_fetch", true]]);
  assert.equal(made[0].terminated, true);
  const job = infer(later(), "upscale", new Uint8Array(4));
  await tick();
  assert.equal(made.length, 2);
  made[1].reply({ result: "done" });
  assert.equal(await job, "done");
});

test("the first result is timed from its job, not from when the model was ready", async (t) => {
  const { made, loads } = page(t);
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const first = () => loads().find((e) => e.action === "first_infer").fields.first_infer_ms;
  hold("upscale");
  const loading = preload(early(), "upscale");
  await tick();
  made[0].reply({ status: "Preparing model…" });
  made[0].reply({ loaded: true, cache: false });
  await loading;
  await pause(300);
  const job = infer(later(), "upscale", new Uint8Array(4));
  await tick();
  made[0].reply({ result: "done" });
  await job;
  assert.ok(first() < 200, first() + " ms");
  // A chat prepares its saved model another way, with the same rule.
  release("upscale");
  prepareModel("upscale", "upscale");
  await tick();
  made[1].reply({ prepare: true, loaded: true });
  await pause(300);
  const chat = infer(later(), "upscale", new Uint8Array(4));
  await tick();
  made[1].reply({ result: "done" });
  await chat;
  const second = loads().filter((e) => e.action === "first_infer").at(-1).fields.first_infer_ms;
  assert.equal(loads().filter((e) => e.action === "first_infer").length, 2);
  assert.ok(second < 200, second + " ms");
});

// Just enough page for the model line and a drawer.
class Node extends EventTarget {
  constructor() { super(); Object.assign(this, { children: [], className: "", textContent: "", hidden: false, isConnected: true, dataset: {}, style: { removeProperty() {} } }); }
  get classList() { return { toggle() {}, add() {}, remove() {}, contains: () => false }; }
  get firstChild() { return this.children[0]; }
  get firstElementChild() { return this.children[0]; }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  before(node) { this.above = node; }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelector(name) { return this.querySelectorAll(name)[0] ?? null; }
  querySelectorAll(name) {
    return this.children.flatMap((c) => c instanceof Node
      ? [...(c.className.split(" ").includes(name.slice(1)) ? [c] : []), ...c.querySelectorAll(name)] : []);
  }
  cloneNode() { return new Node(); } replaceWith() {}
  setAttribute() {} getAttribute() { return null; } removeAttribute() {} remove() {} focus() {} click() {}
}
function dom(t) {
  const names = ["document", "window", "localStorage", "sessionStorage", "caches", "location", "MutationObserver", "navigator", "self", "innerWidth", "__SITE_BUILD__"];
  const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const kept = new Map(), saved = [];
  const set = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  set("document", Object.assign(new EventTarget(), { hidden: false, body: new Node(), createElement: () => new Node(),
    createElementNS: () => new Node(), getElementById: () => null, querySelector: () => null, hasFocus: () => false }));
  set("window", new EventTarget());
  set("localStorage", { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) });
  set("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  set("caches", { has: async () => true, open: async () => ({ keys: async () => saved.map((url) => ({ url })) }) });
  set("location", { origin: "https://tooldrawer.app", protocol: "https:", hash: "", search: "" });
  set("MutationObserver", class { observe() {} disconnect() {} });
  set("navigator", { ...MAC, onLine: true, hardwareConcurrency: 8 });
  set("self", globalThis);
  set("innerWidth", 1000);
  set("__SITE_BUILD__", true);
  t.after(() => {
    showModelNote("none", new Node());
    for (const [name, was] of before) was ? Object.defineProperty(globalThis, name, was) : delete globalThis[name];
  });
  return saved;
}
// The model line above a tool whose loads the test ends itself.
async function line(id) {
  const bar = new Node(), asked = [];
  const tool = { preloadModel: (report, signal, savedOnly) =>
    new Promise((resolve, reject) => asked.push({ report, signal, savedOnly, resolve, reject })) };
  showModelNote(id, bar, () => tool);
  await tick();
  const note = bar.children[0];
  return { asked, says: () => note.children.at(-1).textContent, panel: bar.children[2], cancel: () => bar.children[2].children[1].onclick() };
}

test("Choose before the line's own start is one load with one progress line", async (t) => {
  dom(t);
  const { asked, panel } = await line("upscale");
  loadModel();
  loadModel();
  assert.deepEqual([asked.length, panel.hidden], [1, true]);
  await until(() => !panel.hidden);
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(asked.length, 1);
  asked[0].resolve(true);
  await tick();
  assert.equal(panel.hidden, true);
});

test("a load that ends at once never moves the controls for its progress line", async (t) => {
  dom(t);
  const { asked, panel } = await line("upscale");
  loadModel();
  asked[0].resolve(true);
  await new Promise((r) => setTimeout(r, 260));
  assert.deepEqual([asked.length, panel.hidden], [1, true]);
});

test("Choose tries again after a failed load, with the same progress line and Cancel", async (t) => {
  dom(t);
  const { asked, panel, cancel } = await line("clean-audio");
  await until(() => asked.length === 1);
  asked[0].reject(Error("offline"));
  await until(() => panel.hidden);
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(asked.length, 1, "the page does not try again by itself");
  loadModel();
  assert.equal(asked.length, 2);
  await until(() => !panel.hidden);
  cancel();
  assert.deepEqual([asked[1].signal.aborted, panel.hidden], [true, true]);
  // Cancel is remembered until the person gives a file.
  loadModel();
  assert.equal(asked.length, 2);
});

test("opening a tool whose model is saved loads it quietly, from this device only", async (t) => {
  const saved = dom(t);
  saved.push(webUpscaler.url);
  // Cancel and Delete are about downloads. This is not one.
  deferModel("upscale");
  const { asked, panel } = await line("upscale");
  await until(() => asked.length === 1);
  assert.deepEqual([asked[0].savedOnly, panel.hidden], [true, true]);
  loadModel();
  assert.equal(asked.length, 1, "Choose joins it");
  // Clearing the saved models stops it.
  stopModelDownloads();
  assert.equal(asked[0].signal.aborted, true);
  // A cancelled job took the loaded model with it. Choose gets it back.
  loadModel();
  assert.deepEqual([asked.length, asked[1].savedOnly, panel.hidden], [2, true, true]);
});

test("a saved model that did not start is not called ready", async (t) => {
  const saved = dom(t);
  saved.push(webUpscaler.url);
  const { asked, says } = await line("upscale");
  await until(() => asked.length === 1);
  assert.equal(says(), "Ready on this device");
  asked[0].resolve(false);
  await until(() => says() === "Saved on this device");
  loadModel();
  asked[1].resolve(true);
  await until(() => says() === "Ready on this device");
});

test("Data Saver and a hidden page leave a saved model alone", async (t) => {
  const saved = dom(t);
  saved.push(webUpscaler.url);
  navigator.connection = { saveData: true };
  const first = await line("upscale");
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(first.asked.length, 0);
  navigator.connection = undefined;
  document.hidden = true;
  const second = await line("upscale");
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(second.asked.length, 0);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await until(() => second.asked.length === 1);
});

test("a job that joins an early load is not warm, and clearing models does not restart it", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { window.dispatchEvent(new Event("pagehide")); globalThis.fetch = real; });
  dom(t);
  const { made, entries } = page(t);
  // Runs are recorded only on a page that reports. Nothing leaves this one.
  globalThis.fetch = async () => new Response(null, { status: 202 });
  startMetrics("app", false);
  const drawer = mountDrawer({ id: "upscale", name: "Image Upscaler", pick: "Choose a photo", accept: "image/*", formats: "JPG" },
    { container: new Node(), onStatus() {}, isStandalone: () => true, isConnected: () => false, browserLink: () => new Node() });
  const line = new AbortController();
  void drawer.preloadModel(() => {}, line.signal);
  await until(() => made.length === 1);
  // A photo that is too large is refused at once. The model keeps loading for the next one.
  const ends = () => entries.filter((e) => e.event === "run_finished");
  drawer.acceptFiles([new File([new Uint8Array(13e6)], "photo.png", { type: "image/png" })]);
  line.abort();
  await until(() => ends().length === 1);
  assert.equal(ends()[0].fields.warm, false);
  assert.equal(made[0].terminated, undefined);
  // A photo that can be opened joins the same load.
  const bitmap = globalThis.createImageBitmap;
  t.after(() => { globalThis.createImageBitmap = bitmap; });
  globalThis.createImageBitmap = async () => ({ width: 8, height: 8, close() {} });
  drawer.acceptFiles([new File([new Uint8Array(20)], "small.bmp", { type: "image/bmp" })]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ends().length, 1, "it waits for the model");
  made[0].reply({ loaded: true, cache: false });
  // The stand-in page cannot draw a photo, so the run stops there. The model stays.
  await until(() => ends().length === 2);
  assert.equal(ends()[1].fields.warm, false);
  assert.deepEqual([made.length, made[0].terminated], [1, undefined]);
  drawer.onDeactivate();
  assert.equal(made[0].terminated, true);
});

// The image worker itself, with a stand-in runtime, cache and network.
const SAVED = new Uint8Array([1, 2, 3]);
const MODEL = { url: "https://example.test/model.onnx", bytes: SAVED.length, runtimeBytes: SAVED.length,
  integrity: "sha256-" + createHash("sha256").update(SAVED).digest("base64") };
function worker(t, store = new Map()) {
  const posted = [], self = { postMessage: (m) => posted.push(m) }, before = globalThis.caches;
  globalThis.caches = { open: async () => ({
    match: async (url) => store.get(String(url?.url ?? url))?.clone(),
    put: async (url, response) => void store.set(String(url?.url ?? url), response),
    delete: async (url) => store.delete(String(url?.url ?? url)),
  }) };
  t.after(() => { globalThis.caches = before; });
  const asked = [];
  let sessions = 0;
  const ort = { env: { wasm: {} }, InferenceSession: { create: async () => { sessions++; return {}; } } };
  const source = compactWorker.toString().replace(/await import\([^)]+\)/g, "await __import()");
  new Function("__import", "self", "fetch", "model", "cachedModel", "enlarge", `(${source})(model, cachedModel, enlarge)`)(
    async () => ort, self, async (url) => { asked.push(url.split("/").pop()); return new Response(SAVED); }, MODEL, cachedModel,
    async () => new Uint8ClampedArray(16));
  return { posted, asked, store, send: (data) => self.onmessage({ data }), get sessions() { return sessions; } };
}

test("a load from saved files never downloads", async (t) => {
  const quiet = { type: "upscale", preload: true, cached: true };
  const empty = worker(t);
  await empty.send(quiet);
  assert.deepEqual(empty.asked, []);
  assert.equal(empty.posted.at(-1).errorCode, "cancelled");
  const w = worker(t);
  await w.send({ type: "upscale", preload: true });
  const next = worker(t, w.store);
  await next.send(quiet);
  assert.equal(next.posted.at(-1).cache, true);
  assert.deepEqual([next.asked, next.sessions], [[], 1]);
});

test("an early load and its job download the weights and the runtime once each", async (t) => {
  const w = worker(t), preload = { type: "upscale", preload: true };
  await w.send(preload);
  await w.send(preload);
  // A preload waits for this answer, even from a worker that is ready.
  assert.deepEqual(w.posted.filter((m) => m.loaded).map((m) => m.cache), [false, false]);
  assert.equal(w.posted.some((m) => m.result), false);
  await w.send({ type: "upscale", input: { width: 2, height: 2 } });
  assert.equal(w.posted.filter((m) => m.result).length, 1);
  assert.deepEqual([w.asked, w.sessions], [["model.onnx", "ort-wasm-simd-threaded.wasm"], 1]);
});

test("a lost connection reads the same in the Audio Enhancer, and the next try downloads again", async (t) => {
  const { prepareNoise } = await import("../src/tools/sound.js");
  const real = globalThis.fetch, asked = [];
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => { asked.push(String(url)); throw new TypeError("Failed to fetch"); };
  const ctx = { signal: new AbortController().signal, status() {} };
  const wanted = { message: /^Could not download the local model\. Check your connection.*\(Code: fetch_failed\)$/ };
  await assert.rejects(prepareNoise(ctx), wanted);
  const first = asked.length;
  assert.ok(first > 0);
  await assert.rejects(prepareNoise(ctx), wanted);
  assert.ok(asked.length > first, "a failed load is not kept");
});
