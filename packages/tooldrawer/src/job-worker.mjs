// The child process src/core/jobs.mjs starts. It loads the models, runs one
// job at a time and never writes to the server's stdout.
import { LOAD } from "./core/batch-execute.mjs";
import { collect } from "./core/diagnostics.mjs";
import { releaseModelLocks } from "./core/model-lock.mjs";

const TOOLS = { ...LOAD, batch: async () => (await import("./core/batch.mjs")).runBatch };
const CLEAN_UP_MS = 3000;

let controller, leaving = false;
const send = (message) => process.connected && process.send(message, () => {});

process.on("message", async ({ cancel, tool, options }) => {
  if (leaving) return;
  if (cancel) return controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const { result, error, notes } = await collect(async () => {
    const run = await TOOLS[tool]();
    signal.throwIfAborted();
    return run({ ...options, signal, onProgress: (progress) => {
      // A delayed callback must never be delivered to the next job.
      if (controller?.signal === signal && !signal.aborted) send({ progress });
    } });
  });
  controller = undefined;
  if (leaving) process.exit();
  send({ result, error, notes });
});

// Any tool can have a temporary export. Let its writer unwind before exiting.
function leave() {
  if (leaving) return;
  if (!controller) process.exit();
  leaving = true;
  controller.abort();
  setTimeout(() => process.exit(), CLEAN_UP_MS);
}

// Let the next run start its download at once if this one is stopped.
process.once("exit", releaseModelLocks);
process.on("SIGTERM", leave);
process.on("SIGINT", leave);
// The server is gone, however it ended.
process.on("disconnect", leave);
