import { packVoice } from "./voice-pcm.js";
import { installDelivery } from "./delivery.js";
import modelFiles from "./model-files.json" with { type: "json" };

// Keep this function self-contained. Its source is also the module worker's
// runtime, so an MCP resource needs no extra script URL or server round-trip.
function createRuntime(files, startTransfer, pack, compact, stats = {}) {
  let model;
  // Delivery adds download_ms, verify_ms, transfer_kb and mirror_fallback to
  // stats. Report them once, with load time and threads, on the ready event.
  const timing = (began, threads) => {
    const out = { load_ms: Math.round(performance.now() - began) };
    for (const key in stats) out[key] = typeof stats[key] === "number" ? Math.round(stats[key]) : stats[key];
    if (threads) out.threads = threads;
    return out;
  };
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
  async function load(kind, gpu, progress, began) {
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
    const importStart = performance.now();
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
    stats.import_ms = performance.now() - importStart;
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
    const initStart = performance.now();
    model = voice
      ? await lib.KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", options)
      : await lib.pipeline("automatic-speech-recognition", "onnx-community/moonshine-tiny-ONNX", options);
    stats.init_ms = performance.now() - initStart;
    flush();
    progress({ phase: "ready", gpu, ...timing(began, gpu ? 0 : wasm?.numThreads) });
  }

  return async ({ kind, gpu, input }, progress, current = () => true) => {
    if (kind === "voice" && input?.quick) {
      if (!model) {
        const began = performance.now();
        model = await compact(true).kitten(input.quick === "kitten08");
        progress({ phase: "ready", gpu: false, load_ms: Math.round(performance.now() - began) });
      }
      if (input.prepare || !current()) return {};
      return pack(await model(input.text, input.voice, current), 24000);
    }
    if (!model) {
      const began = performance.now();
      for (const key in stats) delete stats[key];
      // Overlap the selected weights with the library import on explicit Play.
      const release = kind === "voice" && input?.prepare && startTransfer
        ? startTransfer("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/" +
            (gpu ? "model.onnx" : "model_quantized.onnx"))
        : null;
      try { await load(kind, gpu, progress, began); }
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

export function makeWorker(compact) {
  const source = `const files = ${JSON.stringify(modelFiles)};
    const stats = {};
    const startTransfer = (${installDelivery.toString()})(files,self,stats);
    (${serve.toString()})((${createRuntime.toString()})(files,startTransfer,${packVoice.toString()},${compact?.toString() || "null"},stats));`;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    return new Worker(url, { type: "module", name: "ToolDrawer inference" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Sandboxed hosts can block blob workers. Install the same verified download
// path once per document, even when a cancelled job recreates the runtime.
let directTransfer;

export function directRuntime(compact) {
  if (self.crypto?.subtle) directTransfer ??= installDelivery(modelFiles, self);
  return createRuntime(modelFiles, directTransfer, packVoice, compact);
}
