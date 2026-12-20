import { control, reportError } from "../ui/metrics.js";

// Geometry lives in board-geometry.js; re-exported for existing callers.
export { corners, rectify } from "./board-geometry.js";

// Whiteboard telemetry. Listeners only observe the existing handlers and never
// read positions, pixels or key text beyond "is this an arrow key".
const TOOL = "whiteboard";
const clock = () => globalThis.performance?.now?.() ?? Date.now();

// One "board.corner_drag" per finished pointer gesture on a corner handle and
// one "board.corner_nudge" per focus visit that moved a corner with arrow keys.
export function watchCorners(handles) {
  try {
    handles.forEach((handle, index) => {
      let start = null,
        moved = false,
        nudges = 0;
      const end = () => {
        if (start === null) return;
        if (moved) control("board.corner_drag", { tool: TOOL, index, drag: true, drag_ms: clock() - start });
        start = null;
        moved = false;
      };
      handle.addEventListener("pointerdown", () => {
        start = clock();
        moved = false;
      });
      handle.addEventListener("pointermove", () => {
        if (start !== null) moved = true;
      });
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(type, end);
      handle.addEventListener("keydown", (e) => {
        if (typeof e.key === "string" && e.key.startsWith("Arrow")) nudges++;
      });
      handle.addEventListener("blur", () => {
        if (nudges) control("board.corner_nudge", { tool: TOOL, index, count: nudges });
        nudges = 0;
      });
    });
  } catch {}
}

// "board.finish" when a person picks Soften shadows (on: true) or Original color.
export function watchFinish(select) {
  try {
    select.addEventListener("change", () => control("board.finish", { tool: TOOL, on: select.value === "clean" }));
  } catch {}
}

// Report a straighten failure that happens outside a run (a finish change),
// with the original error. Runs already report their own failures.
export function boardFailed(err) {
  reportError("output", err, { tool: TOOL });
}
