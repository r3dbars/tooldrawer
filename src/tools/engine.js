import { reportError, modelTimer, setBackend } from "../ui/metrics.js";
import { forwardTd } from "./kokoro-js/forward.js";
import { hostChoice } from "./host-choice.js";
import { limitedDevice } from "./device.js";
import { DOWNLOADS_DOWN } from "./check-text.js";
import { modelBucket } from "./model-storage.js";
import { classifyError, errorName, errorStatus, scrubMessage, ERROR_NAMES, ERROR_CODES, ERROR_STAGES, MODEL_STAGES, MODEL_IDS, GPU_VENDORS, ASSET_KINDS, COMPACT_OUTCOMES, FALLBACK_REASONS, gpuReason, mirrorReason, modelLabels } from "../telemetry/vocab.js";
import { markReported } from "../telemetry/reported.js";
import { cpuPolicyReason, gpuVendor, noteBackend, relayedAdapter, requestAdapterOnce, softwareAdapter } from "../telemetry/capabilities.js";

const gpuCache = new WeakMap();
const HF = "https://huggingface.co/onnx-community/";
const KOKORO = "Kokoro-82M-v1.0-ONNX";
const MAIN = "/resolve/main/";
const SMALL = "onnx/model_quantized.onnx";
const FULL = "onnx/model.onnx";
const QUOTA = "QuotaExceededError";
const connMsg = s => s + " Check your connection and try again.";
const localMsg = s => "The local " + s;
const aborted = () => new DOMException("Cancelled", "AbortError");
const clear = id => clearTimeout(id);
const later = (fn, ms) => setTimeout(fn, ms);
const noop = () => {};

// ---- Telemetry. Best effort: never throws, never waits. ----
// Fixed codes for which "check your connection" is the truthful advice.
const CONNECTION = new Set(["fetch_failed", "timeout", "stalled", "connection_reset", "dns_failed",
  "tls_failed", "http_408", "http_429"]);
const BLOCKED = new Set(["cors_blocked", "csp_blocked", "blocked_by_client", "redirect_blocked", "sandbox_blocked", "security_error"]);
const FRAME_ERRORS = new Set(["FrameDenied", "VoiceFrameTimeout", "VoiceHandshakeError"]);
// Where a failure happened, from its fixed code. The first match wins. It also
// decides whether a network failure reached the download stage for a retry.
const STAGE_BY_CODE = [
  [/^(quota_exceeded|cache_unavailable|opfs_unavailable|idb_failed|storage_blocked)$/, "model_cache"],
  [/^(hash_mismatch|size_mismatch)$/, "model_verify"],
  [/^(bad_format|decompress_failed|parse_failed|unsupported_format)$/, "model_decode"],
  [/^worker_(failed|crashed)$/, "worker"],
  [/^(session_failed|shader_compile|out_of_memory|webgpu_|wasm_|simd_|threads_)/, "model_session"],
  [/^(fetch_failed|offline|http_|cors_blocked|csp_blocked|blocked_by_client|redirect_blocked|connection_reset|dns_failed|tls_failed|truncated|module_load_failed)/, "model_fetch"],
];
const safe = fn => { try { return fn(); } catch { return undefined; } };
// Wording of a bug in our own code, which is a TypeError too.
const CODE_BUG = /is not (a function|an object|defined|iterable|a constructor)|undefined|null\b|cannot (read|set)|can't find|evaluating|invalid|illegal/i;
export const failureCode = err => safe(() => {
  const code = classifyError(err);
  // A frame's generic VoiceLoadError name says nothing about the network.
  if (code === "fetch_failed" && err?.name === "VoiceLoadError" && classifyError({ message: err.message }) === "unknown") return "unknown";
  // The Fetch spec rejects every network failure with a TypeError. WebKit words
  // it after the iPhone's network error ("cancelled", "Could not connect to the
  // server."), which no message rule names. During a download, call it one.
  if (code === "unknown" && err?.name === "TypeError" && err.stage === "model_fetch" && !CODE_BUG.test(String(err.message ?? "")))
    return globalThis.navigator?.onLine === false ? "offline" : "fetch_failed";
  return code;
}) || "unknown";
// Cold downloads the network dropped. One retry of the same file can rescue them.
const RETRY_DOWNLOAD = new Set(["fetch_failed", "connection_reset", "truncated"]);
// Bucket adapter.info.vendor into GPU_VENDORS. Never the raw string.
export { gpuVendor };
let vendor;
let webgpuNoted = false;
// Probing the adapter does not load a model. Keep only the bounded reason
// until a real Kokoro CPU load can report it on its own timeline.
function cpuFallback(code, message, raw) {
  const err = raw ?? { name: "NotSupportedError", message, code };
  return {
    fallback: true,
    err_name: errorName(err),
    err_code: failureCode(err),
    ...(GPU_VENDORS.includes(vendor) && { gpu_vendor: vendor }),
  };
}

// Extra workers for the rest of a long clip. Desktop-class
// devices only, matching the cached warm-up rules, with a core left free.
export const helperCount = (left, n = navigator) =>
  limitedDevice(n) ? 0 : Math.max(0, Math.min(2, left, (n.hardwareConcurrency >> 1) - 1));

// Q8 Moonshine measured faster on WASM. Phones and tablets keep the voice on
// the CPU. Only code in scripts/ passes allowIPhoneGPU: the GPU crashed the
// page on a real iPhone, see docs/local-runtime-plan.md.
// Resolves {gpu, reason}: reason is a CPU_REASONS label when gpu is false.
// The adapter request is shared with the page's capability report
// (src/telemetry/capabilities.js), so the page never asks twice.
function voiceBackend(allowIPhoneGPU, sink, who) {
  const n = navigator, gpu = n.gpu;
  const policy = cpuPolicyReason(n, { allowIPhoneGPU });
  if (!gpu) {
    vendor ??= "none";
    return Promise.resolve({ gpu: false, reason: policy || "no_webgpu",
      fallback: !policy && cpuFallback("webgpu_unavailable", "WebGPU unavailable") });
  }
  if (policy) return Promise.resolve({ gpu: false, reason: policy });
  return gpuCache.get(gpu) ?? gpuCache.set(gpu, (async () => {
    try {
      const { adapter, probe } = await requestAdapterOnce(gpu, { ...who, sink });
      const software = softwareAdapter(adapter);
      if (adapter) vendor = safe(() => gpuVendor(adapter.info)) || "other";
      if (adapter && !software) return { gpu: true };
      return { gpu: false, reason: "no_adapter", fallback: cpuFallback("webgpu_no_adapter",
        software ? "Only a fallback WebGPU adapter" : probe === "null" ? "No WebGPU adapter" : "WebGPU adapter request timed out") };
    } catch (error) {
      return { gpu: false, reason: "no_adapter", fallback: cpuFallback(null, null, error) };
    }
  })()).get(gpu);
}

// Only store relative processing time, never text, audio or device identifiers.
const historyKey = "tooldrawer:voice-speed-v1";
let histRaw, histVal;
function speedHistory() {
  try {
    const raw = localStorage.getItem(historyKey);
    if (!raw) return null;
    if (raw !== histRaw) {
      // Keep only times that make sense. A damaged value would break every later choice.
      histVal = Object.fromEntries(Object.entries(JSON.parse(raw) ?? {})
        .filter(([key, ms]) => /^(small|fast|retryAfter)$/.test(key) && Number.isSafeInteger(ms) && ms > 0));
      histRaw = raw;
    }
    return histVal;
  } catch { return null; }
}
export function recordVoiceSpeed(mode, milliseconds, seconds) {
  const history = { ...speedHistory() };
  if (mode === "fallback") history.retryAfter = Date.now() + 86400000;
  else {
    if (!(seconds >= 1 && milliseconds > 0)) return;
    const rate = milliseconds / seconds;
    history[mode] = Math.round(history[mode] ? (history[mode] * 2 + rate) / 3 : rate);
    if (mode === "fast") delete history.retryAfter;
  }
  try { localStorage.setItem(historyKey, histRaw = JSON.stringify(histVal = history)); } catch {}
}

// A returning visitor may already have CPU weights from another browser
// configuration. Reuse them before starting a much larger GPU download.
export async function onlySmallVoiceCached(preferSmallOnMiss = false) {
  try {
    const root = HF + KOKORO + MAIN, full = root + FULL, smallUrl = root + SMALL;
    const list = await (await caches.open(modelBucket)).keys();
    let small = false;
    for (let i = 0; i < list.length; i++) {
      const url = list[i].url;
      if (url === full) return false;
      if (url === smallUrl) small = true;
    }
    return small || preferSmallOnMiss;
  } catch { return preferSmallOnMiss; }
}

export function preferSmallVoice(saved) {
  if (saved === "small" || saved === "fast") return saved === "small";
  const h = speedHistory();
  return !!(h && (h.retryAfter > Date.now() || (h.small && h.fast && h.small < h.fast * 0.85)));
}

// One request at a time per tool. A timeout destroys its worker, including
// hung imports, downloads or synchronous ONNX work. Late replies are ignored.
//
// Telemetry options: `tool` labels the engine's reports (default "voice" for the voice kind).
// `timing: false` leaves model_load timing to the caller. A frame that runs
// this engine for an outer page passes `relay(note)`: reports then travel as
// {type:"td"} notes to the outer engine, which forwards them to metrics.
export function createEngine(kind, { frame, allowIPhoneGPU = false, stallMs = 60000, inferenceMs = 90000, timing = true, relay, tool } = {}) {
  const voice = kind === "voice";
  const toolName = typeof tool === "string" ? tool : voice ? "voice" : undefined;
  const withTool = fields => toolName ? { tool: toolName, ...fields } : fields;
  const err = m => new Error(m);
  let worker, direct, pending, useGPU, runtimeModule, compact;
  let directQueue = Promise.resolve();
  // Outlives each worker, so Retry can ask another download host.
  const host = hostChoice();
  let ready = false;
  // Which Kokoro file served the loaded model (COMPACT_OUTCOMES), from its
  // ready event. A warm run reports it, since its own run never loads.
  let servedBy;
  let idleTimer, warming, frameAssets;
  // The timer of the current cold load. It survives a GPU to CPU retry.
  // A frame or the compact voice may time itself; then "start" waits for its
  // first note, and a self-contained record replaces this timer entirely.
  let load = null, loadReady = false, started = false, phase = "model_fetch";
  // The timer of a load a prepare or warm-up finished. Its first real job is
  // timed as that load's first_infer: shader compile and first-run warm-up,
  // apart from later compute.
  let firstPending = null;
  // Whether the last failed attempt failed before its model was ready.
  let failedCold = false;
  // A worded error that stands in for a worker event, mapped to the event.
  const originals = new WeakMap();
  const runMs = () => ready ? inferenceMs : stallMs;
  const deferReset = () => { clear(idleTimer); idleTimer = later(reset, 60000); };
  function reset(retry = false) {
    // A replacement in-page transport may reuse public assets after Cancel.
    // Always kill the old job. Clear, failures and idle expiry drop the map.
    if (retry && frameAssets?.size) deferReset();
    else frameAssets = null;
    worker?.terminate();
    worker = direct = runtimeModule = compact = null;
    ready = false;
    servedBy = undefined;
    firstPending = null;
  }

  const modelOf = input => voice ? (input?.phonon ? "phonon" : input?.quick ? "kitten" : "kokoro") : kind === "transcribe" ? "moonshine" : "other";
  const backendOf = (gpu, input) => gpu && !input?.quick && !input?.phonon ? "webgpu" : "wasm";
  // Which pinned file, weights and library a load uses (engine-runtime.js:
  // Kokoro FP32 on the GPU and Q8 on the CPU through kokoro-js, Moonshine Q8
  // through Transformers; phonon.js for Phonon 31M Q8; kitten.js for quick
  // voices, Nano 0.8 or 0.2, both Q8).
  const labelsOf = (input, gpu) => safe(() => {
    const model = modelOf(input);
    return model === "kokoro" ? modelLabels("Kokoro-82M-v1.0-ONNX", gpu ? "fp32" : "q8", "kokoro-js@1.2.1")
      : model === "moonshine" ? modelLabels("moonshine-tiny-ONNX", "q8", "@huggingface/transformers@4.3.2")
      : model === "phonon" ? modelLabels("gradium/phonon-31m-en", "q8", "phonon-tts@0.10.0")
      : model === "kitten" ? modelLabels(input?.quick === "kitten08" ? "KittenML/kitten-tts-nano-0.8-int8"
        : "KittenML/kitten-tts-nano-0.2", "q8", "onnxruntime-web@1.22.0") : {};
  }) || {};
  const note = message => safe(() => relay(message));
  // A cold download the network dropped gets one more try: the same file on the
  // same backend, in a fresh worker. In the field (iPhone, December 2026) a
  // second load in the same visit worked every time. Never while offline,
  // never after the model loaded, and never in a page whose frame runs the
  // engine (the frame retries on its own).
  // Only a confirmed cache deletion permits a repair. A failed integrity
  // check on fresh bytes must never restart a download.
  const repairable = error => kind === "transcribe" && error?.cacheRemoved === true && error.code === "hash_mismatch";
  const retriesDownload = (error, attemptNo, cold, network = true) => safe(() => attemptNo === 1 && cold && !frame &&
    (repairable(error) || network && error?.stage === "model_fetch" && RETRY_DOWNLOAD.has(failureCode(error))) &&
    globalThis.navigator?.onLine !== false) || false;
  function report(stage, error, fields) {
    safe(() => relay
      ? note({ type: "td", kind: "error", stage, fields, err: {
        name: typeof error?.name === "string" ? error.name.slice(0, 40) : undefined,
        code: failureCode(error), status: errorStatus(error), msg: scrubMessage(error?.message) } })
      : reportError(stage, error, withTool(fields)));
  }
  function timer(model_id, backend, attempt, labels) {
    if (!relay) {
      const t = modelTimer(model_id, { backend, attempt, ...labels });
      return { mark: (stage, extra) => t.mark(stage, withTool(extra)), done: extra => t.done(withTool(extra)),
        fallback: extra => t.mark("fallback", withTool(extra)),
        fail: (error, stage, extra) => t.fail(error, stage, withTool(extra)) };
    }
    // The outer page cannot see this frame's adapter: send its vendor bucket along.
    const base = withTool({ model_id, backend, attempt, ...(GPU_VENDORS.includes(vendor) && { gpu_vendor: vendor }) });
    const mark = (stage, extra) => note({ type: "td", kind: "model_load", stage, fields: { ...base, ...extra } });
    return { mark, done: extra => mark("ready", extra), fallback: extra => mark("fallback", extra),
      fail: (error, stage, extra) => report(stage, error, { ...base, ...extra }) };
  }
  function beginLoad(input, gpu, attemptNo, timed) {
    safe(() => {
      if (ready) return void (load = null);
      if (!timing || !timed || load) return;
      firstPending = null;
      load = timer(modelOf(input), backendOf(gpu, input), attemptNo, labelsOf(input, gpu));
      loadReady = false;
      phase = "model_fetch";
      started = !frame && !input?.quick && !input?.phonon;
      if (!started) return;
      load.mark("start");
      if (voice && !gpu && fallbackNote && !webgpuNoted) {
        webgpuNoted = true;
        load.fallback(fallbackNote);
      }
    });
  }
  function loaded(extra) {
    safe(() => {
      phase = "model_infer";
      if (!load || loadReady) return;
      loadReady = true;
      if (extra?.compact === "used") extra = { ...extra, model_variant: "compact" };
      load.done(extra);
    });
  }
  function failLoad(error, stage, extra) {
    load.fail(error, stage, speculative ? { ...extra, fallback: true } : extra);
    load = null;
  }
  // Fixed code first, then a worker's hint, then how far the load got.
  function stageFor(error, code) {
    // A frame failure keeps the stage its source gave it (voice-frame.js: worker).
    if (FRAME_ERRORS.has(error?.name)) return ERROR_STAGES.includes(error?.stage) ? error.stage : "panel";
    // A GPU device can be lost while the session loads or while it runs: keep
    // the stage the worker saw, else how far this engine got.
    if (code === "webgpu_device_lost") return ERROR_STAGES.includes(error?.stage) ? error.stage : ready ? "model_infer" : phase;
    for (const [re, stage] of STAGE_BY_CODE) if (re.test(code)) return stage;
    if (ERROR_STAGES.includes(error?.stage)) return error.stage;
    return ready ? "model_infer" : phase;
  }
  // A {type:"td"} note: {kind: "model_load"|"error", stage, ms, fields,
  // err: {name, code, status, msg}}. Notes from engine-runtime.js or a relay
  // frame feed this engine's timer. Records with a top-level model_id (the
  // JavaScript Kokoro worker, Kitten) carry their own timeline and go through
  // forwardTd unchanged. Returns true when the note reported this attempt's
  // failure, not a recovery.
  function forward(data, input, gpu, attemptNo) {
    return safe(() => {
      if (typeof data.model_id === "string") {
        load = null;
        // Inside a relay frame, pass the record on with its message scrubbed
        // here, so raw developer text never leaves the frame.
        if (relay) note(data.err && typeof data.err === "object"
          ? { ...data, err: { ...data.err, msg: scrubMessage(data.err.msg) } } : data);
        else forwardTd(data, { attempt: attemptNo, tool: toolName });
        return !data.fields?.fallback && (data.kind === "error" || !!data.err);
      }
      const f = data.fields && typeof data.fields === "object" ? data.fields : {};
      const extra = {};
      for (const k of ["backend", "attempt", "bytes_mb", "cache", "fallback"]) if (f[k] !== undefined) extra[k] = f[k];
      if (ASSET_KINDS.includes(f.asset)) extra.asset = f.asset;
      if (f.mirror_fallback === true) extra.mirror_fallback = true;
      if (FALLBACK_REASONS.includes(f.fallback_reason)) extra.fallback_reason = f.fallback_reason;
      // A relay frame's ready note names the file that served the model.
      if (COMPACT_OUTCOMES.includes(f.compact)) extra.compact = f.compact;
      // A frame's note settles the backend, and with it the weight file.
      if (typeof f.backend === "string") Object.assign(extra, labelsOf(input, f.backend === "webgpu"));
      if (typeof f.backend === "string" && !relay) setBackend(f.backend, GPU_VENDORS.includes(f.gpu_vendor) ? f.gpu_vendor : undefined, toolName);
      const e = data.err && typeof data.err === "object" ? data.err : null;
      const error = e && { name: typeof e.name === "string" ? e.name : "Error", message: typeof e.msg === "string" ? e.msg : "",
        code: e.code, status: e.status };
      // A frame's adapter summary and backend choice, under this engine's tool.
      if (data.kind === "capability") {
        const named = { ...f, ...(toolName && { tool: toolName }) };
        if (data.stage === "backend") noteBackend(named);
        else if (data.stage === "adapter") relayedAdapter(named);
        return;
      }
      if (data.kind === "model_load" && MODEL_STAGES.includes(data.stage)) {
        if (data.stage === "fetch_done" || data.stage === "session_created") phase = "model_session";
        if (data.stage === "ready") return void loaded(extra);
        if (data.stage === "start") {
          if (load && !started) load.mark("start", extra);
          return void (started = true);
        }
        if (data.stage === "fallback" && ERROR_CODES.includes(f.err_code)) {
          load?.fallback({
            backend: backendOf(f.backend === "webgpu", input), ...labelsOf(input, f.backend === "webgpu"),
            fallback: true,
            ...(ERROR_NAMES.includes(f.err_name) && { err_name: f.err_name }),
            err_code: f.err_code,
            ...(GPU_VENDORS.includes(f.gpu_vendor) && { gpu_vendor: f.gpu_vendor }),
          });
          return;
        }
        if (data.stage !== "failed") return void load?.mark(data.stage, extra);
        if (!error) return;
      } else if (data.kind !== "error" || !error) return;
      const stage = ERROR_STAGES.includes(data.stage) ? data.stage : stageFor(error, failureCode(error));
      const fields = { model_id: MODEL_IDS.includes(f.model_id) ? f.model_id : modelOf(input),
        backend: backendOf(gpu, input), attempt: attemptNo, ...extra };
      if (load && !loadReady && !extra.fallback) failLoad(error, stage, fields);
      else report(stage, error, fields);
      // A recovery (a cache write that failed while the model loaded) is not
      // this attempt's failure, which still gets its own report.
      return !extra.fallback;
    });
  }
  // Report the original error before anyone turns it into a sentence, and
  // tag it with its stage so a caller's own report of it matches.
  function noteFailure(error, input, gpu, attemptNo, retryable, forwarded) {
    const original = originals.get(error) ?? error;
    const code = failureCode(original);
    const stage = safe(() => stageFor(original, code)) || phase;
    safe(() => { if (stage && error && typeof error === "object") error.stage = stage; });
    // A code only failureCode can tell (an unnamed network TypeError) rides on
    // the error, so reports and the person's message agree with it.
    safe(() => { if (code !== "unknown" && classifyError(original) === "unknown" && original.code === undefined) original.code = code; });
    safe(() => {
      if (code === "cancelled") {
        load?.mark("cancelled");
        load = null;
        return;
      }
      markReported(error);
      markReported(original);
      if (forwarded) return;
      const fields = { model_id: modelOf(input), backend: backendOf(gpu, input), attempt: attemptNo,
        ...(ASSET_KINDS.includes(original?.asset) && { asset: original.asset }) };
      // A saved-only warm-up must never start a download.
      if ((retryable && gpu && retriesOnCpu(original)) || (input !== null && retriesDownload(original, attemptNo, !ready, retryable)))
        report(stage, original, { ...fields, fallback: true });
      else if (load && !loadReady) failLoad(original, stage, fields);
      else report(stage, original, fields);
    });
  }
  function workerFallback(reason, input, gpu, attemptNo) {
    const fields = { model_id: modelOf(input), backend: backendOf(gpu, input), attempt: attemptNo, fallback: true };
    // Chrome never starts a module worker from an opaque origin, so a
    // sandboxed card runs the model in the page by design. Record that as a
    // fallback with its fixed name and code, not as an error.
    if (!relay && !frame && globalThis.origin === "null")
      return safe(() => load?.fallback({ ...fields, execution: "main",
        err_name: errorName(reason), err_code: failureCode(reason) }));
    report("worker", reason, fields);
  }

  function attempt(input, gpu, onProgress, attemptNo = 1, retryable = false, timed = true) {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      let timer, forwarded = false;
      const cold = !ready, began = performance.now();
      const live = () => pending === finish;
      function finish(error, result) {
        if (!live()) return;
        pending = null;
        controller.abort();
        clear(timer);
        if (error) {
          failedCold = !ready;
          host.failed(error.dropped);
          noteFailure(error, input, gpu, attemptNo, retryable, forwarded);
          // A failed voice pack does not invalidate a healthy GPU session.
          if (!ready || !voice || !networkError(error)) reset(error.name === "AbortError");
          reject(error);
        } else {
          ready = true;
          host.loaded();
          safe(() => {
            const real = input && !input.prepare;
            if (load) {
              loaded();
              if (cold && real) load.mark("first_infer");
              else if (!real) firstPending = load;
              load = null;
            } else if (firstPending && real) {
              // This job alone, not the idle time since the load was ready.
              firstPending.mark("first_infer", { ms: Math.round(performance.now() - began) });
              firstPending = null;
            }
          });
          resolve(result);
        }
      }
      function arm(ms, connecting = false) {
        clear(timer);
        timer = later(() => finish(connecting
          // The frame's engine never started: a worker-side failure.
          ? Object.assign(err("Voice frame did not respond"), { name: "VoiceFrameTimeout", stage: "worker" })
          : err(ready
            ? "Processing stalled. Try again with a shorter clip or passage."
            : connMsg("Model loading stalled."))), ms);
      }
      function progress(event) {
        if (!live()) return;
        if (event.phase === "ready") {
          ready = true;
          // The ready event is the one report a preloaded voice always sends,
          // so it carries which file served the model.
          const extra = {};
          if (event.transfer_kb > 0) extra.cache = false;
          if (COMPACT_OUTCOMES.includes(event.compact)) extra.compact = servedBy = event.compact;
          // A download host failed and the backup served the file: say why.
          if (event.mirror_fallback === true) {
            extra.mirror_fallback = true;
            extra.fallback_reason = FALLBACK_REASONS.includes(event.fallback_reason) ? event.fallback_reason : "other";
          }
          loaded(Object.keys(extra).length ? extra : undefined);
        }
        // Opaque iPhone cards without Web Crypto use native fetch integrity.
        // No intermediate bytes are visible while the model downloads (92 MB
        // for voice, 20 MB for the largest JavaScript speech file).
        arm(!ready && event.phase === "buffered-download" ? 4 * stallMs : runMs());
        onProgress(event);
      }
      const noteFrom = data => { if (live()) forwarded = forward(data, input, gpu, attemptNo) || forwarded; };
      function fallback() {
        // Some chat sandboxes block blob workers. Keep local inference there.
        if (!live()) return;
        worker?.terminate();
        worker = null;
        if (frame) return finish(Object.assign(err("Voice frame unavailable"), { name: "FrameDenied" }));
        if (input === null) return finish(err("No worker for background loading"));
        direct ||= runtimeModule.directRuntime(compact);
        arm(runMs());
        // Unlike a Worker, direct inference cannot be terminated. Wait for a
        // cancelled invocation to unwind before loading another model.
        const runtime = direct;
        directQueue = directQueue.then(() => {
          if (live()) return runtime({ kind, gpu, input, backup: host.backup }, progress, live, noteFrom);
        }).then(result => finish(null, result), error => finish(error));
      }
      pending = finish;
      beginLoad(input, gpu, attemptNo, timed);
      if (direct) return fallback();
      async function start() {
        const starting = !worker;
        if (starting && frame) {
          arm(stallMs);
          const transport = await frame(controller.signal, frameAssets ??= new Map());
          if (!live()) return transport.terminate();
          worker = transport;
        }
        if (!worker) {
          arm(stallMs);
          const [runtime, alt] = await Promise.all([
            import("./engine-runtime.js"),
            input?.phonon ? import("./phonon.js") : input?.quick ? import("./kitten.js") : null,
          ]);
          if (!live()) return;
          runtimeModule = runtime;
          compact = alt?.phononRuntime ?? alt?.kittenRuntime;
          worker = runtime.makeWorker(compact);
        }
        let booted = !starting;
        const send = () => {
          try {
            // td: 1 asks a worker that can (the JavaScript Kokoro one) for telemetry notes.
            // Keep the first chunk available if a cold load needs a fresh worker.
            const transfer = kind === "transcribe" && !cold && input?.buffer ? [input.buffer] : [];
            worker.postMessage({ kind, gpu, input, td: 1, ...(host.backup && { backup: host.backup }) }, transfer);
          } catch (error) {
            workerFallback(error, input, gpu, attemptNo);
            fallback();
          }
        };
        worker.onerror = event => {
          event.preventDefault();
          const crash = { name: "ErrorEvent", message: safe(() => event.message) || "Worker error",
            code: booted ? "worker_crashed" : "worker_failed" };
          if (!booted) {
            workerFallback(crash, input, gpu, attemptNo);
            fallback();
          } else {
            const stopped = Object.assign(err(localMsg("engine stopped. Please try again.")), { name: "ErrorEvent", code: "worker_crashed" });
            originals.set(stopped, crash);
            finish(stopped);
          }
        };
        worker.onmessageerror = () => finish(Object.assign(err("The result couldn’t be read. Try again."), { code: "worker_failed" }));
        worker.onmessage = ({ data }) => {
          if (!live()) return;
          if (data?.type === "td") noteFrom(data);
          else if (data.started) {
            booted = true;
            arm(stallMs);
            send();
          } else if (data.progress) progress(data.progress);
          else if (data.error) finish(workerError(data));
          else finish(null, data.result);
        };
        // Wait for startup before detaching PCM. A blocked worker can still
        // fall back to the in-page runtime with the original audio intact.
        // Unlike a blob worker, the speech frame needs an HTTPS round trip.
        arm(starting ? (frame ? 12000 : 5000) : runMs(), starting && !!frame);
        if (booted) send();
      }
      start().catch(error => {
        if (frame || !runtimeModule) return finish(error);
        workerFallback(error, input, gpu, attemptNo);
        fallback();
      });
    });
  }

  function retryDownload(input, gpu, onProgress, original) {
    safe(() => {
      if (!timing) return;
      if (!load || loadReady) { load = timer(modelOf(input), backendOf(gpu, input), 2, labelsOf(input, gpu)); loadReady = false; }
      load.mark("fallback", { backend: backendOf(gpu, input), attempt: 2, fallback: true, ...labelsOf(input, gpu),
        fallback_reason: mirrorReason(failureCode(original)) });
    });
    return attempt(input, gpu, onProgress, 2);
  }

  let generation = 0;
  let capability, cpuWhy, fallbackNote, smallChosen = false;
  // A load started by preload() before its job's audio was ready. run() takes
  // over its progress, including the ready event if the load already finished.
  let listener, lastTransfer, loadedEvent, preloadError, speculative = false;
  // In a relay frame the missing-WebGPU note travels as a model_load fallback
  // (the engine runs on the CPU instead), so the outer engine records it on
  // its own and never as an error or failure of the load in progress.
  // Its adapter summary and backend choice travel as capability notes.
  const capabilityNote = stage => fields => note({ type: "td", kind: "capability", stage, fields });
  const decide = () => voice
    ? voiceBackend(allowIPhoneGPU && !frame, relay ? capabilityNote("adapter") : undefined, withTool({ model_id: modelOf() }))
    // Q8 Moonshine measured faster on WASM, so speech never asks for a GPU.
    : Promise.resolve({ gpu: false, reason: "cpu_only" });
  const canAccelerate = () => capability ??= decide().then(d => { cpuWhy = d.reason; fallbackNote = d.fallback; return d.gpu; });
  // Record where this run's model goes and why the CPU when it does, once
  // per tool, model and backend per page. A frame reports its own choice.
  function chosen(input, gpuFailed = false) {
    safe(() => {
      if (frame) return;
      const backend = backendOf(useGPU, input);
      const cpu_reason = backend === "webgpu" ? undefined : gpuFailed ? "gpu_failed"
        : !voice || input?.quick || input?.phonon ? "cpu_only" : smallChosen ? "small_model" : cpuWhy || "policy_other";
      noteBackend(withTool({ model_id: modelOf(input), backend, cpu_reason, ...(GPU_VENDORS.includes(vendor) && { gpu_vendor: vendor }) }),
        relay ? capabilityNote("backend") : undefined);
    });
  }
  const cancel = () => {
    generation++;
    speculative = false;
    warming = listener = lastTransfer = loadedEvent = preloadError = null;
    if (pending) pending(aborted());
    else if (load) {
      // The failed worker has finished but its replacement has not started.
      const interrupted = load;
      load = null;
      safe(() => interrupted.mark("cancelled"));
    }
  };
  return {
    canAccelerate,
    setSmallModel(small) {
      cancel();
      reset();
      useGPU = small ? false : undefined;
      smallChosen = !!small;
    },
    get ready() { return ready; },
    get compact() { return ready ? servedBy : undefined; },
    get execution() { return direct ? "main" : worker ? (frame ? "bridge" : "worker") : "unknown"; },
    get backend() { return useGPU ? "WebGPU" : "WASM"; },
    // Only load fully cached weights. A helper engine skips the page checks
    // because the caller already chose to split a job across workers. Resolves true, false when the model did not start, or undefined
    // when there was nothing to do.
    async warm(helper = false) {
      const busy = () => ready || pending || warming || (!helper && document.hidden);
      if (busy() || (!helper && (navigator.connection?.saveData || limitedDevice()))) return;
      const revision = generation;
      try {
        const [gpu, cache, { models }] = await Promise.all([
          useGPU ?? canAccelerate(), caches.open(modelBucket), import("./model-manifest.js"),
        ]);
        const keys = new Set();
        for (const { url } of await cache.keys()) keys.add(url);
        if (!keys.size) return;
        const name = voice ? KOKORO : "moonshine-tiny-ONNX";
        const skip = voice && (gpu ? SMALL : FULL);
        const root = HF + name + MAIN;
        for (const file in models[name].files) {
          if (!file.startsWith("voices/") && file !== skip && !keys.has(root + file)) return;
        }
        if (revision !== generation || busy()) return;
        clear(idleTimer);
        useGPU = gpu;
        // Helpers only read what the main engine already loaded. Skip their timing.
        const task = warming = attempt(null, gpu, noop, 1, false, !helper).then(() => true, () => false);
        const started = await task;
        if (warming === task) {
          warming = null;
          // A chat can hold many cards. The website has one open tool, and it
          // keeps its model until it closes.
          if (helper || typeof __SITE_BUILD__ === "undefined") deferReset();
          return started;
        }
      } catch { /* A missed warm-up leaves normal on-demand loading available. */ }
    },
    // The standalone tool can start this on open. A file or recording can
    // join that load while reading or decoding the audio. Unlike warm()
    // it may download. The loaded model stays, as it
    // would after a job, until the tool closes. A failed load is the next
    // job's failure unless `again` starts a fresh one. Resolves like warm().
    preload(again = true, report, { background = false } = {}) {
      // Once a file or recording joins, report any final failure on that job.
      if (!background) speculative = false;
      if (ready || pending || warming || (preloadError && !again)) return;
      const revision = generation;
      speculative = background;
      preloadError = loadedEvent = lastTransfer = null;
      const task = warming = (async () => {
        const gpu = useGPU ?? await canAccelerate();
        if (revision !== generation) return;
        useGPU = gpu;
        clear(idleTimer);
        const progress = event => {
          // The file can arrive between chunks. Keep the measured progress
          // when the job takes over the download, even on a stalled link.
          lastTransfer = event.transfer ? event : null;
          if (event.phase === "ready") loadedEvent = event;
          if (!listener) report?.(event);
          if (listener) {
            listener(event);
            if (event.phase === "ready") loadedEvent = true;
          }
        };
        const input = { prepare: true };
        try {
          await attempt(input, gpu, progress);
        } catch (error) {
          if (revision !== generation || !retriesDownload(error, 1, failedCold, false)) throw error;
          await retryDownload(input, gpu, progress, error);
        }
      })().then(() => ready || undefined, error => {
        if (revision !== generation) return;
        preloadError = error;
        return false;
      }).finally(() => {
        if (warming === task) { warming = lastTransfer = null; speculative = false; }
      });
      return task;
    },
    async run(input, onProgress = noop) {
      speculative = false;
      const busy = localMsg("engine is already working.");
      const tell = phase => onProgress({ phase, gpu: useGPU });
      if (warming) {
        const ticket = generation;
        if (lastTransfer) onProgress(lastTransfer);
        else tell("loading");
        listener = onProgress;
        try { await warming; }
        finally { if (listener === onProgress) listener = null; }
        if (ticket !== generation) throw aborted();
        if (ready && !loadedEvent) tell("ready");
      }
      // The preload already reported its failure. Show it instead of loading twice.
      if (preloadError) {
        const error = preloadError;
        preloadError = null;
        throw error;
      }
      if (ready && loadedEvent && loadedEvent !== true) onProgress(loadedEvent);
      loadedEvent = null;
      if (pending) throw err(busy);
      clear(idleTimer);
      const revision = generation;
      if (useGPU == null) {
        const supported = await canAccelerate();
        if (generation !== revision) throw aborted();
        if (pending) throw err(busy);
        useGPU = supported;
      }
      if (!frame && !relay) safe(() => setBackend(backendOf(useGPU, input), vendor, toolName));
      chosen(input);
      if (!ready) tell("loading");
      const cold = !ready;
      try {
        return await attempt(input, useGPU, onProgress, 1, true);
      } catch (e) {
        if (generation !== revision) throw e;
        const original = originals.get(e) ?? e;
        if (!useGPU || !retriesOnCpu(original)) {
          if (!retriesDownload(original, 1, cold && failedCold)) throw e;
          tell("loading");
          if (generation !== revision) throw aborted();
          return retryDownload(input, useGPU, onProgress, original);
        }
        // Retry once in a fresh CPU runtime. Never retry a cancelled job.
        useGPU = false;
        safe(() => {
          if (!frame && !relay) setBackend("wasm", vendor, toolName);
          if (!timing) return;
          if (!load || loadReady) { load = timer(modelOf(input), "wasm", 2, labelsOf(input, false)); loadReady = false; }
          load.mark("fallback", { backend: "wasm", attempt: 2, fallback: true, ...labelsOf(input, false),
            fallback_reason: gpuReason(failureCode(originals.get(e) ?? e), e?.stage === "model_infer") });
        });
        chosen(input, true);
        tell("fallback");
        if (generation !== revision) throw aborted();
        return attempt(input, false, onProgress, 2);
      }
    },
    cancel,
    clear() { cancel(); clear(idleTimer); reset(); },
    deactivate() { cancel(); globalThis.document?.hidden ? reset() : deferReset(); },
  };
}

// A worker's error message with the fixed fields it sent alongside.
function workerError(data) {
  const error = Object.assign(new Error(data.error), { name: data.errorName || "Error" });
  safe(() => {
    if (typeof data.errorCode === "string") error.code = data.errorCode;
    if (Number.isInteger(data.errorStatus)) error.status = data.errorStatus;
    if (ERROR_STAGES.includes(data.errorStage)) error.stage = data.errorStage;
    if (ASSET_KINDS.includes(data.errorAsset)) error.asset = data.errorAsset;
    if (data.errorCacheRemoved === true) error.cacheRemoved = true;
    if (data.errorDropped) error.dropped = data.errorDropped;
  });
  return error;
}

// Decides retries and whether a loaded voice survives a failure. It stays
// broad on purpose: it never words a message. modelError() uses fixed codes.
function networkError(err) {
  return /fetch|network|download|offline|import|load failed|trying to load file|service unavailable|gateway|forbidden|http \d{3}/i.test(err?.message);
}

// Storage, network and stalls never retry on the CPU.
function retriesOnCpu(e) {
  return !(e.name === QUOTA || networkError(e) || RETRY_DOWNLOAD.has(failureCode(e)) || /loading stalled/i.test(e.message));
}

// The two names of the wait, for a load that may come without byte counts. An engine that
// counts a saved copy as it reads it calls that phase "download". A count with no phase is
// a real download.
export function loadTitle({ transfer, mb, phase }) {
  return (transfer ? transfer.received < transfer.total : mb ? !phase : phase === "buffered-download")
    ? "Downloading model" : "Preparing model";
}

// Plain advice for the person, chosen from a fixed code. Only a fixed code is
// shown as the reference, never the raw message.
// A page already open in the browser (the website) cannot be sent to the browser.
// "linked": a chat panel that appends its own link to the browser after the message.
// `noun` names the model in the website's words, which never show the code. The
// report has it.
export function modelError(err, inBrowser = false, noun = "model") {
  const m = String(err?.message ?? "");
  if (/local engine stopped/i.test(m)) return "The model stopped partway. Close other tabs to free up memory, then try again.";
  if (/stalled/i.test(m)) return m;
  const code = failureCode(err);
  const retry = inBrowser ? " Try again." : " Try again, or open the tool in your browser.";
  if (FRAME_ERRORS.has(err?.name)) return "The model stopped." + retry;
  if (err?.name === QUOTA || code === "quota_exceeded" || /quota|storage full|not enough (disk )?space/i.test(m))
    return "There isn’t enough browser storage for the model. Free up space and try again.";
  const ref = inBrowser === true ? "" : " (Code: " + code + ")";
  if (/^http_5/.test(code)) return DOWNLOADS_DOWN + ref;
  if (inBrowser === true) {
    const press = noun === "voice" ? "press Play again." : "try again.";
    if (err?.cacheRemoved && globalThis.navigator?.onLine === false) return "The saved " + noun + " was damaged. Reconnect, then " + press;
    if (code === "offline") return "The " + noun + " couldn’t download. Reconnect, then " + press;
    if (CONNECTION.has(code) || code === "truncated" || code === "module_load_failed")
      return "The " + noun + " couldn’t download. Check your connection, then " + press;
    if (/^http_4/.test(code)) return "The " + noun + " couldn’t download. Try again later.";
    if (BLOCKED.has(code)) return "The " + noun + " download was blocked. Allow it in your content blocker or network settings, then " + press;
    if (code === "hash_mismatch" || code === "size_mismatch") return "The " + noun + " download was damaged. Try again.";
    return "The " + noun + " stopped. Try again.";
  }
  if (err?.cacheRemoved && globalThis.navigator?.onLine === false) return "The saved model was damaged. Reconnect and try again." + ref;
  if (code === "offline") return "The model couldn’t download. Reconnect and try again." + ref;
  if (CONNECTION.has(code)) return connMsg("The model couldn’t download.") + ref;
  if (code === "truncated") return connMsg("The model download was interrupted.") + ref;
  if (/^http_4/.test(code)) return "The model server refused the download. Try again later." + ref;
  if (BLOCKED.has(code)) return "This chat blocked the model download." + (inBrowser ? "" : " Open the tool in your browser.") + ref;
  if (code === "module_load_failed") return "Part of the model couldn’t load." + retry + ref;
  if (code === "hash_mismatch" || code === "size_mismatch") return "The model download was damaged. Try again." + ref;
  return "The model stopped." + retry + (code === "unknown" ? "" : ref);
}
