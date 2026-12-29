// The child process src/core/jobs.mjs starts. It loads the models, runs one
// job at a time and never writes to the server's stdout.
import { LOAD } from "./core/batch-execute.mjs";
import { collect } from "./core/diagnostics.mjs";
import { releaseModelLocks } from "./core/model-lock.mjs";

const TOOLS = { ...LOAD, batch: async () => (await import("./core/batch.mjs")).runBatch };
// These get time to finish their own cleanup: a batch has a manifest, a lock and a
// work folder, a video tool has a browser, and long-running media tools spawn ffmpeg
// or hold model sessions. Playwright also closes its browser on exit.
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
    return run({ ...options, signal, onProgress: (progress) => {
      // A delayed callback must never be delivered to the next job.
      if (controller?.signal === signal && !signal.aborted) send({ progress });
    } });
  });
  controller = undefined;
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
