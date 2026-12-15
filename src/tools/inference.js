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
    if (b.start < boundary - 1.18) continue;
    let bLower;
    for (let i = words.length - 1; i >= 0; i--) {
      const a = words[i];
      if (a.start < boundary - 1) break;
      const delta = Math.abs(a.start - b.start);
      if (delta > 0.18 || (a.text !== b.text && a.text.toLowerCase() !== (bLower ??= b.text.toLowerCase()))) continue;
      const score = delta + Math.abs(boundary - (a.start + b.start) / 2);
      if (score < best) { best = score; left = i; right = j; }
    }
  }
  if (left !== undefined) {
    words.length = left;
    for (let k = right; k < windowWords.length; k++) words.push(windowWords[k]);
  } else {
    while (words.length && words[words.length - 1].start >= boundary) words.pop();
    for (const w of windowWords) if (w.start >= boundary) words.push(w);
  }
}

function inference(model, join) {
  const post = m => self.postMessage(m);
  self.onmessage = async ({ data: { type, input } }) => {
    try {
      const { env, pipeline } = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1");
      env.allowLocalModels = false;
      env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? 2 : 1;
      const photo = type === "cutout";
      const sizes = new Map();
      let total = 0, lastMb = 0;
      const pipe = await pipeline(
        photo ? "background-removal" : "automatic-speech-recognition",
        model,
        {
          device: "wasm",
          dtype: "q8",
          progress_callback(p) {
            if (p.status === "progress" && p.loaded) {
              const d = p.loaded - (sizes.get(p.file) || 0);
              if (d > 0) {
                sizes.set(p.file, p.loaded);
                const mb = Math.ceil((total += d) / 1e6);
                if (mb !== lastMb) post({ status: "Loading model · " + (lastMb = mb) + " MB" });
              }
            }
          },
        },
      );
      if (photo) {
        post({ status: "Separating subject…" });
        const [image] = await pipe([input]);
        post({ result: await image.toBlob("image/png") });
      } else {
        const words = [], sr = 16000;
        // Overlap windows so a word spanning a boundary is heard on both sides.
        for (let i = 0; i < input.length; i += sr * 24) {
          post({ status: "Listening for words…", fraction: i / input.length });
          const first = Math.max(0, i - 2 * sr),
            last = Math.min(input.length, i + 26 * sr);
          const { chunks } = await pipe(input.subarray(first, last), { return_timestamps: "word" });
          const windowWords = [];
          for (const {
            text,
            timestamp: [s, e],
          } of chunks) {
            const trimmed = s == null ? "" : text.trim();
            if (!trimmed) continue;
            const start = first / sr + s,
              end = Math.min(input.length / sr, first / sr + Math.max(s + 0.04, e ?? s + 0.4));
            if (end > start) windowWords.push({ start, end, text: trimmed });
          }
          join(words, windowWords, i / sr);
        }
        post({ result: words });
      }
    } catch (e) {
      post({ errorName: e.name, error: e.message || "The local model stopped." });
    }
  };
}
// Reuse the immutable script, but give each job its own cancellable worker.
const scripts = new Map();
const cached = (k, f) => scripts.get(k) ?? scripts.set(k, new Blob(f(), { type: "text/javascript" })).get(k);

function workerScript(type, key, models) {
  if (["handwriting", "translate-subtitles", "speaker-turns"].includes(type))
    return cached("wf", () => ["(", workflowModels.toString(), ")()"]);
  if (!key) return cached("cp", () => ["(", compactWorker.toString(), ")()"]);
  return cached(key, () => {
    const entry = models[key];
    return [`(${installDelivery.toString()})(${JSON.stringify({ [key]: entry })}, self);
      (${inference.toString()})(${JSON.stringify(entry.repo || "onnx-community/" + key)}, ${joinWindow.toString()});`];
  });
}

export function executionBlocked(error) {
  return error?.name === "SecurityError" || error?.name === "CompileError" ||
    /content security policy|wasm-unsafe-eval|webassembly.*(?:disallowed|blocked|disabled)/i.test(error?.message ?? error);
}

export async function infer(ctx, type, input) {
  const sig = ctx.signal;
  sig.throwIfAborted();
  const key = type === "cutout" ? "ormbg-ONNX" : type === "speech" ? "whisper-tiny.en" : "";
  const models = key && !scripts.has(key) ? (await import("./model-manifest.js")).models : null;
  sig.throwIfAborted();
  const source = URL.createObjectURL(workerScript(type, key, models));
  let worker;
  try {
    worker = new Worker(source, { type: "module" });
  } finally {
    URL.revokeObjectURL(source);
  }
  let timer, abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(sig.reason);
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => reject(new Error("The model stopped responding. Check your connection and retry.")),
        120000,
      );
    };
    sig.addEventListener("abort", abort, { once: true });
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
    // Transfer owned buffers where callers do not retain them after infer().
    // Note: erase retains input.rgb for final compositing, so only mask transfers.
    if (type === "speech" && input.byteLength !== input.buffer.byteLength) input = input.slice();
    const r = input?.rgb, m = input?.mask;
    const buf = type === "speech" ? input
      : type === "trace" || type === "upscale" ? r
      : type === "erase" && m?.buffer !== r?.buffer ? m : 0;
    const b = buf?.buffer;
    worker.postMessage({ type, input }, b instanceof ArrayBuffer && buf.byteLength === b.byteLength ? [b] : []);
  }).finally(() => {
    clearTimeout(timer);
    sig.removeEventListener("abort", abort);
    worker.terminate();
  });
}
