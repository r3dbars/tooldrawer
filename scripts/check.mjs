// No cloud build, remote bindings or deployment. Test the actual Worker and its assets.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
// Build first: tests read the generated bundle and must see this checkout's output.
run("npm", "run", "build:ui");
run("npm", "test");
run("node", "scripts/add-model.mjs", "--check");
run("node", "scripts/sync-cli-shared.mjs", "--check");
run("node", "scripts/build-search-model.mjs", "--check");
// Same sets as DISCOVERY_SET_NAMES in scripts/check-fast.mjs.
for (const set of ["queries", "holdout", "holdout-v2", "adversarial-dev", "dev-2", "dev-3", "adversarial", "holdout-v3", "adversarial-v2"])
  run("node", "tests/discovery-bench.mjs", "--check", "--quiet", "--scores", "--set", set);
run("node", "tests/metrics-smoke.mjs");
run("wrangler", "deploy", "--dry-run");

const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const host = "127.0.0.1:" + socket.address().port;
socket.close();
await once(socket, "close");
const server = spawn("wrangler", [
  "dev", "tests/runtime-worker.js", "--local", "--ip", "127.0.0.1", "--port", host.split(":")[1],
  "--inspector-port", "0", "--local-upstream", host,
  "--persist-to", "dist/check-worker", "--show-interactive-dev-session=false",
], { stdio: ["ignore", "ignore", "inherit"], detached: true });
const stop = () => {
  try { process.kill(-server.pid, "SIGTERM"); } catch (err) {
    if (err.code !== "ESRCH") throw err;
  }
};
process.once("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
try {
  const base = "http://" + host;
  const deadline = Date.now() + 30000;
  while (true) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error("Local Worker failed to start");
    const response = await fetch(base + "/health", { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (response?.ok && (await response.json()).name === "tooldrawer") break;
    await delay(200);
  }
  const delivery = await fetch(base + "/__test_delivery");
  if (!delivery.ok || await delivery.text() !== "ok") throw Error("Worker runtime rejected a vendor request");
  console.log("Worker runtime constructed both telemetry requests.");
  run("node", "tests/mcp-smoke.mjs", base);
  run("node", "tests/mcp-client.mjs", base);
  run("node", "tests/directory-acceptance.mjs", base);
  run("node", "tests/search-smoke.mjs", base);
  run("node", "tests/agent-smoke.mjs", base);
} finally {
  process.off("exit", stop);
  stop();
}
