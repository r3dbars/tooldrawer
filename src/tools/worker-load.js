// One model session per media worker. Keep the timer on the page so the run,
// first value and model stages share the same load ID in both builds.
import { modelTimer } from "../ui/metrics.js";
import { markReported } from "../telemetry/reported.js";
import { classifyError } from "../telemetry/vocab.js";
import { FIND_MOMENTS_MODEL_LABELS } from "./find-moments/assets.js";
import { IDENTIFY_SPEAKERS_MODEL_LABELS } from "./identify-speakers/assets.js";
import { REMOVE_MUSIC_MODEL_LABELS } from "./remove-music/assets.js";

const models = {
  "find-moments": ["tinyclip", FIND_MOMENTS_MODEL_LABELS],
  "identify-speakers": ["nemotron_diarize", IDENTIFY_SPEAKERS_MODEL_LABELS],
  "remove-music": ["scnet", REMOVE_MUSIC_MODEL_LABELS],
};
const stages = ["model_fetch", "model_cache", "model_verify", "model_decode", "model_session"];

export function workerLoad(tool, signal) {
  const [model, labels] = models[tool];
  const timer = modelTimer(model, { backend: "wasm", ...labels });
  const mark = stage => timer.mark(stage, { tool });
  let fetching = false, missed = false, ready = false, closed = false;
  mark("start");

  function close() {
    if (closed) return;
    if (!ready) mark("cancelled");
    closed = true;
    signal.removeEventListener("abort", close);
  }
  signal.addEventListener("abort", close, { once: true });

  return {
    // A miss on any file makes this a download. Wait for all files before
    // calling it a hit, since the graph and weights may arrive in either order.
    fetching(downloading) {
      if (!fetching) mark("fetch_start");
      fetching = true;
      if (downloading) missed = true;
    },
    fetched() {
      if (fetching) mark(missed ? "cache_miss" : "cache_hit");
      mark("fetch_done");
    },
    ready() {
      if (ready || closed) return;
      ready = true;
      mark("session_created");
      mark("ready");
    },
    firstInfer() {
      if (!ready || closed) return;
      mark("first_infer");
      close();
    },
    fail(error) {
      if (closed || ready) return false;
      // A disconnected fetch may carry only the browser's message. Classify it
      // locally before stripping that message, even for detailed reports.
      const { name, status, stage } = error ?? {};
      const code = stage === "model_fetch" ? classifyError(error) : error?.code;
      timer.fail({ name, code, status }, stages.includes(stage) ? stage : "worker", { tool });
      markReported(error);
      close();
      return true;
    },
    close,
  };
}
