// The page's side of the analysis. Each call gets a worker of its own, ended
// when the job finishes, fails or is cancelled. That frees over a gigabyte of
// model memory before the preview and the export need it.
import { assetBase } from "../asset-base.js";
import { watchLoads } from "./loads.js";

const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);

// A chat panel lives on another origin, which may not start our worker file
// directly but may import it. The same small starter works on the website.
function startWorker() {
  const entry = (assetBase || location.origin) + "/edit-video-runtime/worker.js" + build;
  const url = URL.createObjectURL(new Blob(["import " + JSON.stringify(entry) + ";"], { type: "text/javascript" }));
  try {
    return new Worker(url, { type: "module", name: "ToolDrawer video analysis" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

const failed = (message, fields) => Object.assign(new Error(message), fields);

// pcm: mono 16 kHz Float32Array. It is copied, so the caller keeps its own.
// post receives, in order:
//   { type: "progress", fraction, label, transfer? }  transfer is { received, total } in bytes, only while downloading
//   { type: "words", words, fraction }                newly read words, with their times
// Resolves to { words } for captions or { pieces, held } for edits. Rejects with
// signal.reason on cancel, else an error whose message can be shown as it is.
export async function analyze(pcm, post, signal, { wordsOnly = false, preloadOnly = false, held } = {}) {
  signal?.throwIfAborted();
  const worker = startWorker(), loads = watchLoads(wordsOnly ? "add-captions" : "edit-video");
  let cancel;
  try {
    return await new Promise((resolve, stop) => {
      cancel = () => stop(signal.reason);
      // Our own failures are reported here. Anything else is not the models' fault.
      const reject = (error) => {
        try { loads.fail(error); } finally { stop(error); }
      };
      signal?.addEventListener("abort", cancel, { once: true });
      let heard = false;
      worker.onmessage = ({ data }) => {
        if (signal?.aborted) return;
        heard = true;
        if (data.load) return loads.note(data.load);
        if (data.failure) {
          const { message, detail, ...fields } = data.failure;
          return reject(failed(message, { ...fields, cause: detail }));
        }
        if (data.result) {
          if (preloadOnly) loads.note({ model: "speech", stage: "ready" });
          return resolve(data.result);
        }
        if (data.message?.type === "words" && data.message.words?.length) loads.heard();
        try {
          post(data.message);
        } catch (error) {
          stop(error);
        }
      };
      worker.onerror = (event) => {
        event.preventDefault?.();
        reject(heard
          ? failed("The analysis stopped early. Close other tabs or try a shorter video.", { stage: "worker", code: "worker_crashed" })
          : failed("Could not load the video editor. Check your connection and try again.", { stage: "worker", code: "worker_failed" }));
      };
      worker.onmessageerror = () => reject(failed("Could not read the result. Try again.", { stage: "worker", code: "worker_failed" }));
      if (preloadOnly) worker.postMessage({ preloadOnly });
      else if (held?.size) worker.postMessage({ pcm, wordsOnly, held }, Array.from(held.values(), bytes => bytes.buffer));
      else worker.postMessage(wordsOnly ? { pcm, wordsOnly } : { pcm });
    });
  } finally {
    signal?.removeEventListener("abort", cancel);
    worker.terminate();
    loads.close();
  }
}
