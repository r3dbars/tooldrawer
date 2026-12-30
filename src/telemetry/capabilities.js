// One capability snapshot per page, for every tool. Fixed labels and coarse
// bands only (docs/telemetry-reference.md#td_capability): never a raw adapter
// string, exact limit, exact quota or codec list. Best effort: nothing here
// throws, waits on a person or changes a decision.
//
// Three `td_capability` actions:
// - `snapshot`: once per page, right after the first reported tool open, and
//   in any case just before the first run start of each visit (metrics.js
//   calls back here), so every run's visit has one. Cheap probes only:
//   Wasm SIMD and threads, SharedArrayBuffer, a storage quota band, persisted
//   storage and whether it can record sound. Never asks for a GPU.
// - `adapter`: once per page, only when a tool asks for a WebGPU adapter.
//   The request is shared, so the page never asks twice.
// - `backend`: once per tool and model, where the app chooses where a model
//   runs, with `cpu_reason` when it chose the CPU, and again if a GPU
//   failure moves it.
import { metric, onDiagnostic, beforeFirstRun } from "../ui/metrics.js";
import { CPU_REASONS, GPU_LIMIT_BANDS, GPU_PROBES, GPU_VENDORS, MODEL_IDS, BACKENDS } from "./vocab.js";

const safe = fn => { try { return fn(); } catch { return undefined; } };

// ---- Pure probes. Each takes its globals so tests can stub them. ----

// The smallest modules that use a SIMD and an atomics (threads) instruction.
const SIMD_MODULE = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
const THREADS_MODULE = [0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 4, 1, 3, 1, 1, 10, 11, 1, 9, 0, 65, 0, 254, 16, 2, 0, 26, 11];

export function wasmFeatures(wasm = globalThis.WebAssembly, scope = globalThis) {
  const valid = bytes => !!safe(() => wasm.validate(new Uint8Array(bytes)));
  return {
    wasm_simd: !!wasm && valid(SIMD_MODULE),
    wasm_threads: !!wasm && valid(THREADS_MODULE),
    sab: typeof safe(() => scope.SharedArrayBuffer) === "function",
  };
}

// Speech to Text records audio with the default format.
export function recordingFacts(scope = globalThis) {
  return { rec_audio: typeof safe(() => scope.MediaRecorder) === "function" };
}

// Order-of-magnitude quota bands. Quota tracks free disk space, so exact
// values would narrow down a device; four decimal bands do not.
export function storageBand(quota) {
  if (!(typeof quota === "number" && quota >= 0 && Number.isFinite(quota))) return undefined;
  const gb = quota / 1e9;
  return gb < 1 ? "lt1g" : gb < 10 ? "1g" : gb < 100 ? "10g" : "100g";
}

// An embedded view can leave a storage promise pending forever. Past this,
// the snapshot goes without the storage facts rather than never.
export const STORAGE_PROBE_MS = 1000;
export async function storageFacts(nav = globalThis.navigator, ms = STORAGE_PROBE_MS) {
  const out = {};
  const storage = safe(() => nav?.storage);
  if (!storage) return out;
  // An opaque card may refuse both. Missing facts are left out, never guessed.
  const settle = fn => {
    let timer;
    return Promise.race([
      Promise.resolve(safe(fn)).catch(() => undefined),
      new Promise(r => { timer = setTimeout(r, ms); }),
    ]).finally(() => clearTimeout(timer));
  };
  const [estimate, persisted] = await Promise.all([settle(() => storage.estimate?.()), settle(() => storage.persisted?.())]);
  const band = storageBand(estimate?.quota);
  if (band) out.storage_band = band;
  if (typeof persisted === "boolean") out.persisted = persisted;
  return out;
}

// Power-of-two bands from under 128 MiB to 4 GiB and over. Browsers already
// round adapter limits into a few tiers; these bands are coarser still.
export function limitBand(bytes) {
  if (!(typeof bytes === "number" && bytes > 0 && Number.isFinite(bytes))) return undefined;
  const mib = bytes / 1048576;
  if (mib < 128) return "lt128m";
  const steps = [[256, "128m"], [512, "256m"], [1024, "512m"], [2048, "1g"], [4096, "2g"]];
  for (const [below, band] of steps) if (mib < below) return band;
  return "4g";
}

const VENDORS = [[/apple/, "apple"], [/nvidia/, "nvidia"], [/\bamd\b|\bati\b|advanced micro/, "amd"], [/intel/, "intel"],
  [/qualcomm|adreno/, "qualcomm"], [/\barm\b|mali/, "arm"], [/imagination|img-tec|powervr/, "imagination"],
  [/google|swiftshader/, "google"], [/microsoft|\bwarp\b/, "microsoft"]];
// Bucket adapter.info.vendor into GPU_VENDORS. Never the raw string.
export function gpuVendor(info) {
  const v = String(info?.vendor || "").toLowerCase();
  for (const [re, label] of VENDORS) if (re.test(v)) return label;
  return "other";
}

export const softwareAdapter = adapter => !!adapter && !!(adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter);

// Fixed facts about a requested adapter: the result of the request, the
// vendor bucket, two features our models use and two limit bands.
export function adapterFacts(adapter, probe) {
  if (!adapter) return { gpu_adapter: false, gpu_probe: GPU_PROBES.includes(probe) ? probe : "null" };
  const has = name => !!safe(() => adapter.features?.has(name));
  const limits = safe(() => adapter.limits) || {};
  const out = {
    gpu_adapter: true,
    gpu_vendor: safe(() => gpuVendor(adapter.info)) || "other",
    gpu_fallback: softwareAdapter(adapter),
    gpu_f16: has("shader-f16"),
    gpu_subgroups: has("subgroups"),
  };
  const buf = limitBand(limits.maxBufferSize), bind = limitBand(limits.maxStorageBufferBindingSize);
  if (buf) out.gpu_buf = buf;
  if (bind) out.gpu_bind = bind;
  return out;
}

// Why a model that could use the GPU should stay on the CPU, from page
// facts alone, or undefined when nothing rules the GPU out. First match wins.
export function cpuPolicyReason(nav = globalThis.navigator, { allowIPhoneGPU = false } = {}) {
  return safe(() => {
    const c = nav.connection;
    if (c?.saveData) return "save_data";
    if (c?.effectiveType && c.effectiveType !== "4g" && /(^|-)2g$|3g/.test(c.effectiveType)) return "slow_net";
    if (nav.deviceMemory && nav.deviceMemory < 8) return "low_ram";
    const ua = String(nav.userAgent || "");
    if ((nav.platform === "MacIntel" && nav.maxTouchPoints > 1) || /iPad/.test(ua)) return "ipad";
    if (/Android|iPhone|iPod/.test(ua) && !(allowIPhoneGPU && /iPhone/.test(ua))) return "mobile";
    // fp32 Kokoro on Mesa Vulkan GPUs (Asahi M1, RADV RX 580) speaks an
    // unintelligible buzz. SwiftShader and WASM give the right waveform.
    if (/Linux|X11|CrOS/.test(String(nav.platform || "") + " " + ua)) return "linux";
    return undefined;
  });
}

// ---- The shared adapter request. ----

const adapters = new WeakMap();
// One adapter request per navigator.gpu. Resolves {adapter, probe}: probe is
// "adapter", "null" or "timeout". A rejected request rejects every caller
// with the original error. The first caller's tool and model label the
// `adapter` event; `sink` relays it from a frame instead of sending it.
export function requestAdapterOnce(gpu, { ms = 1500, tool, model_id, sink } = {}) {
  if (!gpu) return Promise.resolve({ adapter: null, probe: "null" });
  let pending = adapters.get(gpu);
  if (!pending) {
    pending = (async () => {
      let timer;
      try {
        const adapter = await Promise.race([
          gpu.requestAdapter(),
          new Promise(r => { timer = setTimeout(() => r(undefined), ms); }),
        ]);
        return { adapter: adapter || null, probe: adapter ? "adapter" : adapter === null ? "null" : "timeout" };
      } finally {
        clearTimeout(timer);
      }
    })();
    adapters.set(gpu, pending);
    const report = inThisVisit((adapter, probe) => noteAdapter(adapterFacts(adapter, probe), { tool, model_id }, sink));
    pending.then(({ adapter, probe }) => report(adapter, probe), () => report(null, "error"));
  }
  return pending;
}

// ---- Reporting. A card can hold a report until it gets a ticket. On the
// website, pending reports and unfinished probes belong to one visit. ----

const sentOnce = new Set();
let snapshot, snapshotTask, pendingAdapter;
const pendingBackends = new Map();
let webVisit = 0;

function discardPending() {
  webVisit++;
  pendingBackends.clear();
  // A late storage result can be cached even after a run sent the quick facts.
  snapshot = snapshotTask = pendingAdapter = undefined;
}

function inThisVisit(fn) {
  const visit = webVisit;
  return (...args) => { if (visit === webVisit) return fn(...args); };
}

// Send one capability event and say whether it left the page (reporting on).
function sendCapability(action, fields) {
  let sent = false;
  const stop = onDiagnostic(e => { if (e.event === "capability" && e.action === action && e.sent) sent = true; });
  try { metric("capability", action, fields); } catch {} finally { stop(); }
  return sent;
}

const toolField = tool => typeof tool === "string" && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(tool) ? { tool } : {};
const modelField = id => MODEL_IDS.includes(id) ? { model_id: id } : {};

function noteAdapter(facts, { tool, model_id } = {}, sink) {
  safe(() => {
    if (sentOnce.has("adapter")) return;
    const fields = { ...toolField(tool), ...modelField(model_id), ...facts };
    if (sink) return void sink(fields);
    if (pendingAdapter) return;
    // Sending can itself discover a consent change before the storage event.
    const visit = webVisit;
    if (sendCapability("adapter", fields)) sentOnce.add("adapter");
    else if (visit === webVisit) pendingAdapter = fields;
  });
}

function flushAdapter() {
  if (!pendingAdapter || sentOnce.has("adapter")) return;
  if (sendCapability("adapter", pendingAdapter)) { sentOnce.add("adapter"); pendingAdapter = undefined; }
}

// An adapter summary relayed from a frame's engine.
export function relayedAdapter(fields) {
  safe(() => {
    const f = fields && typeof fields === "object" ? fields : {};
    const facts = f.gpu_adapter === true ? {
      gpu_adapter: true,
      gpu_vendor: GPU_VENDORS.includes(f.gpu_vendor) ? f.gpu_vendor : "other",
      ...Object.fromEntries(["gpu_fallback", "gpu_f16", "gpu_subgroups"].map(k => [k, f[k] === true])),
      ...(GPU_LIMIT_BANDS.includes(f.gpu_buf) && { gpu_buf: f.gpu_buf }),
      ...(GPU_LIMIT_BANDS.includes(f.gpu_bind) && { gpu_bind: f.gpu_bind }),
    } : { gpu_adapter: false, gpu_probe: GPU_PROBES.includes(f.gpu_probe) ? f.gpu_probe : "null" };
    noteAdapter(facts, { tool: f.tool, model_id: f.model_id });
  });
}

// Where a tool chose to run a model. `cpu_reason` only with a CPU backend.
// Once per tool, model and backend per page, so a GPU failure that moves a
// run to the CPU is its own record. `sink` relays it from a frame.
export function noteBackend({ tool, model_id, backend, cpu_reason, gpu_vendor } = {}, sink) {
  safe(() => {
    const b = BACKENDS.includes(backend) ? backend : "other";
    const fields = {
      ...toolField(tool), ...modelField(model_id), backend: b,
      ...(b !== "webgpu" && { cpu_reason: CPU_REASONS.includes(cpu_reason) ? cpu_reason : "policy_other" }),
      ...(GPU_VENDORS.includes(gpu_vendor) && { gpu_vendor }),
    };
    if (sink) return void sink(fields);
    const key = "backend:" + (fields.tool || "") + ":" + (fields.model_id || "") + ":" + b;
    if (sentOnce.has(key) || pendingBackends.has(key)) return;
    const visit = webVisit;
    if (sendCapability("backend", fields)) sentOnce.add(key);
    else if (visit === webVisit && pendingBackends.size < 40) pendingBackends.set(key, fields);
  });
}

function flushBackends() {
  for (const [key, fields] of pendingBackends) {
    if (!sendCapability("backend", fields)) return;
    sentOnce.add(key);
    pendingBackends.delete(key);
  }
}

// The facts a page can read at once: Wasm features and whether it can record.
const quickFacts = scope => ({ ...wasmFeatures(safe(() => scope.WebAssembly) ?? null, scope), ...recordingFacts(scope) });

// Gather the cheap facts once. Never requests an adapter.
export async function probeCapabilities(scope = globalThis) {
  const nav = safe(() => scope.navigator);
  return { ...quickFacts(scope), ...await storageFacts(nav) };
}

// A tool open that was reported: send the page's snapshot as soon as its
// probes finish, and anything held back while reporting was off. Nothing is
// probed until then.
let watching = false;
export function watchCapabilities(scope = globalThis) {
  if (watching) return;
  watching = true;
  safe(() => onDiagnostic(e => {
    if (e.sent && e.event === "tool_opened") queueMicrotask(inThisVisit(() => noteCapabilities(scope)));
  }));
  firstRunScope = scope;
}

export function noteCapabilities(scope = globalThis) {
  safe(() => {
    flushAdapter();
    flushBackends();
    if (sentOnce.has("snapshot") || snapshotTask) return;
    snapshotTask = probeCapabilities(scope)
      .then(inThisVisit(facts => {
        snapshot ??= facts;
        if (!sentOnce.has("snapshot") && sendCapability("snapshot", snapshot)) sentOnce.add("snapshot");
      }))
      .catch(() => {})
      .finally(inThisVisit(() => { snapshotTask = undefined; }));
  });
  return snapshotTask;
}

// Just before a visit's first run start (metrics.js), send the snapshot now
// if this visit has none: every fact already gathered, else the quick ones.
// The full snapshot still follows once if its probe is under way and this
// page has not sent one yet.
let firstRunScope = globalThis;
export function snapshotBeforeRun(scope = firstRunScope) {
  safe(() => {
    flushAdapter();
    flushBackends();
    if (sendCapability("snapshot", snapshot ?? quickFacts(scope))) sentOnce.add("snapshot");
  });
}
safe(() => beforeFirstRun(() => snapshotBeforeRun(), discardPending));

// Tests only: forget what this page already sent.
export function resetCapabilities() {
  sentOnce.clear();
  discardPending();
}
