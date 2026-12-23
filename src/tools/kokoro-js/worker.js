// Not the npm package kokoro-js. This folder speaks only in cards that cannot compile WebAssembly.
import { createVoiceRuntime } from "./runtime.js";
import { synthesize, synthesizeInPage } from "./graph.js";
import { recordError, wasRecorded } from "./telemetry.js";

// The same pinned script can run on a worker or inside a workerless iPhone
// card. Keep the factory on its requesting script, never on the global object.
// A card may pass a retry map (`assets`) and, to forward telemetry, `report`
// (see forward.js).
if (typeof document !== "undefined") {
  document.currentScript.createVoice = (progress, signal, assets, report, parts, early) =>
    createVoiceRuntime((...args) => synthesizeInPage(...args, signal), progress, signal, assets, report, parts, early);
} else {
  // A page that forwards telemetry sends `td: 1` with its request. Then each
  // record (see telemetry.js) arrives as its own {type:"td", ...} message, the
  // same shape engine-runtime.js uses, also when the worker later stalls or
  // crashes. Other pages see no change.
  let live = false;
  const report = record => { if (live) self.postMessage(record); };
  const run = createVoiceRuntime(synthesize, progress => self.postMessage({ progress }), undefined, undefined, report);
  self.onmessage = async ({ data }) => {
    if (data?.td === 1) live = true;
    try {
      const result = await run(data.input);
      self.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch (error) {
      // The page only sees a fixed message. Keep the original first.
      if (!wasRecorded(error)) recordError("worker", error);
      self.postMessage({error: /download|fetch|load failed/i.test(error.message) ? "Download failed" : "Speech failed"});
    }
  };
  self.postMessage({ started: true });
}
