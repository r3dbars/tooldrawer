// The chat card's Upscaler when a download goes quiet, and the order in which a
// preparation, its claim and the job can meet. Runs the real page code (infer,
// warm) against the real worker program, with only the network and runtime faked.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hold, release } from "../src/tools/warm.js";
import { infer, prepareModel } from "../src/tools/inference.js";
import { cachedModel } from "../src/tools/cached-model.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { downloadPinned } from "../src/tools/pinned-download.js";
import { upscaleTiles } from "../src/tools/upscale-tiles.js";

const CDN = "https://cdn.jsdelivr.net/", BACKUP = "https://fastly.jsdelivr.net/";
// Each card gets a model of its own. The download lock is named after the hash, and a
// worker ended here keeps its lock, which a real one gives back.
const model = {
  url: "https://example.test/model.onnx",
  backup: "https://backup.test/model.onnx",
  object: "https://ours.test/model.bin",
  bytes: 3,
};
const GZIP = model.object + ".gz";
const modelHost = url => url === model.url || url === model.backup
  || url === model.object || url === GZIP;
let FAKE, made = 0;
const pin = () => {
  FAKE = new Uint8Array([1, ++made & 255, made >> 8]);
  model.integrity = "sha256-" + createHash("sha256").update(FAKE).digest("base64");
};
pin();
const immediate = globalThis.setImmediate, turns = async (n = 1) => { while (n-- > 0) await new Promise((r) => immediate(r)); };
const input = () => ({ width: 40, height: 40, rgb: new Uint8ClampedArray(6400).fill(9) });

// WASM arrives in 4 pieces. pause(url, piece) holds a piece for that many seconds, Infinity for ever.
// lag(kind) is how many turns a step takes. hang(url) is true for a request that never answers.
// body(url) is the model bytes for that host. pinned uses the website's gzip → original → source order.
function card(t, { lag = () => 1, hang = () => false, pause = () => 0, saved = new Map(),
  body = () => FAKE, pinned = false } = {}) {
  const asked = [], workers = [], pendingDigests = new Set();
  const subtle = globalThis.crypto?.subtle, origDigest = subtle?.digest;
  const hadOwnDigest = subtle ? Object.hasOwn(subtle, "digest") : false;
  if (subtle && origDigest) {
    // Track in-flight real SHA-256 digests so settle() waits for libuv thread-pool
    // completion before advancing simulated setTimeout clocks, without skipping verification.
    subtle.digest = function (...args) {
      const pending = origDigest.apply(this, args);
      pendingDigests.add(pending);
      pending.then(() => pendingDigests.delete(pending), () => pendingDigests.delete(pending));
      return pending;
    };
  }
  const before = { Worker: globalThis.Worker, caches: globalThis.caches, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const network = async (url, signal) => {
    asked.push(url);
    if (hang(url)) return new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));
    await turns(lag("network"));
  };
  globalThis.caches = { open: async () => ({
    match: async (key) => { await turns(lag("cache")); return saved.has(key) ? new Response(saved.get(key)) : undefined; },
    put: async (key, res) => { saved.set(key, new Uint8Array(await res.arrayBuffer())); },
    delete: async (key) => saved.delete(key),
  }) };
  const source = compactWorker.toString().replace(/\bimport\(([^)]+)\)/g, "__imports($1)");
  globalThis.Worker = class extends EventTarget {
    constructor() {
      super();
      workers.push(this);
      // Like the real one: each address is its own copy, which reads its WASM once.
      const copies = new Map(), runtime = (from) => {
        let started;
        const ort = { env: { wasm: {} }, Tensor: class { constructor(_t, _d, dims) { this.dims = dims; } }, InferenceSession: { create: async () => {
          await (started ??= this.self.fetch(ort.env.wasm.wasmPaths + "ort-wasm-simd-threaded.wasm").then((r) => r.arrayBuffer()));
          return { release: async () => {}, run: async ({ input: { dims: [, , h, w] } }) => { await turns(lag("run")); return { output: { data: new Float32Array(w * h * 9).fill(0.5) } }; } };
        } } };
        if (!copies.has(from)) copies.set(from, ort);
        return copies.get(from);
      };
      const wasm = async (url) => {
        await network(url);
        let piece = 0;
        return new Response(new ReadableStream({ async pull(out) {
          const wait = pause(url, piece);
          if (wait) await new Promise((r) => wait < Infinity && setTimeout(r, wait * 1000));
          if (piece++ < 4) out.enqueue(new Uint8Array(8)); else out.close();
        } }), { headers: { "content-type": "application/wasm" } });
      };
      // A message from the worker reaches the page a turn or more later, in order.
      this.queue = Promise.resolve();
      this.self = { fetch: wasm, postMessage: (data) => { this.queue = this.queue.then(() => turns(lag("post"))).then(() => {
        if (this.dead) return;
        this.onmessage?.({ data });
        this.dispatchEvent(new MessageEvent("message", { data }));
      }); } };
      // The module itself takes time to start. Messages wait for it.
      const modelFetch = async (url, { signal } = {}) => { await network(url, signal); return new Response(body(url)); };
      const downloadCopy = pinned ? new Function("fetch", "return " + downloadPinned.toString())(modelFetch) : undefined;
      this.started = turns(lag("start")).then(() => new Function("self", "__imports", "fetch", "...args", "return (" + source + ")(...args)")(this.self,
        async (url) => { await network(url); return runtime(url); },
        modelFetch,
        { ...model }, cachedModel, upscaleTiles, 1, (graph) => graph, downloadCopy));
    }
    postMessage(data) { this.started = this.started.then(() => { if (!this.dead) this.self.onmessage({ data }); }); }
    terminate() { this.dead = true; }
  };
  URL.createObjectURL = () => "blob:synthetic";
  URL.revokeObjectURL = () => {};
  const restore = () => {
    pin();
    release("upscale");
    if (subtle && origDigest) {
      if (hadOwnDigest) subtle.digest = origDigest;
      else delete subtle.digest;
    }
    Object.assign(globalThis, { Worker: before.Worker, caches: before.caches });
    Object.assign(URL, { createObjectURL: before.create, revokeObjectURL: before.revoke });
  };
  t?.after(restore);
  return { asked, workers, saved, pendingDigests, restore };
}
const job = () => {
  const controller = new AbortController(), statuses = [];
  const ctx = { tool: { id: "upscale" }, signal: controller.signal, status: (s) => statuses.push(s) };
  return { statuses, result: infer(ctx, "upscale", input()) };
};
// Advance the page's and the worker's clocks together, a second at a time.
async function settle(t, promise, seconds, pendingDigests) {
  let end;
  promise.then((value) => (end = { value }), (error) => (end = { error }));
  for (let s = 0; s <= seconds; s++) {
    await turns(40);
    for (let pass = 0; pass < 20 && pendingDigests?.size; pass++) {
      await Promise.allSettled([...pendingDigests]);
      await turns(40);
    }
    if (end) return { ...end, seconds: s };
    t.mock.timers.tick(1000);
  }
  return { seconds };
}

test("any order of preparation, claim and job gives a picture", async () => {
  let seed = 67;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const seen = new Set();
  for (let i = 0; i < 1500; i++) {
    const saved = new Map(random(2) ? [[model.url, FAKE]] : []);
    const c = card(null, { lag: () => random(6), saved });
    try {
      const order = random(3), wait = random(30);
      let j;
      if (order === 0) { hold("upscale"); j = job(); await turns(wait); prepareModel("upscale", "upscale"); }
      else { prepareModel("upscale", "upscale"); await turns(order === 1 ? wait : 0); j = job(); }
      const out = await Promise.race([j.result, turns(3000).then(() => "stalled")]);
      assert.notEqual(out, "stalled", `case ${i}: order ${order}, wait ${wait}, saved ${saved.size}`);
      assert.equal(out.length, 40 * 40 * 9);
      seen.add([order, c.workers.length].join());
    } finally { c.restore(); }
  }
  assert.ok(seen.size > 3, [...seen].join(" "));
});

const script = (url) => url.startsWith(CDN) && url.endsWith(".mjs"), wasm = (url) => url.startsWith(CDN) && url.endsWith(".wasm");
const once = (n = 0) => (url) => url === model.url && !n++;
for (const [step, options, limit, prepared] of [
  ["the runtime script", { hang: script }, 13],
  // The preparation waits 12 seconds and stops at the missing model. The job then asks again.
  ["the runtime script, while preparing", { hang: script }, 25, true],
  ["the runtime's WASM", { hang: wasm }, 13],
  ["the runtime's WASM, half way", { pause: (url, piece) => wasm(url) && piece === 2 ? Infinity : 0 }, 13],
  ["the model", { hang: once() }, 32],
]) test(`${step} going quiet once does not cost the photo`, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, options);
  if (prepared) { prepareModel("upscale", "upscale"); await turns(20); } else hold("upscale");
  const end = await settle(t, job().result, 200, c.pendingDigests);
  assert.equal(end.error?.message, undefined);
  assert.equal(end.value?.length, 40 * 40 * 9);
  assert.ok(end.seconds <= limit, `took ${end.seconds} s`);
  assert.equal(c.asked.some((url) => url.startsWith(BACKUP)), step !== "the model");
  if (step === "the model") assert.ok(c.asked.includes(model.backup), "the backup host served the file");
});

test("a slow runtime download that keeps moving is left alone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, { pause: () => 11 });
  hold("upscale");
  const end = await settle(t, job().result, 100, c.pendingDigests);
  assert.equal(end.value?.length, 40 * 40 * 9);
  assert.ok(end.seconds > 40);
  assert.ok(!c.asked.some((url) => url.startsWith(BACKUP)));
});

test("with every host quiet the card says so well inside 120 seconds, and names a timeout", async (t) => {
  for (const [hang, limit] of [
    [(url) => url.endsWith(".mjs"), 25],
    [(url) => url.endsWith(".wasm"), 25],
    // Both model hosts, then one more try at the last after a timeout.
    [url => url === model.url || url === model.backup, 95],
  ]) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const c = card(null, { hang });
    try {
      hold("upscale");
      const end = await settle(t, job().result, 200, c.pendingDigests);
      assert.deepEqual([end.error?.code, end.error?.stage], ["timeout", "model_fetch"]);
      assert.ok(end.seconds <= limit, `took ${end.seconds} s`);
      assert.doesNotMatch(end.error.message, /stopped responding/);
    } finally { c.restore(); t.mock.timers.reset(); }
  }
});

test("a quiet first host does not cost the photo: the backup copy is checked and used", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, { hang: url => url === model.url });
  hold("upscale");
  const end = await settle(t, job().result, 80, c.pendingDigests);
  assert.equal(end.error?.message, undefined);
  assert.equal(end.value?.length, 40 * 40 * 9);
  assert.ok(end.seconds <= 32, `took ${end.seconds} s`);
  assert.deepEqual(c.asked.filter(modelHost), [model.url, model.backup]);
});

test("wrong bytes on the first host still enlarge the photo from the backup copy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, { body: url => url === model.url ? new Uint8Array([9, 9, 9]) : FAKE });
  hold("upscale");
  const end = await settle(t, job().result, 40, c.pendingDigests);
  assert.equal(end.error?.message, undefined);
  assert.equal(end.value?.length, 40 * 40 * 9);
  assert.ok(end.seconds <= 5, `took ${end.seconds} s`);
  assert.deepEqual(c.asked.filter(modelHost), [model.url, model.backup]);
});

test("wrong bytes on every model host fail the load as a hash mismatch, never a picture", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, { body: () => new Uint8Array([9, 9, 9]) });
  hold("upscale");
  const end = await settle(t, job().result, 40, c.pendingDigests);
  assert.deepEqual([end.error?.code, end.error?.stage], ["hash_mismatch", "model_fetch"]);
  assert.ok(end.seconds <= 5, `took ${end.seconds} s`);
  assert.deepEqual(c.asked.filter(modelHost), [model.url, model.backup]);
});

test("the website gzip copy going quiet uses our original copy, then the pinned source", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, { pinned: true, hang: url => url === GZIP });
  hold("upscale");
  const end = await settle(t, job().result, 40, c.pendingDigests);
  assert.equal(end.error?.message, undefined);
  assert.equal(end.value?.length, 40 * 40 * 9);
  assert.ok(end.seconds <= 14, `took ${end.seconds} s`);
  assert.deepEqual(c.asked.filter(modelHost), [GZIP, model.object]);
});

test("the website's gzip copy with a wrong byte is replaced by a verified original copy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, { pinned: true, body: url => url === GZIP ? new Uint8Array([9, 9, 9]) : FAKE });
  hold("upscale");
  const end = await settle(t, job().result, 40, c.pendingDigests);
  assert.equal(end.error?.message, undefined);
  assert.equal(end.value?.length, 40 * 40 * 9);
  assert.deepEqual(c.asked.filter(modelHost), [GZIP, model.object]);
});

test("with every website copy quiet the card names a timeout well inside 120 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card(t, { pinned: true, hang: modelHost });
  hold("upscale");
  const end = await settle(t, job().result, 80, c.pendingDigests);
  assert.deepEqual([end.error?.code, end.error?.stage], ["timeout", "model_fetch"]);
  assert.ok(end.seconds <= 55, `took ${end.seconds} s`);
  assert.doesNotMatch(end.error.message, /stopped responding/);
  assert.ok(c.asked.includes(GZIP) && c.asked.includes(model.object) && c.asked.includes(model.url));
});

test("the chat worker names why it left the first host", async () => {
  const posted = [], asked = [];
  const fetch = async (url) => {
    asked.push(url);
    if (url === model.url) return new Response("", { status: 503 });
    return new Response(FAKE);
  };
  const caches = { open: async () => ({
    match: async () => undefined, put: async () => {}, delete: async () => true,
  }) };
  const self = { postMessage: m => posted.push(m) };
  const ort = { env: { wasm: {} }, InferenceSession: { create: async () => ({}) } };
  const source = compactWorker.toString().replace(/await import\(/g, "await __import(");
  const load = new Function("caches", "globalThis", "return " + cachedModel.toString())(caches, { crypto, caches });
  new Function("self", "__import", "fetch", "return (" + source + ")")(self, async () => ort, fetch)(
    { ...model }, load, null, 1);
  await self.onmessage({ data: { type: "upscale", preload: true } });
  assert.deepEqual(asked.filter(modelHost), [model.url, model.backup]);
  assert.deepEqual(posted.at(-1), { prepare: undefined, loaded: true, cache: false, fallback_reason: "mirror_http_5xx" });
});
