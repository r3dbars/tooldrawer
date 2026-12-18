// No cloud build, remote bindings or deployment. Test the actual Worker and its assets.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
const root = new URL("../", import.meta.url);
// Use the wrangler pinned in package.json, never a global one.
const wrangler = fileURLToPath(new URL("node_modules/.bin/wrangler", root));
if (!existsSync(wrangler)) throw new Error("wrangler is missing from node_modules. Run npm ci.");
// build:ui uses bun from PATH. CI installs the version in .bun-version.
const bunWanted = readFileSync(new URL(".bun-version", root), "utf8").trim();
let bunFound = "";
try { bunFound = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim(); } catch {}
if (bunFound !== bunWanted) console.warn(`Warning: bun ${bunFound || "is missing"}; .bun-version pins ${bunWanted}.`);
// Start each run with an empty local Worker state.
rmSync(new URL("dist/check-worker", root), { recursive: true, force: true });
// Build first: tests read the generated bundle and must see this checkout's output.
run("npm", "run", "build:ui");
run("npm", "test");
run("node", "scripts/add-model.mjs", "--check");
run("node", "scripts/sync-cli-shared.mjs", "--check");
run("npm", "test", "--prefix", "packages/tooldrawer");
run("node", "tests/discovery-bench.mjs", "--check");
run("node", "tests/discovery-bench.mjs", "--check", "--holdout");
run("node", "tests/metrics-smoke.mjs");
run(wrangler, "deploy", "--dry-run");

const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const host = "127.0.0.1:" + socket.address().port;
socket.close();
await once(socket, "close");
const server = spawn(wrangler, [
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
