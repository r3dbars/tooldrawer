// Reports how the analysis worker's models loaded. Runs on the page: the worker
// only posts notes with fixed names, and this turns them into load timelines and
// error reports. Never boxes, times, file names or browser messages.
import { modelTimer, reportError } from "../../ui/metrics.js";
import { gpuReason } from "../../telemetry/fallback.js";
import { ERROR_CODES, modelLabels } from "../../telemetry/vocab.js";

const ORT = "onnxruntime-web@1.31.1", TOOL = { tool: "reframe-video" };
// Every video needs all three picture models. This one is most of the download.
const MAIN = "dfine";

// The worker's name for each model, and what reports call it. Names missing from
// MODEL_IDS in vocab.js are sent as "other".
export const MODEL_OF = { leanscene: "leanscene", yunet: "yunet", dfine: "dfine", "lr-asd": "lr-asd", silero: "silero_vad" };
export const LABELS_OF = {
  leanscene: modelLabels("lucasjacks0n/LeanScene", "fp32", ORT),
  yunet: modelLabels("pollen-robotics/face_detection_yunet_2026may", "fp32", ORT),
  dfine: modelLabels("onnx-community/dfine-nano-coco-ONNX", "fp32", ORT),
  "lr-asd": modelLabels("saracen9/lr-asd-talkset", "fp32", ORT),
  silero: modelLabels("istupakov/silero-vad-onnx", "fp32", ORT),
};

const CODE_OF = {
  model_fetch: "fetch_failed", model_session: "session_failed", model_infer: "inference_failed", worker: "worker_failed",
};
const STEPS = ["fetch_start", "cache_hit", "cache_miss", "fetch_done", "session_created", "ready", "first_infer"];
const RUNS_ON = ["webgpu", "wasm"];
const REPORTED = Symbol.for("td.reported");
const known = (list, value) => typeof value === "string" && Object.hasOwn(list, value);

// One job's reports. A worker lives for one job, so every load is a cold one. Two
// workers may tell about the same model: it is one load, and each step counts once.
// Reporting never breaks a job: the helpers from metrics.js do not throw.
export function watchLoads() {
  const loads = new Map(), warned = new Set(), left = new Set();
  let ended = false, seen = false;
  function start(model) {
    const timer = modelTimer(MODEL_OF[model], { backend: "wasm", helper: model !== MAIN, ...LABELS_OF[model] });
    const load = { timer, ready: false, backend: "wasm", told: new Set() };
    timer.mark("start", TOOL);
    loads.set(model, load);
    return load;
  }
  // Loads that will never finish because their workers are gone.
  function drop() {
    for (const { timer, ready } of loads.values()) if (!ready) timer.mark("cancelled", TOOL);
    loads.clear();
  }
  function close() {
    if (ended) return;
    ended = true;
    drop();
  }
  // The graphics card failed this model, and the worker went on with the processor.
  function leftGpu(model, name, code) {
    const load = loads.get(model) ?? start(model), told = { name, code: ERROR_CODES.includes(code) ? code : "webgpu_unavailable" };
    if (load.backend === "wasm" && load.moved) return;
    load.moved = true;
    load.backend = "wasm";
    left.add(told.code);
    if (!load.ready) load.timer.mark("fallback", { ...TOOL, backend: "wasm", attempt: 2, fallback: true, fallback_reason: gpuReason(told.code) });
    reportError(load.ready ? "model_infer" : "model_session", told, { ...TOOL, model_id: MODEL_OF[model], backend: "webgpu", fallback: true });
  }
  function report(error, extra) {
    // An error with no stage came from reading the video, not from a model.
    const stage = known(CODE_OF, error?.stage) ? error.stage : error?.plain ? "input_decode" : "worker";
    if (stage === "input_decode") return reportError(stage, error, { ...TOOL, ...extra });
    // Never mutate caught errors (DOMException.code is read-only) or stamp our code onto third-party messages.
    const told = ERROR_CODES.includes(error?.code) ? error : { name: error?.name, code: CODE_OF[stage], status: error?.status };
    const waiting = [...loads].findLast(([, load]) => !load.ready)?.[0];
    const model = known(MODEL_OF, error?.model) ? error.model : waiting, load = model && loads.get(model);
    if (load ? !load.ready : model && stage !== "model_infer") {
      (load ?? start(model)).timer.fail(told, stage, { ...TOOL, ...extra });
      loads.delete(model);
    } else reportError(stage, told, { ...TOOL, backend: load?.backend ?? "wasm", ...extra, ...(model && { model_id: MODEL_OF[model] }) });
  }
  start(MAIN);
  return {
    // { model, stage, ms?, cache?, backend? } from a load, or { model, warning, name,
    // code } when browser storage or the graphics card failed and the job went on
    // without it.
    note({ model, stage, ms, cache, backend, warning, name, code } = {}) {
      if (ended || !known(MODEL_OF, model)) return;
      if (warning) {
        if (warning === "gpu") return leftGpu(model, name, code);
        if (!["model_cache", "model_verify"].includes(warning)) return;
        const fixed = ERROR_CODES.includes(code) ? code : "cache_unavailable";
        // A full disk fails for every file. Say so once.
        if (warned.has(warning + fixed)) return;
        warned.add(warning + fixed);
        reportError(warning, { name, code: fixed }, { ...TOOL, model_id: MODEL_OF[model], backend: "wasm", fallback: true });
        return;
      }
      if (!STEPS.includes(stage)) return;
      const load = loads.get(model) ?? start(model), { told } = load;
      // One worker may have downloaded what the other then found saved.
      if (told.has(stage) || stage === "cache_hit" && told.has("cache_miss")) return;
      told.add(stage);
      if (RUNS_ON.includes(backend)) load.backend = backend;
      load.timer.mark(stage, { ...TOOL, ms, cache: told.has("cache_miss") && typeof cache === "boolean" ? false : cache, backend: load.backend });
      if (stage === "ready") load.ready = true;
    },
    // This try failed, and the job starts again in one worker on the processor.
    // When a lost graphics card is why, leftGpu() has reported that already.
    retry(error) {
      if (ended) return;
      if (!left.has(error?.code)) report(error, { fallback: true });
      drop();
      start(MAIN);
    },
    // The first picture has been looked at.
    seen() {
      if (seen || ended) return;
      seen = true;
      loads.get(MAIN)?.timer.mark("first_infer", TOOL);
    },
    // The speaker check failed and the job goes on without it.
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
