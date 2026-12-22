// The child process src/core/jobs.mjs starts. It loads the models, runs one
// job at a time and never writes to the server's stdout.
import { collect } from "./core/diagnostics.mjs";
import { releaseModelLocks } from "./core/model-lock.mjs";

const TOOLS = {
  speak: async () => (await import("./tools/speak.mjs")).speak,
  transcribe: async () => (await import("./tools/transcribe.mjs")).transcribe,
  cutout: async () => (await import("./tools/cutout.mjs")).cutout,
  "clean-audio": async () => (await import("./tools/clean-audio.mjs")).cleanAudio,
  upscale: async () => (await import("./tools/upscale.mjs")).upscale,
};

let controller;
const send = (message) => process.connected && process.send(message, () => {});

process.on("message", async ({ cancel, tool, options }) => {
  if (cancel) return controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const { result, error, notes } = await collect(async () => {
    const run = await TOOLS[tool]();
    return run({ ...options, signal, onProgress: (progress) => send({ progress }) });
  });
  send({ result, error, notes });
});

// Let the next run start its download at once if this one is stopped.
process.once("exit", releaseModelLocks);
process.once("SIGTERM", () => process.exit());
// The server is gone, however it ended.
process.on("disconnect", () => process.exit());
