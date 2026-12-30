// The MCP server runs every tool in one child process. onnxruntime never gives
// a model's memory back to the system, not even after its session is released,
// so a session that used each tool once held 2.5 GB until the client closed.
// Ending the idle child returns all of it, and a crash there leaves the server up.
import { fork } from "node:child_process";
import { addAbortListener } from "node:events";
import { fileURLToPath } from "node:url";
import { absorb } from "./diagnostics.mjs";
import { ToolError } from "./errors.mjs";
import { coded } from "./reasons.mjs";

const WORKER = fileURLToPath(new URL("../job-worker.mjs", import.meta.url));
// Loading a model again takes about half a second. A warm child reuses the
// Kokoro session for a new script; only an idle timeout or a crash drops it.
export const IDLE_MS = 2 * 60_000;
// A call that was cut short is often repeated. Keep its finished pieces longer.
export const REPEAT_MS = 10 * 60_000;

const exited = worker => worker.exitCode !== null || worker.signalCode !== null;

function rebuilt({ name, message, stack, ...rest }) {
  const error = name === "ToolError" ? new ToolError(message, rest) : new Error(message);
  return Object.assign(error, rest, { name });
}

// Runs one job at a time: callers queue. The child's output goes to stderr,
// because stdout carries the protocol.
export function createJobs({ idleMs = IDLE_MS, repeatMs = REPEAT_MS } = {}) {
  let child, idle, stopped, repeatUntil = 0;

  function stop() {
    clearTimeout(idle);
    // Settle the call immediately so reporting and worker cleanup overlap.
    stopped?.();
    const worker = child;
    child = undefined;
    if (!worker || exited(worker)) return;
    return new Promise(resolve => {
      // A blocked event loop cannot handle SIGTERM or IPC disconnect.
      // Leave time to reap it before the server's two-second deadline.
      const force = setTimeout(() => worker.kill("SIGKILL"), 1750);
      worker.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
      // On Windows kill() terminates the worker without running its handlers.
      if (process.platform !== "win32") worker.kill();
      else if (worker.connected) worker.disconnect();
    });
  }

  async function run(tool, options, { signal, onProgress } = {}) {
    signal?.throwIfAborted();
    clearTimeout(idle);
    // Exit can precede IPC disconnect. A queued job would miss that exit and wait forever.
    if (!child?.connected || exited(child)) {
      // Node flags carry over, such as --use-system-ca: the child does the downloads.
      child = fork(WORKER, [], { serialization: "advanced", stdio: ["ignore", 2, 2, "ipc"], windowsHide: true });
      child.on("error", () => {});
    }
    const worker = child;
    worker.ref();
    worker.channel.ref();
    const send = (message) => worker.connected && worker.send(message, () => {});
    let hear, gone, cancellation;
    try {
      const { result, error, notes } = await new Promise((resolve, reject) => {
        hear = (message) => ("progress" in message ? onProgress?.(message.progress) : resolve(message));
        gone = () => {
          if (signal?.aborted) return reject(new DOMException("Call cancelled.", "AbortError"));
          reject(coded(new ToolError("This tool stopped before it finished.",
            { hint: "Try again. If it keeps happening, try a smaller input." }), "worker_crashed"));
        };
        stopped = gone;
        worker.on("message", hear);
        worker.on("exit", gone);
        worker.on("error", gone);
        if (signal) cancellation = addAbortListener(signal, () => send({ cancel: true }));
        send({ tool, options });
      });
      absorb(notes);
      if (error) throw rebuilt(error);
      return result;
    } finally {
      if (stopped === gone) stopped = undefined;
      worker.off("message", hear);
      worker.off("exit", gone);
      worker.off("error", gone);
      cancellation?.[Symbol.dispose]();
      // An idle child never keeps the server's own process alive.
      worker.unref();
      worker.channel?.unref();
      // A stopped worker can exit after its replacement has started. Its
      // idle timer would then stop the new job.
      if (child === worker) {
        if (signal?.aborted) repeatUntil = Date.now() + repeatMs;
        idle = setTimeout(stop, Math.max(idleMs, repeatUntil - Date.now())).unref();
      }
    }
  }

  return { run, stop };
}
