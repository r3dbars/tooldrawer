import { packVoice } from "./voice-pcm.js";
import { installDelivery } from "./delivery.js";
import modelFiles from "./model-files.json" with { type: "json" };

// Keep this function self-contained. Its source is also the module worker's
// runtime, so an MCP resource needs no extra script URL or server round-trip.
function createRuntime(files, startTransfer, pack) {
  let model;
  const validated = new Set();
  async function checkVoice(id) {
    if (validated.has(id)) return;
    // Older kokoro-js releases may have cached an HTTP error as valid PCM.
    const path = "voices/" + id + ".bin";
    const expected = files["Kokoro-82M-v1.0-ONNX"].files[path];
    if (!expected) throw new Error("Unknown voice");
    try {
      const cache = await caches.open("kokoro-voices");
      const url = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/" + path;
      const response = await cache.match(url);
      if (response) {
        const bytes = await response.arrayBuffer();
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if (btoa(String.fromCharCode(...hash)) !== expected.parts[0]) await cache.delete(url);
      }
    } catch { /* Cache Storage can be unavailable in embedded tools. */ }
    validated.add(id);
  }
  async function load(kind, gpu, progress) {
    const voice = kind === "voice";
    const url = voice
      ? "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js"
      : "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
    // Kokoro reads this getter before its error handler. The host can deny
    // access in either a worker or the direct fallback. Keep storage disabled.
    try { void self.caches; } catch (denied) {
      // The loader handles a rejected open(), but treats a missing API as fatal.
      Object.defineProperty(self, "caches", {
        configurable: true,
        value: { open: async () => { throw denied; } },
      });
    }
    let lib;
    try {
      lib = await import(url);
    } catch {
      // A failed DNS lookup also breaks the later ONNX module and WASM
      // requests. Keep all three on the same mirror, without moving model
      // data or retrying inference errors.
      const mirror = path => path.replace("https://cdn.jsdelivr.net/", "https://fastly.jsdelivr.net/");
      lib = await import(mirror(url));
      if (voice) {
        // Kokoro 1.2.1 bundles Transformers 3.5.1 and exposes a setter only.
        lib.env.wasmPaths = "https://fastly.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/";
      } else {
        const wasm = lib.env.backends.onnx.wasm;
        const { mjs, wasm: binary } = wasm.wasmPaths;
        wasm.wasmPaths = { mjs: mirror(mjs), wasm: mirror(binary) };
      }
    }
    const wasm = lib.env?.backends?.onnx?.wasm;
    if (wasm) {
      wasm.numThreads = self.crossOriginIsolated
        ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2)) : 1;
    }

    const sizes = new Map();
    let lastUpdate = -Infinity, dirty = false;
    function flush() {
      if (!dirty) return;
      dirty = false;
      lastUpdate = performance.now();
      const mb = [...sizes.values()].reduce((a, b) => a + b, 0) / 1e6;
      progress({ phase: "download", mb, gpu });
    }
    const options = {
      device: gpu ? "webgpu" : "wasm",
      // Both fp16 variants generated NaNs and unintelligible audio on Metal.
      dtype: gpu ? "fp32" : "q8",
      progress_callback(p) {
        if (p.status !== "progress" || !p.file || !p.loaded) return;
        if ((sizes.get(p.file) || 0) >= p.loaded) return;
        sizes.set(p.file, p.loaded);
        dirty = true;
        if (performance.now() - lastUpdate >= 120) flush();
      },
    };
    model = voice
      ? await lib.KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", options)
      : await lib.pipeline("automatic-speech-recognition", "onnx-community/moonshine-tiny-ONNX", options);
    flush();
    progress({ phase: "ready", gpu });
  }

  return async ({ kind, gpu, input }, progress, current = () => true) => {
    if (!model) {
      // Overlap the selected weights with the library import on explicit Play.
      const release = kind === "voice" && input?.prepare && startTransfer
        ? startTransfer("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/" +
            (gpu ? "model.onnx" : "model_quantized.onnx"))
        : null;
      try { await load(kind, gpu, progress); }
      finally { release?.(); }
    }
    if (!current()) return;
    if (input === null || input.prepare) return {};
    if (kind === "transcribe") {
      const output = await model(input);
      return { text: output.text || "" };
    }
    await checkVoice(input.voice);
    if (!current()) return;
    const result = await model.generate(input.text, { voice: input.voice });
    return pack(result.audio, result.sampling_rate);
  };
}

function serve(run) {
  self.onmessage = async ({ data }) => {
    try {
      self.onlyCachedModels = data.input === null;
      const result = await run(data, progress => self.postMessage({ progress }));
      self.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch (err) {
      self.postMessage({ errorName: err?.name, error: String(err?.message || err) });
    }
  };
  self.postMessage({ started: true });
}

function makeWorker() {
  const source = `const files = ${JSON.stringify(modelFiles)};
    const startTransfer = (${installDelivery.toString()})(files,self);
    (${serve.toString()})((${createRuntime.toString()})(files,startTransfer,${packVoice.toString()}));`;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    return new Worker(url, { type: "module", name: "ToolDrawer inference" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Q8 Moonshine measured faster on WASM. Only attempt the larger Kokoro
// weights on desktop hardware. Skip the initial download on slow networks.
async function supportsFastVoice() {
  if (!navigator.gpu || deferVoiceDownload() ||
      (navigator.deviceMemory && navigator.deviceMemory < 8) ||
      /Android|iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return false;
  let timer;
  try {
    const adapter = await Promise.race([
      navigator.gpu.requestAdapter(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500); }),
    ]);
    return !!adapter && !adapter.info?.isFallbackAdapter && !adapter.isFallbackAdapter;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// A preference never bypasses the adapter check in the voice panel.
export function deferVoiceDownload(connection = navigator.connection) {
  return !!(connection?.saveData || /(^|-)2g$|3g/.test(connection?.effectiveType || ""));
}

// Only store relative processing time, never text, audio or device identifiers.
const historyKey = "tooldrawer:voice-speed-v1";
function speedHistory() {
  try { return { ...JSON.parse(localStorage.getItem(historyKey)) }; }
  catch { return {}; }
}
export function recordVoiceSpeed(mode, milliseconds, seconds) {
  const history = speedHistory();
  if (mode === "fallback") history.retryAfter = Date.now() + 86400000;
  else {
    if (!(seconds >= 1 && milliseconds > 0)) return;
    const rate = milliseconds / seconds;
    history[mode] = Math.round(history[mode] ? (history[mode] * 2 + rate) / 3 : rate);
    if (mode === "fast") delete history.retryAfter;
  }
  try { localStorage.setItem(historyKey, JSON.stringify(history)); } catch {}
}

// A returning visitor may already have CPU weights from another browser
// configuration. Reuse them before starting a much larger GPU download.
export async function onlySmallVoiceCached() {
  try {
    const cache = await caches.open("transformers-cache");
    const root = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/";
    const keys = new Set((await cache.keys()).map(request => request.url));
    return keys.has(root + "model_quantized.onnx") && !keys.has(root + "model.onnx");
  } catch { return false; }
}

export function preferSmallVoice(saved) {
  if (saved === "small" || saved === "fast") return saved === "small";
  const history = speedHistory();
  if (history.retryAfter > Date.now()) return true;
  // Never fetch a second model to benchmark it. Learn from normal use.
  return !!(history.small && history.fast && history.small < history.fast * 0.85);
}

// One request at a time per tool. A timeout destroys its worker, including
// hung imports, downloads or synchronous ONNX work. Late replies are ignored.
export function createEngine(kind, { frame, stallMs = 60000, inferenceMs = 90000 } = {}) {
  let worker, direct, pending, useGPU;
  let directQueue = Promise.resolve();
  let ready = false;
  let idleTimer, warming;
  function reset() {
    worker?.terminate();
    worker = direct = null;
    ready = false;
  }
  function attempt(input, gpu, onProgress) {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      let timer;
      function finish(error, result) {
        if (pending !== finish) return;
        pending = null;
        controller.abort();
        clearTimeout(timer);
        if (error) {
          // A failed voice pack does not invalidate a healthy GPU session.
          if (!ready || kind !== "voice" || !networkError(error)) reset();
          reject(error);
        } else {
          ready = true;
          resolve(result);
        }
      }
      function arm(ms, connecting = false) {
        clearTimeout(timer);
        timer = setTimeout(() => finish(connecting
          ? Object.assign(new Error("Voice frame did not respond"), { name: "VoiceFrameTimeout" })
          : new Error(ready
            ? "Processing stalled. Try again with a shorter clip or passage."
            : "Model loading stalled. Check your connection and try again.")), ms);
      }
      function progress(event) {
        if (pending !== finish) return;
        if (event.phase === "ready") ready = true;
        arm(ready ? inferenceMs : stallMs);
        onProgress(event);
      }
      function fallback() {
        // Some chat sandboxes block blob workers. Keep local inference there.
        if (pending !== finish) return;
        worker?.terminate();
        worker = null;
        if (frame) return finish(new Error("Voice frame unavailable"));
        if (input === null) return finish(new Error("No worker for background loading"));
        direct ||= createRuntime(modelFiles, null, packVoice);
        arm(ready ? inferenceMs : stallMs);
        // Unlike a Worker, direct inference cannot be terminated. Wait for a
        // cancelled invocation to unwind before loading another model.
        const runtime = direct;
        const current = () => pending === finish;
        directQueue = directQueue.then(() => {
          if (current()) return runtime({ kind, gpu, input }, progress, current);
        }).then(result => finish(null, result), error => finish(error));
      }
      pending = finish;
      if (direct) return fallback();
      async function start() {
        const starting = !worker;
        if (starting && frame) {
          arm(stallMs);
          const transport = await frame(controller.signal);
          if (pending !== finish) return transport.terminate();
          worker = transport;
        }
        worker ||= makeWorker();
        let booted = !starting;
        const send = () => {
          try {
            worker.postMessage({ kind, gpu, input }, kind === "transcribe" && input ? [input.buffer] : []);
          } catch {
            fallback();
          }
        };
        worker.onerror = event => {
          event.preventDefault();
          if (!booted) fallback();
          else finish(new Error("The local engine stopped. Please try again."));
        };
        worker.onmessageerror = () => finish(new Error("Could not read the local result. Try again."));
        worker.onmessage = ({ data }) => {
          if (pending !== finish) return;
          if (data.started) {
            booted = true;
            arm(stallMs);
            send();
          } else if (data.progress) progress(data.progress);
          else if (data.error) finish(Object.assign(new Error(data.error), { name: data.errorName || "Error" }));
          else finish(null, data.result);
        };
        // Wait for startup before detaching PCM. A blocked worker can still
        // fall back to the in-page runtime with the original audio intact.
        // Unlike a blob worker, the speech frame needs an HTTPS round trip.
        if (starting && frame) arm(12000, true);
        else arm(starting ? 5000 : ready ? inferenceMs : stallMs);
        if (booted) send();
      }
      start().catch(error => frame ? finish(error) : fallback());
    });
  }

  let generation = 0;
  let capability;
  function canAccelerate() {
    return capability ??= kind === "voice" ? supportsFastVoice() : Promise.resolve(false);
  }
  return {
    canAccelerate,
    setSmallModel(small) {
      this.cancel();
      reset();
      useGPU = small ? false : undefined;
    },
    get ready() { return ready; },
    get backend() { return useGPU ? "WebGPU" : "WASM"; },
    async warm() {
      if (ready || pending || warming || document.hidden || !self.crossOriginIsolated ||
          navigator.connection?.saveData || (navigator.deviceMemory || 8) < 8 ||
          /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.maxTouchPoints > 1) return;
      const revision = generation;
      try {
        const gpu = useGPU ?? await canAccelerate();
        const cache = await caches.open("transformers-cache");
        const keys = new Set((await cache.keys()).map(r => r.url));
        const name = kind === "voice" ? "Kokoro-82M-v1.0-ONNX" : "moonshine-tiny-ONNX";
        const needed = Object.keys(modelFiles[name].files).filter(file =>
          !file.startsWith("voices/") && !(kind === "voice" && file === (gpu ? "onnx/model_quantized.onnx" : "onnx/model.onnx")));
        const root = "https://huggingface.co/onnx-community/" + name + "/resolve/main/";
        if (!needed.every(file => keys.has(root + file))) return;
        if (revision !== generation || ready || pending || warming || document.hidden) return;
        clearTimeout(idleTimer);
        useGPU = gpu;
        const task = warming = attempt(null, gpu, () => {}).catch(() => {});
        await task;
        if (warming === task) {
          warming = null;
          idleTimer = setTimeout(reset, 60000);
        }
      } catch { /* A missed warm-up leaves normal on-demand loading available. */ }
    },
    async run(input, onProgress = () => {}) {
      if (warming) {
        const ticket = generation;
        onProgress({ phase: "loading", gpu: useGPU });
        await warming;
        if (ticket !== generation) throw new DOMException("Cancelled", "AbortError");
        if (ready) onProgress({ phase: "ready", gpu: useGPU });
      }
      if (pending) throw new Error("The local engine is already working.");
      clearTimeout(idleTimer);
      const revision = generation;
      if (useGPU == null) {
        const supported = await canAccelerate();
        if (generation !== revision) throw new DOMException("Cancelled", "AbortError");
        if (pending) throw new Error("The local engine is already working.");
        useGPU = supported;
      }
      if (!ready) onProgress({ phase: "loading", gpu: useGPU });
      try {
        return await attempt(input, useGPU, onProgress);
      } catch (err) {
        if (generation !== revision || !useGPU) throw err;
        // Retry once in a fresh CPU runtime. Never retry a cancelled job.
        if (err.name === "QuotaExceededError" || networkError(err) || /loading stalled/i.test(err.message)) throw err;
        useGPU = false;
        onProgress({ phase: "fallback", gpu: false });
        return attempt(input, false, onProgress);
      }
    },
    cancel() {
      generation++;
      warming = null;
      if (pending) pending(new DOMException("Cancelled", "AbortError"));
    },
    clear() {
      this.cancel();
      clearTimeout(idleTimer);
      reset();
    },
    deactivate() {
      this.cancel();
      clearTimeout(idleTimer);
      idleTimer = setTimeout(reset, 60000);
    },
  };
}

function networkError(err) {
  return /fetch|network|download|offline|import|load failed|trying to load file|service unavailable|gateway|forbidden|http \d{3}/i.test(err?.message);
}

export function modelError(err) {
  if (/stalled|local engine stopped/i.test(err.message)) return err.message;
  if (err.name === "QuotaExceededError" || /quota|storage full|not enough (disk )?space/i.test(err.message))
    return "There isn’t enough browser storage for the model. Free up space and try again.";
  if (networkError(err)) {
    return "Could not download the local model. Check your connection and try again.";
  }
  return "The local model stopped. Retry or open the tool in your browser.";
}
