// Reports how the analysis worker's models loaded. Runs on the page: the worker
// only posts notes with fixed names, and this turns them into load timelines
// and error reports. Never words, times, file names or browser messages.
import { modelTimer, reportError } from "../../ui/metrics.js";
import { ERROR_CODES, modelLabels } from "../../telemetry/vocab.js";

// The versions in /edit-video-runtime/. Transformers.js is built from one commit
// (scripts/edit-video-runtime.mjs) and this is the version that commit names.
const TRANSFORMERS = "@huggingface/transformers@4.4.0-next.1", ORT = "onnxruntime-web@1.31.1";
const SPEECH = "speech";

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
// Reporting never breaks a job: the helpers from metrics.js do not throw.
export function watchLoads(tool = "edit-video") {
  const TOOL = { tool };
  const loads = new Map(), warned = new Set();
  let ended = false, heard = false;
  function start(model) {
    // The checking models load after the transcriber. The run stays the transcriber's.
    const timer = modelTimer(MODEL_OF[model], { backend: "wasm", helper: model !== SPEECH, ...LABELS_OF[model] });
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
  start(SPEECH);
  return {
    // { model, stage, ms?, cache? } from a load, or { model, warning, name, code }
    // when browser storage failed and the job went on without it.
    note({ model, stage, ms, cache, warning, name, code } = {}) {
      if (ended || !known(MODEL_OF, model)) return;
      if (warning) {
        if (!["model_cache", "model_verify"].includes(warning)) return;
        const fixed = ERROR_CODES.includes(code) ? code : "cache_unavailable";
        // A full disk fails for every file. Say so once.
        if (warned.has(warning + fixed)) return;
        warned.add(warning + fixed);
        reportError(warning, { name, code: fixed }, { ...TOOL, model_id: MODEL_OF[model], backend: "wasm", fallback: true });
        return;
      }
      const load = loads.get(model) ?? start(model);
      if (!STEPS.includes(stage)) return;
      load.timer.mark(stage, { ...TOOL, ms, cache });
      if (stage === "ready") load.ready = true;
    },
    // The transcriber gave its first words.
    heard() {
      if (heard || ended) return;
      heard = true;
      loads.get(SPEECH).timer.mark("first_infer", TOOL);
    },
    // Reports the failure that ended the job, once, against the model it belongs to.
    fail(error) {
      if (ended) return;
      const stage = known(CODE_OF, error.stage) ? error.stage : "worker";
      if (!ERROR_CODES.includes(error.code)) error.code = CODE_OF[stage];
      const waiting = [...loads].findLast(([, load]) => !load.ready)?.[0];
      const model = known(MODEL_OF, error.model) ? error.model : waiting;
      const load = model && loads.get(model);
      if (load ? !load.ready : model && stage !== "model_infer") {
        (load ?? start(model)).timer.fail(error, stage, TOOL);
        loads.delete(model);
      } else reportError(stage, error, { ...TOOL, backend: "wasm", ...(model && { model_id: MODEL_OF[model] }) });
      // The drawer shows this error and must not report it again.
      Object.defineProperty(error, REPORTED, { value: true });
      close();
    },
    close,
  };
}
