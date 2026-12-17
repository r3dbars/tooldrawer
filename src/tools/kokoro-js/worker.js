import { createVoiceRuntime } from "./runtime.js";
import { synthesize, synthesizeInPage } from "./graph.js";

// The same pinned script can run on a worker or inside a workerless iPhone
// card. Keep the factory on its requesting script, never on the global object.
if (typeof document !== "undefined") {
  document.currentScript.createVoice = (progress, signal, assets) =>
    createVoiceRuntime((...args) => synthesizeInPage(...args, signal), progress, signal, assets);
} else {
  const run = createVoiceRuntime(synthesize, progress => self.postMessage({ progress }));
  self.onmessage = async ({ data }) => {
    try {
      const result = await run(data.input);
      self.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch (error) {
      self.postMessage({error: /download|fetch|load failed/i.test(error.message) ? "Download failed" : "Speech failed"});
    }
  };
  self.postMessage({ started: true });
}
