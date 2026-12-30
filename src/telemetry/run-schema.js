import { ACTIVE_RUN_STAGES, NAV_TYPES, RUN_MARK_STAGES } from "./vocab.js";

// Keep the browser allowlist small even on pages without the tool picker.
// Tested against the collector's live catalog in telemetry-run-interrupted.
export const REPORTABLE_TOOLS = ["home", "voice", "transcribe", "clean-audio", "cutout", "upscale",
  "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"];
const tools = new Set(REPORTABLE_TOOLS);

// The Image Generator is named only in website builds that include it (src/tools/registry.js).
export const reportableTool = (id, panel) => tools.has(id) ||
  (((typeof __FLUX_DEV__ !== "undefined" && __FLUX_DEV__) ||
    (typeof __FLUX_BETA__ !== "undefined" && __FLUX_BETA__)) && !panel && id === "generate-image");

// Only a website can recover a note from tab storage. A run may end while
// reading or decoding input, but neither step is an active-run milestone.
export function validRunFields(event, action, stage, panel) {
  if ((event === "run_hidden" || event === "run_closed") && !ACTIVE_RUN_STAGES.includes(action)) return false;
  if (event === "run_interrupted" && (panel || !NAV_TYPES.includes(action))) return false;
  if (stage !== undefined && !RUN_MARK_STAGES.includes(stage)) return false;
  if (stage !== "read" && stage !== "decode") return true;
  return event === "run_finished" && (action === "failed" || action === "timeout" || action === "cancelled");
}
