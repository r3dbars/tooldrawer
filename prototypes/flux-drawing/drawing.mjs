import { instrument } from "./worker.mjs";
import { previewReceiver } from "./preview.mjs";

function spawn(source) {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try { return new Worker(url); }
  finally { URL.revokeObjectURL(url); }
}

// One instance per inspected, cached local engine. A fit belongs to this exact
// script, including its compact package, even when two models share a revision.
export function createDrawing({ source, revision, spawnWorker = spawn }) {
  if (!revision || !source) throw Error("Inspect the local model first.");
  let instrumented, projection, active, sequence = 0;
  function cancel() { active?.abort(); }

  async function run({ prompt, width = 512, height = 512, canvas, signal, onStatus }, calibration) {
    signal?.throwIfAborted();
    cancel();
    const job = ++sequence;
    const life = active = new AbortController();
    const motion = canvas && globalThis.matchMedia?.("(prefers-reduced-motion: no-preference)");
    const canPaint = () => motion?.matches && !globalThis.document?.hidden;
    const preview = calibration ? { job, calibrate: true }
      : projection && canPaint() ? { job, enabled: true, projection } : undefined;
    let worker, fit;
    const display = new AbortController();
    function clear() {
      display.abort();
      if (canvas) {
        canvas.hidden = true;
        canvas.width = canvas.height = 0;
      }
    }
    // Clear synchronously on replacement, before the next job can paint.
    life.signal.addEventListener("abort", clear, { once: true });
    const abort = () => life.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      if (canvas) canvas.hidden = true;
      if (preview?.enabled) {
        const options = { signal: display.signal };
        motion.addEventListener("change", clear, options);
        globalThis.document?.addEventListener("visibilitychange", clear, options);
      }
      const receive = previewReceiver(job, frame => {
        if (!preview?.enabled || !canPaint()) return clear();
        if (frame.width !== width / 8 || frame.height !== height / 8) return;
        canvas.width = frame.width;
        canvas.height = frame.height;
        canvas.getContext("2d").putImageData(new ImageData(frame.rgba, frame.width, frame.height), 0, 0);
        canvas.hidden = false;
      }, display.signal);
      worker = spawnWorker(preview ? instrumented : source);
      const blob = await new Promise((resolve, reject) => {
        life.signal.addEventListener("abort", () => {
          worker.terminate();
          reject(life.signal.reason);
        }, { once: true });
        worker.onerror = worker.onmessageerror = () => reject(Error("Image worker failed."));
        worker.onmessage = ({ data }) => {
          if (life.signal.aborted || active !== life) return;
          if (data.type === "flux-calibration") {
            if (calibration && data.job === job) fit = data.projection;
            return;
          }
          try { if (receive(data)) return; }
          catch { clear(); return; } // A missing canvas context cannot break generation.
          if (data.error) return reject(Error(data.error));
          if (data.blob) return resolve(data.blob);
          if (data.status) {
            try { onStatus?.(data.status); }
            catch { /* Progress display is optional. */ }
          }
        };
        worker.postMessage({ action: "generate", delivery: "local", revision, prompt,
          width, height, retain: false, allowDownload: false, ...(preview && { preview }) });
      });
      life.signal.throwIfAborted();
      if (calibration) {
        if (!(fit instanceof Float32Array) || fit.length !== 99 ||
            !fit.every(Number.isFinite) || !fit.subarray(0, 96).some(Boolean))
          throw Error("No usable preview calibration.");
        projection = fit;
        return;
      }
      return blob;
    } finally {
      signal?.removeEventListener("abort", abort);
      if (!life.signal.aborted) {
        worker?.terminate();
        clear();
      }
      if (active === life) active = undefined;
    }
  }

  return {
    cancel,
    async calibrate(signal) {
      instrumented ??= instrument(source);
      await run({ signal, prompt: "A bright market stall with red apples, yellow bananas, green leaves and a blue sky" }, true);
    },
    generate(options) { return run(options, false); },
  };
}
