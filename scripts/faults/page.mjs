// One browser visit for the fault suite, run in its own worker thread so every visit gets fresh
// module state. It loads the real page telemetry (src/ui/metrics.js), the real shared model
// engine (src/tools/engine.js), the real panel lifecycle watcher (src/ui/panel-app.js), the real
// host error classifier (src/ui/host-error.js), and on the model worker side the real verified
// delivery (src/tools/delivery.js) and model cache (src/tools/cached-model.js). Only the browser
// itself is faked: globals, the network and the model Web Worker, whose messages follow the
// protocol of src/tools/engine-runtime.js. Every request the page sends is returned to the parent,
// which passes it through the real collector. Nothing leaves the process.
import { workerData, parentPort } from "node:worker_threads";
import { createHash } from "node:crypto";

const spec = workerData;
const UAS = {
  chrome_mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  chrome_windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edge_windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  safari_iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  firefox_linux: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  chrome_android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};

// ---- A fake page ----

const storage = (entries = []) => {
  const data = new Map(entries);
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};
const posts = [];
const window = new EventTarget();
const doc = new EventTarget();
doc.visibilityState = "visible";
Object.assign(doc, { createElement: () => ({ append() {}, prepend() {}, addEventListener() {}, setAttribute() {}, style: {} }),
  getElementById: () => null, querySelectorAll: () => [], querySelector: () => null, body: { append() {}, prepend() {} } });
const real = globalThis.performance;
const nav = spec.nav ?? "navigate";
const session = storage(spec.session), local = storage();
const origin = spec.embedded ? spec.embedded.origin : "https://tooldrawer.app";
const navigator = {
  userAgent: UAS[spec.ua], hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: /iphone|android/.test(spec.ua) ? 5 : 0, onLine: true,
  ...(spec.gpu && { gpu: { requestAdapter: async () => ({ features: new Set(), limits: {}, info: { vendor: spec.gpu } }) } }),
};
const globals = {
  self: { crossOriginIsolated: false, Worker() {} },
  window, document: doc, innerWidth: /iphone|android/.test(spec.ua) ? 390 : 1280, localStorage: local, sessionStorage: session,
  performance: { now: () => real.now(), timeOrigin: real.timeOrigin, memory: { usedJSHeapSize: 700, jsHeapSizeLimit: 1000 },
    getEntriesByType: type => type === "navigation" ? [{ type: nav, responseStart: 0 }] : [] },
  location: { search: "", origin, protocol: "https:", href: origin + "/" },
  origin, navigator,
  fetch: async (url, init) => {
    posts.push({ url: String(url), contentType: init?.headers?.["Content-Type"], body: init?.body });
    return new Response(null, { status: 202 });
  },
};
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

// ---- The model worker (protocol of src/tools/engine-runtime.js) ----

const sha = data => createHash("sha256").update(data).digest();
const weights = Buffer.from("synthetic model weights for the fault suite");
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Real verified delivery with an injected network: the mirror answers with `mirror`, the backup
// host with `backup`. Returns the stats the runtime puts on its ready event, or throws its error.
async function deliver(mirror, backup = () => new Response(weights)) {
  const { installDelivery } = await import("../../src/tools/delivery.js");
  const parts = [sha(weights).toString("base64")];
  const files = { weights: { bytes: weights.length, parts, sha256: sha(weights).toString("hex") } };
  let calls = 0;
  const stats = {};
  const scope = { fetch: () => ++calls === 1 ? mirror() : backup(), caches: { open: async () => ({}) } };
  scope.start = installDelivery({ test: { revision: "pinned", files } }, scope, stats);
  const res = await scope.fetch("https://huggingface.co/onnx-community/test/resolve/main/weights");
  await res.arrayBuffer();
  return stats;
}
// Real verified delivery of a file that has a compact copy (src/tools/delivery.js expand): the
// compact bytes download and verify, then `decode` runs. A decoder that returns the wrong bytes
// fails the pinned decoded hash, so delivery records why and serves the original file.
async function deliverCompact(fault) {
  const { installDelivery } = await import("../../src/tools/delivery.js");
  const packed = Buffer.from("synthetic compact weights");
  const part = data => [sha(data).toString("base64")];
  const files = { weights: { bytes: weights.length, parts: part(weights), sha256: sha(weights).toString("hex"),
    compact: { bytes: packed.length, parts: part(packed), sha256: sha(packed).toString("hex"), decoded: sha(weights).toString("hex") } } };
  const stats = {};
  const scope = { fetch: async url => new Response(String(url).includes(sha(packed).toString("hex")) ? packed : weights), caches: { open: async () => ({}) } };
  const decode = async () => fault === "hash" ? new Uint8Array(weights.length) : new Uint8Array(weights);
  scope.start = installDelivery({ test: { revision: "pinned", files } }, scope, stats, undefined, decode);
  const res = await scope.fetch("https://huggingface.co/onnx-community/test/resolve/main/weights");
  await res.arrayBuffer();
  return stats;
}
const MIRROR = {
  http_404: () => new Response("missing", { status: 404 }),
  http_503: () => new Response("down", { status: 503 }),
  timeout: () => { throw new DOMException("The operation timed out.", "TimeoutError"); },
  bad_bytes: () => new Response(Buffer.alloc(weights.length, 1)),
  offline: () => { throw new TypeError("Failed to fetch"); },
};
// The fixed fields engine-runtime.js serve() posts for a failure.
const workerError = err => ({ errorName: err?.name, error: String(err?.message || err),
  errorStage: typeof err?.stage === "string" ? err.stage : undefined,
  errorCode: typeof err?.code === "string" ? err.code : undefined,
  errorStatus: Number.isInteger(err?.status) ? err.status : undefined,
  errorAsset: typeof err?.asset === "string" ? err.asset : undefined });
const coldNotes = w => {
  w.reply({ type: "td", kind: "model_load", stage: "fetch_start" });
  w.reply({ type: "td", kind: "model_load", stage: "fetch_done", fields: { bytes_mb: 92 } });
  w.reply({ type: "td", kind: "model_load", stage: "cache_miss" });
  w.reply({ type: "td", kind: "model_load", stage: "session_created" });
};
const ready = (w, d, extra = {}) => { w.reply({ progress: { phase: "ready", gpu: d.gpu, load_ms: 900, transfer_kb: 9000, ...extra } }); w.reply({ result: "ok" }); };

// Errors as the browser raises them inside the model worker. Messages are the browsers' own wording.
const ERRORS = {
  wasm_csp: () => Object.assign(new Error("WebAssembly.instantiate(): Refused to compile or instantiate WebAssembly module because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive"), { name: "CompileError", stage: "model_session" }),
  wasm_memory: () => Object.assign(new RangeError("WebAssembly.Memory(): could not allocate memory"), { stage: "model_session" }),
  device_lost: () => Object.assign(new Error("Device lost: the GPU device was lost"), { stage: "model_infer" }),
  gpu_oom: () => Object.assign(new Error("Out of memory: failed to allocate a GPU buffer"), { name: "GPUOutOfMemoryError", stage: "model_session" }),
};

const BEHAVIOR = {
  ok: async (w, d) => { coldNotes(w); ready(w, d); },
  // Mirror fault, backup host fine: delivery switches hosts and says why on ready.
  mirror: async (w, d) => { const stats = await deliver(MIRROR[spec.model.fault]); coldNotes(w); ready(w, d, stats); },
  // The voice model has a compact copy: it serves, or delivery falls back to the original file.
  compact: async (w, d) => { const stats = await deliverCompact(spec.model.fault); coldNotes(w); ready(w, d, stats); },
  // Every host fails: delivery throws and the runtime posts its fixed fields.
  every_host: async (w) => {
    try { await deliver(MIRROR[spec.model.fault], MIRROR[spec.model.fault]); } catch (err) { return w.reply(workerError(err)); }
    throw Error("delivery did not fail");
  },
  error: async (w) => w.reply(workerError(ERRORS[spec.model.error]())),
  gpu_error: async (w, d) => d.gpu ? w.reply(workerError(ERRORS[spec.model.error]())) : (coldNotes(w), ready(w, d)),
  // The JavaScript Kokoro worker's own records (src/tools/kokoro-js/telemetry.js) around the real
  // model cache, with browser storage that refuses: a full disk on put, or no Cache Storage.
  cache: async (w, d) => {
    const { cachedModel } = await import("../../src/tools/cached-model.js");
    const t = await import("../../src/tools/kokoro-js/telemetry.js");
    t.setTelemetrySink(record => w.reply(record));
    const quota = spec.model.cache === "quota";
    globalThis.caches = { open: async () => {
      if (!quota) throw new DOMException("Failed to execute 'open' on 'CacheStorage': Unexpected internal error.", "UnknownError");
      return { match: async () => undefined, delete: async () => true,
        put: async () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); } };
    } };
    const load = t.loadRecorder("kokoro", { backend: "javascript" });
    load.mark("fetch_start");
    const integrity = "sha256-" + sha(weights).toString("base64");
    await cachedModel("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx", integrity,
      weights.length, undefined, async () => { load.mark("cache_miss"); return new Uint8Array(weights); }, "transformers-cache",
      t.storageNote("kokoro", "weights"));
    load.mark("fetch_done", { bytes_mb: 92 });
    load.mark("session_created");
    load.mark("ready");
    ready(w, d);
  },
  // The worker boots, takes the job, then dies.
  crash: async (w) => { await sleep(5); w.onerror?.({ message: "Uncaught RuntimeError: unreachable", preventDefault() {} }); },
  // The tab is killed while the model loads: nothing more arrives.
  hang: async () => {},
};

class ModelWorker {
  constructor() { queueMicrotask(() => this.reply({ started: true })); }
  reply(data) { this.onmessage?.({ data }); }
  postMessage(data) { (BEHAVIOR[spec.model?.kind ?? "ok"])(this, data).catch(err => this.reply(workerError(err))); }
  terminate() { this.stopped = true; }
}
globalThis.Worker = ModelWorker;

// ---- The visit ----

const m = await import("../../src/ui/metrics.js");
const embedded = !!spec.embedded;
m.startMetrics("app", embedded);

// A chat card: the real lifecycle watcher, then the host connection, then the reporting ticket.
if (embedded) {
  const { watchPanel } = await import("../../src/ui/panel-app.js");
  const { hostApp } = await import("../../src/telemetry/host-app.js");
  const { reportHostError } = await import("../../src/ui/host-error.js");
  const app = {
    connect: async () => {
      await sleep(20);
      if (spec.handshake === "fail") throw Object.assign(new Error("Transport closed before initialize"), { name: "SdkError" });
    },
    getHostVersion: () => ({ name: spec.embedded.client }),
    getHostContext: () => ({ theme: "light", displayMode: "inline" }),
  };
  watchPanel(app, { panelEvent: m.panelEvent, reportError: m.reportError, reportHostError, onDiagnostic: m.onDiagnostic,
    diagnosticSummary: m.diagnosticSummary, hostApp }, globalThis);
  let connected = false;
  await app.connect().then(() => { connected = true; }, () => {});
  if (connected) m.connected(spec.embedded.client, { updateModelContext: { text: {} } });
  m.acceptPanelTicket(spec.ticket);
  globalThis.__reportHostError = reportHostError;
}

async function voiceRun(tool, kind) {
  const { createEngine } = await import("../../src/tools/engine.js");
  const engine = createEngine(kind, { tool });
  const done = m.begin(tool, kind === "voice" ? "script" : "file");
  try {
    await engine.run(kind === "voice" ? { text: "A short synthetic line.", voice: "af_heart" } : { buffer: new Float32Array(16000).buffer });
    done("ready");
  } catch (err) {
    done("failed", {}, err);
  }
}

const program = spec.program ?? "model_run";
if (program === "model_run") {
  const run = voiceRun(spec.tool, spec.tool === "transcribe" ? "transcribe" : "voice");
  // A killed tab never finishes: stop once the run has started and its load is under way.
  if (spec.model?.kind === "hang") await sleep(60); else await run;
} else if (program === "decode_fail") {
  // src/tools/transcribe.js: a file the browser cannot decode, reported with decodeFailure().
  const { decodeFailure } = await import("../../src/tools/transcribe-chunks.js");
  const done = m.begin(spec.tool, "file");
  const err = new DOMException("The buffer passed to decodeAudioData contains an unknown content type.", "EncodingError");
  m.reportError("input_decode", decodeFailure(err), { tool: spec.tool, backend: "wasm" });
  done("failed", { stage: "decode" }, err);
} else if (program === "context_refused") {
  // src/ui/app.js sendSilentContext: the host does not implement ui/update-model-context.
  await voiceRun(spec.tool, "voice");
  globalThis.__reportHostError(Object.assign(new Error("Method not found"), { code: -32601 }), { tool: spec.tool });
} else if (program === "recover") {
  // The next load in the same tab: metrics.js reports the run the previous page left unfinished.
  await sleep(10);
} else throw Error("Unknown program " + program);

await sleep(30);
if (!spec.die) window.dispatchEvent(new Event("pagehide"));
await sleep(30);
parentPort.postMessage({ posts, session: [...session.data] });
