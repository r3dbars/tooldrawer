#!/usr/bin/env node
// Seed stored scores for one commit, usually the last release, so the release score gate has a
// baseline (docs/agent-loop.md, "Release gate"). It checks the commit out in a temporary worktree
// and runs that commit's own scripts there: its own `npm run check`, its own verify-local-package
// and its own `bench:models` for each required task. A seed measures what that release shipped,
// never this checkout's step list on old code. Every record goes through this checkout's gate
// writer into the durable store. Heavy: run it inside a heavy-job slot.
//
//   npm run score:seed -- --baseline --port 9341        the newest live-* tag reachable from HEAD
//   npm run score:seed -- <sha|tag> --port 9341         any commit
//   options: --only check,local-package,bench,parity  --tasks voice,cutout  --keep (leave the worktree)  --dry-run
//            --install (npm ci the commit's own dependencies instead of linking this checkout's)
//
// What each part records:
//   check          the commit's own step records when its check writes them (PR #37 on); else one
//                  whole-run record set: passed (1 or 0 of n=1), failed, duration_ms. Also every
//                  discovery record its check wrote.
//   local-package  its own records when its script writes them, else its report via the current adapter.
//   bench          its own records when its bench writes them, else results.json via the current
//                  adapter. A task the commit's bench does not have is reported and left out; the
//                  comparison then shows it as new.
// Before anything runs it checks the worktree has the pinned wrangler, packages/tooldrawer/node_modules
// and the model cache (dist/qa-models), and fails in seconds with the exact fix.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fromBench, fromLocalPackage } from "./collect.mjs";
import { score, validateScore } from "./contracts.mjs";
import { GATES, writeGateScores } from "./gate-scores.mjs";
import { gitRunner, resolveBaseline, storeDir } from "./history.mjs";
import { requiredChecks } from "./release-scores.mjs";
import { preflight, preflightError } from "./preflight.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const PARTS = ["check", "local-package", "bench", "parity"];
// What a seed links into the worktree from a checkout that has them installed.
const LINKS = ["node_modules", "packages/tooldrawer/node_modules", "dist/qa-models"];

export function benchTasks(required = requiredChecks()) {
  return required.filter(c => c.check.startsWith("bench.")).map(c => c.check.slice("bench.".length));
}

// The commands one seed runs, in order, all inside the worktree. Pure, so a dry run and the tests
// can show it. `has` says what the commit's own scripts support (see scriptsAt).
export function seedPlan({ commit, port, only = PARTS, tasks = benchTasks(), worktree, has = {} }) {
  const steps = [];
  if (only.includes("check")) steps.push({ part: "check", cmd: "npm", args: ["run", "check"] });
  if (only.includes("local-package")) {
    const report = has.report === false ? join(worktree, `dist/local-package/report-${os.platform()}-${os.arch()}.json`) : join(worktree, "dist/local-package/seed-report.json");
    steps.push({ part: "local-package", cmd: "node", report,
      args: ["scripts/verify-local-package.mjs", "--release", "--skip-models", "--perf", "warn", ...(has.report === false ? [] : ["--report", report])] });
  }
  if (only.includes("bench")) for (const task of tasks)
    steps.push({ part: "bench", task, cmd: "npm", args: ["run", "bench:models", "--", "--run", task], env: { QA_PORT: String(port) },
      ...(has.tasks && !has.tasks.has(task) && { absent: true }) });
  if (only.includes("parity")) steps.push({ part: "parity", cmd: "npm", args: ["run", "parity", "--", "--port", String(port)],
    env: { QA_PORT: String(port) }, absent: has.parity === false });
  return { commit, worktree, port, steps };
}

// What the commit's own scripts support, read from its files: the bench tasks it lists (GROUPS in
// tool-metrics.mjs, in run.mjs before that) and whether its verify-local-package takes --report.
export function scriptsAt(worktree, { read = f => readFileSync(f, "utf8") } = {}) {
  const text = f => { try { return read(join(worktree, f)); } catch { return ""; } };
  const bench = text("scripts/bench/run.mjs");
  const groups = (text("scripts/bench/tool-metrics.mjs") + bench).match(/const (?:GROUPS|groups) = \{([\s\S]*?)\n\};/)?.[1] ?? "";
  const tasks = new Set([...groups.matchAll(/^\s*"?([a-z0-9-]+)"?\s*:/gm)].map(m => m[1]));
  return { parity: !!text("scripts/parity/run.mjs"), tasks: bench ? tasks : null, report: text("scripts/verify-local-package.mjs").includes("report: {") };
}

const readJson = f => JSON.parse(readFileSync(f, "utf8"));
const defaultRun = (cmd, args, { cwd, env }) => spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" }).status ?? 1;

// The checkout whose installed dependencies a seed links: this one, else the repository's main worktree.
export function dependencySource({ git = gitRunner(ROOT), exists = existsSync } = {}) {
  if (exists(join(ROOT, "node_modules"))) return ROOT;
  const main = git("worktree", "list", "--porcelain").split("\n").find(l => l.startsWith("worktree "))?.slice(9);
  return main && exists(join(main, "node_modules")) ? main : ROOT;
}

// Records the commit's own scripts wrote into the worktree's dist/scores, checked against the
// current contract. A line the current contract rejects is counted and left out.
function ownRecords(dir, commit) {
  const file = join(dir, commit + ".jsonl");
  if (!existsSync(file)) return { records: [], invalid: 0 };
  let invalid = 0;
  const records = readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap(line => {
    try { const r = validateScore(JSON.parse(line)); return r.commit === commit ? [r] : []; } catch { invalid++; return []; }
  });
  return { records, invalid };
}

// The whole check run as records, for a commit whose check writes none: the same keys the current
// check writes for the whole run, so a later candidate compares on them and never shows them missing.
export function wholeRunRecords({ ok, ms, git, at }) {
  const base = { check: "check", git, ...(at && { at }) };
  return [
    score({ ...base, metric: "passed", value: ok ? 1 : 0, unit: "count", better: "higher", n: 1, threshold: { op: ">=", value: 1 } }),
    score({ ...base, metric: "failed", value: ok ? 0 : 1, unit: "count", better: "lower", n: 1, threshold: { op: "<=", value: 0 } }),
    score({ ...base, metric: "duration_ms", value: ms, unit: "ms", better: "none" }),
  ];
}

const gateOf = check => GATES.find(g => g.checks.some(p => p.endsWith("*") ? check.startsWith(p.slice(0, -1)) : check === p))?.id ?? null;

/** Run a seed. Every dependency is injectable; returns { commit, saved, parts, plan }. */
export async function seed({ ref, baseline = false, port, only = PARTS, tasks, keep = false, dryRun = false, install = false,
  git = gitRunner(ROOT), run = defaultRun, store = storeDir(), log = console.log, tmp = os.tmpdir(), source,
  deps = (root, opts) => preflight(root, opts), clock = Date.now, write = writeGateScores } = {}) {
  if (!baseline && !ref) throw Error("Name a commit or tag, or pass --baseline.");
  if ((only.includes("bench") || only.includes("parity")) && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) throw Error("--port <QA_PORT> is required for the bench and parity.");
  const target = baseline ? resolveBaseline({ git }) : null;
  const commit = target ? target.commit : git("rev-parse", "--verify", "--quiet", ref + "^{commit}");
  if (!/^[0-9a-f]{40}$/.test(commit)) throw Error(`Unknown commit ${ref}.`);
  const worktree = dryRun ? join(tmp, "tooldrawer-seed-<random>") : mkdtempSync(join(tmp, "tooldrawer-seed-"));
  const label = `${commit.slice(0, 7)}${target ? ` (${target.source}: ${target.ref})` : ""}`;
  const show = plan => { for (const s of plan.steps) log("  " + [s.env && Object.entries(s.env).map(([k, v]) => k + "=" + v).join(" "), s.cmd, ...s.args].filter(Boolean).join(" ") + (s.absent ? "   (not in this commit: skipped)" : "")); };
  if (dryRun) {
    const plan = seedPlan({ commit, port, only, tasks: tasks ?? benchTasks(), worktree });
    log(`Seeding scores for ${label} in ${worktree}, with that commit's own scripts:`);
    show(plan);
    return { commit, plan, saved: null, parts: [] };
  }

  const sha = { commit, dirty: false };
  const scores = join(worktree, "dist/scores");
  const parts = [], converted = [];
  let plan;
  try {
    rmSync(worktree, { recursive: true, force: true });
    git("worktree", "add", "--detach", worktree, commit);
    const from = source ?? dependencySource({ git });
    if (install) {
      for (const prefix of [[], ["--prefix", "packages/tooldrawer"]])
        if (run("npm", ["ci", "--no-audit", "--no-fund", ...prefix], { cwd: worktree, env: {} }) !== 0) throw Error(`npm ci ${prefix.join(" ")} failed in ${worktree}.`);
    }
    for (const dir of LINKS) {
      if (install && dir.endsWith("node_modules")) continue;
      if (existsSync(join(from, dir)) && !existsSync(join(worktree, dir))) {
        mkdirSync(join(worktree, dir, ".."), { recursive: true });
        symlinkSync(realpathSync(join(from, dir)), join(worktree, dir));
      }
    }
    // Fail in seconds, before minutes of checks, when the worktree cannot run them.
    const needs = [...new Set([...(only.includes("check") ? ["wrangler", "package", "models"] : []), ...(only.includes("local-package") ? ["package"] : [])])];
    const problems = needs.length ? deps(worktree, { needs, source: from }) : [];
    if (problems.length) throw preflightError(problems, `score:seed ${commit.slice(0, 7)}`);

    plan = seedPlan({ commit, port, only, tasks: tasks ?? benchTasks(), worktree, has: scriptsAt(worktree) });
    log(`Seeding scores for ${label} in ${worktree}, with that commit's own scripts:`);
    show(plan);
    // The commit's own writers put records in the worktree's dist/scores and never in the store:
    // the seed saves them below, through this checkout's writer and contract.
    const env = { TOOLDRAWER_SCORES_DIR: scores, TOOLDRAWER_LOOP_HOME: join(worktree, "dist/seed-home") };
    for (const s of plan.steps) {
      const name = s.task ? "bench." + s.task : s.part;
      if (s.absent && s.part === "parity") {
        log("This commit predates parity. The gate will show parity as new.");
        parts.push({ part: "parity", ok: true, absent: true });
        continue;
      }
      if (s.absent) { log(`${name}: not in ${commit.slice(0, 7)}'s bench, left out`); parts.push({ part: s.part, task: s.task, ok: false, absent: true }); continue; }
      if (s.report) rmSync(s.report, { force: true });
      const results = s.part === "bench" ? join(worktree, `dist/bench-${port}/results.json`) : null;
      if (results) rmSync(results, { force: true });
      const t = clock();
      const status = run(s.cmd, s.args, { cwd: worktree, env: { ...env, ...s.env } });
      const ms = clock() - t;
      if (s.part === "check" || s.part === "parity") { parts.push({ part: s.part, ok: status === 0, ms }); continue; }
      try {
        if (s.part === "local-package") converted.push(...fromLocalPackage(readJson(s.report), { git: sha }));
        else if (existsSync(results)) converted.push(...fromBench(readJson(results)).filter(r => r.commit === commit));
        else { log(`${name}: no results at ${commit.slice(0, 7)}`); parts.push({ part: s.part, task: s.task, ok: false }); continue; }
        parts.push({ part: s.part, ...(s.task && { task: s.task }), ok: status === 0, ms });
      } catch (e) {
        log(`${name}: report unreadable (${e.message})`);
        parts.push({ part: s.part, ...(s.task && { task: s.task }), ok: false, ms });
      }
    }

    // Older scripts call a tree dirty for any untracked file, and the links this seed made are
    // untracked. When no tracked file changed, the commit's tree is exactly what it shipped.
    const tracked = git("-C", worktree, "status", "--porcelain", "--untracked-files=no");
    const clean = r => tracked ? r : { ...r, dirty: false };
    if (tracked) log(`the run changed tracked files in ${worktree}; its records stay marked dirty`);
    // Prefer what the commit's own scripts recorded; convert its reports only for checks it did not record.
    const own = ownRecords(scores, commit);
    if (own.invalid) log(`${own.invalid} record${own.invalid === 1 ? "" : "s"} the commit wrote do not match the current contract and were left out`);
    const ownChecks = new Set(own.records.map(r => r.check));
    const records = [...own.records, ...converted.filter(r => !ownChecks.has(r.check))].map(clean);
    const check = parts.find(p => p.part === "check");
    if (check && !own.records.some(r => r.check === "check" && r.metric === "passed")) {
      log(`check: ${commit.slice(0, 7)}'s own check writes no step scores; recording the whole run (${check.ok ? "passed" : "failed"})`);
      records.push(...wholeRunRecords({ ok: check.ok, ms: check.ms, git: { commit, dirty: !!tracked } }));
    }
    const byGate = new Map();
    for (const r of records) {
      const id = gateOf(r.check);
      if (!id) { log(`left out a record for unknown check ${r.check}`); continue; }
      byGate.set(id, [...(byGate.get(id) ?? []), r]);
    }
    const saved = { added: 0, kept: 0 };
    for (const [id, list] of byGate) {
      const r = write(id, list, { dir: join(worktree, "dist/seed-scores"), save: true, store, log: () => {} });
      saved.added += r.saved?.added ?? 0; saved.kept += r.saved?.kept ?? 0;
    }
    log(`Saved ${saved.added} new score${saved.added === 1 ? "" : "s"} for ${commit.slice(0, 7)} to ${store} (${saved.kept} already there).`);
    for (const p of parts) log(`  ${p.ok ? "ok  " : "FAIL"} ${p.task ? "bench." + p.task : p.part}${p.absent ? " (not in this commit)" : ""}`);
    return { commit, plan, saved, parts };
  } finally {
    if (!keep) {
      try { git("worktree", "remove", "--force", worktree); } catch { rmSync(worktree, { recursive: true, force: true }); }
    } else log(`Worktree kept: ${worktree}`);
  }
}

const USAGE = `Usage: npm run score:seed -- (--baseline | <sha|tag>) --port <QA_PORT> [--only ${PARTS.join(",")}] [--tasks a,b] [--install] [--keep] [--dry-run]`;

export async function main(argv, io = {}) {
  const log = io.log ?? console.log, error = io.error ?? console.error;
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
      baseline: { type: "boolean" }, port: { type: "string" }, only: { type: "string" }, tasks: { type: "string" },
      keep: { type: "boolean" }, install: { type: "boolean" }, "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } } }));
  } catch (e) { error(e.message + "\n" + USAGE); return 2; }
  if (values.help) { log(USAGE); return 0; }
  const only = values.only ? values.only.split(",") : PARTS;
  if (only.some(p => !PARTS.includes(p)) || positionals.length > 1 || (values.baseline && positionals.length)) { error(USAGE); return 2; }
  try {
    const r = await seed({ ...io, ref: positionals[0], baseline: values.baseline, port: values.port ? Number(values.port) : undefined, only,
      tasks: values.tasks?.split(","), keep: values.keep, install: values.install, dryRun: values["dry-run"], log });
    return r.parts.every(p => p.ok) ? 0 : 1;
  } catch (e) { error(e.message); return 2; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
