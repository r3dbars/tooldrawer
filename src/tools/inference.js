import { compactScript } from "./compact-worker.js";
import { cutoutGpuScript, cutoutRunner, gpuCutoutFailed } from "./cutout-gpu.js";
import { gpuUpscaleFailed, upscaleGpuScript, upscaleRunner } from "./upscale-gpu.js";
import { dropDamaged } from "./cached-model.js";
import { installDelivery } from "./delivery.js";
import { hostChoice } from "./host-choice.js";
import { handheld } from "./device.js";
import { claim, keep, prepare } from "./warm.js";
import { modelTimer, reportError, setBackend } from "../ui/metrics.js";
import { ERROR_CODES, ERROR_STAGES, FALLBACK_REASONS, classifyError, gpuReason, modelLabels } from "../telemetry/vocab.js";
import { markReported, wasReported } from "../telemetry/reported.js";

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
// The Background Remover's CPU and GPU workers download the same file.
const cutoutHost = hostChoice();
const kinds = new WeakMap();
const TRANSFORMERS = "@huggingface/transformers@4.3.2", ORT = "onnxruntime-web@1.23.2", ORT_GPU = "onnxruntime-web@1.31.0-dev.20260914";
export const LABELS_OF = {
  cutout: modelLabels("ormbg-ONNX", "q8", TRANSFORMERS),
  "cutout-gpu": modelLabels("ormbg-ONNX", "fp16", ORT_GPU),
  "cutout-gpu32": modelLabels("ormbg-ONNX", "fp32", ORT_GPU),
  upscale: typeof __SITE_BUILD__ !== "undefined"
    ? modelLabels("CoderViking/realesr-general-x4v3-onnx", "fp32", ORT)
    : modelLabels("onnxmodelzoo/super-resolution-10", "fp32", ORT),
  "upscale-gpu": modelLabels("CoderViking/realesr-general-x4v3-onnx", "fp32", ORT_GPU),
};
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

export function inference(model, threads, repair) {
  // A close crop can leave even the interior translucent. Only intervene
  // when two clear corners and the model's background agree on a flat,
  // saturated backdrop. Keep the inferred feather along the silhouette.
  function restoreInterior(px, width, height) {
    const count = width * height;
    const corners = [0, width - 1, count - width, count - 1].filter(p => !px[p * 4 + 3]);
    if (corners.length < 2) return;
    const first = corners[0] * 4;
    const r = px[first], g = px[first + 1], b = px[first + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) < 64) return;
    const distance = p => Math.max(Math.abs(px[p * 4] - r), Math.abs(px[p * 4 + 1] - g), Math.abs(px[p * 4 + 2] - b));
    if (corners.filter(p => distance(p) <= 12).length < 2) return;
    let clear = 0, mismatch = 0, solid = 0, partial = 0;
    for (let p = 0; p < count; p++) {
      const a = px[p * 4 + 3];
      if (!a) {
        clear++;
        if (distance(p) > 12) mismatch++;
      } else if (a === 255) solid++;
      else partial++;
    }
    if (clear < count / 20 || mismatch > clear / 100 || solid < count / 4 || partial < count / 3) return;
    for (let p = 0; p < count; p++) {
      const i = p * 4 + 3;
      if (px[i] === 255) continue;
      if (distance(p) <= 12 && px[i] < 128) px[i] = 0;
      else if (distance(p) > 64 && !nearBackdrop(p)) px[i] = 255;
    }
    function nearBackdrop(p) {
      const x = p % width, y = Math.floor(p / width);
      for (let row = Math.max(0, y - 2); row <= Math.min(height - 1, y + 2); row++)
        for (let col = Math.max(0, x - 2); col <= Math.min(width - 1, x + 2); col++)
          if (distance(row * width + col) <= 32) return true;
      return false;
    }
  }

  // The worker keeps its pipeline for later jobs of its tool. A prepare
  // message reads only weights already in Cache Storage, never downloading.
  let loading, ready = false, savedOnly = false, RawImage, imported = false, skipped = false;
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
      "background-removal",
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
    return pipe;
  })().catch(async (e) => {
    loading = null;
    if (session) failures++;
    // The library never checks a saved file. Drop one that is damaged.
    if (imported && await repair?.())
      throw Object.assign(new Error("Saved model was damaged"), { code: "hash_mismatch", repaired: true });
    throw e;
  });
  self.onmessage = async ({ data: { input, cached, prepare, preload, backup } }) => {
    // The fixed stage a failure happened in: loading the pipeline, or running it.
    let stage = ready ? "model_infer" : "model_fetch";
    try {
      if (backup) self.tdDelivery.backup = backup;
      // A preload can ask for saved weights only (ctx.savedOnly), never a download.
      if (cached) self.onlyCachedModels = savedOnly = true;
      if (prepare) {
        self.onlyCachedModels = true;
        skipped = false;
        try {
          await (loading ??= load());
          ready = true;
          self.postMessage({ prepare: true, loaded: true });
        } catch (e) {
          // Nothing cached: the first job loads. Report anything else.
          if (!skipped && e?.code !== "cancelled" && !/uncached|not cached/i.test(e?.message))
            self.postMessage({ prepare: true, errorName: e?.name, errorStage: imported ? "model_session" : "model_fetch",
              errorCode: typeof e?.code === "string" ? e.code : undefined, error: e?.message || "The local model stopped." });
        } finally {
          self.onlyCachedModels = savedOnly;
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
      // A host switch says why.
      const why = net?.mirror_fallback ? { fallback_reason: net.fallback_reason || "other" } : {};
      // A preload waits for this answer, even from a worker that is ready.
      if (preload || fresh)
        self.postMessage({ loaded: true, cache: net ? !(net.download_ms > 0 || net.transfer_kb > 0) : undefined, ...why });
      if (preload) return;
      stage = "model_infer";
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
      if (step && !own) restoreInterior(px, image.width, image.height);
      self.postMessage({ result: await image.toBlob("image/png") });
    } catch (e) {
      self.postMessage({ errorName: e.name, errorStage: stage, errorCode: typeof e.code === "string" ? e.code : undefined,
        errorStatus: e.status, dropped: ready ? undefined : self.tdDelivery?.dropped, error: e.message || "The local model stopped." });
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
      (${inference.toString()})(${JSON.stringify(model)}, ${cutoutThreads()},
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
export function prepareModel(type, tool) {
  prepare(type, async () => spawn(type, await manifest(type), tool), { type, prepare: true },
    { watch: preparedLoad(type, tool), tags: { tool, model_id: modelOf(type), backend: "wasm" } });
}

// When each worker got its latest job. A model can be ready long before there
// is a file, and that wait is not part of the first result.
const sentAt = new WeakMap();

// The model_load timeline of a preparation, from the worker's {prepare: true}
// note. A preparation reads only cached weights, so a ready one is a cache hit
// and its time is the session's. One that found nothing cached sends nothing.
// A real failure (the library, a cache read, the session) is reported at its
// stage as a recovery, and the worker is dropped so the next job starts a
// fresh one instead of waiting on a broken one. The first result a job gets
// from the prepared worker marks first_infer. Never throws.
function preparedLoad(type, tool) {
  return (worker, discard) => {
    let clock, state = "open", readyAt;
    const began = performance.now();
    const safe = f => { try { f(); } catch {} };
    safe(() => { clock = modelTimer(modelOf(type), { backend: "wasm", ...LABELS_OF[type] }); });
    worker.addEventListener("message", ({ data }) => safe(() => {
      if (!data || typeof data !== "object" || !clock) return;
      if (data.prepare && state === "open" && (data.error || data.loaded)) {
        state = "closed";
        clock.mark("start", { tool, ms: 0 });
        if (data.error) {
          const error = workerError(data);
          clock.fail(error, error.stage || "model_session", { tool, fallback: true });
          return discard();
        }
        clock.mark("cache_hit", { tool });
        clock.mark("session_created", { tool, ms: Math.round(performance.now() - began) });
        clock.done({ tool });
        readyAt = performance.now();
        state = "ready";
      } else if (state === "ready" && !data.prepare && data.result !== undefined) {
        state = "closed";
        clock.mark("first_infer", { tool, ms: performance.now() - Math.max(readyAt, sentAt.get(worker) ?? 0) });
      }
    }));
  };
}

// One td_model_load timeline for a cold load: started when the job spawns
// its worker, or when a claimed idle worker still has to load. A
// "Loading" status is the download, the worker's `loaded` note ends the load
// and the result is the first inference. Warm jobs send nothing. Never throws.
function loadClock(ctx, type) {
  const tool = ctx?.tool?.id;
  let clock, state = "idle", fetching = false;
  const safe = (f) => { try { f(); } catch {} };
  const api = {
    start() {
      safe(() => {
        if (clock) return;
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
    loaded(cache, fallback_reason) {
      safe(() => {
        if (state !== "loading") return;
        if (typeof cache === "boolean") clock.mark(cache ? "cache_hit" : "cache_miss", { tool });
        clock.mark("fetch_done", { tool });
        clock.mark("session_created", { tool });
        clock.done({ tool, ...fallbackFields(fallback_reason) });
        state = "ready";
      });
    },
    result(since) {
      api.loaded();
      safe(() => {
        if (state !== "ready") return;
        clock.mark("first_infer", { tool, ...(since && { ms: performance.now() - since }) });
        state = "closed";
      });
    },
    // A failure before the model was ready: report it once, at the worker's
    // stage, and mark it so callers do not report it again. One before there
    // was a job is a recovery: the job loads the model again.
    fail(error, stage) {
      if (state !== "loading") return false;
      state = "closed";
      safe(() => {
        const named = /^model_(fetch|cache|verify|decode|session|infer)$|^worker$/.test(error?.stage) && error.stage;
        clock.fail(error, stage || named || "model_fetch", { tool, ...((ctx.preloadOnly || gpuRecovers(type, error)) && { fallback: true }) });
        markReported(error);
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
export async function wordLoadFailure(error) {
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
  const claimed = !!main;
  const cold = loadClock(ctx, type);
  if (!main) cold.start();
  main ??= spawn(type, models, ctx.tool?.id);
  const host = slotOf(type) === "cutout" ? cutoutHost : null, backup = host?.backup;
  let timer, abort, kept;
  return new Promise((resolve, reject) => {
    abort = () => {
      cold.cancel();
      reject(ctx.signal.reason);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const error = Object.assign(new Error("The model stopped responding. Check your connection and retry."), { code: "stalled" });
        cold.fail(error);
        reject(error);
      }, 120000);
    };
    ctx.signal.addEventListener("abort", abort, { once: true });
    const tags = { tool: ctx.tool?.id, model_id: modelOf(type), backend: backendOf(type) };
    // The worded SecurityError hides the worker's own error. Report that first.
    const blocked = event => {
      event.preventDefault();
      const info = { name: "ErrorEvent", message: event?.message || "Worker error", code: "worker_failed" };
      if (!cold.fail(info, "worker")) report("worker", info, tags);
      reject(Object.assign(new DOMException("Local model blocked.", "SecurityError"), { stage: "worker" }));
    };
    const failed = async data => {
      const error = workerError(data);
      host?.failed(data.dropped);
      // The saved copy was incomplete. Nothing failed for anyone.
      if (ctx.savedOnly && error.stage === "model_fetch") cold.cancel();
      else cold.fail(error);
      if (/^model_(fetch|session)$/.test(error.stage)) await wordLoadFailure(error);
      reject(error);
    };
    // A reply that cannot be cloned would otherwise wait out the stall timer.
    const unreadable = () => {
      const info = { name: "DataCloneError", code: "worker_failed" };
      if (!cold.fail(info, "worker")) report("worker", info, tags);
      reject(markReported(Object.assign(new Error("Could not read the local result. Try again."), { code: "worker_failed", stage: "worker" })));
    };
    arm();
    main.onerror = blocked;
    main.onmessageerror = unreadable;
    main.onmessage = ({ data }) => {
      // This job waited for a preparation to finish, so it did not start warm.
      if (data?.prepare && data.loaded) ctx.warm = false;
      // Preparation and storage notes belong to their listeners, not this job.
      if (!data || ctx.signal.aborted || data.prepare || data.recovered) return;
      if (data.error) failed(data);
      else if (data.loaded) {
        host?.loaded();
        cold.loaded(data.cache, data.fallback_reason);
        if (ctx.preloadOnly) {
          const first = ({ data }) => {
            if (data?.result === undefined) return;
            main.removeEventListener("message", first);
            cold.result(sentAt.get(main));
          };
          main.addEventListener("message", first);
          return resolve();
        }
        arm();
      } else if (data.status) {
        if (/^Loading/.test(data.status)) cold.loading();
        ctx.status(data.status, data.fraction, data.transfer, data.singlePassUnits);
        arm();
      } else {
        cold.result();
        resolve(data.result);
      }
    };
    if (ctx.preloadOnly) return main.postMessage({ type, preload: true, ...(ctx.savedOnly && { cached: true }), ...(backup && { backup }) });
    sentAt.set(main, performance.now());
    // A cutout's bitmap moves to its GPU worker without a copy.
    main.postMessage({ type, input, ...(backup && { backup }) }, type.startsWith("cutout-gpu") ? [input] : []);
  }).then((result) => {
    kept = !ctx.signal.aborted && keep(slotOf(type), main, { tool: ctx.tool?.id, model_id: modelOf(type), backend: backendOf(type) });
    return result;
  }, (error) => {
    if (claimed) reused.add(error);
    throw error;
  }).finally(() => {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", abort);
    if (!kept) main.terminate();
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
      if (!wasReported(error)) report(stage, error, { tool, model_id: modelOf(type), backend: "webgpu", fallback: true });
      ctx.warm = false;
      // A waiting session can lose its device, for example while a laptop
      // sleeps. Start a new one before giving up on this GPU.
      if (reused.has(error)) continue;
      ctx.gpuFailed = gpuReason(classifyError(error), stage === "model_infer");
      failed(tool);
    }
  }
}
