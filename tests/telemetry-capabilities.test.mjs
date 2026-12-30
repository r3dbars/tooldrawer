// One capability snapshot per page: cheap probes with stubbed globals, the
// shared adapter request, why each engine chose the CPU, and the collector
// accepting exactly the fixed bands in basic and detailed reports.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  wasmFeatures, recordingFacts, storageBand, storageFacts, limitBand, adapterFacts, cpuPolicyReason, requestAdapterOnce,
  probeCapabilities, noteCapabilities, noteBackend, resetCapabilities, gpuVendor,
} from "../src/telemetry/capabilities.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { slowConnection } from "../src/tools/device.js";
import { stripUnsafeFields, validEvent, eventSchema } from "../src/worker/event-schema.js";
import { BASIC_FIELD_SET } from "../src/telemetry/basic.js";
import { CPU_REASONS, GPU_LIMIT_BANDS, STORAGE_BANDS } from "../src/telemetry/vocab.js";

const voice = { text: "Hello.", voice: "af_heart" };
const DESKTOP = { deviceMemory: 16, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 };

function swap(t, name, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
}

function capture(t) {
  const entries = [];
  t.after(onDiagnostic(e => entries.push(e)));
  return {
    entries,
    capability: action => entries.filter(e => e.event === "capability" && e.action === action).map(e => e.fields),
  };
}

// A fake Worker: `respond(worker, request)` answers each posted job.
function fakeWorker(t, respond) {
  class Worker {
    constructor() { queueMicrotask(() => this.onmessage({ data: { started: true } })); }
    postMessage(data, transfer) { respond(this, structuredClone(data, { transfer })); }
    terminate() {}
  }
  swap(t, "Worker", Worker);
}

// A fresh engine module per test, so its once-per-page WebGPU note and
// vendor start clean. The capability module is shared, so reset it too.
let n = 0;
async function engineModule(t) {
  resetCapabilities();
  t.after(resetCapabilities);
  return import("../src/tools/engine.js?caps=" + ++n);
}

test("Wasm SIMD and threads come from validating tiny modules", () => {
  assert.deepEqual(wasmFeatures(WebAssembly, { SharedArrayBuffer }), { wasm_simd: true, wasm_threads: true, sab: true });
  const seen = [];
  const old = { validate: bytes => { seen.push(bytes.length); return false; } };
  assert.deepEqual(wasmFeatures(old, {}), { wasm_simd: false, wasm_threads: false, sab: false });
  assert.equal(seen.length, 2, "one module per feature, never compiled or run");
  const throws = { validate() { throw new Error("blocked"); } };
  assert.deepEqual(wasmFeatures(throws, {}), { wasm_simd: false, wasm_threads: false, sab: false });
  assert.deepEqual(wasmFeatures(null, {}), { wasm_simd: false, wasm_threads: false, sab: false });
});

test("recording flags cover the formats the tools use", () => {
  assert.deepEqual(recordingFacts({ MediaRecorder: class {} }), { rec_audio: true });
  assert.deepEqual(recordingFacts({}), { rec_audio: false });
});

test("storage quota falls into four order-of-magnitude bands", async () => {
  assert.equal(storageBand(0), "lt1g");
  assert.equal(storageBand(999e6), "lt1g");
  assert.equal(storageBand(1e9), "1g");
  assert.equal(storageBand(53.7e9), "10g");
  assert.equal(storageBand(600e9), "100g");
  assert.equal(storageBand(2e13), "100g");
  for (const bad of [undefined, null, NaN, -1, "5", Infinity]) assert.equal(storageBand(bad), undefined);
  for (const q of [1, 5e8, 3e9, 4e10, 9e11]) assert.ok(STORAGE_BANDS.includes(storageBand(q)));

  const nav = { storage: { estimate: async () => ({ quota: 12345678901, usage: 42 }), persisted: async () => true } };
  assert.deepEqual(await storageFacts(nav), { storage_band: "10g", persisted: true });
  // An opaque card refuses both: facts are left out, never guessed, never thrown.
  const refused = { storage: { estimate: async () => { throw new DOMException("no", "SecurityError"); }, persisted() { throw new Error("no"); } } };
  assert.deepEqual(await storageFacts(refused), {});
  assert.deepEqual(await storageFacts({}), {});
  assert.deepEqual(await storageFacts(undefined), {});
});

test("adapter limits fall into power-of-two bands", () => {
  const MiB = 1048576;
  assert.equal(limitBand(64 * MiB), "lt128m");
  assert.equal(limitBand(128 * MiB), "128m");
  assert.equal(limitBand(256 * MiB), "256m");
  assert.equal(limitBand(1024 * MiB - 1), "512m");
  assert.equal(limitBand(2 * 1024 * MiB), "2g");
  assert.equal(limitBand(4 * 1024 * MiB), "4g");
  assert.equal(limitBand(2 ** 40), "4g");
  for (const bad of [0, -1, NaN, undefined, "1"]) assert.equal(limitBand(bad), undefined);
  for (let b = 1; b < 2 ** 34; b *= 3) assert.ok(GPU_LIMIT_BANDS.includes(limitBand(b)), String(b));
});

test("adapter facts keep the vendor bucket, two features and two bands, never raw strings", () => {
  const adapter = {
    info: { vendor: "Apple", architecture: "metal-3", description: "Avery's private build" },
    features: new Set(["shader-f16", "timestamp-query"]),
    limits: { maxBufferSize: 4294967296, maxStorageBufferBindingSize: 268435456, maxComputeWorkgroupSizeX: 1024 },
  };
  assert.deepEqual(adapterFacts(adapter, "adapter"), {
    gpu_adapter: true, gpu_vendor: "apple", gpu_fallback: false, gpu_f16: true, gpu_subgroups: false, gpu_buf: "4g", gpu_bind: "256m",
  });
  const software = { info: { vendor: "Google SwiftShader", isFallbackAdapter: true }, features: new Set(["subgroups"]) };
  assert.deepEqual(adapterFacts(software, "adapter"),
    { gpu_adapter: true, gpu_vendor: "google", gpu_fallback: true, gpu_f16: false, gpu_subgroups: true });
  assert.deepEqual(adapterFacts(null, "null"), { gpu_adapter: false, gpu_probe: "null" });
  assert.deepEqual(adapterFacts(undefined, "timeout"), { gpu_adapter: false, gpu_probe: "timeout" });
  assert.deepEqual(adapterFacts(null, "error"), { gpu_adapter: false, gpu_probe: "error" });
  assert.equal(gpuVendor({ vendor: "nvidia" }), "nvidia");
});

test("the CPU policy names its reason, first match first", () => {
  const cases = [
    [{ ...DESKTOP }, undefined],
    [{ ...DESKTOP, connection: { saveData: true }, deviceMemory: 2 }, "save_data"],
    [{ ...DESKTOP, connection: { effectiveType: "3g" } }, "slow_net"],
    [{ ...DESKTOP, connection: { effectiveType: "slow-2g" } }, "slow_net"],
    [{ ...DESKTOP, connection: { effectiveType: "4g" } }, undefined],
    [{ ...DESKTOP, deviceMemory: 4 }, "low_ram"],
    [{ ...DESKTOP, maxTouchPoints: 5 }, "ipad"],
    [{ ...DESKTOP, userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", platform: "iPad" }, "ipad"],
    [{ ...DESKTOP, userAgent: "Mozilla/5.0 (Linux; Android 14)", platform: "Linux armv8l" }, "mobile"],
    [{ ...DESKTOP, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)", platform: "iPhone" }, "mobile"],
    [{ ...DESKTOP, userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux x86_64" }, "linux"],
    [{ ...DESKTOP, userAgent: "Mozilla/5.0 (X11; CrOS x86_64 16093.0.0)", platform: "Linux x86_64" }, "linux"],
    [{ ...DESKTOP, platform: "Linux aarch64" }, "linux"],
  ];
  for (const [nav, reason] of cases) {
    assert.equal(cpuPolicyReason(nav), reason, JSON.stringify(nav));
    assert.ok(reason === undefined || CPU_REASONS.includes(reason));
    // The network reasons are exactly the connections on which nothing loads by itself.
    assert.equal(["save_data", "slow_net"].includes(reason), slowConnection(nav.connection), JSON.stringify(nav));
  }
  const iphone = { ...DESKTOP, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)", platform: "iPhone" };
  assert.equal(cpuPolicyReason(iphone, { allowIPhoneGPU: true }), undefined, "only code in scripts/ asks for an iPhone GPU");
  assert.equal(cpuPolicyReason(null), undefined, "a missing navigator never throws");
});

test("the adapter is requested once per page, whoever asks", async t => {
  const log = capture(t);
  resetCapabilities();
  t.after(resetCapabilities);
  let calls = 0;
  const adapter = { info: { vendor: "NVIDIA" }, features: new Set(["shader-f16"]), limits: { maxBufferSize: 2 ** 31 } };
  const gpu = { requestAdapter: async () => { calls++; return adapter; } };
  const [a, b] = await Promise.all([
    requestAdapterOnce(gpu, { tool: "voice", model_id: "kokoro" }),
    requestAdapterOnce(gpu, { tool: "audiobook", model_id: "kokoro" }),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.adapter, adapter);
  assert.equal(b, a);
  await new Promise(r => setTimeout(r, 0));
  const notes = log.capability("adapter");
  assert.equal(notes.length, 1, "one adapter record per page");
  assert.deepEqual(notes[0], { tool: "voice", model_id: "kokoro", gpu_adapter: true, gpu_vendor: "nvidia", gpu_fallback: false,
    gpu_f16: true, gpu_subgroups: false, gpu_buf: "2g" });

  // A hung request resolves as a timeout; a rejection reaches every caller.
  const hung = await requestAdapterOnce({ requestAdapter: () => new Promise(() => {}) }, { ms: 5 });
  assert.deepEqual(hung, { adapter: null, probe: "timeout" });
  const boom = { requestAdapter: async () => { throw new DOMException("No suitable GPU adapter", "NotSupportedError"); } };
  await assert.rejects(requestAdapterOnce(boom), { name: "NotSupportedError" });
  await assert.rejects(requestAdapterOnce(boom), { name: "NotSupportedError" });
});

test("the snapshot never asks for a GPU adapter", async () => {
  const scope = {
    navigator: { gpu: { requestAdapter() { throw new Error("must not be called"); } },
      storage: { estimate: async () => ({ quota: 5e9 }), persisted: async () => false } },
    WebAssembly, SharedArrayBuffer,
    MediaRecorder: class { static isTypeSupported(type) { return type.includes("mp4"); } },
  };
  assert.deepEqual(await probeCapabilities(scope), {
    wasm_simd: true, wasm_threads: true, sab: true, rec_audio: true,
    storage_band: "1g", persisted: false,
  });
});

test("the snapshot is gathered at once, once, and records only fixed fields", async t => {
  const log = capture(t);
  resetCapabilities();
  t.after(resetCapabilities);
  let probes = 0;
  const scope = {
    requestIdleCallback() { throw new Error("the snapshot no longer waits for idle"); },
    navigator: { storage: { estimate: async () => { probes++; return { quota: 2e11 }; } } },
    WebAssembly,
  };
  await Promise.all([noteCapabilities(scope), noteCapabilities(scope)]);
  assert.equal(probes, 1, "concurrent opens share one probe");
  const [snapshot] = log.capability("snapshot");
  assert.deepEqual(snapshot, { wasm_simd: true, wasm_threads: true, sab: false, rec_audio: false, storage_band: "100g" });
  // A page without WebAssembly reports no features instead of borrowing this one's.
  assert.equal((await probeCapabilities({})).wasm_simd, false);
});

test("a storage probe that never settles cannot hold the snapshot back", async () => {
  const stuck = { storage: { estimate: () => new Promise(() => {}), persisted: () => new Promise(() => {}) } };
  const started = Date.now();
  assert.deepEqual(await storageFacts(stuck, 20), {});
  assert.ok(Date.now() - started < 1000);
  // One fact that settles is still kept.
  assert.deepEqual(await storageFacts({ storage: { estimate: () => new Promise(() => {}), persisted: async () => true } }, 20),
    { persisted: true });
});

for (const [label, nav, reason] of [
  ["no WebGPU", { ...DESKTOP, gpu: null }, "no_webgpu"],
  ["low memory", { ...DESKTOP, deviceMemory: 4, gpu: { requestAdapter() { throw new Error("must not be called"); } } }, "low_ram"],
  ["Android", { ...DESKTOP, userAgent: "Mozilla/5.0 (Linux; Android 14)", gpu: { requestAdapter: async () => ({}) } }, "mobile"],
  ["iPad", { ...DESKTOP, maxTouchPoints: 5, gpu: { requestAdapter: async () => ({}) } }, "ipad"],
  ["Save-Data", { ...DESKTOP, connection: { saveData: true }, gpu: { requestAdapter: async () => ({}) } }, "save_data"],
  ["slow network", { ...DESKTOP, connection: { effectiveType: "3g" }, gpu: { requestAdapter: async () => ({}) } }, "slow_net"],
  ["null adapter", { ...DESKTOP, gpu: { requestAdapter: async () => null } }, "no_adapter"],
  ["software adapter", { ...DESKTOP, gpu: { requestAdapter: async () => ({ info: { vendor: "SwiftShader", isFallbackAdapter: true } }) } }, "no_adapter"],
]) {
  test(`Voice on the CPU records why: ${label}`, async t => {
    const log = capture(t);
    swap(t, "navigator", nav);
    fakeWorker(t, w => w.onmessage({ data: { result: "cpu" } }));
    const { createEngine } = await engineModule(t);
    const engine = createEngine("voice", { tool: "audiobook" });
    assert.equal(await engine.run(voice), "cpu");
    assert.equal(engine.backend, "WASM");
    const [choice, ...more] = log.capability("backend");
    assert.equal(more.length, 0);
    assert.equal(choice.tool, "audiobook");
    assert.equal(choice.model_id, "kokoro");
    assert.equal(choice.backend, "wasm");
    assert.equal(choice.cpu_reason, reason);
    // The once-per-page WebGPU note carries the calling tool, not a fixed one.
    const fallback = log.entries.find(e => e.event === "model_load" && e.action === "fallback");
    if (["no_webgpu", "no_adapter"].includes(reason)) assert.equal(fallback.fields.tool, "audiobook");
    else assert.equal(fallback, undefined, "a policy choice is not a WebGPU fallback");
  });
}

test("a missing GPU is timed on the same load as the CPU download", async t => {
  const log = capture(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.after(onDiagnostic(e => { if (e.event === "model_load" && e.action === "start") now = 7; }));
  swap(t, "navigator", { ...DESKTOP, gpu: null });
  fakeWorker(t, w => {
    now = 30;
    w.onmessage({ data: { type: "td", kind: "model_load", stage: "fetch_start" } });
    now = 273;
    w.onmessage({ data: { result: "cpu" } });
  });
  const { createEngine } = await engineModule(t);
  assert.equal(await createEngine("voice").run(voice), "cpu");
  const [start, fallback, fetch, ready] = log.entries.filter(e => e.event === "model_load");
  assert.equal(fallback.action, "fallback");
  assert.equal(fallback.fields.load, start.fields.load);
  assert.equal(fallback.fields.err_code, "webgpu_unavailable");
  assert.deepEqual([fallback.fields.attempt, fallback.fields.ms, fetch.fields.ms, ready.fields.load_ms], [1, 7, 23, 273]);
});

test("a GPU run records webgpu, then gpu_failed when it moves to the CPU", async t => {
  const log = capture(t);
  swap(t, "navigator", { ...DESKTOP, gpu: { requestAdapter: async () => ({ info: { vendor: "Apple" }, features: new Set() }) } });
  fakeWorker(t, (w, { gpu }) => w.onmessage({ data: gpu
    ? { error: "Invalid voice output after session start", errorName: "RangeError", errorStage: "model_session" }
    : { result: "cpu" } }));
  const { createEngine } = await engineModule(t);
  assert.equal(await createEngine("voice").run(voice), "cpu");
  assert.deepEqual(log.capability("backend"), [
    { tool: "voice", model_id: "kokoro", backend: "webgpu", gpu_vendor: "apple" },
    { tool: "voice", model_id: "kokoro", backend: "wasm", cpu_reason: "gpu_failed", gpu_vendor: "apple" },
  ]);
  assert.equal(log.capability("adapter").length, 1);
});

test("speech, quick voices and the small voice name their CPU reasons", async t => {
  const log = capture(t);
  swap(t, "navigator", { ...DESKTOP, gpu: { requestAdapter: async () => ({ info: { vendor: "Apple" }, features: new Set() }) } });
  fakeWorker(t, w => w.onmessage({ data: { result: "ok" } }));
  const { createEngine } = await engineModule(t);
  await createEngine("transcribe", { tool: "transcribe" }).run(new Float32Array(4));
  await createEngine("voice", { tool: "audiobook" }).run({ ...voice, quick: true });
  const small = createEngine("voice");
  small.setSmallModel(true);
  await small.run(voice);
  assert.deepEqual(log.capability("backend").map(f => [f.tool, f.model_id, f.backend, f.cpu_reason]), [
    ["transcribe", "moonshine", "wasm", "cpu_only"],
    ["audiobook", "kitten", "wasm", "cpu_only"],
    ["voice", "kokoro", "wasm", "small_model"],
  ]);
  assert.equal(log.capability("adapter").length, 1, "only the GPU-capable engine asked for an adapter");
});

test("backend choices are recorded once per tool, model and backend", async t => {
  const log = capture(t);
  resetCapabilities();
  t.after(resetCapabilities);
  for (let i = 0; i < 3; i++) noteBackend({ tool: "voice", model_id: "kokoro", backend: "wasm", cpu_reason: "low_ram" });
  noteBackend({ tool: "voice", model_id: "kokoro", backend: "wasm", cpu_reason: "Avery's laptop" });
  noteBackend({ tool: "clean-audio", model_id: "denoise", backend: "wasm" });
  noteBackend({ tool: "voice", model_id: "made-up", backend: "quantum" });
  // gpu_vendor is page-wide device context, set by earlier tests in this file.
  assert.deepEqual(log.capability("backend").map(({ gpu_vendor, ...rest }) => rest), [
    { tool: "voice", model_id: "kokoro", backend: "wasm", cpu_reason: "low_ram" },
    { tool: "clean-audio", model_id: "denoise", backend: "wasm", cpu_reason: "policy_other" },
    { tool: "voice", backend: "other", cpu_reason: "policy_other" },
  ]);
});

// ---- The collector. ----

const envelope = (action, fields, basic) => ({
  event: "capability", action, tool: "voice", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(),
  view_id: randomUUID(), seq: 1, elapsed_ms: 10, ...(basic && { basic: true }), ...fields,
});
const SNAPSHOT = { wasm_simd: true, wasm_threads: false, sab: false, storage_band: "10g", persisted: true,
  rec_audio: true };
const ADAPTER = { model_id: "kokoro", gpu_adapter: true, gpu_vendor: "apple", gpu_fallback: false, gpu_f16: true,
  gpu_subgroups: false, gpu_buf: "4g", gpu_bind: "128m" };
const BACKEND = { model_id: "kokoro", backend: "wasm", cpu_reason: "low_ram", gpu_vendor: "none" };

test("the collector accepts each capability action in basic and detailed reports", () => {
  assert.deepEqual(eventSchema.actions.capability, ["snapshot", "adapter", "backend"]);
  for (const basic of [false, true]) {
    for (const [action, fields] of [["snapshot", SNAPSHOT], ["adapter", ADAPTER], ["adapter", { gpu_adapter: false, gpu_probe: "timeout" }], ["backend", BACKEND]]) {
      const e = envelope(action, fields, basic);
      // The storage quota band and GPU limit bands are detailed only: basic reports drop them.
      const detailedOnly = ["storage_band", "gpu_buf", "gpu_bind"];
      const expected = { ...e };
      if (basic) for (const k of detailedOnly) delete expected[k];
      assert.ok(validEvent(stripUnsafeFields(e)), action + (basic ? " basic" : ""));
      assert.equal(JSON.stringify(e), JSON.stringify(expected), basic ? "only detailed-only bands stripped" : "nothing stripped");
      if (basic) for (const k of Object.keys(fields)) assert.equal(BASIC_FIELD_SET.has(k), !detailedOnly.includes(k), k);
    }
  }
});

test("the collector rejects values outside the fixed bands", () => {
  for (const [action, fields] of [
    ["adapter", { ...ADAPTER, gpu_buf: "3g" }],
    ["adapter", { ...ADAPTER, gpu_bind: 268435456 }],
    ["adapter", { ...ADAPTER, gpu_vendor: "Apple M3 Max" }],
    ["adapter", { gpu_adapter: false, gpu_probe: "Adapter blocked by policy" }],
    ["adapter", { ...ADAPTER, gpu_f16: "yes" }],
    ["snapshot", { ...SNAPSHOT, storage_band: "53.7g" }],
    ["snapshot", { ...SNAPSHOT, quota: 53687091200 }],
    ["snapshot", { ...SNAPSHOT, codecs: "video/mp4" }],
    ["backend", { ...BACKEND, cpu_reason: "user typed something" }],
    ["probe", SNAPSHOT],
  ]) assert.equal(validEvent(envelope(action, fields)), false, JSON.stringify(fields));
});

// Last in this file: it starts the shared metrics client in basic mode.
test("basic website reporting: a reported tool open sends one snapshot the collector forwards", async t => {
  const { startMetrics, opened } = await import("../src/ui/metrics.js");
  const { watchCapabilities } = await import("../src/telemetry/capabilities.js");
  const { collect } = await import("../src/worker/observability.js");
  resetCapabilities();
  t.after(resetCapabilities);
  const store = () => { const d = new Map(); return { getItem: k => d.get(k) ?? null, setItem: (k, v) => d.set(k, String(v)), removeItem: k => d.delete(k) }; };
  const posts = [];
  const window = new EventTarget();
  const SITE = "https://tooldrawer.app";
  for (const [k, v] of Object.entries({
    self: { crossOriginIsolated: false, Worker() {} }, window, innerWidth: 1280, localStorage: store(), sessionStorage: store(),
    location: { search: "", origin: SITE, protocol: "https:" },
    navigator: { ...DESKTOP, hardwareConcurrency: 8, onLine: true, gpu: {},
      storage: { estimate: async () => ({ quota: 4e10 }), persisted: async () => false } },
    requestIdleCallback: fn => fn(),
    fetch: async (url, init) => { posts.push(...JSON.parse(init.body)); return new Response(null, { status: 202 }); },
  })) swap(t, k, v);
  startMetrics("app");
  watchCapabilities();
  opened("voice", "route");
  opened("clean-audio", "switch");
  for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
  window.dispatchEvent(new Event("pagehide"));
  const snaps = posts.filter(e => e.event === "capability");
  assert.equal(snaps.length, 1, "one snapshot per page");
  const [snap] = snaps;
  assert.equal(snap.action, "snapshot");
  assert.equal(snap.basic, true);
  assert.equal(snap.storage_band, undefined, "the quota band is detailed only");
  assert.equal(snap.persisted, false);
  assert.equal(snap.wasm_simd, true);
  assert.ok(Object.keys(snap).every(k => BASIC_FIELD_SET.has(k)), JSON.stringify(snap));

  const forwarded = [];
  swap(t, "fetch", async (url, init) => { if (String(url).includes("posthog")) forwarded.push(...JSON.parse(init.body).batch); return new Response(); });
  const jobs = [];
  const res = await collect(new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" },
    body: JSON.stringify(posts) }), { APP_METRICS: "on", POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" }, { waitUntil: p => jobs.push(p) }, false);
  await Promise.all(jobs);
  assert.equal(res.status, 202);
  assert.equal(Number(res.headers.get("x-accepted-events")), posts.length);
  const row = forwarded.find(r => r.event === "td_capability");
  assert.ok(row, "the collector forwards td_capability");
  assert.equal(row.properties.storage_band, undefined);
  assert.equal(row.properties.persisted, false);
});
