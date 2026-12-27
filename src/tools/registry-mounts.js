import { deviceSpeech } from "./device-speech.js";
import { mountDrawer } from "./studio.js";
import { createVoiceTool } from "./voice.js";
import { createTranscribeTool } from "./transcribe.js";

// How registry.js mounts tools in single-file builds: every tool module is in
// the bundle. Split website builds resolve this import to
// registry-mounts-lazy.js instead (scripts/build-html.mjs), which mounts
// nothing up front and loads each tool's module on first use. Keep the two
// files' exports the same.

// The panel factory a registry entry starts with.
export function mountFor(tool) {
  if (tool.id === "voice") return options => createVoiceTool({ ...options, deviceSpeech });
  if (tool.id === "transcribe") return createTranscribeTool;
  return (options) => mountDrawer(tool, options);
}
// Every mount is ready already.
export function loadTool() {
  return Promise.resolve();
}
