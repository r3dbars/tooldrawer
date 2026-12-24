#!/usr/bin/env node
// npm run agents:trial -- --setups a,b [options]
// Gives real agent CLIs everyday tasks and scores whether they reach for ToolDrawer on their own.
// Without --setups it prints how many agent sessions each setup would start, and starts none.
// See docs/agent-trials.md for setups, scoring and options.
import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readArgs, refuse } from "../args.mjs";
import { ROOT, SETUPS, localMcpCommand, parseSetup } from "./agents.mjs";
import { runProcess } from "./adapters/common.mjs";
import { CLI, VIDEO, HIGHLIGHTS, buildHighlightsFixture, buildFixtures, buildVideoFixture } from "./fixtures.mjs";
import { runCheck, snapshot } from "./checks.mjs";
import { TARGETS, exitCode, scoreRecords, scoreTask, summarize, toolDrawerActions } from "./score.mjs";
import { appendScores, gitState, readScores } from "../loop/contracts.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";
import { rubricRows, rubricTable } from "./summary.mjs";

const HELP = `Usage: npm run agents:trial -- --setups a,b [options]

  --setups a,b        ${SETUPS.join(", ")}
  --only id,id        Run only these task ids
  --sets can,cannot   Which task sets to run (default both)
  --sample N          Run N can-do and N/3 can't-do tasks per setup, picked by --seed
  --seed N            Seed for --sample (default 1)
  --concurrency N     Agent processes at once (default 3; heavy local tasks run one at a time)
  --timeout S         Seconds per task (default 300; opencode 600)
  --mcp-url URL       Hosted MCP for remote setups (default https://tooldrawer.app/mcp)
  --local-mcp KIND    checkout (default) or npx (published package)
  --cli-version V     checkout (default, packed from packages/tooldrawer), a published version such as 0.5.2,
                      or latest (resolved to its version number, so the label names it)
  --repeat N          Run each setup N times in a row, each its own run (default 1)
  --summary           Print the rubric table from the saved score records and exit (no agents)
  --commit SHA        With --summary: use runs at this commit instead of each setup's newest
  --model M           Model for every agent (default: each CLI's own default)
  --oracle            Run each local task's oracle CLI command instead of an agent (proves the checks)
  --rescore DIR       Re-score saved transcripts in DIR without running agents
  --no-scores         Do not append score records
  --keep-work         Keep the scratch work folders
  --json              Print the summary as JSON

Exit status: 0 every setup met the targets, 1 a setup missed one, 2 no setup was measured.`;

const opt = readArgs("agents:trial", HELP, {
  setups: { type: "string" }, only: { type: "string" }, sets: { type: "string", default: "can,cannot" },
  sample: { type: "string" }, seed: { type: "string", default: "1" }, concurrency: { type: "string", default: "3" },
  timeout: { type: "string" }, "mcp-url": { type: "string", default: "https://tooldrawer.app/mcp" },
  "local-mcp": { type: "string", default: "checkout" }, "cli-version": { type: "string", default: "checkout" },
  model: { type: "string" }, oracle: { type: "boolean" }, rescore: { type: "string" }, "no-scores": { type: "boolean" },
  "keep-work": { type: "boolean" }, json: { type: "boolean" },
  repeat: { type: "string", default: "1" }, summary: { type: "boolean" }, commit: { type: "string" },
});
// A time limit of 5m is no number. It would end every session at once and score each one as a miss.
for (const name of ["sample", "repeat", "concurrency", "timeout"])
  if (opt[name] && !/^[1-9]\d*$/.test(opt[name])) refuse(`--${name} must be a whole number above 0.`, HELP);

const log = (...a) => console.error(...a);
const TASK_DIR = join(ROOT, "tests/agent-trials");
const loadSet = f => JSON.parse(readFileSync(join(TASK_DIR, f), "utf8")).tasks;
export const SETS = { local: loadSet("tasks-local.json"), hosted: loadSet("tasks-hosted.json"), cannot: loadSet("tasks-cannot.json") };
if (opt.summary) {
  // The newest reason each setup could not run, from saved run summaries.
  const unavailable = {}, stopped = new Set(), runsDir = join(ROOT, "dist/agent-trials");
  const dirs = existsSync(runsDir) ? readdirSync(runsDir).filter(d => /^\d{4}-/.test(d) && existsSync(join(runsDir, d, "summary.json"))).sort() : [];
  const newest = d => join(runsDir, d, existsSync(join(runsDir, d, "summary.rescored.json")) ? "summary.rescored.json" : "summary.json");
  for (const d of dirs) for (const s of (sum => sum.setups.map(x => ({ ...x, at: sum.at })))(JSON.parse(readFileSync(newest(d), "utf8")))) {
    if (s.unavailable) unavailable[s.label] = `${s.unavailable.slice(0, 160)} (${String(s.at).slice(0, 16)}Z)`;
    else if (s.stopped) {
      // A replay may invalidate scores already written by an older runner.
      stopped.add(s.label + "/" + d);
      unavailable[s.label] = s.stopped.slice(0, 220);
    }
    else if (s.runs) delete unavailable[s.label];
  }
  const rows = rubricRows(readScores({ dir: join(ROOT, "dist/scores") }), { setups: SETUPS, full: { hosted: SETS.hosted.length, local: SETS.local.length, cannot: SETS.cannot.length }, unavailable, stopped, commit: opt.commit });
  console.log(opt.json ? JSON.stringify(rows, null, 2) : rubricTable(rows));
  process.exit(0);
}

const repeat = opt.rescore || opt.oracle ? 1 : Number(opt.repeat);
const setupIds = opt.oracle ? ["claude-cli"] : (opt.setups ?? "").split(",").filter(Boolean);
if (!opt.rescore) {
  try { setupIds.forEach(parseSetup); } catch (error) { refuse(error.message, HELP); }
  if (!setupIds.length) {
    const sizes = Map.groupBy(SETUPS, id => tasksFor(parseSetup(id)).length * repeat);
    console.error(["No setup was named, so nothing was started. Each task is one real agent session on your account, and each setup adds one more to check that the agent starts:",
      ...[...sizes].map(([n, ids]) => `  ${n} tasks each for ${ids.join(", ")}`),
      "Start small: npm run agents:trial -- --setups claude-local --only cutout-mug-transparent",
      "All options: npm run agents:trial -- --help"].join("\n"));
    process.exit(2);
  }
  if (!setupIds.some(id => tasksFor(parseSetup(id)).length))
    refuse("No task of these setups matches --only and --sets. The ids are in tests/agent-trials/tasks-*.json.", HELP);
}

const HEAVY = new Set(["speak", "transcribe", "cutout", "upscale", "clean_audio", "edit_video", "add_captions", "reframe_video", "find_moments", "identify_speakers", "remove_music", "run_batch"]);
// An oracle is one command, or a list of commands to run in order.
const oracleSteps = task => !task.oracle ? [] : Array.isArray(task.oracle[0]) ? task.oracle : [task.oracle];

async function toolIdMap() {
  const { TOOL_REGISTRY } = await import(join(ROOT, "src/tools/registry.js"));
  return Object.fromEntries(TOOL_REGISTRY.filter(t => t.mcpToolName).map(t => [t.mcpToolName, t.id]));
}

function seeded(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function sample(list, n, seed) {
  const r = seeded(seed), copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; }
  return copy.slice(0, n);
}

if (opt["cli-version"] === "latest") {
  opt["cli-version"] = execFileSync("npm", ["view", "tooldrawer@latest", "version"], { encoding: "utf8" }).trim();
  log(`--cli-version latest is ${opt["cli-version"]}`);
}

function setupLabel(setup) {
  if (opt.oracle) return "oracle";
  if (setup.kind === "local" && opt["local-mcp"] === "npx") return setup.id + "-npx";
  if (setup.kind === "cli" && opt["cli-version"] !== "checkout") return `${setup.id}-${opt["cli-version"]}`;
  return setup.id;
}

function tasksFor(setup) {
  const sets = opt.sets.split(",");
  let can = sets.includes("can") ? (setup.surface === "hosted" ? SETS.hosted : SETS.local) : [];
  let cannot = sets.includes("cannot") ? SETS.cannot : [];
  if (opt.only) { const ids = new Set(opt.only.split(",")); can = can.filter(t => ids.has(t.id)); cannot = cannot.filter(t => ids.has(t.id)); }
  if (opt.sample) {
    const n = Number(opt.sample), seed = Number(opt.seed);
    can = sample(can, n, seed); cannot = sample(cannot, Math.max(1, Math.round(n / 3)), seed + 1);
  }
  return [...can.map(t => ({ task: t, kind: "can" })), ...cannot.map(t => ({ task: t, kind: "cannot" }))];
}

// The CLI setup needs `npx -y tooldrawer` to resolve to the build under test. npm finds a
// package in node_modules of any parent folder, so work folders sit under a prefix that has it.
// The checkout's package is packed per commit, so a later run never reuses an older build; a
// dirty tree is packed fresh every run.
function prepareCliPrefix(root, version) {
  const tag = version !== "checkout" ? version : `checkout-${git.commit.slice(0, 7)}${git.dirty ? "-dirty-" + stamp : ""}`;
  const prefix = join(root, `cli-${tag}`);
  if (existsSync(join(prefix, "node_modules/.bin/tooldrawer"))) return prefix;
  mkdirSync(prefix, { recursive: true });
  writeFileSync(join(prefix, "package.json"), JSON.stringify({ name: "agent-trial-prefix", private: true }));
  let spec = `tooldrawer@${version}`;
  if (version === "checkout") {
    const out = execFileSync("npm", ["pack", join(ROOT, "packages/tooldrawer"), "--pack-destination", prefix, "--json"], { encoding: "utf8" });
    spec = join(prefix, JSON.parse(out)[0].filename);
  }
  log(`installing ${version === "checkout" ? "the checkout's package" : spec} for the CLI setup`);
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel", "error", spec], { cwd: prefix, stdio: ["ignore", "ignore", "inherit"] });
  return prefix;
}

function mutex() {
  let last = Promise.resolve();
  return fn => { const run = last.then(fn, fn); last = run.catch(() => {}); return run; };
}

async function pool(items, n, fn) {
  const results = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; results[k] = await fn(items[k], k); }
  }));
  return results;
}

async function runSetup(setupId, ctx) {
  const setup = parseSetup(setupId), label = setupLabel(setup);
  const items = tasksFor(setup);
  const outDir = join(ctx.outDir, label);
  mkdirSync(outDir, { recursive: true });
  const info = { id: setup.id, label, agent: setup.agent, surface: setup.surface, kind: setup.kind, version: opt.oracle ? "oracle" : setup.adapter.version(), model: null };
  if (setup.kind === "local") info.local_mcp = opt["local-mcp"];
  if (setup.kind === "cli") info.cli_version = opt["cli-version"];
  if (!opt.oracle) {
    const pf = await setup.adapter.available();
    if (!pf.ok) { log(`${label}: unavailable: ${pf.reason}`); return { ...info, unavailable: pf.reason, results: [] }; }
  }
  // Scratch folders are per run, so two runs at once (another thread's, or a repeat) never share them.
  let workBase = join(ctx.workRoot, ctx.runId, label);
  if (setup.kind === "cli" && !opt.oracle) workBase = join(prepareCliPrefix(ctx.workRoot, opt["cli-version"]), ctx.runId + "-" + label);
  const heavy = mutex();
  const usual = setup.agent === "opencode" ? 600 : 300;
  const resultsFile = join(outDir, "results.jsonl");
  let done = 0, stopped = null;
  const results = await pool(items, Number(opt.concurrency), async ({ task, kind }) => {
    const isHeavy = setup.surface === "local" && kind === "can" && HEAVY.has(task.tool[0]);
    const go = async () => {
      if (stopped) return null;
      const taskOut = join(outDir, task.id); mkdirSync(taskOut, { recursive: true });
      const dirs = { home: join(workBase, task.id, "home"), work: join(workBase, task.id, "work") };
      rmSync(join(workBase, task.id), { recursive: true, force: true });
      mkdirSync(dirs.work, { recursive: true });
      for (const f of task.fixtures || []) copyFileSync(join(ctx.fixtures, f), join(dirs.work, f));
      const timeout = Number(opt.timeout || Math.max(usual, task.timeoutSec || 0));
      const before = snapshot(dirs.work);
      const t0 = Date.now();
      let r, parsed;
      if (opt.oracle) {
        r = { code: 0, out: "", err: "" };
        for (const step of oracleSteps(task)) {
          r = await runProcess({ cmd: process.execPath, args: [CLI, ...step, "--json", "--quiet"], env: { ...process.env, TOOLDRAWER_CACHE_DIR: ctx.cacheDir } }, dirs.work, timeout * 1000);
          if (r.code !== 0) break;
        }
        parsed = { model: "oracle", toolCalls: [], shellCommands: oracleSteps(task).map(step => "tooldrawer " + step.join(" ")), finalText: r.out };
        writeFileSync(join(taskOut, "transcript.jsonl"), r.out);
        writeFileSync(join(taskOut, "transcript.stderr.txt"), r.err);
      } else {
        parsed = await setup.adapter.run({ prompt: task.prompt, cwd: dirs.work, home: dirs.home, setup: setup.kind, mcpUrl: opt["mcp-url"], localMcpCommand: localMcpCommand(opt["local-mcp"]),
          env: { TOOLDRAWER_CACHE_DIR: ctx.cacheDir, TD_SPEECH_DIR: dirs.work }, timeoutMs: timeout * 1000, transcriptPath: join(taskOut, "transcript.jsonl"), model: opt.model });
        r = { code: parsed.exitCode, timedOut: parsed.timedOut };
        if (/login/.test(parsed.error || "") && setup.agent === "codex") throw Error(parsed.error);
        // A provider limit (opencode's free usage cap) is not the agent's choice: the task did not
        // run. Stop the setup; this and later tasks are left out of the rates, not scored as misses.
        if (/^provider:/.test(parsed.error || "")) {
          stopped ||= { reason: parsed.error, after: done, at: new Date().toISOString() };
          writeFileSync(join(taskOut, "result.json"), JSON.stringify({ id: task.id, kind, aborted: parsed.error }, null, 2));
          if (!opt["keep-work"]) rmSync(join(workBase, task.id), { recursive: true, force: true });
          log(`${label} ${task.id}: stopped (${parsed.error})`);
          return null;
        }
      }
      // Local tasks check the result. Hosted tasks with a cli hand-off check what that command made,
      // when the agent ran it (an agent with a shell can follow the hosted result's localCli).
      const checkSpec = kind !== "can" ? null : setup.surface === "local" ? task.check
        : task.cli && toolDrawerActions(parsed).some(a => a.via === "cli" && a.name === task.cli.tool) ? task.cli.check : null;
      const check = checkSpec
        ? await runCheck({ ...task, check: checkSpec }, { work: dirs.work, before, answer: parsed.finalText, fixtures: ctx.fixtures, cacheDir: ctx.cacheDir }).catch(e => ({ passed: false, detail: { reason: "check_error" } }))
        : undefined;
      const result = { ...scoreTask({ task, kind, surface: setup.surface, parsed, check, toolIds: ctx.toolIds, origins: ctx.origins, exit: r }), ms: Date.now() - t0 };
      if (check) result.check = check;
      writeFileSync(join(taskOut, "result.json"), JSON.stringify(result, null, 2));
      appendFileSync(resultsFile, JSON.stringify(result) + "\n");
      if (!opt["keep-work"]) rmSync(join(workBase, task.id), { recursive: true, force: true });
      done++;
      const mark = kind === "cannot" ? (result.false_use ? "FALSE-USE" : "ok") : result.detail?.reason === "no_music_reference" ? "export only, no music reference" : result.success ? "ok" : result.picked ? "picked,not-done" : "missed";
      log(`${label} [${done}/${items.length}] ${task.id}: ${mark}${result.actions.length ? " (" + result.actions.join(", ") + ")" : ""} ${Math.round(result.ms / 1000)}s`);
      return result;
    };
    return isHeavy ? heavy(go) : go();
  });
  if (!opt["keep-work"]) rmSync(workBase, { recursive: true, force: true });
  info.model = results.map(r => r?.model).find(Boolean) || null;
  if (stopped) { info.stopped = `${stopped.reason}; stopped after ${stopped.after} of ${items.length} tasks at ${stopped.at.slice(0, 16)}Z`; log(`${label}: ${info.stopped}`); }
  return { ...info, results: results.filter(Boolean) };
}

function rescore(dir) {
  const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
  return summary.setups.map(s => {
    if (s.unavailable) return { ...s, results: [] };
    const setup = parseSetup(s.id), aborted = [];
    const all = [...SETS.local, ...SETS.hosted, ...SETS.cannot];
    const results = readdirSync(join(dir, s.label)).filter(id => existsSync(join(dir, s.label, id, "transcript.jsonl"))).map(id => {
      const prev = JSON.parse(readFileSync(join(dir, s.label, id, "result.json"), "utf8"));
      if (prev.aborted) { aborted.push(prev.aborted); return null; }
      const text = readFileSync(join(dir, s.label, id, "transcript.jsonl"), "utf8");
      const task = all.find(t => t.id === id);
      if (!task) return null;
      const parsed = s.version === "oracle" ? { model: "oracle", toolCalls: [], shellCommands: oracleSteps(task).map(step => "tooldrawer " + step.join(" ")), finalText: text } : setup.adapter.parse(text);
      if (parsed.error?.startsWith("provider:")) { aborted.push(parsed.error); return null; }
      parsed.model ||= prev.model;
      const r = { ...scoreTask({ task, kind: prev.kind, surface: setup.surface, parsed, check: prev.check, toolIds: ctx.toolIds, origins: ctx.origins, exit: { code: prev.exit_code, timedOut: prev.timed_out } }), ms: prev.ms };
      if (prev.check) r.check = prev.check;
      return r;
    }).filter(Boolean);
    if (aborted.length && !s.stopped) s.stopped = `${aborted[0]}; ${aborted.length} tasks stopped`;
    return { ...s, results };
  });
}

const pct = v => v == null ? "–" : (v * 100).toFixed(1) + "%";
function table(setups) {
  const rows = [["setup", "can", "success", "pick", "outcome", "cannot", "false use", "agent", "model"]];
  for (const s of setups) {
    if (s.unavailable) { rows.push([s.label, "–", "–", "–", "–", "–", "–", s.version || "–", "unavailable: " + s.unavailable]); continue; }
    if (s.stopped) { rows.push([s.label, "–", "–", "–", "–", "–", "–", s.version || "–", s.stopped]); continue; }
    const m = s.summary;
    rows.push([s.label, String(m.can), pct(m.success_rate), pct(m.pick_rate), pct(m.outcome_rate), String(m.cannot), pct(m.false_use_rate), s.version || "–", s.model || "–"]);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
  return rows.map(r => r.map((c, i) => c.padEnd(w[i])).join("  ")).join("\n");
}

const git = gitState(ROOT);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19) + "-" + git.commit.slice(0, 7);
// Set before the first tool command, so the ones this runner starts itself are marked as a test too.
const qaRun = opt.rescore ? undefined : currentQaRun();
const ctx = {
  workRoot: join(process.env.AGENT_TRIALS_WORK || join(tmpdir(), "tooldrawer-agent-trials")),
  cacheDir: resolve(process.env.TOOLDRAWER_CACHE_DIR || join(ROOT, "dist/agent-trials/cache")),
  fixtures: join(ROOT, "dist/agent-trials/fixtures"),
  toolIds: await toolIdMap(),
  // A remote setup's panel links point at the MCP server's own origin.
  origins: [new URL(opt["mcp-url"]).origin],
};

// One run: every setup once. With --repeat N each pass is its own run, with its own run id,
// folder, summary and score records, so --summary can read the spread.
async function runOnce(rep) {
  const runId = stamp + (repeat > 1 ? `-r${rep}` : "");
  Object.assign(ctx, { runId, outDir: opt.rescore ? resolve(opt.rescore) : join(ROOT, "dist/agent-trials", (opt.oracle ? "oracle-" : "") + runId) });
  let setups;
  if (opt.rescore) {
    setups = rescore(ctx.outDir);
  } else {
    mkdirSync(ctx.outDir, { recursive: true });
    log(`run ${runId}${repeat > 1 ? ` (${rep} of ${repeat})` : ""}: ${setupIds.join(", ")}; transcripts in ${ctx.outDir}`);
    setups = [];
    for (const id of setupIds) setups.push(await runSetup(id, ctx));
  }
  if (!opt["keep-work"] && !opt.rescore) rmSync(join(ctx.workRoot, runId), { recursive: true, force: true });
  for (const s of setups) s.summary = summarize(s.results);
  const out = { v: 1, run_id: runId, qa_run: qaRun, commit: git.commit, dirty: git.dirty, at: new Date().toISOString(), mcp_url: opt["mcp-url"], oracle: Boolean(opt.oracle), targets: TARGETS,
    setups: setups.map(({ results, ...s }) => ({ ...s, runs: results.length })) };
  writeFileSync(join(ctx.outDir, opt.rescore ? "summary.rescored.json" : "summary.json"), JSON.stringify(out, null, 2));
  if (!opt["no-scores"] && !opt.oracle) {
    const records = setups.filter(s => !s.unavailable && !s.stopped && s.results.length).flatMap(s => scoreRecords(s.label, s.summary, { run_id: runId, git }));
    const file = appendScores(records);
    if (file) log(`scores: ${records.length} records in ${file}`);
  }
  if (opt.json) console.log(JSON.stringify(out, null, 2));
  else console.log(table(out.setups));
  return out.setups;
}

if (!opt.rescore) {
  // Models once into a scratch cache, then the synthetic inputs.
  for (const t of ["speak", "transcribe", "cutout", "upscale"]) {
    execFileSync(process.execPath, [CLI, "cache", "prepare", t, "--json", "--quiet"], { env: { ...process.env, TOOLDRAWER_CACHE_DIR: ctx.cacheDir }, stdio: ["ignore", "ignore", "inherit"] });
  }
  await buildFixtures(ctx.fixtures, { cacheDir: ctx.cacheDir, log });
  if (setupIds.some(id => tasksFor(parseSetup(id)).some(({ task }) => task.fixtures?.includes(HIGHLIGHTS)))) {
    buildHighlightsFixture(ctx.fixtures);
  }
  // The video tools' model files are about 600 MB, so only a run with a video task fetches them.
  if (setupIds.some(id => tasksFor(parseSetup(id)).some(({ task }) => task.fixtures?.includes(VIDEO)))) {
    log("preparing the video tools (about 600 MB the first time)");
    // The browser code is built, not committed. Without it every video task would fail.
    if (!existsSync(join(ROOT, "packages/tooldrawer/src/video-runtime/agent.js"))) throw Error("Run npm run build:video-cli first, or name the other tasks with --only.");
    buildVideoFixture(ctx.fixtures);
    for (const tool of ["edit-video", "reframe-video"]) execFileSync(process.execPath, [CLI, "cache", "prepare", tool, "--json", "--quiet"], { env: { ...process.env, TOOLDRAWER_CACHE_DIR: ctx.cacheDir }, stdio: ["ignore", "ignore", "inherit"] });
  }
}
const finished = [];
for (let rep = 1; rep <= repeat; rep++) finished.push(...await runOnce(rep));
process.exitCode = exitCode(finished);
if (process.exitCode === 2) log(["No setup was measured, so this run says nothing about the targets.",
  ...finished.map(s => `  ${s.label}: ${s.unavailable || s.stopped || "no task matched"}`)].join("\n"));
