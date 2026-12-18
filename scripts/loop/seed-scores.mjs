#!/usr/bin/env node
// Seed stored scores for one commit, usually the last release, so the release score gate has a
// baseline (docs/agent-loop.md, "Release gate"). It checks the commit out in a temporary worktree,
// runs the release's required checks there with this checkout's gate runners, and saves the
// records to the durable store. Heavy: run it inside a heavy-job slot.
//
//   npm run score:seed -- --baseline --port 9341        the newest live-* tag reachable from HEAD
//   npm run score:seed -- <sha|tag> --port 9341         any commit, such as a release candidate
//   options: --only check,local-package,bench  --tasks voice,ocr  --keep (leave the worktree)  --dry-run
//
// Bench tasks come from this checkout's TOOL_METRICS. A task the old commit does not have is
// reported and left out; the comparison then shows it as new.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fromBench, fromLocalPackage } from "./collect.mjs";
import { gitRunner, resolveBaseline, saveFromDist, saveScores, storeDir } from "./history.mjs";
import { requiredChecks } from "./release-scores.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const PARTS = ["check", "local-package", "bench"];

export function benchTasks(required = requiredChecks()) {
  return required.filter(c => c.check.startsWith("bench.")).map(c => c.check.slice("bench.".length));
}

// The commands one seed runs, in order. Pure, so a dry run and the tests can show it.
export function seedPlan({ commit, port, only = PARTS, tasks = benchTasks(), worktree }) {
  const steps = [];
  if (only.includes("check")) steps.push({ part: "check", label: "npm run check (this checkout's runner, in the worktree)" });
  if (only.includes("local-package")) steps.push({ part: "local-package", cmd: "node",
    args: ["scripts/verify-local-package.mjs", "--release", "--skip-models", "--perf", "warn", "--report", join(worktree, "dist/local-package/seed-report.json")] });
  if (only.includes("bench")) for (const task of tasks)
    steps.push({ part: "bench", task, cmd: "npm", args: ["run", "bench:models", "--", "--run", task], env: { QA_PORT: String(port) } });
  return { commit, worktree, port, steps };
}

const readJson = f => JSON.parse(readFileSync(f, "utf8"));
const defaultRun = (cmd, args, { cwd, env }) => spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" }).status ?? 1;

/** Run a seed. Every dependency is injectable; returns { commit, saved, parts }. */
export async function seed({ ref, baseline = false, port, only = PARTS, tasks, keep = false, dryRun = false,
  git = gitRunner(ROOT), run = defaultRun, check, store = storeDir(), log = console.log, tmp = os.tmpdir() } = {}) {
  if (!baseline && !ref) throw Error("Name a commit or tag, or pass --baseline.");
  if (only.includes("bench") && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) throw Error("--port <QA_PORT> is required for the bench.");
  const target = baseline ? resolveBaseline({ git }) : null;
  const commit = target ? target.commit : git("rev-parse", "--verify", "--quiet", ref + "^{commit}");
  if (!/^[0-9a-f]{40}$/.test(commit)) throw Error(`Unknown commit ${ref}.`);
  const worktree = dryRun ? join(tmp, "tooldrawer-seed-<random>") : mkdtempSync(join(tmp, "tooldrawer-seed-"));
  const plan = seedPlan({ commit, port, only, tasks: tasks ?? benchTasks(), worktree });
  log(`Seeding scores for ${commit.slice(0, 7)}${target ? ` (${target.source}: ${target.ref})` : ""} in ${worktree}`);
  for (const s of plan.steps) log("  " + (s.label ?? [s.env && Object.entries(s.env).map(([k, v]) => k + "=" + v).join(" "), s.cmd, ...s.args].filter(Boolean).join(" ")));
  if (dryRun) return { commit, plan, saved: null, parts: [] };

  const sha = { commit, dirty: false };
  const scoresDir = join(worktree, "dist/scores");
  const records = [], parts = [];
  try {
    rmSync(worktree, { recursive: true, force: true });
    git("worktree", "add", "--detach", worktree, commit);
    for (const dir of ["node_modules", "packages/tooldrawer/node_modules"])
      if (existsSync(join(ROOT, dir)) && existsSync(join(worktree, dir, ".."))) symlinkSync(realpathSync(join(ROOT, dir)), join(worktree, dir));
    for (const s of plan.steps) {
      if (s.part === "check") {
        const runCheck = check ?? (await import("../check.mjs")).runCheck;
        let ok = true;
        try { await runCheck({ cwd: worktree, git: sha, dir: scoresDir, save: () => ({ added: 0, kept: 0 }), log }); } catch (e) { ok = false; log("check failed: " + e.message); }
        parts.push({ part: "check", ok });
        continue;
      }
      if (s.part === "local-package") rmSync(s.args.at(-1), { force: true });
      const resultsFile = s.part === "bench" ? join(worktree, `dist/bench-${port}/results.json`) : null;
      if (resultsFile) rmSync(resultsFile, { force: true });
      const status = run(s.cmd, s.args, { cwd: worktree, env: s.env ?? {} });
      try {
        if (s.part === "local-package") records.push(...fromLocalPackage(readJson(s.args.at(-1)), { git: sha }));
        else if (existsSync(resultsFile)) records.push(...fromBench(readJson(resultsFile)).filter(r => r.commit === commit));
        else { log(`bench ${s.task}: no results at ${commit.slice(0, 7)} (task missing at that commit?)`); parts.push({ part: s.part, task: s.task, ok: false }); continue; }
        parts.push({ part: s.part, ...(s.task && { task: s.task }), ok: status === 0 });
      } catch (e) {
        log(`${s.task ?? s.part}: report unreadable (${e.message})`);
        parts.push({ part: s.part, ...(s.task && { task: s.task }), ok: false });
      }
    }
    const fromDist = saveFromDist(commit, { dist: scoresDir, store });
    const direct = saveScores(records, { store });
    const saved = { added: fromDist.added + direct.added, kept: fromDist.kept + direct.kept };
    log(`Saved ${saved.added} new score${saved.added === 1 ? "" : "s"} for ${commit.slice(0, 7)} to ${store} (${saved.kept} already there).`);
    for (const p of parts) log(`  ${p.ok ? "ok  " : "FAIL"} ${p.task ? "bench." + p.task : p.part}`);
    return { commit, plan, saved, parts };
  } finally {
    if (!keep) {
      try { git("worktree", "remove", "--force", worktree); } catch { rmSync(worktree, { recursive: true, force: true }); }
    } else log(`Worktree kept: ${worktree}`);
  }
}

const USAGE = `Usage: npm run score:seed -- (--baseline | <sha|tag>) --port <QA_PORT> [--only ${PARTS.join(",")}] [--tasks a,b] [--keep] [--dry-run]`;

export async function main(argv, io = {}) {
  const log = io.log ?? console.log, error = io.error ?? console.error;
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
      baseline: { type: "boolean" }, port: { type: "string" }, only: { type: "string" }, tasks: { type: "string" },
      keep: { type: "boolean" }, "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } } }));
  } catch (e) { error(e.message + "\n" + USAGE); return 2; }
  if (values.help) { log(USAGE); return 0; }
  const only = values.only ? values.only.split(",") : PARTS;
  if (only.some(p => !PARTS.includes(p)) || positionals.length > 1 || (values.baseline && positionals.length)) { error(USAGE); return 2; }
  try {
    const r = await seed({ ...io, ref: positionals[0], baseline: values.baseline, port: values.port ? Number(values.port) : undefined, only,
      tasks: values.tasks?.split(","), keep: values.keep, dryRun: values["dry-run"], log });
    return r.parts.every(p => p.ok) ? 0 : 1;
  } catch (e) { error(e.message); return 2; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
