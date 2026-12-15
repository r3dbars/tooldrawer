import {workflowModels} from "./workflow-models.js";
import {compactWorker} from "./compact-worker.js";
import { installDelivery } from "./delivery.js";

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

function inference(model, join) {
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
          const windowWords = [];
          for (const {
            text,
            timestamp: [s, e],
          } of chunks) {
            if (s == null || !text.trim()) continue;
            const start = first / 16000 + s,
              end = Math.min(input.length / 16000, first / 16000 + Math.max(s + 0.04, e ?? s + 0.4));
            if (end > start) windowWords.push({ start, end, text: text.trim() });
          }
          join(words, windowWords, i / 16000);
        }
        self.postMessage({ result: words });
      }
    } catch (e) {
      self.postMessage({ errorName: e.name, error: e.message || "The local model stopped." });
    }
  };
}
// Reuse the immutable script, but give each job its own cancellable worker.
const scripts = new Map();
function workerScript(type, models) {
  if (["handwriting","translate-subtitles","speaker-turns"].includes(type))
    return new Blob(["(",workflowModels.toString(),")()"],{type:"text/javascript"});
  if (type !== "speech" && type !== "cutout") {
    return new Blob(["(", compactWorker.toString(), ")()"], { type: "text/javascript" });
  }
  const key = type === "cutout" ? "ormbg-ONNX" : "whisper-tiny.en";
  if (!scripts.has(key)) {
    const entry = models[key];
    const model = entry.repo || "onnx-community/" + key;
    const script = `(${installDelivery.toString()})(${JSON.stringify({ [key]: entry })}, self);
      (${inference.toString()})(${JSON.stringify(model)}, ${joinWindow.toString()});`;
    scripts.set(key, new Blob([script], { type: "text/javascript" }));
  }
  return scripts.get(key);
}

export function executionBlocked(error) {
  return error?.name === "SecurityError" || error?.name === "CompileError" ||
    /content security policy|wasm-unsafe-eval|webassembly.*(?:disallowed|blocked|disabled)/i.test(error?.message ?? error);
}

export async function infer(ctx, type, input) {
  ctx.signal.throwIfAborted();
  const models = type === "speech" || type === "cutout"
    ? (await import("./model-manifest.js")).models : null;
  ctx.signal.throwIfAborted();
  const source = URL.createObjectURL(workerScript(type, models));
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
    worker.onerror = event => {
      event.preventDefault();
      reject(new DOMException("Local model blocked.", "SecurityError"));
    };
    worker.onmessage = ({ data }) => {
      if (data.error) reject(Object.assign(new Error(data.error), { name: data.errorName || "Error" }));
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
