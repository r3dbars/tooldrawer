// Reports how a video worker's models loaded, for Edit Video and Reframe Video.
// Runs on the page: the worker only posts notes with fixed names, and this turns
// them into load timelines and error reports. Never words, boxes, times, file
// names or browser messages.
import { modelTimer, reportError } from "../../ui/metrics.js";
import { ERROR_CODES, modelLabels } from "../../telemetry/vocab.js";

// The versions in /edit-video-runtime/. Transformers.js is built from one commit
// (scripts/edit-video-runtime.mjs) and this is the version that commit names.
const TRANSFORMERS = "@huggingface/transformers@4.4.0-next.1", ORT = "onnxruntime-web@1.31.1";

// The worker's name for each model, and what reports call it. The two sound
// preprocessors count towards the detector they feed. `model_rev` tells them apart.
export const MODEL_OF = {
  speech: "cohere", clarity: "filler", silero: "silero_vad", nemo80_vad_conv: "marblenet_vad", marble: "marblenet_vad",
  firered_conv: "firered_vad", fire: "firered_vad", sounds: "ced", speakers: "diarize",
};
export const LABELS_OF = {
  speech: modelLabels("onnx-community/cohere-transcribe-2.0-nano-ONNX", "q4", TRANSFORMERS),
  clarity: modelLabels("ark-tech/filler-detector-coreml", "fp32", ORT),
  silero: modelLabels("istupakov/silero-vad-onnx", "fp32", ORT),
  nemo80_vad_conv: modelLabels("onnx-asr", "fp32", ORT),
  marble: modelLabels("istupakov/marblenet-vad-onnx", "fp32", ORT),
  firered_conv: modelLabels("onnx-asr", "fp32", ORT),
  fire: modelLabels("istupakov/firered-vad-onnx", "fp32", ORT),
  sounds: modelLabels("mispeech/ced-tiny", "q8", ORT),
  speakers: modelLabels("onnx-community/pyannote-segmentation-3.0", "fp32", ORT),
};

const CODE_OF = {
  model_fetch: "fetch_failed", model_session: "session_failed", model_infer: "inference_failed", worker: "worker_failed",
};
const STEPS = ["fetch_start", "cache_hit", "cache_miss", "fetch_done", "session_created", "ready", "first_infer"];
const REPORTED = Symbol.for("td.reported");
const known = (list, value) => typeof value === "string" && Object.hasOwn(list, value);

// One job's reports. A worker lives for one job, so every load is a cold one.
// `main` is the model that is most of the download. The run stays with it, and
// its load starts with the job. The others are its helpers, and each load starts
// with the first note about it.
// Reporting never breaks a job: the helpers from metrics.js do not throw.
export function watchLoads(tool = "edit-video", { main = "speech", models = MODEL_OF, labels = LABELS_OF } = {}) {
  const TOOL = { tool };
  const loads = new Map(), warned = new Set();
  let ended = false, worked = false;
  function start(model) {
    const timer = modelTimer(models[model], { backend: "wasm", helper: model !== main, ...labels[model] });
    const load = { timer, ready: false };
    timer.mark("start", TOOL);
    loads.set(model, load);
    return load;
  }
  // Loads that will never finish because the job is over.
  function close() {
    ended = true;
    for (const { timer, ready } of loads.values()) if (!ready) timer.mark("cancelled", TOOL);
  }
  // Blames the model the error names, else the one that was still loading.
  function report(error, extra) {
    // An error with no stage came from reading the video, not from a model.
    const stage = known(CODE_OF, error?.stage) ? error.stage : error?.plain ? "input_decode" : "worker";
    if (stage === "input_decode") return reportError(stage, error, { ...TOOL, ...extra });
    // A copy, because this can be the browser's own error, whose code is read-only.
    const told = ERROR_CODES.includes(error?.code) ? error : { name: error?.name, code: CODE_OF[stage], status: error?.status };
    const waiting = [...loads].findLast(([, load]) => !load.ready)?.[0];
    const model = known(models, error?.model) ? error.model : waiting, load = model && loads.get(model);
    if (load ? !load.ready : model && stage !== "model_infer") {
      (load ?? start(model)).timer.fail(told, stage, { ...TOOL, ...extra });
      loads.delete(model);
    } else reportError(stage, told, { ...TOOL, backend: "wasm", ...extra, ...(model && { model_id: models[model] }) });
  }
  start(main);
  return {
    // { model, stage, ms?, cache? } from a load, or { model, warning, name, code }
    // when browser storage failed and the job went on without it. The stage "start"
    // says that a helper is about to start.
    note({ model, stage, ms, cache, warning, name, code } = {}) {
      if (ended || !known(models, model)) return;
      if (warning) {
        if (!["model_cache", "model_verify"].includes(warning)) return;
        const fixed = ERROR_CODES.includes(code) ? code : "cache_unavailable";
        // A full disk fails for every file. Say so once.
        if (warned.has(warning + fixed)) return;
        warned.add(warning + fixed);
        reportError(warning, { name, code: fixed }, { ...TOOL, model_id: models[model], backend: "wasm", fallback: true });
        return;
      }
      const load = loads.get(model) ?? start(model);
      if (!STEPS.includes(stage)) return;
      load.timer.mark(stage, { ...TOOL, ms, cache });
      if (stage === "ready") load.ready = true;
    },
    // The main model gave its first words or looked at its first picture.
    firstResult() {
      if (worked || ended) return;
      worked = true;
      loads.get(main)?.timer.mark("first_infer", TOOL);
    },
    // A step the job can do without failed, and the job goes on.
    skipped(error) {
      if (!ended) report(error, { fallback: true });
    },
    // Reports the failure that ended the job, once, against the model it belongs to.
    fail(error) {
      if (ended) return;
      report(error);
      // The drawer shows this error and must not report it again.
      try { Object.defineProperty(error, REPORTED, { value: true }); } catch {}
      close();
    },
    close,
  };
}
