// No cloud build, remote bindings or deployment. Test the actual Worker and its assets.
// Each step is scored (scripts/loop/gate-scores.mjs): when the run ends, pass or fail, its records go
// to dist/scores and everything dist/scores holds for this commit is saved to the durable store.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { isMain, readArgs } from "./args.mjs";
import { WRANGLER, withLocalWorker } from "./local-worker.mjs";
import { gitState } from "./loop/contracts.mjs";
import { DISCOVERY_SETS } from "../tests/discovery-sets.mjs";
import { saveCommit, stepRunner, writeGateScores } from "./loop/gate-scores.mjs";

// It checks the checkout it sits in, wherever it is started from.
const cwd = fileURLToPath(new URL("..", import.meta.url));

export const STEPS = ["build-ui", "unit-tests", "add-model", "sync-cli", "package-tests", "search-model", "discovery", "metrics-smoke",
  "wrangler-dry-run", "worker-start", "worker-delivery", "mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke"];

async function runSteps(steps) {
  // Never blocks this process: a check that does not see Ctrl-C saves the step it cut short as failed.
  const run = async (cmd, ...args) => {
    // npm may leave a shell and its children running. Give the step its own process group
    // so stopping it reaches those children without signalling check's caller or siblings.
    const child = spawn(cmd, args, { stdio: "inherit", cwd, detached: true });
    const kill = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    };
    process.once("exit", kill);
    const [code] = await once(child, "exit").finally(() => process.off("exit", kill));
    if (code === 0) return;
    await delay(100); // Allow a pending cancellation to arrive before recording failure.
    throw Error("Command failed: " + [cmd, ...args].join(" "));
  };
  const step = steps.step;
  if (!existsSync(WRANGLER)) throw new Error("wrangler is missing from node_modules. Run npm ci.");
  // build:ui uses bun from PATH. CI installs the version in .bun-version.
  const bunWanted = readFileSync(join(cwd, ".bun-version"), "utf8").trim();
  let bunFound = "";
  try { bunFound = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim(); } catch {}
  if (bunFound !== bunWanted) console.warn(`Warning: bun ${bunFound || "is missing"}; .bun-version pins ${bunWanted}.`);
  // Start each run with an empty local Worker state.
  rmSync(join(cwd, "dist/check-worker"), { recursive: true, force: true });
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

  await withLocalWorker("dist/check-worker", async ({ base, ready }) => {
    await step("worker-start", ready);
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
  });
}

// The whole gate: run, then write the check records and save this commit's scores, pass or fail.
// Saving never decides the result: a full disk must not replace the error of the step that failed.
export async function runCheck({ git = gitState(cwd), write = writeGateScores, save = saveCommit, dir, store,
  log = console.log, body = runSteps } = {}) {
  const steps = stepRunner("check", STEPS, { git });
  try {
    await body(steps);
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

if (isMain(import.meta)) {
  readArgs("check", `Usage: npm run check

The full gate, several minutes: ${STEPS.join(", ")}.
Deploys nothing. Scores go to dist/scores and the score store. While editing, use npm run check:fast.`);
  // Not once(): npm passes a signal on a second time, which would end this process before it has ended its step.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
    console.error(`check stopped by ${signal}. No score was saved.`);
    process.exit(1);
  });
  try { await runCheck(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
