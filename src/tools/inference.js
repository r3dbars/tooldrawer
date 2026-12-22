import { compactScript } from "./compact-worker.js";
import { dropDamaged } from "./cached-model.js";
import { installDelivery } from "./delivery.js";
import { decodeKokoroCompact } from "./kokoro-compact.js";
import { cutoutHoles, fillHoles, secondInput, secondMask } from "./cutout-holes.js";
import { claim, keep, prepare } from "./warm.js";
import { modelTimer, reportError, setBackend } from "../ui/metrics.js";
import { ERROR_CODES, ERROR_STAGES, FALLBACK_REASONS, modelLabels } from "../telemetry/vocab.js";

// A worker's delivery switched download hosts: the fixed reason, for the
// load's ready mark. Anything unexpected becomes "other".
export const fallbackFields = reason => reason === undefined ? {}
  : { mirror_fallback: true, fallback_reason: FALLBACK_REASONS.includes(reason) ? reason : "other" };

// Telemetry model labels (MODEL_IDS) for each worker type.
const MODEL_OF = { cutout: "segment", upscale: "upscale" };
const modelOf = type => MODEL_OF[type] || "other";
const TRANSFORMERS = "@huggingface/transformers@4.3.2", ORT = "onnxruntime-web@1.23.2";
export const LABELS_OF = {
  cutout: modelLabels("ormbg-ONNX", "q8", TRANSFORMERS),
  upscale: typeof __SITE_BUILD__ !== "undefined"
    ? modelLabels("CoderViking/realesr-general-x4v3-onnx", "fp32", ORT)
    : modelLabels("onnxmodelzoo/super-resolution-10", "fp32", ORT),
  // Background Remover's second opinion, loaded only for holes inside the subject.
  "cutout-second": modelLabels("IS-Net", "fp32", TRANSFORMERS),
};
export const TIMED = new Set(["cutout", "upscale"]);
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

export function inference(model, photo, align, chunkWords, threads, repair, second) {
  // The worker keeps its pipeline for later jobs of its tool. A prepare
  // message reads only weights already in Cache Storage, never downloading.
  let loading, ready = false, helper = false, RawImage, lib, checker, imported = false, skipped = false;
  // Whether this load reached its ONNX session, and how many of those failed.
  let session = false, failures = 0;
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
      const isnet = await (checker ??= lib.AutoModel.from_pretrained(second.model, {
        device: "wasm", dtype: "fp32",
        progress_callback(p) {
          if (self.tdMeasured || p.status !== "progress" || !p.loaded) return;
          sizes.set(p.file, p.loaded);
          const mb = Math.ceil([...sizes.values()].reduce((a, b) => a + b, 0) / 1e6);
          self.postMessage({ status: "Double-checking with a second model · " + mb + " MB" });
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
  self.onmessage = async ({ data: { input, first, length, cached, prepare, preload } }) => {
    // The fixed stage a failure happened in: loading the pipeline, or running it.
    let stage = ready ? "model_infer" : "model_fetch";
    try {
      // A helper worker only reads weights that another worker already saved.
      if (cached) self.onlyCachedModels = helper = true;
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
      if (fresh && (photo || why.fallback_reason))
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
        self.postMessage({ result: await image.toBlob("image/png"), ...holes });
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
// The cutout's second model has its own td_model_load timeline, from its first
// load in a worker: `start`, then `ready` (compact when its compact copy was
// used) or `failed`. state holds the open timer. Never throws.
function secondLoad(state, data, tool) {
  try {
    if (data.second === "start") {
      state.clock = modelTimer(modelOf("cutout"), { backend: "wasm", ...LABELS_OF["cutout-second"] });
      state.clock.mark("start", { tool });
    } else if (data.second === "ready") state.clock?.done({ tool, ...variantOf(data.compact) });
    else if (data.second === "failed") state.clock?.fail({ name: data.errorName || "Error", message: "The second model did not load." }, "model_fetch", { tool });
  } catch {}
}
// Reuse the immutable script. A cancelled or failed job destroys its worker.
const scripts = new Map();
// The cutout's second model, its manifest key.
const SECOND = "IS-Net";
// The second model adds a ~39 MB download, a decode to 179 MB and a second
// session in the same worker. Phones and tablets have not been tried on a
// real device yet, so they keep the first model's mask. Runs in the worker on
// its own navigator. To lift the guard after a physical-device check, stop
// matching that platform here.
export function secondGuard(nav) {
  const ua = String(nav?.userAgent || "");
  return /iPhone|iPad|iPod|Android/.test(ua) || (/Macintosh/.test(ua) && nav?.maxTouchPoints > 1) || !!nav?.userAgentData?.mobile;
}
// The cutout worker program: OR-MBG, and IS-Net as its second opinion when
// the manifest pins it, both through verified delivery. IS-Net's compact file
// comes first, decoded in the worker; the original file is its fallback.
export function cutoutScript(models) {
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
      self.postMessage({ status: first ? "Loading model…" : "Double-checking with a second model…", transfer: { received, total, unpacking } });
    };
    (${inference.toString()})(${JSON.stringify(entry?.repo || "onnx-community/" + key)}, true, null, null, ${cutoutThreads()},
      (name = ${JSON.stringify(key)}) => (${dropDamaged.toString()})(files, name), ${second});`;
}
function workerScript(type, models) {
  if (type !== "cutout") {
    return new Blob([compactScript()], { type: "text/javascript" });
  }
  const key = "ormbg-ONNX";
  if (!scripts.has(key)) scripts.set(key, new Blob([pipelineScript(type, models)], { type: "text/javascript" }));
  return scripts.get(key);
}
// Threads for an isolated page: up to 4, leaving half the cores free. Phones and
// tablets stay at 2 until more is tested on a physical one.
export const cutoutThreads = (n = navigator) =>
  /Android|iPhone|iPad|iPod/.test(n.userAgent) || (n.platform === "MacIntel" && n.maxTouchPoints > 1) ? 2
    : Math.min(4, Math.max(2, Math.ceil((n.hardwareConcurrency || 2) / 2)));
// The worker program for the cutout pipeline. The quality benchmark runs the
// same program (scripts/bench/run.mjs).
export function pipelineScript(type, models) {
  if (type !== "cutout") throw new TypeError("Unknown pipeline " + type);
  return cutoutScript(models);
}

export function executionBlocked(error) {
  return error?.name === "SecurityError" || error?.name === "CompileError" ||
    /content security policy|wasm-unsafe-eval|webassembly.*(?:disallowed|blocked|disabled)/i.test(error?.message ?? error);
}

function spawn(type, models, tool) {
  const source = URL.createObjectURL(workerScript(type, models));
  try {
    return watchWorker(new Worker(source, { type: "module" }), type, tool);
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
        { tool, model_id: modelOf(type), backend: "wasm", fallback: true });
    });
  } catch {}
  return worker;
}

// Workers that download through verified delivery need the pinned hashes.
const manifest = type => type === "cutout"
  ? import("./model-manifest.js").then(m => m.models) : null;

// `tool` is the open tool that asked, for its reports.
export function prepareModel(type, tool) {
  prepare(type, async () => spawn(type, await manifest(type), tool), { type, prepare: true },
    { watch: preparedLoad(type, tool), tags: { tool, model_id: modelOf(type), backend: "wasm" } });
}

// The model_load timeline of a preparation, from the worker's {prepare: true}
// note. A preparation reads only cached weights, so a ready one is a cache hit
// and its time is the session's. One that found nothing cached sends nothing.
// A real failure (the library, a cache read, the session) is reported at its
// stage as a recovery, and the worker is dropped so the next job starts a
// fresh one instead of waiting on a broken one. The first result a job gets
// from the prepared worker marks first_infer. Never throws.
function preparedLoad(type, tool) {
  return (worker, discard) => {
    let clock, state = "open";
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
        clock.done({ tool, ...variantOf(data.compact) });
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
        setBackend("wasm", undefined, tool);
        clock = modelTimer(modelOf(type), { backend: "wasm", ...LABELS_OF[type] });
        clock.mark("start", { tool });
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
        clock.fail(error, stage || named || "model_fetch", { tool });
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
  let main = claim(type);
  ctx.warm ??= !!main;
  // Every worker type runs on Wasm. A claimed, prepared worker skips the load
  // clock, so name the backend here for the run either way.
  setBackend("wasm", undefined, ctx?.tool?.id);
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
    const tags = { tool: ctx.tool?.id, model_id: modelOf(type), backend: "wasm" };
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
      const second = {};
      main.onmessageerror = unreadable;
      main.onmessage = ({ data }) => {
        // Preparation and storage notes belong to their listeners, not this job.
        if (!data || ctx.signal.aborted || data.prepare || data.recovered) return;
        if (data.second) secondLoad(second, data, ctx.tool?.id);
        else if (data.error) failed(data);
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
          if (/^Loading/.test(data.status)) cold?.loading();
          ctx.status(data.status, data.fraction, data.transfer, data.singlePassUnits);
          arm();
        } else {
          cold?.result();
          // Cutout: holes found inside the subject, and how many the second model filled.
          if (data.holes) ctx.measure?.("cutout_holes", data.holes, data.filled);
          resolve(data.result);
        }
      };
      return main.postMessage(ctx.preloadOnly ? { type, preload: true } : { type, input });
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
    kept = !ctx.signal.aborted && keep(type, main, { tool: ctx.tool?.id, model_id: modelOf(type), backend: "wasm" });
    return result;
  }, (error) => {
    load?.failed(error, ctx.signal.aborted);
    throw error;
  }).finally(() => {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", abort);
    if (!kept) for (const w of workers) w.terminate();
  });
}
