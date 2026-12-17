// Every allowed `control` label, merged from per-area lists so each area can
// change its own list without touching the others.
import voice from "./voice.js";
import transcribe from "./transcribe.js";
import clean_audio from "./clean_audio.js";
import player from "./player.js";
import studio from "./studio.js";
import vision from "./vision.js";
import photos from "./photos.js";
import documents from "./documents.js";
import board from "./board.js";
import text_tools from "./text_tools.js";
import table_tools from "./table_tools.js";
import image_tools from "./image_tools.js";
import workflow from "./workflow.js";
import video from "./video.js";
import delivery from "./delivery.js";
import app from "./app.js";
import panel from "./panel.js";
import host from "./host.js";
import home from "./home.js";
import library from "./library.js";
import atelier from "./atelier.js";
import extras from "./extras.js";
import diagnostics from "./diagnostics.js";

const areas = { voice, transcribe, clean_audio, player, studio, vision, photos, documents, board, text_tools,
  table_tools, image_tools, workflow, video, delivery, app, panel, host, home, library, atelier, extras, diagnostics };

// A malformed label is left out rather than thrown, because this module loads
// in the Worker and in every page. tests/telemetry-schema.test.mjs fails on
// any entry in INVALID_CONTROLS.
export const CONTROL_LABEL = /^[a-z][a-z0-9_]*\.[a-z0-9_.]{1,60}$/;
const all = new Set();
export const INVALID_CONTROLS = [];
for (const [area, list] of Object.entries(areas)) {
  for (const id of Array.isArray(list) ? list : []) {
    if (typeof id !== "string" || !CONTROL_LABEL.test(id) || !id.startsWith(area + ".") || id.length > 63) {
      INVALID_CONTROLS.push(area + ":" + String(id).slice(0, 80));
      continue;
    }
    all.add(id);
  }
  if (!Array.isArray(list)) INVALID_CONTROLS.push(area + ":not a list");
}
export const CONTROL_AREAS = Object.keys(areas);
export const CONTROLS = [...all];
export const CONTROL_SET = all;
