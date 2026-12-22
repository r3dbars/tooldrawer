import { compactScript } from "./compact-worker.js";
import { cutoutGpuScript, cutoutRunner, gpuCutoutFailed } from "./cutout-gpu.js";
import { gpuUpscaleFailed, upscaleGpuScript, upscaleRunner } from "./upscale-gpu.js";
import { dropDamaged } from "./cached-model.js";
import { installDelivery } from "./delivery.js";
import { ask, claim, keep, prepare } from "./warm.js";
import { modelTimer, reportError, setBackend } from "../ui/metrics.js";
import { ERROR_CODES, ERROR_STAGES, FALLBACK_REASONS, classifyError, gpuReason, modelLabels } from "../telemetry/vocab.js";

// A worker's delivery switched download hosts: the fixed reason, for the
// load's ready mark. Anything unexpected becomes "other".
export const fallbackFields = reason => reason === undefined ? {}
  : { mirror_fallback: true, fallback_reason: FALLBACK_REASONS.includes(reason) ? reason : "other" };

// Telemetry model labels (MODEL_IDS) for each worker type.
const MODEL_OF = { cutout: "segment", "cutout-gpu": "segment", "cutout-gpu32": "segment", upscale: "upscale", "upscale-gpu": "upscale" };
const modelOf = type => MODEL_OF[type] || "other";
const backendOf = type => type.includes("-gpu") ? "webgpu" : "wasm";
// The warm worker a photo tool's CPU and GPU kinds share. A page runs one kind.
const slotOf = type => type.replace(/-gpu.*/, "");
// The photo tools that can use a GPU: which worker this page runs, and what to
// call when the GPU fails.
const GPU = {
  cutout: { runner: cutoutRunner, failed: gpuCutoutFailed },
  upscale: { runner: upscaleRunner, failed: gpuUpscaleFailed },
};
const kinds = new WeakMap();
const TRANSFORMERS = "@huggingface/transformers@4.3.2", ORT = "onnxruntime-web@1.23.2", ORT_GPU = "onnxruntime-web@1.31.0";
export const LABELS_OF = {
  cutout: modelLabels("ormbg-ONNX", "q8", TRANSFORMERS),
  "cutout-gpu": modelLabels("ormbg-ONNX", "fp16", ORT_GPU),
  "cutout-gpu32": modelLabels("ormbg-ONNX", "fp32", ORT_GPU),
  upscale: typeof __SITE_BUILD__ !== "undefined"
    ? modelLabels("CoderViking/realesr-general-x4v3-onnx", "fp32", ORT)
    : modelLabels("onnxmodelzoo/super-resolution-10", "fp32", ORT),
  "upscale-gpu": modelLabels("CoderViking/realesr-general-x4v3-onnx", "fp32", ORT_GPU),
};
export const TIMED = new Set(["cutout", "cutout-gpu", "cutout-gpu32", "upscale", "upscale-gpu"]);
// A delivered file's variant, from the worker's `compact` note.
const variantOf = compact => compact === true ? { model_variant: "compact" } : {};
const REPORTED = Symbol.for("td.reported");
const report = (stage, error, data) => { try { reportError(stage, error, data); } catch {} };
// A worker's error with the fixed fields it sent (name, stage, status, code).
// Workers spell them errorStage/errorStatus/errorCode or stage/status/code.
// The message is unchanged.
export function workerError(data) {
  const error = Object.assign(new Error(data.error), { name: data.errorName || "Error" });
  try {
    const stage = data.errorStage ?? data.stage, status = data.errorStatus ?? data.status, code = data.errorCode ?? data.code;
    if (ERROR_STAGES.includes(stage)) error.stage = stage;
    if (Number.isInteger(status)) error.status = status;
    if (ERROR_CODES.includes(code)) error.code = code;
  } catch {}
  return error;
}

// Speech is read in overlapping windows so a word spanning a boundary is heard on both sides:
// one every 24 seconds, each from 2 seconds before its start to 26 seconds after it (28 s).
// Self-contained: the quality benchmark evaluates its source on the page.
export function speechWindows(length, rate = 16000) {
  const windows = [];
  for (let at = 0; at < length; at += rate * 24) windows.push({ at, first: Math.max(0, at - 2 * rate), end: at + 26 * rate });
  return windows;
}

// One window's word chunks in the whole recording's time: offset by the window's first sample,
// at least 40 ms long, cut at the recording's end. Runs inside the speech worker.
export function chunkWords(chunks, first, length) {
  const words = [];
  for (const {
    text,
    timestamp: [s, e],
  } of chunks) {
    if (s == null || !text.trim()) continue;
    const start = first / 16000 + s,
      end = Math.min(length / 16000, first / 16000 + Math.max(s + 0.04, e ?? s + 0.4));
    if (end > start) words.push({ start, end, text: text.trim() });
  }
  return words;
}

// Keep compute off the UI thread. Destroy the entire model on cancellation.
export function joinWindow(words, windowWords, boundary) {
  // Anchor the splice to the closest shared word. Keep each window intact
  // on its side of that word, even when their clocks straddle the seam.
  let best = Infinity, left, right;
  for (let j = 0; j < windowWords.length; j++) {
    const b = windowWords[j];
    if (b.start > boundary + 1) break;
    for (let i = words.length - 1; i >= 0; i--) {
      const a = words[i];
      if (a.start < boundary - 1) break;
      const delta = Math.abs(a.start - b.start);
      if (delta > 0.18 || a.text.toLowerCase() !== b.text.toLowerCase()) continue;
      const score = delta + Math.abs(boundary - (a.start + b.start) / 2);
      if (score < best) { best = score; left = i; right = j; }
    }
  }
  if (left !== undefined) {
    words.length = left;
    words.push(...windowWords.slice(right));
  } else {
    while (words.length && words.at(-1).start >= boundary) words.pop();
    words.push(...windowWords.filter(w => w.start >= boundary));
  }
}

// transformers.js 4.3.1 crops the cross-attention row that predicts the first
// generated token, so every token gets the time of the token after it. A word
// then starts near its own end, and a sentence's last word lands in the pause
// after it: 0.15 to 0.9 s late in synthetic and recorded speech. Keep that row
// and give each token the time of the row that predicts it. Recheck this when
// upgrading the library. Runs inside the speech worker.
export function alignTokenTimes(model) {
  const extract = model?._extract_token_timestamps;
  if (typeof extract !== "function" || extract.aligned) return;
  const aligned = function (outputs, heads, frames, precision, prefix = 0) {
    if (!(prefix > 0)) return extract.call(this, outputs, heads, frames, precision, prefix);
    const times = extract.call(this, outputs, heads, frames, precision, prefix - 1);
    const [batch, length] = times.dims;
    for (let b = 0; b < batch; b++) {
      const row = times.data.subarray(b * length, (b + 1) * length);
      row.copyWithin(prefix, prefix - 1, length - 1);
      row[prefix - 1] = 0;
    }
    return times;
  };
  aligned.aligned = true;
  model._extract_token_timestamps = aligned;
}

// Whisper can stretch a word over the pause before or after it: the first word
// of a recording starts at 0 s, and a word after a pause can start where the
// previous word ended. Trim a quiet run of 150 ms or more from either edge,
// keeping 50 ms of margin, so the range holds the word's own sound. Quiet is
// measured in 10 ms frames against this recording's noise floor and loudest
// frames, and stays at least 25 dB under the loudest speech. A word with no
// voiced frame, or a recording without clear pauses, keeps its times.
export function trimPauses(words, pcm, rate = 16000) {
  const hop = Math.round(rate / 100), frames = Math.floor(pcm.length / hop);
  if (!frames || !words.length) return words;
  const level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * hop, end = i + hop; i < end; i++) sum += pcm[i] * pcm[i];
    level[f] = 10 * Math.log10(sum / hop + 1e-12);
  }
  const sorted = level.slice().sort();
  const floor = sorted[Math.floor(frames * 0.1)], peak = sorted[Math.floor(frames * 0.99)];
  if (!(peak - floor >= 20)) return words;
  const quiet = Math.min(Math.max(floor + 10, peak - 45), peak - 25);
  const min = 15, margin = 5;
  for (const word of words) {
    const a = Math.max(0, Math.floor(word.start * 100)), b = Math.min(frames, Math.ceil(word.end * 100));
    let first = a, last = b - 1;
    while (first < b && level[first] <= quiet) first++;
    if (first === b) continue;
    while (last > first && level[last] <= quiet) last--;
    if (first - a >= min) word.start = (first - margin) / 100;
    if (b - 1 - last >= min) word.end = Math.min(pcm.length / rate, (last + 1 + margin) / 100);
  }
  return words;
}

export function inference(model, photo, align, chunkWords, threads, repair) {
  // The worker keeps its pipeline for later jobs of its tool. A prepare
  // message reads only weights already in Cache Storage, unless it says fetch.
  let loading, ready = false, helper = false, RawImage, imported = false, skipped = false;
  // Whether this load reached its ONNX session, and how many of those failed.
  let session = false, failures = 0;
  // Note once a weights write the library fails silently.
  let unsaved = false;
  try {
    const put = Cache.prototype.put;
    Cache.prototype.put = function (request, response) {
      const pending = put.call(this, request, response);
      pending.catch((e) => {
        if (unsaved) return;
        unsaved = true;
        self.postMessage({ recovered: { stage: "model_cache", name: typeof e?.name === "string" ? e.name.slice(0, 40) : "Error",
          code: e?.name === "QuotaExceededError" ? "quota_exceeded" : "cache_unavailable" } });
      });
      return pending;
    };
  } catch {}
  // A refused download during a preparation means nothing is cached.
  try {
    const fetch = self.fetch;
    self.fetch = function (...args) {
      return fetch.apply(this, args).catch((e) => {
        if (self.onlyCachedModels) skipped = true;
        throw e;
      });
    };
  } catch {}
  const load = () => (async () => {
    session = false;
    // The library keeps a failed session for good, so the next load needs its own copy.
    const cdn = "https://cdn.jsdelivr.net/", library = "npm/@huggingface/transformers@4.3.2" + (failures ? "?session=" + failures : "");
    let host = cdn, lib;
    try {
      lib = await import(host + library);
    } catch {
      // Take the library and its WASM from the same backup host.
      host = "https://fastly.jsdelivr.net/";
      lib = await import(host + library);
    }
    const { env, pipeline } = lib;
    imported = true;
    RawImage = lib.RawImage;
    env.allowLocalModels = false;
    const wasm = env.backends.onnx.wasm, paths = wasm.wasmPaths;
    wasm.numThreads = self.crossOriginIsolated ? threads : 1;
    // CPU only: use the smaller, faster-starting build without WebGPU support.
    for (const k in paths) paths[k] = paths[k].replace(cdn, host).replace(".asyncify.", ".");
    const sizes = new Map();
    const pipe = await pipeline(
      photo ? "background-removal" : "automatic-speech-recognition",
      model,
      {
        device: "wasm",
        dtype: "q8",
        progress_callback(p) {
          if (p.status === "done" && /\.onnx$/.test(p.file)) session = true;
          if (!self.tdMeasured && p.status === "progress" && p.loaded) {
            sizes.set(p.file, p.loaded);
            self.postMessage({
              status:
                "Loading model · " +
                Math.ceil([...sizes.values()].reduce((a, b) => a + b, 0) / 1e6) +
                " MB",
            });
          }
        },
      },
    );
    // Speech: give each word the time of its own row (alignTokenTimes).
    if (!photo) align?.(pipe.model);
    return pipe;
  })().catch(async (e) => {
    loading = null;
    if (session) failures++;
    // The library never checks a saved file. Drop one that is damaged.
    if (imported && await repair?.())
      throw Object.assign(new Error("Saved model was damaged"), { code: "hash_mismatch", repaired: true });
    throw e;
  });
  self.onmessage = async ({ data: { input, first, length, cached, prepare, preload, fetch: download } }) => {
    // The fixed stage a failure happened in: loading the pipeline, or running it.
    let stage = ready ? "model_infer" : "model_fetch";
    try {
      // A helper worker only reads weights that another worker already saved.
      if (cached) self.onlyCachedModels = helper = true;
      if (prepare) {
        self.onlyCachedModels = !download;
        skipped = false;
        try {
          // An earlier look in the cache may still be running. Let it finish.
          if (download) {
            await loading?.catch(() => {});
            self.onlyCachedModels = false;
            if (!ready) self.postMessage({ prepare: true, fetching: true });
          }
          await (loading ??= load());
          ready = true;
          const net = self.tdDelivery;
          self.postMessage({ prepare: true, loaded: true, cache: !(net?.download_ms > 0 || net?.transfer_kb > 0) });
        } catch (e) {
          // Nothing cached: the first job loads. Report anything else.
          if (!skipped && e?.code !== "cancelled" && !/uncached|not cached/i.test(e?.message))
            self.postMessage({ prepare: true, errorName: e?.name, errorStage: imported ? "model_session" : "model_fetch",
              errorCode: typeof e?.code === "string" ? e.code : undefined, error: e?.message || "The local model stopped." });
        } finally {
          self.onlyCachedModels = helper;
        }
        return;
      }
      // This job waits for a load, its own or a preparation still running.
      const fresh = !ready;
      // Wait for a preparation in progress. If it found no cached weights, load normally.
      let pipe = loading && (await loading.catch(() => null));
      if (!pipe) pipe = await (loading = load()).catch((e) => {
        // The damaged copy is gone. Download a good one for this same job.
        if (!e?.repaired) throw e;
        self.postMessage({ recovered: { stage: "model_verify", name: "Error", code: "hash_mismatch" } });
        return (loading = load());
      });
      ready = true;
      // Delivery counts network time and bytes. None means every file came from the cache.
      const net = self.tdDelivery;
      // A host switch says why, for photo and speech loads alike.
      const why = net?.mirror_fallback ? { fallback_reason: net.fallback_reason || "other" } : {};
      // A preload waits for this answer, even from a worker that is ready.
      if (preload || (fresh && (photo || why.fallback_reason)))
        self.postMessage({ loaded: true, cache: net ? !(net.download_ms > 0 || net.transfer_kb > 0) : undefined, ...why });
      if (preload) return;
      stage = "model_infer";
      if (photo) {
        self.postMessage({ status: "Separating subject…", singlePassUnits: 1 });
        // Decode once: the pipeline reads its input twice.
        const raw = await RawImage.read(input);
        // A PNG that is already transparent keeps its own alpha. Copy it
        // first: the pipeline converts the image to RGB in place.
        let own = null;
        if (raw.channels === 4) {
          own = new Uint8Array(raw.width * raw.height);
          for (let i = 0; i < own.length; i++) own[i] = raw.data[i * 4 + 3];
          if (own.every((a) => a === 255)) own = null;
        }
        const [image] = await pipe([raw]);
        if (own && own.length !== image.width * image.height) own = null;
        // The pipeline truncates its mask, so a solid subject stops at 254
        // and the background keeps a faint 1 to 4. Make both exact.
        const px = image.data, step = image.channels === 4 && px ? 4 : 0;
        for (let i = 3, j = 0; step && i < px.length; i += step, j++) {
          let a = px[i] < 5 ? 0 : px[i] > 250 ? 255 : px[i];
          if (own) a = Math.round((a * own[j]) / 255);
          px[i] = a;
        }
        self.postMessage({ result: await image.toBlob("image/png") });
      } else {
        // One overlapping window of a longer recording, starting at sample
        // `first`. The page joins the windows in order.
        self.postMessage({ status: "Listening for words…", window: true });
        const { chunks } = await pipe(input, { return_timestamps: "word" });
        self.postMessage({ result: chunkWords(chunks, first, length) });
      }
    } catch (e) {
      self.postMessage({ errorName: e.name, errorStage: stage, errorCode: typeof e.code === "string" ? e.code : undefined,
        errorStatus: e.status, error: e.message || "The local model stopped." });
    }
  };
}
const scripts = new Map();
function workerScript(type, models) {
  if (slotOf(type) !== "cutout") {
    // Chat panels never pick a GPU (upscaleRunner), so their file leaves its program out.
    return new Blob([typeof __SITE_BUILD__ !== "undefined" && type === "upscale-gpu" ? upscaleGpuScript() : compactScript(upscaleThreads())],
      { type: "text/javascript" });
  }
  // Chat panels never pick a GPU (cutoutRunner), so their file leaves its program out.
  if (!scripts.has(type)) scripts.set(type, new Blob([
    typeof __SITE_BUILD__ === "undefined" || type === "cutout" ? pipelineScript(type, models)
      : cutoutGpuScript(models, type === "cutout-gpu"),
  ], { type: "text/javascript" }));
  return scripts.get(type);
}
const handheld = n => /Android|iPhone|iPad|iPod/.test(n.userAgent) || (n.platform === "MacIntel" && n.maxTouchPoints > 1);
// Threads for an isolated page: up to 4, leaving half the cores free. Phones and
// tablets stay at 2 until more is tested on a physical one.
export const cutoutThreads = (n = navigator) =>
  handheld(n) ? 2 : Math.min(4, Math.max(2, Math.ceil((n.hardwareConcurrency || 2) / 2)));
// The Upscaler has not run with threads on a physical phone at all yet.
export const upscaleThreads = (n = navigator) => handheld(n) ? 1 : cutoutThreads(n);
// The worker program for the cutout pipeline, through verified delivery.
export function pipelineScript(type, models) {
  const key = "ormbg-ONNX";
  const entry = models[key];
  const model = entry.repo || "onnx-community/" + key;
  return `const files = ${JSON.stringify({ [key]: entry })};
      const delivery = (${installDelivery.toString()})(files, self, self.tdDelivery = {});
      delivery.onBytes = (_, received, total, unpacking) => {
        self.tdMeasured = true;
        self.postMessage({ status: "Loading model…", transfer: { received, total, unpacking } });
      };
      (${inference.toString()})(${JSON.stringify(model)}, true, ${alignTokenTimes.toString()}, ${chunkWords.toString()}, ${cutoutThreads()},
        () => (${dropDamaged.toString()})(files, ${JSON.stringify(key)}));`;
}

export function executionBlocked(error) {
  return error?.name === "SecurityError" || error?.name === "CompileError" ||
    /content security policy|wasm-unsafe-eval|webassembly.*(?:disallowed|blocked|disabled)/i.test(error?.message ?? error);
}

function spawn(type, models, tool) {
  const source = URL.createObjectURL(workerScript(type, models));
  try {
    const worker = watchWorker(new Worker(source, { type: "module" }), type, tool);
    kinds.set(worker, type);
    return worker;
  } finally {
    URL.revokeObjectURL(source);
  }
}

// A worker's storage notes ({recovered}) arrive outside any job's reply: a
// cache write or read that failed while the model still loaded. Reported as a
// recovery with its fixed code, so repeated full downloads show their cause. A
// listener, so it keeps working while warm.js parks the worker.
const RECOVERED_STAGES = ["model_cache", "model_verify"];
const RECOVERED_CODES = ["quota_exceeded", "cache_unavailable", "hash_mismatch", "size_mismatch"];
function watchWorker(worker, type, tool) {
  try {
    worker.addEventListener("message", ({ data }) => {
      const note = data?.recovered;
      if (!note || typeof note !== "object") return;
      report(RECOVERED_STAGES.includes(note.stage) ? note.stage : "model_cache",
        { name: typeof note.name === "string" ? note.name : "Error", code: RECOVERED_CODES.includes(note.code) ? note.code : "cache_unavailable" },
        { tool, model_id: modelOf(type), backend: backendOf(type), fallback: true });
    });
  } catch {}
  return worker;
}

// Workers that download through verified delivery need the pinned hashes.
const manifest = type => slotOf(type) === "cutout"
  ? import("./model-manifest.js").then(m => m.models) : null;

// `tool` is the open tool that asked, for its reports.
export function prepareModel(type, tool, download = false) {
  let run = type;
  if (download) wanted.add(type);
  prepare(type, async () => {
    if (GPU[type]) run = await GPU[type].runner(tool);
    return spawn(run, await manifest(run), tool);
  }, () => ({ type, prepare: true, ...(wanted.delete(type) && { fetch: true }) }), {
    watch: (worker, discard) => preparedLoad(run, tool)(worker, discard),
    tags: () => ({ tool, model_id: modelOf(run), backend: backendOf(run) }),
  });
}

// Tools whose worker was asked to download before it had started.
const wanted = new Set();
// The person pressed Choose. Load the model while they find their file,
// downloading it if this device has no copy. The job joins that load. The
// caller decides where this suits the device and connection (loadsEarly).
export function fetchModel(type, tool) {
  if (!ask(type, { type, prepare: true, fetch: true })) prepareModel(type, tool, true);
}

// Claimed workers whose job is timing the rest of the load itself.
const timedByJob = new WeakSet();

// The model_load timeline of a preparation, from the worker's {prepare: true}
// note. One that reads only cached weights is a cache hit and its time is the
// session's. One that found nothing cached sends nothing. One that may download
// says when it starts, and whether any bytes came over the network.
// A real failure (the library, a cache read, the session) is reported at its
// stage as a recovery, and the worker is dropped so the next job starts a
// fresh one instead of waiting on a broken one. The first result a job gets
// from the prepared worker marks first_infer. Never throws.
function preparedLoad(type, tool) {
  return (worker, discard) => {
    let clock, state = "open";
    let began = performance.now();
    const safe = f => { try { f(); } catch {} };
    safe(() => { clock = modelTimer(modelOf(type), { backend: backendOf(type), ...LABELS_OF[type] }); });
    worker.addEventListener("message", ({ data }) => safe(() => {
      if (!data || typeof data !== "object" || !clock) return;
      if (data.prepare && data.fetching) began = performance.now();
      if (data.prepare && state === "open" && (data.error || data.loaded)) {
        state = "closed";
        if (timedByJob.has(worker)) return;
        clock.mark("start", { tool, ms: 0 });
        if (data.error) {
          const error = workerError(data);
          clock.fail(error, error.stage || "model_session", { tool, fallback: true });
          // This GPU cannot run the model. The first job goes straight to the CPU.
          if (backendOf(type) === "webgpu" && error.stage === "model_session") GPU[slotOf(type)].failed(tool);
          return discard();
        }
        clock.mark(data.cache === false ? "cache_miss" : "cache_hit", { tool });
        clock.mark("session_created", { tool, ms: Math.round(performance.now() - began) });
        clock.done({ tool, ...fallbackFields(data.fallback_reason), ...variantOf(data.compact) });
        state = "ready";
      } else if (state === "ready" && !data.prepare && data.result !== undefined) {
        state = "closed";
        clock.mark("first_infer", { tool });
      }
    }));
  };
}

// One model_load timeline for a cold Whisper worker, from its own messages:
// "Loading" statuses are the download, the first window means the session is
// ready, the joined words are the first inference. A failure is reported here
// once with the worker's stage. Warm workers send nothing. Never throws.
function speechLoad(tool) {
  const safe = f => { try { f(); } catch {} };
  let timer, fetching = false, ready = false;
  safe(() => {
    timer = modelTimer("whisper", { backend: "wasm", ...LABELS_OF.speech });
    timer.mark("start", { tool });
  });
  const loaded = fallback_reason => safe(() => {
    if (ready) return;
    ready = true;
    if (fetching) timer.mark("fetch_done", { tool });
    timer.mark("session_created", { tool });
    timer.done({ tool, ...fallbackFields(fallback_reason) });
  });
  return {
    status: () => safe(() => {
      if (!fetching && !ready) timer.mark("fetch_start", { tool });
      fetching = true;
    }),
    loaded,
    done(fallback_reason) {
      loaded(fallback_reason);
      safe(() => timer.mark("first_infer", { tool }));
    },
    failed(error, aborted) {
      safe(() => {
        if (aborted) return timer.mark("cancelled", { tool });
        timer.fail(error, /^model_(fetch|session|infer)$/.test(error?.stage) ? error.stage : ready ? "model_infer" : "model_fetch", { tool });
        if (error && typeof error === "object") Object.defineProperty(error, Symbol.for("td.reported"), { value: true });
      });
    },
  };
}

// One td_model_load timeline for a cold load of a TIMED type: started when the
// job spawns its worker, or when a claimed idle worker still has to load. A
// "Loading" status is the download, the worker's `loaded` note ends the load
// and the result is the first inference. Warm jobs send nothing. Never throws.
function loadClock(ctx, type) {
  const tool = ctx?.tool?.id, on = TIMED.has(type) && !ctx?.modelTimed;
  let clock, state = "idle", fetching = false;
  const safe = (f) => { try { f(); } catch {} };
  const api = {
    start() {
      safe(() => {
        if (!on || clock) return;
        setBackend(backendOf(type), undefined, tool);
        clock = modelTimer(modelOf(type), { backend: backendOf(type), ...LABELS_OF[type] });
        clock.mark("start", { tool });
        // The CPU taking over from a GPU that failed on this photo.
        if (ctx.gpuFailed) clock.mark("fallback", { tool, attempt: 2, fallback: true, fallback_reason: ctx.gpuFailed });
        state = "loading";
      });
    },
    // A "Loading" status: this job is downloading or reading the model.
    loading() {
      ctx.warm = false;
      api.start();
      safe(() => {
        if (state !== "loading" || fetching) return;
        fetching = true;
        clock.mark("fetch_start", { tool });
      });
    },
    loaded(cache, fallback_reason, compact) {
      safe(() => {
        if (state !== "loading") return;
        if (typeof cache === "boolean") clock.mark(cache ? "cache_hit" : "cache_miss", { tool });
        clock.mark("fetch_done", { tool });
        clock.mark("session_created", { tool });
        clock.done({ tool, ...fallbackFields(fallback_reason), ...variantOf(compact) });
        state = "ready";
      });
    },
    result() {
      api.loaded();
      safe(() => {
        if (state !== "ready") return;
        clock.mark("first_infer", { tool });
        state = "closed";
      });
    },
    // A failure before the model was ready: report it once, at the worker's
    // stage, and mark it so callers do not report it again.
    fail(error, stage) {
      if (state !== "loading") return false;
      state = "closed";
      safe(() => {
        const named = /^model_(fetch|cache|verify|decode|session|infer)$|^worker$/.test(error?.stage) && error.stage;
        clock.fail(error, stage || named || "model_fetch", { tool, ...((ctx.preloadOnly || gpuRecovers(type, error)) && { fallback: true }) });
        if (error && typeof error === "object" && !error[REPORTED]) Object.defineProperty(error, REPORTED, { value: true });
      });
      return true;
    },
    cancel() {
      safe(() => {
        if (state !== "loading") return;
        state = "closed";
        clock.mark("cancelled", { tool });
      });
    },
  };
  return api;
}

// A model that could not load, already reported, in the words the speech tools
// use instead of the browser's or the runtime's own. studio.js reads the raw
// words of a blocked runtime, and of missing code on the website.
async function wordLoadFailure(error) {
  try {
    const { failureCode, modelError } = await import("./engine.js");
    const code = failureCode(error), site = typeof __SITE_BUILD__ !== "undefined";
    if (executionBlocked(error) || (site && code === "module_load_failed")) return;
    error.message = modelError(error, site);
    error.code ??= code;
  } catch {}
}

export async function infer(ctx, type, input) {
  ctx.signal.throwIfAborted();
  const models = await manifest(type);
  ctx.signal.throwIfAborted();
  let main = claim(slotOf(type));
  if (main && (kinds.get(main) ?? type) !== type) {
    main.terminate();
    main = undefined;
  }
  ctx.warm ??= !!main;
  // A claimed, prepared worker skips the load clock, so name the backend here
  // for the run either way.
  setBackend(backendOf(type), undefined, ctx?.tool?.id);
  // A claimed worker whose preparation found nothing cached still loads:
  // its first "Loading" status starts the timeline then.
  let load = type === "speech" && !main ? speechLoad(ctx.tool?.id) : null;
  const claimed = !!main;
  const cold = type === "speech" ? null : loadClock(ctx, type);
  if (!main) cold?.start();
  main ??= spawn(type, models, ctx.tool?.id);
  const workers = [main];
  // Why the speech worker's download switched hosts, if it did.
  let timer, abort, kept, hostSwitch;
  return new Promise((resolve, reject) => {
    abort = () => {
      cold?.cancel();
      reject(ctx.signal.reason);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const error = Object.assign(new Error("The model stopped responding. Check your connection and retry."), { code: "stalled" });
        cold?.fail(error);
        reject(error);
      }, 120000);
    };
    ctx.signal.addEventListener("abort", abort, { once: true });
    const tags = { tool: ctx.tool?.id, model_id: modelOf(type), backend: backendOf(type) };
    // The worded SecurityError hides the worker's own error. Report that first.
    const blocked = event => {
      event.preventDefault();
      const info = { name: "ErrorEvent", message: event?.message || "Worker error", code: "worker_failed" };
      if (!cold?.fail(info, "worker")) report("worker", info, tags);
      reject(Object.assign(new DOMException("Local model blocked.", "SecurityError"), { stage: "worker" }));
    };
    const failed = async data => {
      const error = workerError(data);
      cold?.fail(error);
      if (/^model_(fetch|session)$/.test(error.stage)) await wordLoadFailure(error);
      reject(error);
    };
    // A reply that cannot be cloned would otherwise wait out the stall timer.
    const unreadable = () => {
      const info = { name: "DataCloneError", code: "worker_failed" };
      if (!cold?.fail(info, "worker")) report("worker", info, tags);
      const error = Object.assign(new Error("Could not read the local result. Try again."), { code: "worker_failed", stage: "worker" });
      Object.defineProperty(error, REPORTED, { value: true });
      reject(error);
    };
    arm();
    if (type !== "speech") {
      main.onerror = blocked;
      main.onmessageerror = unreadable;
      main.onmessage = ({ data }) => {
        // This job waited for a preparation to finish, so it did not start warm.
        if (data?.prepare && data.loaded) ctx.warm = false;
        // Preparation and storage notes belong to their listeners, not this job.
        if (!data || ctx.signal.aborted || data.prepare || data.recovered) return;
        if (data.error) failed(data);
        else if (data.loaded) {
          if (cold) cold.loaded(data.cache, data.fallback_reason, data.compact);
          if (ctx.preloadOnly) {
            const first = ({ data }) => {
              if (data?.result === undefined) return;
              main.removeEventListener("message", first);
              cold?.result();
            };
            main.addEventListener("message", first);
            return resolve();
          }
          // A job timed by timeModel (workflow-models.js) reads the reason there.
          if (ctx.modelTimed && data.fallback_reason) ctx.loadFallback = data.fallback_reason;
          arm();
        } else if (data.status) {
          if (/^Loading/.test(data.status)) {
            cold?.loading();
            timedByJob.add(main);
          }
          ctx.status(data.status, data.fraction, data.transfer, data.singlePassUnits);
          arm();
        } else {
          cold?.result();
          resolve(data.result);
        }
      };
      if (ctx.preloadOnly) return main.postMessage({ type, preload: true });
      // A cutout's bitmap moves to its GPU worker without a copy.
      return main.postMessage({ type, input }, type.startsWith("cutout-gpu") ? [input] : []);
    }
    // Overlapping windows (speechWindows). Windows are independent, so helper workers can
    // take later ones. Joining them in order gives the same words as one worker.
    const rate = 16000, length = input.length, windows = speechWindows(length, rate), starts = windows.map((w) => w.at), results = [];
    const queue = starts.map((_, k) => k);
    let done = 0, helped;
    const send = w => {
      const win = windows[w.k = queue.shift()];
      if (win == null) return;
      // Each window is a copy, so the caller's audio stays intact.
      const { first } = win, pcm = input.slice(first, win.end);
      w.postMessage({ type, input: pcm, first, length, cached: w != main }, [pcm.buffer]);
    };
    const attach = w => {
      // A failed helper hands its window back.
      const drop = () => {
        w.terminate();
        if (w.k != null) queue.unshift(w.k);
        w.k = null;
        if (main.k == null) send(main);
      };
      // A helper's failure is absorbed, so report it here.
      w.onerror = w == main ? blocked : e => {
        e.preventDefault();
        report("worker", { name: "ErrorEvent", message: e?.message || "Worker error", code: "worker_crashed" }, { ...tags, fallback: true });
        drop();
      };
      w.onmessageerror = w == main ? unreadable : () => {
        report("worker", { name: "DataCloneError", code: "worker_failed" }, { ...tags, fallback: true });
        drop();
      };
      w.onmessage = ({ data }) => {
        if (!data || data.prepare || data.recovered) return;
        if (data.loaded) {
          if (w == main && data.fallback_reason) hostSwitch = data.fallback_reason;
          return;
        }
        if (data.error) {
          if (w == main) return failed(data);
          const error = workerError(data);
          report(error.stage || "model_infer", error, { ...tags, fallback: true });
          return drop();
        }
        arm();
        if (w == main && claimed && !load && !data.window && data.status) load = speechLoad(ctx.tool?.id);
        if (w == main && load) data.window ? load.loaded(hostSwitch) : data.status && load.status();
        if (data.window) {
          ctx.status(data.status, starts[done] / length);
          if (!helped && w == main) {
            helped = 1;
            for (let n = helperCount(queue.length); n--;) attach(workers[workers.length] = spawn(type, models, ctx.tool?.id));
          }
        } else if (data.status) {
          if (w == main) ctx.status(data.status, data.fraction);
        } else {
          results[w.k] = data.result;
          if (++done < starts.length) return send(w);
          const words = [];
          starts.forEach((i, k) => joinWindow(words, results[k], i / rate));
          resolve(trimPauses(words, input, rate));
        }
      };
      send(w);
    };
    attach(main);
  }).then((result) => {
    load?.done(hostSwitch);
    kept = !ctx.signal.aborted && keep(slotOf(type), main, { tool: ctx.tool?.id, model_id: modelOf(type), backend: backendOf(type) });
    return result;
  }, (error) => {
    load?.failed(error, ctx.signal.aborted);
    if (claimed) reused.add(error);
    throw error;
  }).finally(() => {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", abort);
    if (!kept) for (const w of workers) w.terminate();
  });
}

// Errors from a worker that had been waiting since an earlier load.
const reused = new WeakSet();
// The CPU can take over after any GPU failure except a weights download, which
// it would need too.
const gpuRecovers = (type, error) => backendOf(type) === "webgpu" && error?.stage !== "model_fetch";

// Load a photo tool's model before there is a photo (preloadModel in
// studio.js), in the kind of worker this page's jobs use.
export async function preload(ctx, type) {
  if (GPU[type]) {
    await onGpu(ctx, type);
    if (await GPU[type].runner(ctx.tool?.id) !== type) return;
  }
  return infer(ctx, type);
}

// Remove a background on the GPU. Resolves the finished ImageBitmap, or
// undefined when this photo should go through the CPU pipeline instead. The
// canvas is only read.
export const cutoutOnGpu = (ctx, canvas) => onGpu(ctx, "cutout", () => createImageBitmap(canvas));

// Enlarge a photo, on the GPU where this computer has a suitable one.
export const enlargePhoto = async (ctx, input) => await onGpu(ctx, "upscale", () => input) ?? infer(ctx, "upscale", input);

// A photo tool's job on the GPU, or undefined when the CPU should do it: no
// suitable GPU, or one that failed. `input` makes the job's input for each
// try, and a preload has none.
async function onGpu(ctx, cpu, input) {
  const tool = ctx.tool?.id, { runner, failed } = GPU[cpu];
  for (;;) {
    const type = await runner(tool);
    ctx.signal.throwIfAborted();
    if (type === cpu) return;
    try {
      return await infer(ctx, type, await input?.());
    } catch (error) {
      if (ctx.signal.aborted || !gpuRecovers(type, error)) throw error;
      const stage = ERROR_STAGES.includes(error?.stage) ? error.stage : "model_infer";
      if (!error?.[REPORTED]) report(stage, error, { tool, model_id: modelOf(type), backend: "webgpu", fallback: true });
      ctx.warm = false;
      // A waiting session can lose its device, for example while a laptop
      // sleeps. Start a new one before giving up on this GPU.
      if (reused.has(error)) continue;
      ctx.gpuFailed = gpuReason(classifyError(error), stage === "model_infer");
      failed(tool);
    }
  }
}
