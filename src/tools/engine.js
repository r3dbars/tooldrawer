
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
  let worker, direct, pending, useGPU, runtimeModule, compact;
  let directQueue = Promise.resolve();
  let ready = false;
  let idleTimer, warming;
  function reset() {
    worker?.terminate();
    worker = direct = runtimeModule = compact = null;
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
        direct ||= runtimeModule.directRuntime(compact);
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
        if (!worker) {
          arm(stallMs);
          const [runtime, quick] = await Promise.all([
            import("./engine-runtime.js"), input?.quick ? import("./kitten.js") : null,
          ]);
          if (pending !== finish) return;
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
      start().catch(error => frame || !runtimeModule ? finish(error) : fallback());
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
    get execution() { return direct ? "main" : worker ? (frame ? "bridge" : "worker") : "unknown"; },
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
        const { models: modelFiles } = await import("./model-manifest.js");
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
