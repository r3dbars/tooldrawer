import { cachedKokoroQ8 } from "./kokoro-patch.js";
import { decodeKokoroCompact } from "./kokoro-compact.js";
import { packVoice } from "./voice-pcm.js";
import { codeReport } from "./code-report.js";
import { dropDamaged } from "./cached-model.js";
import { installDelivery } from "./delivery.js";
import modelFiles from "./model-files.json" with { type: "json" };

// Keep this function self-contained. Its source is also the module worker's
// runtime, so an MCP resource needs no extra script URL or server round-trip.
function createRuntime(files, startTransfer, pack, compact, stats = {}, repair) {
  let model;
  const now = () => performance.now();
  const org = "onnx-community/";
  const kokoroId = "Kokoro-82M-v1.0-ONNX";
  const kokoroUrl = "https://huggingface.co/" + org + kokoroId + "/resolve/main/";
  // Delivery adds download_ms, verify_ms, transfer_kb and mirror_fallback to
  // stats. Report them once, with load time and threads, on the ready event.
  const timing = (began, threads) => {
    const out = { load_ms: Math.round(now() - began) };
    for (const key in stats) out[key] = typeof stats[key] === "number" ? Math.round(stats[key]) : stats[key];
    if (threads) out.threads = threads;
    return out;
  };
  const validated = new Set();
  // A recovered storage failure (fallback note), once per code.
  const storageNoted = new Set();
  const storageNote = (note, error, code) => {
    try {
      if (error?.name === "QuotaExceededError") code = "quota_exceeded";
      if (storageNoted.has(code)) return;
      storageNoted.add(code);
      note({ type: "td", kind: "error", stage: "model_cache", fields: { fallback: true },
        err: { name: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error", code, msg: "" } });
    } catch {}
  };
  async function checkVoice(id, note) {
    if (validated.has(id)) return;
    // Older kokoro-js releases may have cached an HTTP error as valid PCM.
    const path = "voices/" + id + ".bin";
    const expected = files[kokoroId].files[path];
    if (!expected) throw new Error("Unknown voice");
    try {
      const cache = await caches.open("kokoro-voices");
      const url = kokoroUrl + path;
      // Kokoro consumes this key directly. Confirm the cached voice is
      // still damaged before removing it, in case another tab replaced it.
      const damaged = async () => {
        const response = await cache.match(url);
        if (!response) return false;
        const bytes = await response.arrayBuffer();
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        return btoa(String.fromCharCode(...hash)) !== expected.parts[0];
      };
      if (await damaged()) {
        // The JavaScript loader saves these single-block voices under
        // cachedModel's integrity lock. Let a pending repair finish first.
        let entered = false;
        const remove = async () => {
          entered = true;
          if (await damaged()) await cache.delete(url);
        };
        try {
          const locks = navigator.locks;
          if (locks) await locks.request("tooldrawer:sha256-" + expected.parts[0], { signal: AbortSignal.timeout(30000) }, remove);
        } catch (error) {
          if (entered) throw error;
        }
        if (!entered) await remove();
      }
    } catch (error) {
      if (note) storageNote(note, error, "cache_unavailable");
    }
    validated.add(id);
  }
  // After a first download, the library waits for its cache write before it
  // starts the session. The write ignores errors, so let the session start
  // alongside it in a worker. Ready still follows the write. Note a failed
  // weights write, which the library hides.
  function storeAlongside(gpu, voice, note) {
    if (typeof WorkerGlobalScope === "undefined" || !(self instanceof WorkerGlobalScope) || typeof Cache === "undefined") return null;
    const modelUrl = kokoroUrl + "onnx/" + (gpu ? "model.onnx" : "model_quantized.onnx");
    const proto = Cache.prototype, put = proto.put;
    let written;
    proto.put = function (request, response) {
      const pending = put.call(this, request, response);
      const url = String(request?.url ?? request);
      if (!/\.onnx(_data)?$/.test(url)) return pending;
      const noted = pending.catch(error => storageNote(note, error, "cache_unavailable"));
      if (!voice || url !== modelUrl) return pending;
      written = noted;
      return Promise.resolve();
    };
    return () => {
      proto.put = put;
      return written;
    };
  }
  // The library ignores a lost WebGPU device: fail the load or job at once.
  let deviceLost, loseDevice;
  const lostDevice = () => deviceLost ??= new Promise((_, reject) => { loseDevice = reject; });
  function watchDevice(gpu) {
    if (!gpu || typeof GPUAdapter === "undefined") return null;
    const proto = GPUAdapter.prototype, request = proto.requestDevice;
    proto.requestDevice = async function (...args) {
      const device = await request.apply(this, args);
      device?.lost?.then(() => {
        lostDevice();
        loseDevice(Object.assign(new Error("WebGPU device lost"), { code: "webgpu_device_lost", stage: model ? "model_infer" : "model_session" }));
      }, () => {});
      return device;
    };
    return () => { proto.requestDevice = request; };
  }
  const guarded = (gpu, promise) => {
    if (!gpu) return promise;
    const lost = lostDevice();
    lost.catch(() => {});
    return Promise.race([promise, lost]);
  };
  // Telemetry notes use the {type:"td"} message shape that engine.js forwards
  // to modelTimer. Fixed stage names and counts only, never file names or URLs.
  // `stage` also tags a thrown error with where it happened.
  let stage, asset;
  const mark = (note, name, fields) => { try { note({ type: "td", kind: "model_load", stage: name, fields }); } catch {} };
  async function load(kind, gpu, progress, began, note) {
    const voice = kind === "voice";
    stage = "model_fetch";
    asset = "runtime";
    mark(note, "fetch_start");
    const cdn = "https://cdn.jsdelivr.net/";
    const fastly = "https://fastly.jsdelivr.net/";
    // Transformers.js keeps its first ONNX session promise for the life of the
    // page, and every later session waits on it. After a failed session (a
    // WebGPU device that will not start), each retry in that page rethrows the
    // same error. A worker gets a new page per attempt. The in-page runtime
    // imports a separate copy of the library instead.
    const failed = Symbol.for("tooldrawer.failedSessions");
    const copy = self[failed] ? "?session=" + self[failed] : "";
    // Voice is the one exception to Transformers 4.3.2: kokoro-js 1.2.1 ships
    // its own Transformers 3.5.1 inside kokoro.web.js.
    const url = cdn + (voice
      ? "npm/kokoro-js@1.2.1/dist/kokoro.web.js"
      : "npm/@huggingface/transformers@4.3.2") + copy;
    // Kokoro reads this getter before its error handler. The host can deny
    // access in either a worker or the direct fallback. Keep storage disabled.
    try { void self.caches; } catch (denied) {
      // The loader handles a rejected open(), but treats a missing API as fatal.
      Object.defineProperty(self, "caches", {
        configurable: true,
        value: { open: async () => { throw denied; } },
      });
    }
    const importStart = now();
    // A failed load terminates this worker, so only the success path settles.
    const settle = storeAlongside(gpu, voice, note);
    const unwatch = watchDevice(gpu);
    let lib;
    try {
      lib = await import(url);
    } catch {
      // A failed DNS lookup also breaks the later ONNX module and WASM
      // requests. Keep all three on the same mirror, without moving model
      // data or retrying inference errors.
      const mirror = path => path.replace(cdn, fastly);
      // import() hides the server's answer. Ask for it, so a failing server is not called a lost connection.
      lib = await import(mirror(url)).catch(async e => { throw Object.assign(e, { status: (await fetch(mirror(url)).catch(() => e)).status }); });
      if (voice) {
        // Kokoro 1.2.1 bundles Transformers 3.5.1 and exposes a setter only.
        lib.env.wasmPaths = fastly + "npm/@huggingface/transformers@3.5.1/dist/";
      } else {
        const wasm = lib.env.backends.onnx.wasm;
        const { mjs, wasm: binary } = wasm.wasmPaths;
        wasm.wasmPaths = { mjs: mirror(mjs), wasm: mirror(binary) };
      }
    }
    stats.import_ms = now() - importStart;
    const wasm = lib.env?.backends?.onnx?.wasm;
    if (wasm) {
      wasm.numThreads = self.crossOriginIsolated
        ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2)) : 1;
      // Speech runs on the CPU only. The plain ONNX build that Transformers
      // already uses on older Safari is half the size of its WebGPU-capable
      // build and initializes faster, with identical results.
      const paths = wasm.wasmPaths;
      if (!voice) for (const k in paths) paths[k] = paths[k].replace(".asyncify.", ".");
    }

    const sizes = new Map(), weights = new Set();
    let totalBytes = 0, lastUpdate = -Infinity, dirty = false, fetched = false, heard = now();
    // Weights are fetched (or read from Cache Storage) before the ONNX session
    // starts. Network bytes counted by the delivery hook mean a cache miss.
    function fetchDone() {
      if (fetched) return;
      fetched = true;
      stage = "model_session";
      mark(note, "fetch_done", { bytes_mb: Math.round(totalBytes / 1e6) });
      if (!startTransfer) return;
      const hit = !(stats.transfer_kb > 0);
      mark(note, hit ? "cache_hit" : "cache_miss");
      // A cached model (decoded compact or original) wins before delivery
      // runs, so say so instead of leaving compact empty. (`compact` in this
      // function is the Kitten runtime, which a worker started for a quick
      // voice keeps when it later loads Kokoro, so it must not gate this.)
      if (hit && voice && stats.compact === undefined) stats.compact = "cached";
    }
    function flush(t) {
      if (!dirty) return;
      dirty = false;
      lastUpdate = t ?? now();
      progress({ phase: "download", mb: totalBytes / 1e6, gpu });
    }
    // Delivery reports a compact download through the same per-file counts.
    if (startTransfer) startTransfer.progress = p => options.progress_callback(p);
    const options = {
      device: gpu ? "webgpu" : "wasm",
      // Both fp16 variants generated NaNs and unintelligible audio on Metal.
      dtype: gpu ? "fp32" : "q8",
      progress_callback(p) {
        heard = now();
        if (/\.onnx(_data)?$/.test(p.file)) {
          if (p.status === "initiate") weights.add(p.file);
          else if (p.status === "done" && weights.delete(p.file) && !weights.size) fetchDone();
        }
        if (p.status !== "progress" || !p.file || !p.loaded) return;
        const prev = sizes.get(p.file) || 0;
        if (prev >= p.loaded) return;
        sizes.set(p.file, p.loaded);
        totalBytes += p.loaded - prev;
        dirty = true;
        const t = now();
        if (t - lastUpdate >= 120) flush(t);
      },
    };
    const initStart = now();
    asset = "weights";
    try {
      model = await guarded(gpu, voice
        ? lib.KokoroTTS.from_pretrained(org + kokoroId, options)
        : lib.pipeline("automatic-speech-recognition", org + "moonshine-tiny-ONNX", options));
    } catch (error) {
      // A damaged runtime can fail before the last weights finish loading.
      // A direct retry needs a fresh library in that case too.
      const removed = !gpu && error?.name !== "AbortError" && await repair?.(files, voice ? kokoroId : "moonshine-tiny-ONNX");
      if (stage === "model_session" || (!voice && removed)) self[failed] = (self[failed] || 0) + 1;
      // The next try runs in a new worker, which would ask again for weights still
      // on their way here. The library calls a file done once it is saved. Give up
      // on one that failed or went quiet: delivery changes hosts after 12 seconds.
      while (!voice && removed && weights.size && !stats.dropped && now() - heard < 15000) await new Promise(done => setTimeout(done, 50));
      if (removed)
        throw Object.assign(new Error("Saved model was damaged"), { code: "hash_mismatch", cacheRemoved: !voice });
      throw error;
    } finally {
      if (startTransfer) startTransfer.progress = null;
      unwatch?.();
    }
    fetchDone();
    mark(note, "session_created");
    stage = "model_infer";
    await settle?.();
    stats.init_ms = now() - initStart;
    flush();
    progress({ phase: "ready", gpu, ...timing(began, gpu ? 0 : wasm?.numThreads) });
  }

  async function run({ kind, gpu, input, backup }, progress, current, note) {
    if (kind === "voice" && input?.phonon) {
      if (!model) {
        const began = now();
        // Compact delivery remains disabled pending mirror approval and device QA.
        model = await compact(true, note).phonon(progress);
        progress({ phase: "ready", gpu: false, load_ms: Math.round(now() - began), compact: model.compact });
      }
      if (input.prepare || !current()) return {};
      const pcm = await model(input.text, input.voice, current);
      if (!pcm) return {};
      return pack(pcm, model.sampleRate || 24000, input.gain);
    }
    // Keep concurrent speech assets together. A retry replaces the previous
    // attempt for that file. Only the aggregate leaves the worker.
    const streams = new Map();
    let latest;
    function count(name, bytes, size, expanded) {
      // Speech to Text fetches three large files, not all at once. Count them
      // all from the start, or the total grows and the bar steps back.
      if (kind === "transcribe" && !streams.size)
        for (const [file, { bytes }] of Object.entries(files["moonshine-tiny-ONNX"].files))
          if (bytes >= 1e6) streams.set(file, { bytes: 0, size: bytes });
      streams.set(name, { bytes, size, expanded });
      let received = 0, total = 0, unpacking = false;
      for (const file of streams.values()) {
        received += file.bytes;
        total += file.size;
        unpacking ||= file.expanded;
      }
      latest = { received, total, unpacking };
      progress({ phase: "transfer", transfer: latest, gpu });
    }
    if (kind === "voice" && input?.quick) {
      if (!model) {
        const began = now();
        model = await compact(true, note).kitten(input.quick === "kitten08", count);
        progress({ phase: "ready", gpu: false, load_ms: Math.round(now() - began) });
      }
      if (input.prepare || !current()) return {};
      return pack(await model(input.text, input.voice, current), 24000, input.gain);
    }
    if (!model) {
      const began = now();
      for (const key in stats) delete stats[key];
      // Earlier loads lost their download halfway (host-choice.js).
      if (backup) stats.backup = backup;
      // Overlap the selected weights with the library import on explicit Play.
      if (startTransfer) startTransfer.onBytes = count;
      const release = kind === "voice" && input?.prepare && startTransfer
        ? startTransfer(kokoroUrl + "onnx/" + (gpu ? "model.onnx" : "model_quantized.onnx"))
        : null;
      try {
        await load(kind, gpu, event => {
          if (event.phase === "download" && latest) event.transfer = latest;
          progress(event);
        }, began, note);
      } finally {
        release?.();
        if (startTransfer) startTransfer.onBytes = null;
      }
    }
    if (!current()) return;
    if (input === null || input.prepare) return {};
    if (kind === "transcribe") {
      const output = await model(input);
      return { text: output.text || "" };
    }
    await checkVoice(input.voice, note);
    if (!current()) return;
    const result = await guarded(gpu, model.generate(input.text, { voice: input.voice }));
    return pack(result.audio, result.sampling_rate, input.gain);
  }
  return async (request, progress, current = () => true, note = () => {}) => {
    stage = model ? "model_infer" : "model_fetch";
    try {
      return await run(request, progress, current, note);
    } catch (error) {
      try {
        if (error && typeof error === "object") {
          if (!error.stage) error.stage = stage;
          // Which download failed: the library code or the model weights.
          if (stage === "model_fetch" && !error.asset) error.asset = asset;
          if (stage === "model_fetch" && stats.dropped) error.dropped = stats.dropped;
        }
      } catch {}
      throw error;
    }
  };
}

function serve(run) {
  self.onmessage = async ({ data }) => {
    try {
      self.onlyCachedModels = data.input === null;
      const result = await run(data, progress => self.postMessage({ progress }), undefined, note => self.postMessage(note));
      self.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch (err) {
      // Fixed fields only. engine.js reports them before it words a message.
      self.postMessage({
        errorName: err?.name, error: String(err?.message || err),
        errorStage: typeof err?.stage === "string" ? err.stage : undefined,
        errorCode: typeof err?.code === "string" ? err.code : undefined,
        errorStatus: Number.isInteger(err?.status) ? err.status : undefined,
        errorAsset: typeof err?.asset === "string" ? err.asset : undefined,
        errorDropped: err?.dropped,
        errorCacheRemoved: err?.cacheRemoved === true,
      });
    }
  };
  self.postMessage({ started: true });
}

// For tests, which run its source with a stand-in library.
export { createRuntime };

let defaultBlob;
const compactBlobs = new WeakMap();

// The module worker program for Kokoro and Moonshine. The quality benchmark
// runs this same program (scripts/bench/run.mjs, tests/tool-quality-legacy.test.mjs).
export function engineScript(compact) {
  // Pass the compact decoder, or the reason this page keeps the original
  // files. Name each serialized function directly so the chat build leaves
  // its source intact (see scripts/compact-chat.mjs).
  return `const files = ${JSON.stringify(modelFiles)};
    const stats = {};
    const startTransfer = (${installDelivery.toString()})(files,self,stats,${cachedKokoroQ8.toString()},${decodeKokoroCompact.toString()});
    (${serve.toString()})((${createRuntime.toString()})(files,startTransfer,${packVoice.toString()},${compact?.toString() || "null"},stats,${dropDamaged.toString()}));`;
}

export function makeWorker(compact) {
  let blob = compact ? compactBlobs.get(compact) : defaultBlob;
  if (!blob) {
    blob = new Blob([codeReport(), engineScript(compact)], { type: "text/javascript" });
    compact ? compactBlobs.set(compact, blob) : (defaultBlob = blob);
  }
  const url = URL.createObjectURL(blob);
  try {
    return new Worker(url, { type: "module", name: "ToolDrawer inference" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Sandboxed hosts can block blob workers. Install the same verified download
// path once per document, even when a cancelled job recreates the runtime.
// Without Web Crypto delivery refuses model files (not_supported) instead of
// letting the library fetch unpinned, unverified weights.
let directTransfer;
const directStats = {};

export function directRuntime(compact) {
  directTransfer ??= installDelivery(modelFiles, self, directStats, cachedKokoroQ8, decodeKokoroCompact);
  return createRuntime(modelFiles, directTransfer, packVoice, compact, directStats, dropDamaged);
}
