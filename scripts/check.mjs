// No cloud build, remote bindings or deployment. Test the actual Worker and its assets.
// Each step is scored (scripts/loop/gate-scores.mjs): when the run ends, pass or fail, its records go
// to dist/scores and everything dist/scores holds for this commit is saved to the durable store.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { isMain, readArgs, refuse } from "./args.mjs";
import { WRANGLER, withLocalWorker } from "./local-worker.mjs";
import { gitState } from "./loop/contracts.mjs";
import { saveCommit, stepRunner, writeGateScores } from "./loop/gate-scores.mjs";

// It checks the checkout it sits in, wherever it is started from.
const cwd = fileURLToPath(new URL("..", import.meta.url));

export const STEPS = ["build-ui", "unit-tests", "add-model", "sync-cli", "package-tests", "search-model", "discovery", "metrics-smoke",
  "wrangler-dry-run", "worker-start", "worker-delivery", "mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke"];

// Parallel CI partitions of STEPS (used by .github/workflows/check.yml).
// tests/toolchain.test.mjs verifies that CI covers every step in STEPS.
export const CI_PARTS = Object.freeze({
  "unit-and-gates": [
    "build-ui", "unit-tests", "add-model", "sync-cli", "search-model", "discovery",
    "metrics-smoke", "wrangler-dry-run", "worker-start", "worker-delivery",
    "mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke",
  ],
  unit: ["build-ui", "unit-tests"],
  package: ["package-tests"],
});

const WORKER_STEPS = ["worker-start", "worker-delivery", "mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke"];

export function parseShard(spec) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(String(spec ?? ""));
  if (!match) throw Error(`Invalid --shard '${spec}'. Expected <index>/<total>, e.g. 1/2.`);
  const index = Number(match[1]), total = Number(match[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index > total) {
    throw Error(`Invalid --shard '${spec}': index must not exceed total.`);
  }
  return { index, total, flag: `--test-shard=${index}/${total}` };
}

// Node/test flags that take the next argv token as a value when written without `=`.
const NODE_TEST_VALUE_FLAGS = new Set([
  "-C", "--conditions", "--env-file", "--env-file-if-exists", "--experimental-test-isolation",
  "--import", "-r", "--require", "--loader", "--test-concurrency", "--test-coverage-branches",
  "--test-coverage-exclude", "--test-coverage-functions", "--test-coverage-include",
  "--test-coverage-lines", "--test-global-setup", "--test-isolation", "--test-name-pattern",
  "--test-random-seed", "--test-reporter", "--test-reporter-destination",
  "--test-rerun-failures", "--test-shard", "--test-skip-pattern", "--test-timeout",
]);

// Node ignores --test-shard when placed after file paths, so sharded runs build the exact
// node --test argv from package.json with --test-shard placed before the sorted test files.
export function unitTestArgs(shard, { root = cwd } = {}) {
  const { flag } = parseShard(shard);
  const cmd = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts?.test ?? "";
  if (/[;&|<>`$'"(){}]/.test(cmd)) {
    throw Error("Unsupported shell syntax in package.json test script: " + cmd);
  }
  const tokens = cmd.trim().split(/\s+/);
  const rest = tokens.slice(1);
  const endOfOptions = rest.indexOf("--");
  const optLimit = endOfOptions >= 0 ? endOfOptions : rest.length;
  if (tokens[0] !== "node" || !rest.slice(0, optLimit).includes("--test")) {
    throw Error("Unexpected package.json test script: " + cmd);
  }
  const flags = [];
  const files = [];
  const afterArgs = [];
  const pushTarget = (target, token) => {
    if (token.endsWith("/*.test.mjs") && !/[*?[\]]/.test(token.slice(0, -"/*.test.mjs".length))) {
      const dir = token.slice(0, -"/*.test.mjs".length);
      const found = readdirSync(join(root, dir)).filter(name => name.endsWith(".test.mjs")).sort();
      for (const name of found) target.push(join(dir, name));
    } else if (/[*?[\]]/.test(token)) {
      throw Error("Unsupported glob in package.json test script: " + token);
    } else {
      target.push(token);
    }
  };
  let addedShard = false;
  for (let i = 0; i < optLimit; i++) {
    const token = rest[i];
    if (token.startsWith("-")) {
      if (token === "--test-shard" || token.startsWith("--test-shard=")) {
        throw Error("package.json test script already specifies --test-shard: " + cmd);
      }
      flags.push(token);
      if (token === "--test" && !addedShard) {
        flags.push(flag);
        addedShard = true;
      } else if (NODE_TEST_VALUE_FLAGS.has(token)) {
        const value = rest[i + 1];
        if (value === undefined || i + 1 >= optLimit || value.startsWith("-")) {
          throw Error(`Missing value for ${token} in package.json test script: ${cmd}`);
        }
        flags.push(value);
        i++;
      }
    } else {
      pushTarget(files, token);
    }
  }
  for (let i = optLimit + 1; i < rest.length; i++) {
    pushTarget(afterArgs, rest[i]);
  }
  if (!files.length && !afterArgs.length) throw Error("No unit test files found for package.json test script: " + cmd);
  return endOfOptions >= 0 ? [...flags, ...files, "--", ...afterArgs] : [...flags, ...files];
}

// npm runs posttest, the tests in tests/alone/ that need the machine to themselves, once npm test has
// passed. A sharded run calls node itself, so its first shard starts them.
export async function unitTests(run, shard) {
  if (!shard) return run("npm", "test");
  await run(process.execPath, ...unitTestArgs(shard));
  if (parseShard(shard).index === 1) await run("npm", "run", "posttest");
}

async function runSteps(steps, { only, shard } = {}) {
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
  const wants = name => !only || only.has(name);
  const needsWorker = WORKER_STEPS.some(wants);
  if ((wants("wrangler-dry-run") || needsWorker) && !existsSync(WRANGLER)) {
    throw new Error("wrangler is missing from node_modules. Run npm ci.");
  }
  if (wants("build-ui")) {
    // build:ui uses bun from PATH. CI installs the version in .bun-version.
    const bunWanted = readFileSync(join(cwd, ".bun-version"), "utf8").trim();
    let bunFound = "";
    try { bunFound = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim(); } catch {}
    if (bunFound !== bunWanted) console.warn(`Warning: bun ${bunFound || "is missing"}; .bun-version pins ${bunWanted}.`);
  }
  if (needsWorker) {
    // Start each run with an empty local Worker state.
    rmSync(join(cwd, "dist/check-worker"), { recursive: true, force: true });
  }
  // Build first: tests read the generated bundle and must see this checkout's output.
  if (wants("build-ui")) await step("build-ui", () => run("npm", "run", "build:ui"));
  if (wants("unit-tests")) {
    await step("unit-tests", () => unitTests(run, shard));
  }
  if (wants("add-model")) await step("add-model", () => run("node", "scripts/add-model.mjs", "--check"));
  if (wants("sync-cli")) await step("sync-cli", () => run("node", "scripts/sync-cli-shared.mjs", "--check"));
  if (wants("package-tests")) {
    await step("package-tests", async () => {
      if (!wants("build-ui")) await run("npm", "run", "build:video-cli");
      await run("npm", "test", "--prefix", "packages/tooldrawer");
    });
  }
  if (wants("search-model")) await step("search-model", () => run("node", "scripts/build-search-model.mjs", "--check"));
  if (wants("discovery")) await step("discovery", () => run("node", "tests/discovery-bench.mjs", "--check", "--quiet", "--all-sets"));
  if (wants("metrics-smoke")) await step("metrics-smoke", () => run("node", "tests/metrics-smoke.mjs"));
  if (wants("wrangler-dry-run")) await step("wrangler-dry-run", () => run("npm", "run", "check:worker"));

  if (needsWorker) {
    await withLocalWorker("dist/check-worker", async ({ base, ready }) => {
      if (wants("worker-start")) await step("worker-start", ready);
      else await ready();
      if (wants("worker-delivery")) {
        await step("worker-delivery", async () => {
          const delivery = await fetch(base + "/__test_delivery");
          if (!delivery.ok || await delivery.text() !== "ok") throw Error("Worker runtime rejected a vendor request");
          console.log("Worker runtime constructed both telemetry requests.");
        });
      }
      if (wants("mcp-smoke")) await step("mcp-smoke", () => run("node", "tests/mcp-smoke.mjs", base));
      if (wants("mcp-client")) await step("mcp-client", () => run("node", "tests/mcp-client.mjs", base));
      if (wants("directory-acceptance")) await step("directory-acceptance", () => run("node", "tests/directory-acceptance.mjs", base));
      if (wants("search-smoke")) await step("search-smoke", () => run("node", "tests/search-smoke.mjs", base));
      if (wants("agent-smoke")) await step("agent-smoke", () => run("node", "tests/agent-smoke.mjs", base));
    });
  }
}

// The whole gate: run, then write the check records and save this commit's scores, pass or fail.
// Saving never decides the result: a full disk must not replace the error of the step that failed.
export async function runCheck({ git = gitState(cwd), write = writeGateScores, save = saveCommit, dir, store,
  log = console.log, body = runSteps, part, shard } = {}) {
  if (part !== undefined && !Object.hasOwn(CI_PARTS, part)) {
    throw Error(`Unknown --part '${part}'. Expected one of: ${Object.keys(CI_PARTS).join(", ")}.`);
  }
  const selected = part !== undefined ? CI_PARTS[part] : STEPS;
  if (shard !== undefined) {
    if (part === undefined || !selected.includes("unit-tests")) {
      throw Error("--shard requires --part unit or --part unit-and-gates.");
    }
    parseShard(shard);
  }
  const only = part !== undefined ? new Set(selected) : null;
  const steps = stepRunner("check", selected, { git });
  try {
    await body(steps, { only, shard });
  } finally {
    if (part === undefined && shard === undefined) {
      const opts = { ...(dir && { dir }), ...(store && { store }) };
      try {
        write("check", steps.records(), { ...opts, log });
        const saved = save(git.commit, opts);
        log(`Saved ${saved.added} new score${saved.added === 1 ? "" : "s"} for ${git.commit.slice(0, 7)} to the score store (${saved.kept} already there).`);
      } catch (error) { log(`Scores were not saved, so npm run release will ask for this check again: ${error.message}`); }
    }
    const label = part !== undefined ? `check (${part}${shard ? ` ${shard}` : ""})` : "check";
    const done = selected.filter(name => steps.results.get(name)?.ok), failed = selected.find(name => steps.results.get(name)?.ok === false);
    log(done.length === selected.length ? `${label} passed: ${done.length} of ${selected.length} steps.`
      : `${label} FAILED${failed ? " at " + failed : ""}: ${done.length} of ${selected.length} steps passed, the ones after it did not run.`);
  }
}

const USAGE = `Usage: npm run check [-- --part <${Object.keys(CI_PARTS).join("|")}> [--shard <i/n>]]

The full gate, several minutes: ${STEPS.join(", ")}.
Deploys nothing. Scores go to dist/scores and the score store. While editing, use npm run check:fast.

Options:
  --part <name>   Run one CI partition (${Object.keys(CI_PARTS).join(", ")}); skips saving partial scores
  --shard <i/n>   Run shard i of n for unit-tests (with --part unit or --part unit-and-gates)`;

if (isMain(import.meta)) {
  const args = readArgs("check", USAGE, { part: { type: "string" }, shard: { type: "string" } });
  if (args.part !== undefined && !Object.hasOwn(CI_PARTS, args.part)) {
    refuse(`Unknown --part '${args.part}'. Expected one of: ${Object.keys(CI_PARTS).join(", ")}.`, USAGE);
  }
  if (args.shard !== undefined) {
    if (args.part === undefined || !CI_PARTS[args.part].includes("unit-tests")) {
      refuse("--shard requires --part unit or --part unit-and-gates.", USAGE);
    }
    try { parseShard(args.shard); } catch (error) { refuse(error.message, USAGE); }
  }
  // Not once(): npm passes a signal on a second time, which would end this process before it has ended its step.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
    console.error(`check stopped by ${signal}. No score was saved.`);
    process.exit(1);
  });
  try { await runCheck({ part: args.part, shard: args.shard }); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
