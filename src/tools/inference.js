import { restoreInterior } from "./cutout-interior.js";
import { compactScript } from "./compact-worker.js";
import { cutoutGpuScript, cutoutRunner, gpuCutoutFailed, SECOND } from "./cutout-gpu.js";
import { gpuUpscaleFailed, upscaleGpuScript, upscaleRunner } from "./upscale-gpu.js";
import { codeReport } from "./code-report.js";
import { dropDamaged } from "./cached-model.js";
import { installDelivery } from "./delivery.js";
import { decodeKokoroCompact } from "./kokoro-compact.js";
import { cutoutHoles, fillHoles, secondInput, secondMask } from "./cutout-holes.js";
import { hostChoice } from "./host-choice.js";
import { handheld } from "./device.js";
import { modelNotice } from "./studio-recovery.js";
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
  upscale: modelLabels("CoderViking/realesr-general-x4v3-onnx", "fp32", ORT),
  "upscale-gpu": modelLabels("CoderViking/realesr-general-x4v3-onnx", "fp32", ORT_GPU),
  // Background Remover's second opinion, loaded only for holes inside the subject.
  "cutout-second": modelLabels("IS-Net", "fp32", TRANSFORMERS),
  "cutout-second-gpu": modelLabels("IS-Net", "fp32", ORT_GPU),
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

export function inference(model, threads, repair, finish, second) {
  // The worker keeps its pipeline for later jobs of its tool. A prepare
  // message reads only weights already in Cache Storage, never downloading.
  let loading, ready = false, savedOnly = false, RawImage, lib, checker, imported = false, skipped = false;
  // Whether this load reached its ONNX session, and how many of those failed.
  let session = false, failures = 0;
  // Loading before there is a photo. Its failure is never shown.
  let early = false;
  // Background Remover's second opinion (cutout-holes.js): only when the
  // first mask has a hole inside the subject, load IS-Net once and fill the
  // holes it sees as subject. Any failure keeps the first mask as it is.
  async function check(mask, pixels) {
    const [h, w] = mask.dims.slice(-2), holes = second.cutoutHoles(mask.data, w, h);
    if (!holes.length) return {};
    let filled = 0;
    try {
      if (second.guard(self.navigator)) throw new Error("guard");
      self.postMessage({ status: "Double-checking with a second model…" });
      // The page times the second model's first load in this worker.
      const fresh = !checker, sizes = new Map();
      if (fresh) self.postMessage({ second: "start" });
      // The saved-only preload ended when the person chose a photo. The
      // second model may still be missing even if the first one was saved.
      self.onlyCachedModels = false;
      const isnet = await (checker ??= lib.AutoModel.from_pretrained(second.model, {
        device: "wasm", dtype: "fp32",
        progress_callback(p) {
          if (self.tdMeasured || p.status !== "progress" || !p.loaded) return;
          sizes.set(p.file, p.loaded);
          const mb = Math.ceil([...sizes.values()].reduce((a, b) => a + b, 0) / 1e6);
          self.postMessage({ status: "Double-checking with a second model, " + mb + " MB" });
        },
      }).catch(async (e) => {
        checker = null;
        self.postMessage({ second: "failed", errorName: e?.name });
        // Drop a damaged saved copy, so the next check downloads a good one.
        await repair?.(second.name);
        throw e;
      }));
      if (fresh) self.postMessage({ second: "ready", compact: self.tdDelivery?.compact === "used" });
      const run = isnet.sessions.model, input = second.secondInput(pixels.data);
      const out = await isnet({ [run.inputNames[0]]: new lib.Tensor("float32", input, pixels.dims) });
      filled = second.fillHoles(mask.data, second.secondMask(out[run.outputNames[0]].data, w * h), holes, w);
    } catch {
      // Keep the first model's mask.
    }
    return { holes: holes.length, filled };
  }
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
    let host = cdn;
    try {
      lib = await import(host + library);
    } catch {
      // Take the library and its WASM from the same backup host.
      host = "https://fastly.jsdelivr.net/";
      // import() hides the server's answer. In a job, ask for it, so a failing server is not called a lost connection.
      lib = await import(host + library).catch(async e => { throw early ? e : Object.assign(e, { status: (await fetch(host + library).catch(() => e)).status }); });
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
                "Preparing model, " +
                Math.ceil([...sizes.values()].reduce((a, b) => a + b, 0) / 1e6) +
                " MB",
            });
          }
        },
      },
    );
    return pipe;
  })().catch(async (e) => {
    if (session) failures++;
    try {
      // The library never checks a saved file. Drop one that is damaged.
      if (imported && await repair?.())
        throw Object.assign(new Error("Saved model was damaged"), { code: "hash_mismatch", repaired: true });
      throw e;
    } finally {
      // Not before the check ends: a photo that arrived during it would start its own load
      // while a preparation still allows saved files only, and fail as "cancelled".
      loading = null;
    }
  });
  self.onmessage = async ({ data: { input, cached, prepare, preload, backup } }) => {
    // The fixed stage a failure happened in: loading the pipeline, or running it.
    let stage = ready ? "model_infer" : "model_fetch";
    early = prepare || preload;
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
      // What the background-removal pipeline does, keeping the 1024 px
      // mask so the second opinion can check it before it is resized.
      const { inputNames, outputNames } = pipe.model.sessions.model;
      const inputs = await pipe.processor([raw]);
      if (!inputNames.includes("pixel_values")) inputs[inputNames[0]] = inputs.pixel_values;
      const item = (await pipe.model(inputs))[outputNames[0]][0];
      if (item.data.some((x) => x < -1e-5 || x > 1 + 1e-5)) item.sigmoid_();
      const mask = item.mul_(255).to("uint8");
      const holes = second ? await check(mask, inputs.pixel_values) : {};
      const image = raw.clone().putAlpha(await RawImage.fromTensor(mask).resize(raw.width, raw.height));
      if (own && own.length !== image.width * image.height) own = null;
      // The pipeline truncates its mask, so a solid subject stops at 254
      // and the background keeps a faint 1 to 4. Make both exact.
      const px = image.data, step = image.channels === 4 && px ? 4 : 0;
      for (let i = 3, j = 0; step && i < px.length; i += step, j++) {
        let a = px[i] < 5 ? 0 : px[i] > 250 ? 255 : px[i];
        if (own) a = Math.round((a * own[j]) / 255);
        px[i] = a;
      }
      if (step && !own) finish(px, image.width, image.height);
      self.postMessage({ result: await image.toBlob("image/png"), ...holes });
    } catch (e) {
      self.postMessage({ errorName: e.name, errorStage: stage, errorCode: typeof e.code === "string" ? e.code : undefined,
        errorStatus: e.status, dropped: ready ? undefined : self.tdDelivery?.dropped, error: e.message || "The local model stopped." });
    }
  };
}
// The cutout's second model has its own td_model_load timeline, from its first
// load in a worker: `start`, then `ready` (compact when its compact copy was
// used) or `failed`. state holds the open timer. Never throws.
function secondLoad(state, data, tool, type) {
  try {
    if (data.second === "start") {
      state.clock = modelTimer(modelOf("cutout"), { backend: "wasm", ...LABELS_OF[type === "cutout" ? "cutout-second" : "cutout-second-gpu"] });
      state.clock.mark("start", { tool });
    } else if (data.second === "ready") state.clock?.done({ tool, ...(data.compact === true && { model_variant: "compact" }) });
    else if (data.second === "failed") state.clock?.fail({ name: data.errorName || "Error", message: "The second model did not load." }, "model_fetch", { tool });
  } catch {}
}
// Reuse the immutable script. A cancelled or failed job destroys its worker.
const scripts = new Map();
// The second model adds a ~39 MB download, a decode to 179 MB and a second
// session in the same worker. Phones and tablets have not been tried on a
// real device yet, so they keep the first model's mask. Runs in the worker on
// its own navigator. To lift the guard after a physical-device check, stop
// matching that platform here.
export function secondGuard(nav) {
  const ua = String(nav?.userAgent || "");
  return /iPhone|iPad|iPod|Android/.test(ua) || (/Macintosh/.test(ua) && nav?.maxTouchPoints > 1) || !!nav?.userAgentData?.mobile;
}
// The photo's last steps (last-steps.js). A picture is whole without them, so a
// download that fails or stalls only leaves them out, and the next worker asks again.
// `bare` holds the workers made without them.
let steps;
const bare = new WeakSet();
async function loadSteps(tool) {
  try {
    return steps ??= await import("./last-steps.js");
  } catch (error) {
    report("network", error, { tool, fallback: true });
  }
}
// The cutout worker program: OR-MBG, and IS-Net as its second opinion when
// the manifest pins it, both through verified delivery. IS-Net's compact file
// comes first, decoded in the worker; the original file is its fallback.
export function cutoutScript(models, steps) {
  const key = "ormbg-ONNX", entry = models[key], isnet = models[SECOND];
  const lock = isnet ? { [key]: entry, [SECOND]: isnet } : { [key]: entry };
  const decode = isnet ? `, undefined, ${decodeKokoroCompact.toString()}` : "";
  // Explicit toString calls keep the chat packer from substituting page-only constants inside the worker.
  const second = isnet ? `{ name: ${JSON.stringify(SECOND)}, model: ${JSON.stringify(isnet.repo)}, guard: ${secondGuard.toString()},
    cutoutHoles: ${cutoutHoles.toString()}, secondInput: ${secondInput.toString()}, secondMask: ${secondMask.toString()}, fillHoles: ${fillHoles.toString()} }` : "null";
  return `const files = ${JSON.stringify(lock)};
    const delivery = (${installDelivery.toString()})(files, self, self.tdDelivery = {}${decode});
    delivery.onBytes = (file, received, total, unpacking) => {
      self.tdMeasured = true;
      const first = file === "onnx/model_quantized.onnx";
      self.postMessage({ status: first ? "Downloading model…" : "Double-checking with a second model…", transfer: { received, total, unpacking } });
    };
    (${inference.toString()})(${JSON.stringify(entry?.repo || "onnx-community/" + key)}, ${cutoutThreads()},
      (name = ${JSON.stringify(key)}) => (${dropDamaged.toString()})(files, name), ${steps ? steps.finishScript(restoreInterior) : restoreInterior.toString()}, ${second});`;
}
function workerScript(type, models, steps) {
  if (slotOf(type) !== "cutout") {
    // Chat panels never pick a GPU (upscaleRunner), so their file leaves its program out.
    return new Blob([codeReport(), typeof __SITE_BUILD__ !== "undefined" && type === "upscale-gpu" ? upscaleGpuScript(steps?.colorScript()) : compactScript(upscaleThreads(), steps?.colorScript())],
      { type: "text/javascript" });
  }
  // Chat panels never pick a GPU (cutoutRunner), so their file leaves its program out.
  if (scripts.has(type)) return scripts.get(type);
  const made = new Blob([codeReport(),
    typeof __SITE_BUILD__ === "undefined" || type === "cutout" ? pipelineScript(type, models, steps)
      : cutoutGpuScript(models, type === "cutout-gpu", steps?.finishScript()),
  ], { type: "text/javascript" });
  if (steps) scripts.set(type, made);
  return made;
}
// Threads for an isolated page: up to 4, leaving half the cores free. Phones and
// tablets stay at 2 until more is tested on a physical one.
export const cutoutThreads = (n = navigator) =>
  handheld(n) ? 2 : Math.min(4, Math.max(2, Math.ceil((n.hardwareConcurrency || 2) / 2)));
// The Upscaler has not run with threads on a physical phone at all yet.
export const upscaleThreads = (n = navigator) => handheld(n) ? 1 : cutoutThreads(n);
// The worker program for the cutout pipeline. The quality benchmark runs the
// same program (scripts/bench/run.mjs).
export function pipelineScript(type, models, steps) {
  if (type !== "cutout") throw new TypeError("Unknown pipeline " + type);
  return cutoutScript(models, steps);
}

export function executionBlocked(error) {
  return error?.name === "SecurityError" || error?.name === "CompileError" ||
    /content security policy|wasm-unsafe-eval|webassembly.*(?:disallowed|blocked|disabled)/i.test(error?.message ?? error);
}

function spawn(type, models, tool, steps) {
  const source = URL.createObjectURL(workerScript(type, models, steps));
  try {
    const worker = watchWorker(new Worker(source, { type: "module" }), type, tool);
    kinds.set(worker, type);
    if (!steps) bare.add(worker);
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
  prepare(type, async () => spawn(type, await manifest(type), tool, await loadSteps(tool)), { type, prepare: true },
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
// its worker, or when a claimed idle worker still has to load. A "Preparing
// model" or "Downloading model" status is the load, the worker's `loaded` note ends the load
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
    // A "Preparing model" or "Downloading model" status: this job is downloading or reading the model.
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
    // modelError also handles speech's own stall messages verbatim. Only
    // pass the classified fields here, never a media worker's message.
    const message = modelError({ name: error.name, code, cacheRemoved: error.cacheRemoved }, site);
    Object.defineProperty(error, modelNotice, { value: message });
    error.message = message;
    error.code ??= code;
  } catch {}
}

export async function infer(ctx, type, input) {
  ctx.signal.throwIfAborted();
  const [models, steps] = await Promise.all([manifest(type), loadSteps(ctx.tool?.id)]);
  ctx.signal.throwIfAborted();
  let main = claim(slotOf(type));
  if (main && ((kinds.get(main) ?? type) !== type || (steps && bare.has(main)))) {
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
  main ??= spawn(type, models, ctx.tool?.id, steps);
  const host = slotOf(type) === "cutout" ? cutoutHost : null, backup = host?.backup;
  let timer, abort, kept, done;
  return new Promise((resolve, reject) => {
    abort = () => {
      cold.cancel();
      if (done) return;
      done = true;
      try { main.terminate(); } catch {}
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
      done = true;
      event.preventDefault();
      const info = { name: "ErrorEvent", message: event?.message || "Worker error", code: "worker_failed" };
      if (!cold.fail(info, "worker")) report("worker", info, { ...tags, ...(gpuRecovers(type, info) && { fallback: true }) });
      reject(markReported(Object.assign(new DOMException("Local model blocked.", "SecurityError"), { stage: "worker" })));
    };
    const failed = async data => {
      done = true;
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
      done = true;
      const info = { name: "DataCloneError", code: "worker_failed" };
      if (!cold.fail(info, "worker")) report("worker", info, tags);
      reject(markReported(Object.assign(new Error("The result couldn’t be read. Try again."), { code: "worker_failed", stage: "worker" })));
    };
    arm();
    main.onerror = blocked;
    const second = {};
    main.onmessageerror = unreadable;
    main.onmessage = ({ data }) => {
      // This job waited for a preparation to finish, so it did not start warm.
      if (data?.prepare && data.loaded) ctx.warm = false;
      // Preparation and storage notes belong to their listeners, not this job.
      if (!data || ctx.signal.aborted || data.prepare || data.recovered) return;
      if (data.second) secondLoad(second, data, ctx.tool?.id, type);
      else if (data.error) failed(data);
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
        if (/ing model/.test(data.status)) cold.loading();
        ctx.status(data.status, data.fraction, data.transfer, data.singlePassUnits);
        arm();
      } else {
        done = true;
        cold.result();
        // Cutout: holes found inside the subject, and how many the second model filled.
        if (data.holes) ctx.measure?.("cutout_holes", data.holes, data.filled);
        resolve(data.result);
      }
    };
    if (ctx.preloadOnly) return main.postMessage({ type, preload: true, ...(ctx.savedOnly && { cached: true }), ...(backup && { backup }) });
    sentAt.set(main, performance.now());
    // A cutout's bitmap moves to its GPU worker without a copy.
    main.postMessage({ type, input, ...(backup && { backup }) }, type.startsWith("cutout-gpu") ? [input] : []);
  }).then((result) => {
    kept = !ctx.signal.aborted && !globalThis.document?.hidden && keep(slotOf(type), main, { tool: ctx.tool?.id, model_id: modelOf(type), backend: backendOf(type) });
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
