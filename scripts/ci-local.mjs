// Run the GitHub checks this Mac can run, and write a receipt. GitHub runs every job
// on its own hosted machines. While Actions cannot start, this receipt is the
// verification record.
//
//   npm run ci:local                       list each hosted job, what this Mac can say about it and what this change would start
//   npm run ci:local -- --run all          try every local job, flag missing Nodes
//   npm run ci:local -- --run check:package,local-package:24
//   npm run ci:local -- --run all --node ~/node20.12.0/bin/node --node ~/node22/bin/node --node ~/node26/bin/node
//
// Options:
//   --run <ids>        Comma-separated job ids from the list, or all
//   --node <file>      Another Node already on this computer (repeatable). Nothing is downloaded to get one
//   --base <ref>       What the change is compared with (default: origin/dev)
//   --reviewed <sha>   You read this exact commit. Needed when another author wrote part of the change
//   --json             Print the list or the receipt as JSON on stdout
//
// The jobs and their flags are read from .github/workflows. After an edit there this command stops until
// somebody has compared the two again. This command never reports to GitHub, registers a runner or
// counts as a required check. Windows, Linux and the clean container stay hosted. It runs the
// checkout with your user's rights: it is no sandbox.
// Exit codes: 0 every chosen job passed without skips, 1 failed, stopped or incomplete, 2 refused before starting.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statfsSync, symlinkSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { isMain, readArgs, refuse } from "./args.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOWS = [".github/workflows/check.yml", ".github/workflows/local-package.yml"];
// What each workflow does, as last compared with this file. Comments and action versions may change freely.
// Check's FFmpeg step needs Ubuntu's own FFmpeg, so a local run does not stand in for it.
const REVIEWED = { ".github/workflows/check.yml": "14c30c150fff1e0e", ".github/workflows/local-package.yml": "61f4b11433436e3f" };
const STOP_GRACE_MS = 5000; // A heavy-job slot kills this command 10 seconds after a stop, so its job must be gone before.
const MIN_FREE_GIB = 6; // verify-local-package leaves about 2.5 GiB of models behind when it fails.

// Mean billed minutes of six public Local package runs, December 23 and 24, 2026, each job rounded up to a
// whole minute. The split Check has no hosted timing yet, so it has no estimate. Prices are GitHub's list
// price for private repositories: https://docs.github.com/en/billing/reference/actions-runner-pricing
const MINUTES = { "macos-latest": 7.8, "windows-latest": 10.5, "ubuntu-latest": 5, "ubuntu-24.04-arm": 2.8, container: 2, engines: 1 };
const PRICE = { "macos-latest": 0.062, "windows-latest": 0.01, "windows-11-arm": null, "ubuntu-latest": 0.006, "ubuntu-24.04-arm": 0.005 };

const CI_PARTS_WITH_BUN = ["unit-and-gates", "unit"]; // They build the page.

const jobBlocks = yml => new Map([...(yml.split(/^jobs:\n/m)[1] ?? "").matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|(?![\s\S]))/gm)].map(m => [m[1], m[2]]));
const list = (text, key) => text.match(new RegExp(`^ {8}${key}: \\[([^\\]]+)\\]$`, "m"))?.[1].split(",").map(s => s.trim().replace(/^"|"$/g, ""));
const must = (value, what) => { if (!value) throw Error(`The workflows changed: ${what}. Update scripts/ci-local.mjs.`); return value; };

// A regex would miss a job, step or path written in another style, so any change to what a workflow does stops here.
export function sameWorkflow(file, yml) {
  const does = yml.split("\n").filter(line => !/^\s*(#|$)/.test(line)).map(line => line.replace(/(uses: [\w./-]+)@.*/, "$1").trimEnd()).join("\n");
  const hash = createHash("sha256").update(does).digest("hex").slice(0, 16);
  if (hash !== REVIEWED[file]) throw Error(`${file} changed. Compare its jobs, steps, env and paths with scripts/ci-local.mjs, then set its REVIEWED value to ${hash}.`);
}

// Every hosted job of the two workflows.
export function hostedJobs(checkYml, packageYml, floor) {
  const jobs = [];
  const check = jobBlocks(checkYml);
  for (const [name, body] of check) {
    const runsOn = must(body.match(/^ {4}runs-on: ([\w.-]+)$/m)?.[1], `Check job ${name} has no plain runs-on`);
    must(PRICE[runsOn], `Check job ${name} runs on ${runsOn}`);
    const node = must(body.match(/node-version: "(\d+)"/)?.[1], `Check job ${name} has no Node version`);
    const runs = [...body.matchAll(/run: (npm run check\b.*)$/gm)].map(m => m[1]);
    must(runs.length && runs.length === (list(body, "shard")?.length ?? 1), `Check job ${name} no longer runs one check per shard`);
    for (const run of runs) {
      const [, part, shard] = must(run.match(/^npm run check -- --part ([\w-]+)(?: --shard (\d+\/\d+))?$/), `Check runs ${run}`);
      jobs.push({ workflow: "Check", name: `${part}${shard ? " " + shard : ""}`, os: runsOn, node, id: "check:" + part,
        args: ["scripts/check.mjs", "--part", part, ...(shard ? ["--shard", shard] : [])] });
    }
  }
  must(jobs.length && new Set(jobs.map(job => job.id)).size === jobs.length, "two Check jobs run the same part");
  const blocks = jobBlocks(packageYml);
  must([...blocks.keys()].join() === "engines,verify,container", "Local package has other jobs than engines, verify and container");
  const verify = blocks.get("verify");
  for (const line of ['args=(--report "$REPORT" --npm-cache "$verify_npm_cache")', 'node scripts/verify-local-package.mjs "${args[@]}"',
    "node --test tests/local-package.test.mjs"]) must(verify.includes(line), "Local package no longer runs " + line);
  must((verify.match(/args\+=/g) ?? []).length === 3, "Local package passes other flags to the verifier");
  const oses = must(list(verify, "os"), "the os matrix"), nodes = must(list(verify, "node"), "the node matrix");
  const extra = [...verify.matchAll(/^ {10}- os: (\S+)\n {12}node: (.+)$/gm)];
  must(extra.length === 1 && /engines\.outputs\.floor/.test(extra[0][2]) && !/^\s+exclude:/m.test(verify)
    && (verify.match(/^ {10}- /gm) ?? []).length === 1, "the Local package matrix");
  const cells = [...oses.flatMap(os => nodes.map(node => ({ os, node }))), { os: extra[0][1], node: floor }];
  for (const { os } of cells) must(Object.hasOwn(PRICE, os), `Local package runs on ${os}`);
  jobs.push({ workflow: "Local package", name: "Read the Node floor", os: "ubuntu-latest", id: null, minutes: MINUTES.engines },
    ...cells.map(({ os, node }) => ({ workflow: "Local package", name: `${os} / Node ${node}`, needs: "engines", os, node, id: "local-package:" + node, minutes: MINUTES[os] })),
    { workflow: "Local package", name: "Clean container", os: "ubuntu-latest", id: null, container: true, minutes: MINUTES.container });
  return jobs.map(job => ({ ...job, usd: job.minutes && PRICE[job.os] ? job.minutes * PRICE[job.os] : null }));
}

// Whether a push of these files to dev or main, or a pull request into them, starts the workflow.
export function pushStarts(yml, files) {
  const push = must(yml.match(/^ {2}push:\n((?: {4,}.*\n)+)/m)?.[1], "a workflow has no push trigger");
  const paths = push.match(/^ {4}paths:\n((?: {6}.*\n)+)/m)?.[1];
  if (!paths) return true;
  const rules = [...paths.matchAll(/^ {6}- "(.+)"$/gm)].map(m => m[1]);
  for (const rule of rules) must(!/[*?[\]!+]/.test(rule.replace(/\/\*\*$/, "")), "the path filter " + rule);
  return files.some(file => rules.some(rule => rule.endsWith("/**") ? file.startsWith(rule.slice(0, -2)) : file === rule));
}

const sameNode = (want, have) => want === have || !want.includes(".") && have.split(".")[0] === want;

// What a local pass on this computer says about a hosted job: the same system and Node major, part of it, or nothing.
export function evidence(job, node, { platform = process.platform, arch = process.arch } = {}) {
  if (!job.id) return { level: "none", why: job.container ? "needs the clean Debian container" : "only prepares the hosted matrix" };
  const differs = [];
  if (job.os !== "macos-latest" || platform !== "darwin" || arch !== "arm64") differs.push(`GitHub uses ${job.os}, this is ${platform} ${arch}`);
  if (!node) return { level: "none", why: `no Node ${job.node} here` };
  if (!sameNode(job.node, node)) differs.push(`GitHub uses Node ${job.node}, this is ${node}`);
  return differs.length ? { level: "partial", why: differs.join(". ") } : { level: "same system", why: "same system and Node major, on another machine image" };
}

// The installed files npm recorded must be the lockfile's. A package missing for another system is normal.
export function staleInstall(lock, installed) {
  for (const [path, want] of Object.entries(lock.packages)) {
    if (!path) continue;
    const have = installed.packages[path];
    if (!have) { if (!want.optional && !want.devOptional) return path + " is not installed"; continue; }
    if (have.version !== want.version || have.integrity !== want.integrity) return `${path} is ${have.version}, the lockfile has ${want.version}`;
  }
  const extra = Object.keys(installed.packages).find(path => !lock.packages[path]);
  return extra ? extra + " is not in the lockfile" : null;
}

// Tokens and npm settings in the shell stay out of the jobs. HOME stays, for the model cache and git, so files in it
// can be read. The package verifier clears every npm_ variable for its npx checks, which then read ~/.npmrc.
export function jobEnv(env, bin, run) {
  const keep = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TOOLDRAWER_CACHE_DIR", "TOOLDRAWER_LOOP_HOME", "QA_PORT", "QA_MODEL_CACHE"];
  return { ...Object.fromEntries(keep.filter(name => env[name]).map(name => [name, env[name]])),
    PATH: [bin, env.PATH].filter(Boolean).join(delimiter),
    npm_config_userconfig: "/dev/null", WRANGLER_SEND_METRICS: "false", TOOLDRAWER_DIAGNOSTICS: "audit",
    QA_RUN: run, TOOLDRAWER_QA_RUN: run };
}

// The Check reporter emits one summary per test run, then runCheck names the partition and counts its steps.
// The first unit shard has a second run, for tests/alone/.
// Keep these counts independent of the command being checked. The workflow test compares them with CI_PARTS.
const STEP_COUNTS = { "unit-and-gates": 15, unit: 2, package: 1 };
const TEST_RUNS = { "unit-and-gates": 2, unit: 1, package: 1 };
const PHASES = ["pack", "install", "cli", "npx", "offline", "models", "tools", "mcp", "network"];

export function jobProof(job, log, report, commit) {
  if (job.args) {
    const summaries = [...log.matchAll(/^([✔✖]) (\d+) passed, (\d+) failed, (\d+) skipped(?:, (\d+) todo)? in \d+(?:\.\d+)?s$/gm)];
    const runs = TEST_RUNS[job.args[2]];
    if (summaries.length !== runs) return { skipped: null, problem: `expected ${runs} test ${runs === 1 ? "summary" : "summaries"}, found ${summaries.length}` };
    const sum = i => summaries.reduce((total, found) => total + Number(found[i] ?? 0), 0);
    const counts = { testsPassed: sum(2), failed: sum(3), skipped: sum(4), todo: sum(5) };
    const steps = STEP_COUNTS[job.args[2]];
    if (summaries.some(([, mark, pass]) => mark !== "✔" || !Number(pass)) || counts.failed || counts.skipped || counts.todo)
      return { ...counts, problem: "tests failed, skipped, marked todo or did not run" };
    const endings = [...log.matchAll(/^check \(.*\) (?:passed|FAILED).*$/gm)];
    if (!steps || endings.length !== 1 || endings[0][0] !== `check (${job.name}) passed: ${steps} of ${steps} steps.` ||
      endings[0].index < summaries.at(-1).index) return { ...counts, problem: "missing or inconsistent step summary for " + job.name };
    return counts;
  }

  // The verifier's JSON excludes its own unit tests. Node 20/22 use TAP and newer Nodes use spec.
  const rows = [...log.matchAll(/^(?:#|ℹ) (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)];
  const unit = Object.fromEntries(rows.map(([, key, n]) => [key, Number(n)]));
  if (rows.length !== 6 || Object.keys(unit).length !== 6) return { skipped: null, problem: "missing verifier unit test counts" };
  if (!Array.isArray(report?.checks) || !report.checks.length || report.checks.some(c => !["pass", "fail", "skip"].includes(c?.status)))
    return { skipped: null, problem: "missing or invalid package report" };
  const count = status => report.checks.filter(c => c.status === status).length;
  const counts = { testsPassed: unit.pass, checksPassed: count("pass"), failed: unit.fail + unit.cancelled + count("fail"),
    skipped: unit.skipped + count("skip"), todo: unit.todo };
  if (report.git?.commit !== commit || report.git.dirty !== false || report.environment?.node !== "v" + job.localNode)
    return { ...counts, problem: "package report is for another checkout or Node" };
  if (report.options?.["skip-models"] || report.options?.["allow-missing-fixtures"] || report.options?.["allow-unsupported-video"])
    return { ...counts, problem: "package verifier allowed missing coverage" };
  if (report.result !== "pass" || !unit.pass || unit.tests !== unit.pass || counts.failed || counts.skipped || counts.todo)
    return { ...counts, problem: "verifier tests or checks failed, skipped, marked todo or did not run" };
  const missing = PHASES.filter(phase => !report.checks.some(c => c.phase === phase));
  return missing.length ? { ...counts, problem: "missing package phases: " + missing.join(", ") } : counts;
}

// A folder with only this Node and its npm, to put first on PATH. Its own folder may hold another Bun, or call the file node-26.
function nodeBin(dir, { path, version }) {
  const bin = join(dir, version);
  mkdirSync(bin, { recursive: true });
  symlinkSync(path, join(bin, "node"));
  for (const name of ["npm", "npx"]) if (existsSync(join(dirname(path), name))) symlinkSync(join(dirname(path), name), join(bin, name));
  return bin;
}

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const read = file => readFileSync(join(root, file), "utf8");
// Your Git settings can hide new files, and skip-worktree or assume-unchanged can hide edits.
const state = () => ({ commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--untracked-files=all") !== "" || /^([a-z]|S) /m.test(git("ls-files", "-v")) });

function plan({ base, nodes }) {
  const [checkYml, packageYml] = WORKFLOWS.map(read);
  WORKFLOWS.forEach(file => sameWorkflow(file, read(file)));
  const floor = must(/(\d+\.\d+\.\d+)/.exec(JSON.parse(read("packages/tooldrawer/package.json")).engines?.node ?? "")?.[1], "engines.node has no floor");
  const files = git("diff", "--name-only", "--no-renames", `${base}...HEAD`).split("\n").filter(Boolean);
  const starts = { Check: pushStarts(checkYml, files), "Local package": pushStarts(packageYml, files) };
  const jobs = hostedJobs(checkYml, packageYml, floor).map(job => {
    const exact = nodes.find(n => job.node && sameNode(job.node, n.version));
    // Check still says something on another Node. The package matrix exists to compare Nodes, so there it does not.
    const node = exact ?? (job.workflow === "Check" ? nodes[0] : undefined);
    return { ...job, starts: starts[job.workflow], nodePath: node?.path ?? null, localNode: node?.version ?? null, ...evidence(job, node?.version) };
  });
  const runnable = [...new Set(jobs.filter(job => job.id && job.nodePath).map(job => job.id))];
  const missingNodes = [...new Set(jobs.filter(job => job.node && !nodes.some(n => sameNode(job.node, n.version))).map(job => job.node))];
  return { base, commit: git("rev-parse", "HEAD"), changedFiles: files.length, starts, runnable, missingNodes, jobs };
}

function showPlan({ base, changedFiles, starts, jobs, runnable, missingNodes }) {
  const usd = Object.keys(starts).map(name => jobs.filter(job => job.workflow === name).reduce((sum, job) => sum + (job.usd ?? 0), 0));
  console.log(`${changedFiles} changed file${changedFiles === 1 ? "" : "s"} since ${base}. Pushed to dev or main, or in a pull request, this starts: ${Object.keys(starts).filter(name => starts[name]).join(" and ")}.\n`);
  const triggered = jobs.filter(job => job.starts);
  console.log(`${triggered.filter(job => !job.needs).length} initial jobs, ${triggered.filter(job => job.needs).length} after the Node floor check.\n`);
  if (missingNodes.length) console.log("For --run all, pass --node for the missing versions " + missingNodes.join(", ") + ".\n");
  for (const job of jobs) console.log(`${job.workflow.padEnd(14)} ${job.name.padEnd(34)} ${job.level.padEnd(12)} ${job.id && job.nodePath ? job.id : "hosted only"}\n${" ".repeat(15)}${job.why}`);
  console.log(`\nStandard GitHub runners are free in a public repository. In a private one the measured Local package jobs would list at about $${usd[1].toFixed(2)} a run (six public runs, excluding Windows ARM64).
While Actions cannot start, a receipt from this command is the verification record.
Run here: npm run ci:local -- --run ${runnable.join(",")}`);
}

// The package check starts npm, Chrome and MCP servers. Stopping only their parent would leave them running.
function signalGroup(child, signal) {
  if (child?.pid) try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== "ESRCH") throw error; }
}

// Runs one command in its own process group and keeps a copy of its output. Resolves with the exit code, or 1 for a signal.
function runJob(command, args, { env, log, active }) {
  return new Promise(done => {
    const out = createWriteStream(log, { flags: "a" });
    const child = spawn(command, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    active.child = child;
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { text += chunk; out.write(chunk); process.stderr.write(chunk); });
    const end = code => { active.child = null; out.end(() => done({ code, text })); };
    child.once("error", error => { text += error.message; end(1); });
    child.once("close", code => end(code ?? 1));
  });
}

async function main() {
  const options = readArgs("ci:local", import.meta, { run: { type: "string" }, node: { type: "string", multiple: true, default: [] },
    base: { type: "string", default: "origin/dev" }, reviewed: { type: "string" }, json: { type: "boolean", default: false } });
  const no = reason => refuse(reason, import.meta);
  // Never let a workflow turn this into a self-hosted runner that runs somebody's pull request.
  if (process.env.GITHUB_ACTIONS) no("This runs on your own computer, never inside GitHub Actions.");

  const nodes = [process.execPath, ...options.node].map(file => {
    try { const path = realpathSync(resolve(file)); return { path, version: execFileSync(path, ["-p", "process.versions.node"], { encoding: "utf8" }).trim() }; }
    catch { return no(`--node ${file} does not start.`); }
  });
  let chosen, made;
  try { git("rev-parse", "--verify", options.base + "^{commit}"); } catch { no(`${options.base} is not a commit here. Pass --base.`); }
  try { made = plan({ base: options.base, nodes }); } catch (error) { no(error.message); }
  if (options.run === undefined) return options.json ? console.log(JSON.stringify(made, null, 2)) : showPlan(made);

  chosen = options.run === "all" ? made.runnable : [...new Set(options.run.split(","))];
  const unknown = chosen.find(id => !made.runnable.includes(id));
  if (unknown !== undefined || !chosen.length) no(`${unknown || "That job"} cannot run here. Choose from: ${made.runnable.join(", ")}`);
  if (process.platform !== "darwin") no("Running jobs is for a Mac. On another system use npm run check.");
  const start = state();
  if (start.dirty) no("The checkout has changes or new files that are not committed. GitHub would not see them. Commit first.");
  if (start.commit !== made.commit) no("The commit changed while planning. Run again.");
  const workflows = Object.fromEntries(WORKFLOWS.map(file => [file, createHash("sha256").update(read(file)).digest("hex")]));
  let me; try { me = git("var", "GIT_AUTHOR_IDENT").match(/<(.+)> /)[1]; } catch { no("Git does not know your email, so nobody can tell your commits from others'."); }
  const others = git("log", "--format=%H %ae", `${options.base}..HEAD`).split("\n").filter(line => line && line.slice(line.indexOf(" ") + 1) !== me).length;
  if (others && options.reviewed !== start.commit) no(`Another author wrote ${others} of the commits since ${options.base}. Read them, then pass --reviewed ${start.commit}`);
  for (const dir of ["", "packages/tooldrawer/"]) {
    const file = dir + "node_modules/.package-lock.json";
    const problem = existsSync(join(root, file)) ? staleInstall(JSON.parse(read(dir + "package-lock.json")), JSON.parse(read(file))) : "nothing is installed";
    if (problem) no(`${dir}node_modules does not match ${dir}package-lock.json: ${problem}. Run npm ci${dir ? " --prefix packages/tooldrawer" : ""}.`);
  }
  // check.mjs starts its steps with the node and bun on PATH, so those must be the ones the receipt names.
  const temp = mkdtempSync(join(tmpdir(), "td-ci-local-"));
  process.once("exit", () => rmSync(temp, { recursive: true, force: true }));
  const bins = new Map();
  for (const node of nodes) if (!bins.has(node.path)) bins.set(node.path, nodeBin(join(temp, String(bins.size)), node));
  const bunWanted = read(".bun-version").trim();
  let bun = null;
  for (const id of chosen) {
    const job = made.jobs.find(job => job.id === id), env = jobEnv(process.env, bins.get(job.nodePath), "");
    const ask = (command, ...args) => { try { return execFileSync(command, args, { env, cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return "missing"; } };
    const found = ask("node", "-p", "process.execPath");
    if (found !== job.nodePath) no(`${id} would run its steps on another Node: ${found}.`);
    if (!job.args || !CI_PARTS_WITH_BUN.includes(job.args[2])) continue;
    bun = ask("bun", "--version");
    if (bun !== bunWanted) no(`GitHub uses Bun ${bunWanted} and PATH has ${bun}. Put the pinned one first on PATH.`);
  }
  const disk = statfsSync(root), free = disk.bavail * disk.bsize / 2 ** 30;
  if (free < MIN_FREE_GIB) no(`Only ${free.toFixed(1)} GiB is free. This needs ${MIN_FREE_GIB}.`);

  const run = newQaRun(), at = new Date().toISOString();
  const dir = join(root, "dist/ci-local", start.commit, at.replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const active = { child: null, stopped: null };
  const stop = signal => {
    signalGroup(active.child, signal);
    if (active.stopped) return;
    active.stopped = signal;
    setTimeout(() => signalGroup(active.child, "SIGKILL"), STOP_GRACE_MS).unref();
  };
  process.once("exit", () => signalGroup(active.child, "SIGTERM"));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(signal));

  const results = [];
  for (const id of chosen) {
    if (active.stopped) break;
    // check:unit and the like come from one job each. A package id stands for one Node on every system.
    const job = made.jobs.find(job => job.id === id), slug = id.replace(/[^\w.-]/g, "-"), log = join(dir, slug + ".log");
    const env = jobEnv(process.env, bins.get(job.nodePath), run), started = Date.now();
    console.error(`\n== ${id} on Node ${job.localNode}`);
    let commands, report, npmCache;
    if (job.args) commands = [job.args];
    else {
      npmCache = mkdtempSync(join(temp, "npm-"));
      report = join(dir, slug + ".json");
      commands = [["--test", "tests/local-package.test.mjs"], ["scripts/verify-local-package.mjs", "--report", report, "--npm-cache", npmCache]];
    }
    let code = 0, testLog = "";
    try {
      for (const args of commands) {
        const ran = await runJob(job.nodePath, args, { env, log, active });
        code = ran.code;
        if (args === commands[0]) testLog = ran.text;
        if (code || active.stopped) break;
      }
    } finally { if (npmCache) rmSync(npmCache, { recursive: true, force: true }); }
    const now = state(), moved = now.commit !== start.commit || now.dirty;
    let verified = null;
    if (report) try { verified = JSON.parse(readFileSync(report, "utf8")); } catch { /* it ended before its report */ }
    const proof = jobProof(job, testLog, verified, start.commit);
    const passed = code === 0 && !active.stopped && !moved && !proof.problem;
    results.push({ id, passed, seconds: Math.round((Date.now() - started) / 1000), exitCode: code, ...proof, node: job.localNode,
      ...(moved && { problem: "the checkout changed during the job, so it proves no commit" }), command: commands.map(args => ["node", ...args].join(" ").replaceAll(root, "")), log });
    if (moved) break;
  }

  const byId = new Map(results.map(result => [result.id, result]));
  const missingNodes = options.run === "all" ? made.missingNodes : [];
  const receipt = { version: 2, commit: start.commit, tree: git("rev-parse", start.commit + "^{tree}"), base: options.base, startedAt: at, finishedAt: new Date().toISOString(), qaRun: run,
    system: `${process.platform} ${process.arch} ${os.release()}`, bun, stopped: active.stopped,
    chosen, missingNodes, passed: !active.stopped && !missingNodes.length && results.length === chosen.length && results.every(result => result.passed),
    workflows, results,
    hosted: made.jobs.map(({ workflow, name, id, level, why, starts, needs }) => {
      const result = byId.get(id);
      return { workflow, name, id, starts, needs, local: !result ? "not run" : result.passed ? "passed" : "failed",
        evidence: result ? level : "none", skipped: result?.skipped ?? null, why };
    }),
    note: "Local evidence only. It is not a required check. While GitHub Actions cannot start, this receipt is the verification record." };
  const file = join(dir, "receipt.json");
  writeFileSync(file, JSON.stringify(receipt, null, 2) + "\n");
  if (options.json) console.log(JSON.stringify(receipt, null, 2));
  else {
    console.log(`\n${results.map(r => `${r.passed ? "passed" : "FAILED"}  ${r.id}  ${r.seconds} s  ${r.skipped ?? "unknown"} skipped${r.problem ? "  " + r.problem : ""}`).join("\n")}`);
    if (missingNodes.length) console.log("Incomplete run. Missing Node versions " + missingNodes.join(", "));
    const gaps = receipt.hosted.filter(job => job.starts && job.local === "not run");
    if (gaps.length) console.log("Triggered jobs without a local run: " + gaps.map(job => job.name).join(", "));
    const shown = receipt.hosted.filter(job => job.evidence === "same system" && job.local === "passed").map(job => job.name);
    console.log(`\nLocal results only. Hosted checks are still unverified. Passed here on the same system and Node major: ${shown.join(", ") || "none"}.\nReceipt: ${file}`);
  }
  process.exitCode = receipt.passed ? 0 : 1;
}

if (isMain(import.meta)) await main();
