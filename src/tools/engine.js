
const gpuCache = new WeakMap();
const HF = "https://huggingface.co/onnx-community/";
const KOKORO = "Kokoro-82M-v1.0-ONNX";
const MAIN = "/resolve/main/";
const SMALL = "onnx/model_quantized.onnx";
const FULL = "onnx/model.onnx";
const CACHE = "transformers-cache";
const MOBILE = /Android|iPhone|iPad|iPod/;
const FALSE = Promise.resolve(false);
const QUOTA = "QuotaExceededError";
const connMsg = s => s + " Check your connection and try again.";
const localMsg = s => "The local " + s;
const aborted = () => new DOMException("Cancelled", "AbortError");
const clear = id => clearTimeout(id);
const later = (fn, ms) => setTimeout(fn, ms);
const noop = () => {};

// Extra workers for the rest of a long clip. Desktop-class
// devices only, matching the cached warm-up rules, with a core left free.
export const helperCount = (left, n = navigator) =>
  MOBILE.test(n.userAgent) || n.maxTouchPoints > 1 || n.deviceMemory < 8 ? 0
    : Math.max(0, Math.min(2, left, (n.hardwareConcurrency >> 1) - 1));

// Q8 Moonshine measured faster on WASM. The voice player can use a hardware
// adapter on iPhone. Keep restricted frames and other mobile devices on CPU.
function supportsFastVoice(allowIPhoneGPU) {
  const n = navigator, gpu = n.gpu;
  if (!gpu || deferVoiceDownload() ||
      (n.deviceMemory && n.deviceMemory < 8) ||
      (MOBILE.test(n.userAgent) && !(allowIPhoneGPU && /iPhone/.test(n.userAgent))) ||
      (n.platform === "MacIntel" && n.maxTouchPoints > 1)) return FALSE;
  return gpuCache.get(gpu) ?? gpuCache.set(gpu, (async () => {
    let timer;
    try {
      const adapter = await Promise.race([
        gpu.requestAdapter(),
        new Promise(r => { timer = later(r, 1500); }),
      ]);
      return !!adapter && !adapter.info?.isFallbackAdapter && !adapter.isFallbackAdapter;
    } catch {
      return false;
    } finally {
      clear(timer);
    }
  })()).get(gpu);
}

// A preference never bypasses the adapter check in the voice panel.
export function deferVoiceDownload(c = navigator.connection) {
  return !!(c?.saveData || (c?.effectiveType && c.effectiveType !== "4g" && /(^|-)2g$|3g/.test(c.effectiveType)));
}

// Only store relative processing time, never text, audio or device identifiers.
const historyKey = "tooldrawer:voice-speed-v1";
let histRaw, histVal;
function speedHistory() {
  try {
    const raw = localStorage.getItem(historyKey);
    if (!raw) return null;
    if (raw !== histRaw) { histVal = JSON.parse(raw); histRaw = raw; }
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
    const list = await (await caches.open(CACHE)).keys();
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
export function createEngine(kind, { frame, allowIPhoneGPU = false, stallMs = 60000, inferenceMs = 90000 } = {}) {
  const voice = kind === "voice";
  const err = m => new Error(m);
  let worker, direct, pending, useGPU, runtimeModule, compact;
  let directQueue = Promise.resolve();
  let ready = false;
  let idleTimer, warming, frameAssets;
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
  }
  function attempt(input, gpu, onProgress) {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      let timer;
      const live = () => pending === finish;
      function finish(error, result) {
        if (!live()) return;
        pending = null;
        controller.abort();
        clear(timer);
        if (error) {
          // A failed voice pack does not invalidate a healthy GPU session.
          if (!ready || !voice || !networkError(error)) reset(error.name === "AbortError");
          reject(error);
        } else {
          ready = true;
          resolve(result);
        }
      }
      function arm(ms, connecting = false) {
        clear(timer);
        timer = later(() => finish(connecting
          ? Object.assign(err("Voice frame did not respond"), { name: "VoiceFrameTimeout" })
          : err(ready
            ? "Processing stalled. Try again with a shorter clip or passage."
            : connMsg("Model loading stalled."))), ms);
      }
      function progress(event) {
        if (!live()) return;
        if (event.phase === "ready") ready = true;
        // Opaque iPhone cards without Web Crypto use native fetch integrity.
        // No intermediate bytes are visible while the 92 MB model downloads.
        arm(voice && !ready && event.phase === "buffered-download" ? 4 * stallMs : runMs());
        onProgress(event);
      }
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
          if (live()) return runtime({ kind, gpu, input }, progress, live);
        }).then(result => finish(null, result), error => finish(error));
      }
      pending = finish;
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
          const [runtime, quick] = await Promise.all([
            import("./engine-runtime.js"), input?.quick ? import("./kitten.js") : null,
          ]);
          if (!live()) return;
          runtimeModule = runtime;
          compact = quick?.kittenRuntime;
          worker = runtime.makeWorker(compact);
        }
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
          else finish(err(localMsg("engine stopped. Please try again.")));
        };
        worker.onmessageerror = () => finish(err("Could not read the local result. Try again."));
        worker.onmessage = ({ data }) => {
          if (!live()) return;
          if (data.started) {
            booted = true;
            arm(stallMs);
            send();
          } else if (data.progress) progress(data.progress);
          else if (data.error) finish(Object.assign(err(data.error), { name: data.errorName || "Error" }));
          else finish(null, data.result);
        };
        // Wait for startup before detaching PCM. A blocked worker can still
        // fall back to the in-page runtime with the original audio intact.
        // Unlike a blob worker, the speech frame needs an HTTPS round trip.
        arm(starting ? (frame ? 12000 : 5000) : runMs(), starting && !!frame);
        if (booted) send();
      }
      start().catch(error => frame || !runtimeModule ? finish(error) : fallback());
    });
  }

  let generation = 0;
  let capability;
  const canAccelerate = () => capability ??= voice ? supportsFastVoice(allowIPhoneGPU && !frame) : FALSE;
  const cancel = () => {
    generation++;
    warming = null;
    if (pending) pending(aborted());
  };
  return {
    canAccelerate,
    setSmallModel(small) {
      cancel();
      reset();
      useGPU = small ? false : undefined;
    },
    get ready() { return ready; },
    get execution() { return direct ? "main" : worker ? (frame ? "bridge" : "worker") : "unknown"; },
    get backend() { return useGPU ? "WebGPU" : "WASM"; },
    // Only load fully cached weights. Neither voice nor speech needs threads,
    // and chat frames are rarely cross-origin isolated. A helper engine skips
    // the page checks because the caller already chose to split a job across
    // workers.
    async warm(helper = false) {
      const n = navigator, busy = () => ready || pending || warming || (!helper && document.hidden);
      if (busy() || (!helper && (
          n.connection?.saveData || (n.deviceMemory || 8) < 8 ||
          MOBILE.test(n.userAgent) || n.maxTouchPoints > 1))) return;
      const revision = generation;
      try {
        const [gpu, cache, { models }] = await Promise.all([
          useGPU ?? canAccelerate(), caches.open(CACHE), import("./model-manifest.js"),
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
        const task = warming = attempt(null, gpu, noop).catch(noop);
        await task;
        if (warming === task) { warming = null; deferReset(); }
      } catch { /* A missed warm-up leaves normal on-demand loading available. */ }
    },
    async run(input, onProgress = noop) {
      const busy = localMsg("engine is already working.");
      const tell = phase => onProgress({ phase, gpu: useGPU });
      if (warming) {
        const ticket = generation;
        tell("loading");
        await warming;
        if (ticket !== generation) throw aborted();
        if (ready) tell("ready");
      }
      if (pending) throw err(busy);
      clear(idleTimer);
      const revision = generation;
      if (useGPU == null) {
        const supported = await canAccelerate();
        if (generation !== revision) throw aborted();
        if (pending) throw err(busy);
        useGPU = supported;
      }
      if (!ready) tell("loading");
      try {
        return await attempt(input, useGPU, onProgress);
      } catch (e) {
        if (generation !== revision || !useGPU) throw e;
        // Retry once in a fresh CPU runtime. Never retry a cancelled job.
        if (e.name === QUOTA || networkError(e) || /loading stalled/i.test(e.message)) throw e;
        useGPU = false;
        tell("fallback");
        return attempt(input, false, onProgress);
      }
    },
    cancel,
    clear() { cancel(); clear(idleTimer); reset(); },
    deactivate() { cancel(); deferReset(); },
  };
}

function networkError(err) {
  return /fetch|network|download|offline|import|load failed|trying to load file|service unavailable|gateway|forbidden|http \d{3}/i.test(err?.message);
}

export function modelError(err) {
  const m = err.message;
  if (/stalled|local engine stopped/i.test(m)) return m;
  if (err.name === QUOTA || /quota|storage full|not enough (disk )?space/i.test(m))
    return "There isn’t enough browser storage for the model. Free up space and try again.";
  if (networkError(err)) return connMsg("Could not download the local model.");
  return localMsg("model stopped. Retry or open the tool in your browser.");
}
