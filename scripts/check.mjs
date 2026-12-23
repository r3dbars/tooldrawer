// No cloud build, remote bindings or deployment. Test the actual Worker and its assets.
// Each step is scored (scripts/loop/gate-scores.mjs): when the run ends, pass or fail, its records go
// to dist/scores and everything dist/scores holds for this commit is saved to the durable store.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { readArgs } from "./args.mjs";
import { gitState } from "./loop/contracts.mjs";
import { DISCOVERY_SETS } from "../tests/discovery-sets.mjs";
import { saveCommit, stepRunner, writeGateScores } from "./loop/gate-scores.mjs";

const root = new URL("../", import.meta.url);
// Use the wrangler pinned in package.json, never a global one.
const wrangler = fileURLToPath(new URL("node_modules/.bin/wrangler", root));

export const STEPS = ["build-ui", "unit-tests", "add-model", "sync-cli", "package-tests", "search-model", "discovery", "metrics-smoke",
  "wrangler-dry-run", "worker-start", "worker-delivery", "mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke"];

async function freeHost() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const host = "127.0.0.1:" + socket.address().port;
  socket.close();
  await once(socket, "close");
  return host;
}

// Run every step in cwd. Returns the step runner so the caller can score it even after a throw.
export async function runSteps(steps, { cwd = process.cwd() } = {}) {
  // Never blocks this process: a check that does not see Ctrl-C saves the step it cut short as failed.
  const run = async (cmd, ...args) => {
    const child = spawn(cmd, args, { stdio: "inherit", cwd });
    const kill = () => child.kill();
    process.once("exit", kill);
    const [code] = await once(child, "exit").finally(() => process.off("exit", kill));
    if (code === 0) return;
    await delay(100); // Ctrl-C ends the step too, sometimes before this process has seen it.
    throw Error("Command failed: " + [cmd, ...args].join(" "));
  };
  const step = steps.step;
  if (!existsSync(wrangler)) throw new Error("wrangler is missing from node_modules. Run npm ci.");
  // build:ui uses bun from PATH. CI installs the version in .bun-version.
  const bunWanted = readFileSync(new URL(".bun-version", root), "utf8").trim();
  let bunFound = "";
  try { bunFound = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim(); } catch {}
  if (bunFound !== bunWanted) console.warn(`Warning: bun ${bunFound || "is missing"}; .bun-version pins ${bunWanted}.`);
  // Start each run with an empty local Worker state.
  rmSync(new URL("dist/check-worker", pathToFileURL(cwd + "/")), { recursive: true, force: true });
  // Build first: tests read the generated bundle and must see this checkout's output.
  await step("build-ui", () => run("npm", "run", "build:ui"));
  await step("unit-tests", () => run("npm", "test"));
  await step("add-model", () => run("node", "scripts/add-model.mjs", "--check"));
  await step("sync-cli", () => run("node", "scripts/sync-cli-shared.mjs", "--check"));
  await step("package-tests", () => run("npm", "test", "--prefix", "packages/tooldrawer"));
  await step("search-model", () => run("node", "scripts/build-search-model.mjs", "--check"));
  await step("discovery", async () => {
    for (const set of Object.keys(DISCOVERY_SETS))
      await run("node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", set);
  });
  await step("metrics-smoke", () => run("node", "tests/metrics-smoke.mjs"));
  await step("wrangler-dry-run", () => run("npm", "run", "check:worker"));

  const host = await freeHost();
  const server = spawn(wrangler, [
    "dev", "tests/runtime-worker.js", "--local", "--ip", "127.0.0.1", "--port", host.split(":")[1],
    "--inspector-port", "0", "--local-upstream", host,
    "--persist-to", "dist/check-worker", "--show-interactive-dev-session=false",
  ], { stdio: ["ignore", "ignore", "inherit"], detached: true, cwd });
  const stop = () => {
    try { process.kill(-server.pid, "SIGTERM"); } catch (err) {
      if (err.code !== "ESRCH") throw err;
    }
  };
  process.once("exit", stop);
  try {
    const base = "http://" + host;
    await step("worker-start", async () => {
      const deadline = Date.now() + 30000;
      while (true) {
        if (server.exitCode !== null || Date.now() > deadline) throw new Error("Local Worker failed to start");
        const response = await fetch(base + "/health", { signal: AbortSignal.timeout(1500) }).catch(() => null);
        if (response?.ok && (await response.json()).name === "tooldrawer") break;
        await delay(200);
      }
    });
    await step("worker-delivery", async () => {
      const delivery = await fetch(base + "/__test_delivery");
      if (!delivery.ok || await delivery.text() !== "ok") throw Error("Worker runtime rejected a vendor request");
      console.log("Worker runtime constructed both telemetry requests.");
    });
    await step("mcp-smoke", () => run("node", "tests/mcp-smoke.mjs", base));
    await step("mcp-client", () => run("node", "tests/mcp-client.mjs", base));
    await step("directory-acceptance", () => run("node", "tests/directory-acceptance.mjs", base));
    await step("search-smoke", () => run("node", "tests/search-smoke.mjs", base));
    await step("agent-smoke", () => run("node", "tests/agent-smoke.mjs", base));
  } finally {
    process.off("exit", stop);
    stop();
  }
}

// The whole gate: run, then write the check records and save this commit's scores, pass or fail.
// Saving never decides the result: a full disk must not replace the error of the step that failed.
export async function runCheck({ cwd = process.cwd(), git = gitState(cwd), write = writeGateScores, save = saveCommit, dir, store,
  log = console.log, body = runSteps } = {}) {
  const steps = stepRunner("check", STEPS, { git });
  try {
    await body(steps, { cwd });
  } finally {
    const opts = { ...(dir && { dir }), ...(store && { store }) };
    try {
      write("check", steps.records(), { ...opts, log });
      const saved = save(git.commit, opts);
      log(`Saved ${saved.added} new score${saved.added === 1 ? "" : "s"} for ${git.commit.slice(0, 7)} to the score store (${saved.kept} already there).`);
    } catch (error) { log(`Scores were not saved, so npm run release will ask for this check again: ${error.message}`); }
    const done = STEPS.filter(name => steps.results.get(name)?.ok), failed = STEPS.find(name => steps.results.get(name)?.ok === false);
    log(done.length === STEPS.length ? `check passed: ${done.length} of ${STEPS.length} steps.`
      : `check FAILED${failed ? " at " + failed : ""}: ${done.length} of ${STEPS.length} steps passed, the ones after it did not run.`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  readArgs("check", `Usage: npm run check

The full gate, several minutes: ${STEPS.join(", ")}.
Deploys nothing. Scores go to dist/scores and the score store. While editing, use npm run check:fast.`);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => {
    console.error(`check stopped by ${signal}. No score was saved.`);
    process.exit(1);
  });
  try { await runCheck(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
