import { installDelivery } from "./delivery.js";
import models from "./model-files.json" with { type: "json" };

// Keep compute off the UI thread. Destroy the entire model on cancellation.
function inference(model) {
  self.onmessage = async ({ data: { type, input } }) => {
    try {
      const url = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1";
      const { env, pipeline } = await import(url);
      env.allowLocalModels = false;
      env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? 2 : 1;
      const photo = type === "cutout";
      const sizes = new Map();
      const pipe = await pipeline(
        photo ? "background-removal" : "automatic-speech-recognition",
        model,
        {
          device: "wasm",
          dtype: "q8",
          progress_callback(p) {
            if (p.status === "progress" && p.loaded) {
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
      if (photo) {
        self.postMessage({ status: "Separating subject…" });
        const [image] = await pipe([input]);
        self.postMessage({ result: await image.toBlob("image/png") });
      } else {
        const words = [];
        // Overlap windows so a word spanning a boundary is heard on both sides.
        for (let i = 0; i < input.length; i += 16000 * 24) {
          self.postMessage({ status: "Listening for words…", fraction: i / input.length });
          const first = Math.max(0, i - 32000),
            last = Math.min(input.length, i + 26 * 16000);
          const { chunks } = await pipe(input.subarray(first, last), { return_timestamps: "word" });
          for (const {
            text,
            timestamp: [s, e],
          } of chunks) {
            if (s == null || !text.trim()) continue;
            const start = first / 16000 + s,
              end = Math.min(input.length / 16000, first / 16000 + Math.max(s + 0.04, e ?? s + 0.4));
            if (start >= i / 16000 && start < i / 16000 + 24 && end > start)
              words.push({ start, end, text: text.trim() });
          }
        }
        self.postMessage({ result: words });
      }
    } catch (e) {
      self.postMessage({ error: e.message || "The local model stopped." });
    }
  };
}
// Reuse the immutable script, but give each job its own cancellable worker.
const scripts = new Map();
function workerScript(type) {
  const key = type === "cutout" ? "ormbg-ONNX" : "whisper-tiny.en";
  if (!scripts.has(key)) {
    const entry = models[key];
    const model = entry.repo || "onnx-community/" + key;
    const script = `(${installDelivery.toString()})(${JSON.stringify({ [key]: entry })}, self);
      (${inference.toString()})(${JSON.stringify(model)});`;
    scripts.set(key, new Blob([script], { type: "text/javascript" }));
  }
  return scripts.get(key);
}

export function infer(ctx, type, input) {
  ctx.signal.throwIfAborted();
  const source = URL.createObjectURL(workerScript(type));
  let worker;
  try {
    worker = new Worker(source, { type: "module" });
  } finally {
    URL.revokeObjectURL(source);
  }
  let timer, abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(ctx.signal.reason);
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => reject(new Error("The model stopped responding. Check your connection and retry.")),
        120000,
      );
    };
    ctx.signal.addEventListener("abort", abort, { once: true });
    worker.onerror = () => reject(new Error("Local model blocked. Open this tool on the website and retry."));
    worker.onmessage = ({ data }) => {
      if (data.error) reject(new Error(data.error));
      else if (data.status) {
        ctx.status(data.status, data.fraction);
        arm();
      } else resolve(data.result);
    };
    arm();
    // Speech callers hand off an owned PCM array. A subview can share other audio.
    if (type === "speech" && input.byteLength !== input.buffer.byteLength)
      input = input.slice();
    const transfer = type === "speech" && input.buffer instanceof ArrayBuffer;
    worker.postMessage({ type, input }, transfer ? [input.buffer] : []);
  }).finally(() => {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", abort);
    worker.terminate();
  });
}
