// The Worker that `npm run check` and check:fast test, on a free port of this computer.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// The wrangler pinned in package.json, never a global one.
export const WRANGLER = path.join(ROOT, "node_modules/.bin/wrangler");
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

async function freeHost() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const host = "127.0.0.1:" + socket.address().port;
  socket.close();
  await once(socket, "close");
  return host;
}

/**
 * Starts the Worker with its data in `state`, runs use({ base, ready }) and ends the Worker, also
 * when a signal ends this process. `ready()` waits until the Worker answers at `base`.
 */
export async function withLocalWorker(state, use) {
  const host = await freeHost(), base = "http://" + host;
  // Wrangler starts more processes. A group of its own lets one signal end them all.
  const server = spawn(WRANGLER, [
    "dev", "tests/runtime-worker.js", "--local", "--ip", "127.0.0.1", "--port", host.split(":")[1],
    "--inspector-port", "0", "--local-upstream", host, "--persist-to", state, "--show-interactive-dev-session=false",
  ], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"], detached: true });
  const stop = () => {
    try { process.kill(-server.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  };
  const quit = () => process.exit(1);
  process.once("exit", stop);
  // Not once(): npm passes a signal on a second time, and that one would end this process before stop() runs.
  for (const signal of SIGNALS) process.on(signal, quit);
  const ready = async () => {
    for (const deadline = Date.now() + 30000;;) {
      if (server.exitCode !== null || Date.now() > deadline) throw Error("Local Worker failed to start");
      const response = await fetch(base + "/health", { signal: AbortSignal.timeout(1500) }).catch(() => null);
      if (response?.ok && (await response.json()).name === "tooldrawer") return;
      await delay(200);
    }
  };
  try {
    return await use({ base, ready });
  } finally {
    for (const signal of SIGNALS) process.off(signal, quit);
    process.off("exit", stop);
    stop();
  }
}
