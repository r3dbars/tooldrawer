import { createSpeechRuntime } from "./runtime.js";
import { recordError, wasRecorded } from "../kokoro-js/telemetry.js";

// The same pinned script runs as a blob Worker or inside a workerless iPhone
// card, like the Kokoro one (src/tools/kokoro-js/worker.js). Keep the factory
// on its requesting script, never on the global object.
if (typeof document !== "undefined") {
  document.currentScript.createSpeech = (progress, signal, assets, report) =>
    createSpeechRuntime(true, progress, signal, assets, report);
} else {
  // Telemetry records go out only to a page that asks with `td: 1`.
  let live = false;
  const report = record => { if (live) self.postMessage(record); };
  // A worker lives for one engine. Its signal never aborts (the page
  // terminates it instead), but it lets downloads stream with MB progress.
  const run = createSpeechRuntime(false, progress => self.postMessage({ progress }), new AbortController().signal, undefined, report);
  self.onmessage = async ({ data }) => {
    if (data?.td === 1) live = true;
    try {
      self.postMessage({ result: await run(data.input) });
    } catch (error) {
      // The page only sees a fixed message. Keep the original first.
      if (!wasRecorded(error)) recordError("worker", error, "moonshine", { backend: "javascript" });
      self.postMessage({ error: /download|fetch|load failed/i.test(error.message) ? "Download failed" : "Transcription failed" });
    }
  };
  self.postMessage({ started: true });
}
