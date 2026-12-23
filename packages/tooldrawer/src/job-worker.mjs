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
  "edit-video": async () => (await import("./tools/edit-video.mjs")).editVideo,
  "add-captions": async () => (await import("./tools/edit-video.mjs")).addCaptions,
  "reframe-video": async () => (await import("./tools/reframe-video.mjs")).reframeVideo,
  "find-moments": async () => (await import("./tools/find-moments.mjs")).findMoments,
  "identify-speakers": async () => (await import("./tools/identify-speakers.mjs")).identifySpeakers,
  "remove-music": async () => (await import("./tools/remove-music.mjs")).removeMusic,
  batch: async () => (await import("./core/batch.mjs")).runBatch,
};
// The video and long-running media tools spawn child processes or hold model
// sessions. Ending this process without telling them can leave browsers, ffmpeg
// or temporary files behind. A batch can include them.
const CLEANS_UP = new Set([
  "add-captions", "edit-video", "reframe-video",
  "find-moments", "identify-speakers", "remove-music", "batch",
]);
const CLEAN_UP_MS = 3000;

let controller, running, leaving = false;
const send = (message) => process.connected && process.send(message, () => {});

process.on("message", async ({ cancel, tool, options }) => {
  if (cancel) return controller?.abort();
  controller = new AbortController();
  running = tool;
  const { signal } = controller;
  const { result, error, notes } = await collect(async () => {
    const run = await TOOLS[tool]();
    return run({ ...options, signal, onProgress: (progress) => send({ progress }) });
  });
  running = undefined;
  if (leaving) process.exit();
  send({ result, error, notes });
});

// Leave now, or after a job that has to clean up has stopped.
function leave() {
  if (leaving) return;
  if (!CLEANS_UP.has(running)) process.exit();
  leaving = true;
  controller.abort();
  setTimeout(() => process.exit(), CLEAN_UP_MS);
}

// Let the next run start its download at once if this one is stopped.
process.once("exit", releaseModelLocks);
process.on("SIGTERM", leave);
// The server is gone, however it ended.
process.on("disconnect", leave);
