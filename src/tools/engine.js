// Keep this function self-contained. Its source is also the module worker's
// runtime, so an MCP resource needs no extra script URL or server round-trip.
function createRuntime() {
  let model;
  async function load(kind, gpu, progress) {
    const voice = kind === "voice";
    const url = voice
      ? "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js"
      : "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
    const lib = await import(url);
    const wasm = lib.env?.backends?.onnx?.wasm;
    if (wasm) {
      wasm.numThreads = self.crossOriginIsolated
        ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2)) : 1;
    }

    const sizes = new Map();
    let lastUpdate = -Infinity;
    const options = {
      device: gpu ? "webgpu" : "wasm",
      // Both fp16 variants generated NaNs and unintelligible audio on Metal.
      dtype: gpu ? "fp32" : "q8",
      progress_callback(p) {
        if (p.status !== "progress" || !p.file || !p.loaded) return;
        if ((sizes.get(p.file) || 0) >= p.loaded) return;
        sizes.set(p.file, p.loaded);
        if (performance.now() - lastUpdate < 120) return;
        lastUpdate = performance.now();
        const mb = [...sizes.values()].reduce((a, b) => a + b, 0) / 1e6;
        progress({ phase: "download", mb, gpu });
      },
    };
    model = voice
      ? await lib.KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", options)
      : await lib.pipeline("automatic-speech-recognition", "onnx-community/moonshine-tiny-ONNX", options);
    progress({ phase: "ready", gpu });
  }

  return async ({ kind, gpu, input }, progress) => {
    if (!model) await load(kind, gpu, progress);
    if (kind === "transcribe") {
      const output = await model(input);
      return { text: output.text || "" };
    }
    const result = await model.generate(input.text, { voice: input.voice });
    const pcm = result.audio;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
    if (!Number.isFinite(peak) || peak < 0.00001) throw new Error("Invalid voice output");
    // Pack the WAV payload and waveform in the worker while this sentence
    // is resident. Avoid retaining or transferring model-owned buffers.
    const audio = new Uint8Array(pcm.length * 2);
    const samples = new DataView(audio.buffer);
    const peaks = new Float32Array(Math.ceil(pcm.length / 96));
    for (let i = 0; i < pcm.length; i++) {
      const value = Math.max(-1, Math.min(1, pcm[i]));
      samples.setInt16(i * 2, value * 0x7fff, true);
      peaks[Math.floor(i / 96)] += value * value;
    }
    for (let i = 0; i < peaks.length; i++) {
      peaks[i] = Math.sqrt(peaks[i] / Math.min(96, pcm.length - i * 96));
    }
    return { audio, peaks, sampling_rate: result.sampling_rate };
  };
}

function serve(run) {
  self.onmessage = async ({ data }) => {
    try {
      const result = await run(data, progress => self.postMessage({ progress }));
      self.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch (err) {
      self.postMessage({ error: String(err?.message || err) });
    }
  };
  self.postMessage({ started: true });
}

function makeWorker() {
  const source = `(${serve.toString()})((${createRuntime.toString()})())`;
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
  if (!navigator.gpu || navigator.connection?.saveData ||
      /(^|-)2g$|3g/.test(navigator.connection?.effectiveType || "") ||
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

// Preserve an explicit choice. Otherwise reuse downloaded weights before
// trusting a browser's rough bandwidth estimate. Inspect keys, never model data.
export async function preferSmallVoice(saved, storage) {
  if (saved === "small" || saved === "fast") return saved === "small";
  const rate = navigator.connection?.downlink;
  const slow = rate > 0 && rate < 5;
  let timer;
  try {
    storage ??= globalThis.caches;
    if (!storage) return slow;
    const keys = await Promise.race([
      storage.open("transformers-cache").then(cache => cache.keys()),
      new Promise(resolve => { timer = setTimeout(() => resolve([]), 250); }),
    ]);
    const prefix = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/";
    if (keys.some(key => key.url === prefix + "model.onnx")) return false;
    if (keys.some(key => key.url === prefix + "model_quantized.onnx")) return true;
  } catch {
    // Storage can be inaccessible in private tabs and chat frames.
  } finally {
    clearTimeout(timer);
  }
  return slow;
}

// One request at a time per tool. A timeout destroys its worker, including
// hung imports, downloads or synchronous ONNX work. Late replies are ignored.
export function createEngine(kind, { stallMs = 60000, inferenceMs = 90000 } = {}) {
  let worker, direct, pending, useGPU;
  let ready = false;
  let idleTimer;
  function reset() {
    worker?.terminate();
    worker = direct = null;
    ready = false;
  }
  function attempt(input, gpu, onProgress) {
    return new Promise((resolve, reject) => {
      let timer;
      function finish(error, result) {
        if (pending !== finish) return;
        pending = null;
        clearTimeout(timer);
        if (error) {
          reset();
          reject(error);
        } else {
          ready = true;
          resolve(result);
        }
      }
      function arm(ms) {
        clearTimeout(timer);
        timer = setTimeout(() => finish(new Error(ready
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
        direct ||= createRuntime();
        arm(ready ? inferenceMs : stallMs);
        direct({ kind, gpu, input }, progress).then(
          result => finish(null, result), error => finish(error)
        );
      }
      pending = finish;
      if (direct) return fallback();
      try {
        const starting = !worker;
        worker ||= makeWorker();
        let booted = !starting;
        const send = () => {
          try {
            worker.postMessage({ kind, gpu, input }, kind === "transcribe" ? [input.buffer] : []);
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
          else if (data.error) finish(new Error(data.error));
          else finish(null, data.result);
        };
        // Wait for startup before detaching PCM. A blocked worker can still
        // fall back to the in-page runtime with the original audio intact.
        arm(starting ? 5000 : ready ? inferenceMs : stallMs);
        if (booted) send();
      } catch {
        fallback();
      }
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
    async run(input, onProgress = () => {}) {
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
        if (/fetch|network|download|loading stalled|offline|import/i.test(err.message)) throw err;
        useGPU = false;
        onProgress({ phase: "fallback", gpu: false });
        return attempt(input, false, onProgress);
      }
    },
    cancel() {
      generation++;
      if (pending) pending(new DOMException("Cancelled", "AbortError"));
    },
    deactivate() {
      this.cancel();
      clearTimeout(idleTimer);
      idleTimer = setTimeout(reset, 60000);
    },
  };
}

export function modelError(err) {
  if (/stalled/.test(err.message)) return err.message;
  if (/fetch|network|download|offline|import|load failed/i.test(err.message)) {
    return "Could not download the local model. Check your connection and try again.";
  }
  return "The local model could not finish. Try again or use a shorter input.";
}
