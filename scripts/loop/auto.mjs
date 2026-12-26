#!/usr/bin/env node
// Hill-climb loop: one unattended pass from the weakest scores to pull requests for the owner.
//
//   npm run loop:auto               only the plan: steps 2 and 3 on paper, nothing written or started
//   npm run loop:auto -- --run      the whole pass below
//   npm run loop:auto -- --reap     only step 1: clean up after earlier runs, then exit
//   Every option: USAGE below, or npm run loop:auto -- --help
//
// 1. Start: take locks/auto.lock (one run at a time), then reap what earlier runs left behind:
//    stale heavy-job slots, dead fix runs, interrupted and unregistered worktrees.
// 2. Candidates from three sources, merged and ranked: hill-climb targets (scripts/loop/targets.mjs)
//    and bench thresholds (scripts/bench/tool-metrics.mjs) against their newest stored scores, and
//    briefed field findings in the ledger. Failing first, then targets by distance to their goal
//    (the most room first, as loop:targets ranks them), then bench gates by the least headroom.
//    Skips a candidate that is wont_fix, at its goal, has a fix pull request open, or was reverted
//    within the cooldown with no new commits in its scope since.
// 3. Briefs for score targets go to dist/loop/briefs/<id>.md and a ledger entry (source "score").
// 4. `npm run loop:fix` for the top picks, each in its own worktree, slot and QA_PORT. loop:fix
//    opens a pull request against dev only on KEEP. This loop never merges, releases or deploys.
//    A target with held-out guards passes --guard <target>: loop:fix seals the guard paths from the
//    agent, scores the guards on both sides after it stops and keeps the fix only when all held.
// 5. fix-runs/auto-<run>/summary.json in the loop home: candidates, picks and each verdict.
//
// Exit codes: 0 done (every pick reached keep or revert, or nothing to do), 1 a pick was broken,
// 2 could not run (bad arguments, another run holds the lock), 3 interrupted (signal, crash or
// --max-minutes). SIGINT, SIGTERM and SIGHUP stop every fixer, which frees its slot, removes its
// base worktree and records it as interrupted; the next start removes the rest. See docs/agent-loop.md.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { isMain, readArgs, refuse } from "../args.mjs";
import { SCORES_DIR, readScores } from "./contracts.mjs";
import { budgetFor } from "./budgets.mjs";
import { loopHome, storeDir } from "./history.mjs";
import { DEFAULT_SCORES, GRACE_MS, MEASURE_PATHS, MIN_TARGET_GAIN, REPO, reproFromBrief } from "./fix.mjs";
import { interruptRun, listRuns, ownerLive, reapRuns, runsDir, takeRunLock, writeJson } from "./runs.mjs";
import { SLOT_COUNT, reapStale } from "./slots.mjs";
import { parallelJobsEnv } from "./test-concurrency.mjs";
import { COMMAND, guidesFor } from "./triage.mjs";
import { ledgerPath, readLedger, recordScoreTarget } from "./ledger.mjs";
import { FIXER_BUDGET_USD } from "./schedule-packet.mjs";
import { GUARD_FILES, TARGETS, guardsOf, headroom } from "./targets.mjs";
import { TOOL_METRICS } from "../bench/tool-metrics.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const EXIT = { done: 0, pick_broken: 1, broken: 2, interrupted: 3 };
export const DEFAULTS = { max: 3, parallel: 1, maxMinutes: 180, maxBudgetUsd: FIXER_BUDGET_USD, cooldownDays: 7, port: 9170, base: "origin/dev" };
const DAY = 86400000;
const FIX = join(ROOT, "scripts/loop/fix.mjs");
const SEVERITY_MARGIN = { high: -1, medium: -0.5, low: -0.25 };
// Ledger statuses (scripts/loop/ledger.mjs) past the fixer: a field finding there is done; a score
// target waits for its fix to ship and verify before it climbs again.
const DONE_STATUSES = ["merged", "released", "verified", "verified_in_field"];
const SHIPPING = { merged: "fix merged, waiting on a release", released: "fix released, waiting on scores to verify it" };
// The measuring stick a score reads, named in its brief. loop:fix refuses every MEASURE_PATHS
// entry (and scripts/loop/) on every run, so this only tells the fixer which ones matter here.
// The guard generator is left out: the brief never points at a guard set (loop:fix seals it).
export function protectFor(check) {
  const shown = MEASURE_PATHS.filter(p => !GUARD_FILES.includes(p));
  if (check === "discovery") return shown.filter(p => p.startsWith("tests/"));
  if (check.startsWith("bench.") || check === "mcp-perf") return shown.filter(p => p.startsWith("scripts/bench/"));
  if (check === "page-bytes") return ["scripts/loop/page-bytes.mjs"];
  return [];
}

// Score runs a side for a target's gate: timings drift with machine load, so three; quality scores
// and bytes hold still between runs, and two repeats let a small steady gain clear the spread rule.
export const repeatFor = c => c.kind === "speed" ? 3 : 2;

// ---- Scores ----

const keyOf = (check, tool, metric) => `${check}|${tool ?? "-"}|${metric}`;

// Newest record per (check, tool, metric) across the score store and dist/scores. Clean records
// beat dirty ones; then the newest wins. Records from `skip` commits never count: loop:fix saves
// each run's head scores to the store, and a reverted head's 1.0 once hid its target as at goal.
export function latestScores({ dirs = [storeDir(), join(ROOT, SCORES_DIR)], skip = new Set() } = {}) {
  const best = new Map();
  for (const dir of dirs) {
    let records = [];
    try { records = readScores({ dir }); } catch { continue; }
    for (const r of records) {
      if (skip.has(r.commit)) continue;
      const k = keyOf(r.check, r.tool, r.metric);
      const b = best.get(k);
      if (!b || (b.dirty && !r.dirty) || (b.dirty === r.dirty && Date.parse(r.at) > Date.parse(b.at))) best.set(k, r);
    }
  }
  return best;
}

// Distance from the threshold as a fraction of it: negative when failing, null when unknown.
export function marginOf(value, threshold) {
  if (value == null || !threshold || !Number.isFinite(threshold.value)) return null;
  const { op, value: t } = threshold;
  const d = op === "<=" || op === "<" ? t - value : op === "==" ? -Math.abs(value - t) : value - t;
  return d / (Math.abs(t) || 1);
}

// A threshold from the record, else the target, else a hard limit in the budgets.
function thresholdOf(record, fallback) {
  if (record?.threshold) return record.threshold;
  if (fallback) return fallback;
  const lim = record && budgetFor(record)?.limits?.[0];
  return lim ? { op: lim.op, value: lim.value } : null;
}

const scoreCommand = cmd => (cmd && !DEFAULT_SCORES.includes(cmd) ? cmd : null);
export const targetId = id => "target." + String(id).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-").slice(0, 56);

// ---- Candidates ----

// A command loop:fix can run as the repro: an npm script without shell operators (triage's COMMAND).
const runnable = (...cmds) => cmds.find(c => COMMAND.test(c || "")) ?? null;

function fromScore({ source, id, tool, kind, check, metric, better, goal, score, repro, heavy, minutes, scope, notes, guard, threshold: fallback }, latest) {
  const record = latest.get(keyOf(check, tool, metric)) ?? null;
  const threshold = thresholdOf(record, fallback);
  const value = record?.value ?? null;
  const margin = marginOf(value, threshold);
  const dir = better ?? record?.better ?? "higher";
  // A hill-climb target's distance to its goal (scripts/loop/targets.mjs headroom), 0 at or past it.
  const hasGoal = Number.isFinite(goal);
  const room = hasGoal ? headroom({ better: dir, goal }, value) : null;
  const failing = (margin != null && margin < 0) || record?.verdict === "fail";
  // A target at its goal, a ratio already at 1 (higher is better), or a ratio or count already at 0
  // (lower is better) has nowhere to climb, unless it fails a threshold.
  const atBest = value != null && !failing && (hasGoal ? room === 0 : ((record?.unit === "ratio" && dir === "higher" && value >= 1) ||
    (["ratio", "count"].includes(record?.unit) && dir === "lower" && value <= 0)));
  return {
    id: targetId(id), target: id, source, tool: tool ?? null, kind: kind ?? "quality", check, metric, better: dir,
    value, threshold, ...(hasGoal && { goal, headroom: room }), at_best: atBest, margin, failing, n: record?.n ?? null,
    commit: record?.commit ?? null, measured_at: record?.at ?? null,
    // A target's evidence is its own score (loop:fix --target); a bench gate's command doubles as its repro.
    score, repro: source === "target" ? runnable(repro) : runnable(repro, score), heavy: !!heavy, minutes: minutes ?? null, scope: scope ?? ["src/"],
    protect: protectFor(check), notes: notes ?? null,
    // How many held-out guards gate a fix (scripts/loop/targets.mjs). Never their values or paths:
    // the brief says only that they exist.
    guards: source === "target" ? guardsOf({ guard, tool, better: dir }).length : 0,
  };
}

// (a) Hill-climb targets.
export const targetCandidates = (latest, targets = TARGETS) => targets.map(t => fromScore({ source: "target", ...t }, latest));

// (b) Every bench threshold a shipped tool must keep.
export function benchCandidates(latest, metrics = TOOL_METRICS) {
  const out = [];
  for (const [tool, entry] of Object.entries(metrics)) {
    for (const [task, gates] of Object.entries(entry.thresholds ?? {})) {
      for (const [metric, threshold] of Object.entries(gates)) {
        const cmd = `npm run bench:models -- --run ${task}`;
        out.push(fromScore({ source: "bench", id: `bench.${task}.${metric}`, tool, kind: "quality", check: "bench." + task, metric,
          better: threshold.op.startsWith("<") ? "lower" : "higher", score: cmd, repro: cmd, heavy: true, minutes: 15,
          scope: ["src/"], threshold, notes: `Gate from scripts/bench/tool-metrics.mjs for ${tool}.` }, latest));
      }
    }
  }
  return out;
}

// (c) Field findings with a brief, waiting for a fix.
export function findingCandidates(ledger, { root = REPO } = {}) {
  const out = [];
  for (const e of ledger.values()) {
    if (e.kind === "target" || e.source === "score" || !["brief_written", "reverted"].includes(e.status)) continue;
    let repro = null;
    try { repro = reproFromBrief(readFileSync(resolve(root, e.brief || join("dist/loop/briefs", e.id + ".md")), "utf8")); } catch { /* no brief */ }
    out.push({ id: e.id, source: "finding", tool: e.cohort?.tool ?? null, kind: "reliability", check: "field", metric: e.metric, better: null,
      value: null, threshold: null, margin: SEVERITY_MARGIN[e.severity] ?? -0.25, failing: true, severity: e.severity, score: null, repro,
      heavy: true, minutes: null, scope: ["src/"], protect: [], notes: null });
  }
  return out;
}

const SOURCE_ORDER = { finding: 0, target: 1, bench: 2 };
// Failing first (by margin), then measured targets with room to their goal (the most room first),
// then the rest by the least margin to a threshold, then the unmeasured.
const tier = c => c.failing ? 0 : c.headroom > 0 ? 1 : c.margin != null ? 2 : c.value != null ? 3 : 4;
export const compareCandidates = (a, b) => tier(a) - tier(b) || (tier(a) === 1 ? b.headroom - a.headroom : (a.margin ?? 0) - (b.margin ?? 0))
  || SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] || a.id.localeCompare(b.id);

// Merge, keep the first of each (check, tool, metric) so a target beats the same bench gate (and
// takes its threshold when it has none), then rank.
export function mergeCandidates(lists) {
  const seen = new Map(), out = [];
  for (const c of lists.flat()) {
    const k = c.source === "finding" ? "finding|" + c.id : keyOf(c.check, c.tool, c.metric);
    const kept = seen.get(k);
    if (kept) {
      if (!kept.threshold && c.threshold) {
        kept.threshold = c.threshold;
        kept.margin = marginOf(kept.value, kept.threshold);
        kept.failing = kept.margin != null && kept.margin < 0;
      }
      continue;
    }
    seen.set(k, c);
    out.push(c);
  }
  return out.sort(compareCandidates);
}

// The last fix run of a ledger entry, whichever shape the ledger keeps (fix_runs list or fix_run).
const lastFixRun = e => (Array.isArray(e?.fix_runs) && e.fix_runs.length ? e.fix_runs[e.fix_runs.length - 1] : e?.fix_run) ?? null;
const branchStem = id => "loop/fix-" + id.replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

// Why a candidate cannot run now, or null. openPrs: head branch names of open loop PRs, or null
// when GitHub could not be asked. newCommits(since, scope) -> true when the base has commits there.
// The npm script a repro command runs: "npm run bench:discovery -- --check" -> "bench:discovery".
export const scriptOf = cmd => String(cmd || "").replace(/^(?:QA_[A-Z_]+=\S+ )*/, "").match(/^npm run (\S+)/)?.[1] ?? null;

export function skipReason(c, { entry, openPrs, newCommits, running = [], baseScripts = null, cooldownDays = DEFAULTS.cooldownDays, now = new Date() }) {
  if (entry?.status === "wont_fix") return "wont_fix";
  const live = running.find(r => r.id === c.id);
  if (live) return `a fix run is in progress (${live.run}, pid ${live.pid})`;
  if (c.source === "finding" && DONE_STATUSES.includes(entry?.status)) return "already fixed (" + entry.status + ")";
  if (c.source !== "finding" && SHIPPING[entry?.status]) return SHIPPING[entry.status];
  if (entry?.status === "fix_pr_open") return "fix pull request open";
  const stem = branchStem(c.id);
  const open = openPrs?.find(b => b === stem || new RegExp("^" + stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "-\\d+$").test(b));
  if (open) return "fix pull request open (" + open + ")";
  const last = lastFixRun(entry);
  if (!openPrs && last?.verdict === "keep" && last.pr && !DONE_STATUSES.includes(entry?.status)) return `fix pull request #${last.pr} may be open`;
  if (last?.verdict === "revert" || entry?.status === "reverted") {
    const at = Date.parse(last?.at ?? entry?.marked ?? entry?.last_seen ?? 0);
    const days = (now.getTime() - at) / DAY;
    if (days < cooldownDays && !newCommits(new Date(at).toISOString(), c.scope))
      return `reverted ${days.toFixed(1)} days ago; no new commits in ${c.scope.join(", ")} since (cooldown ${cooldownDays} days)`;
  }
  if (c.at_best) return c.goal != null ? `already at its goal (${num(c.goal)})` : "already at its best possible value";
  if (!c.repro && !scoreCommand(c.score)) return "no runnable repro or score command";
  for (const [what, cmd] of [["repro", c.repro], ["score", scoreCommand(c.score)]]) {
    const script = scriptOf(cmd);
    if (baseScripts && script && !baseScripts.has(script)) return `${what} script ${script} is not in the base's package.json`;
  }
  return null;
}

// ---- Briefs for score targets ----

const num = v => v == null ? "unknown" : Number.isInteger(v) ? String(v) : String(+Number(v).toPrecision(4));
const pct = m => m == null ? "unknown" : (m >= 0 ? "+" : "") + (m * 100).toFixed(1) + "%";

export function renderTargetBrief(c) {
  const where = c.tool ? `tool \`${c.tool}\`` : "app-wide";
  const dir = c.better === "lower" ? "lower" : "higher";
  return [
    `# Fix brief: ${c.id}`,
    "",
    `Hill-climb target \`${c.target}\`: move \`${c.metric}\` (check \`${c.check}\`, ${where}) ${dir} without regressing any other score. Fix it in a worktree off \`dev\` and prove it with scores. Do not push, merge, release or deploy.`,
    "",
    "## Target",
    "",
    "| Field | Value |", "| --- | --- |",
    `| target | \`${c.target}\` (${c.source === "bench" ? "bench threshold, scripts/bench/tool-metrics.mjs" : "hill-climb target, scripts/loop/targets.mjs"}) |`,
    `| kind | ${c.kind} |`,
    `| check | \`${c.check}\` |`,
    `| tool | ${c.tool ? "`" + c.tool + "`" : "-"} |`,
    `| metric | \`${c.metric}\` (${dir} is better) |`,
    `| current | ${num(c.value)}${c.n != null ? ` (n ${c.n})` : ""}${c.commit ? `, commit ${c.commit.slice(0, 10)}` : ""}${c.measured_at ? `, ${c.measured_at.slice(0, 10)}` : ""} |`,
    `| threshold | ${c.threshold ? `${c.threshold.op} ${num(c.threshold.value)}` : "none"} |`,
    ...(c.goal != null ? [`| goal | ${num(c.goal)} (${c.headroom == null ? "unmeasured" : (c.headroom * 100).toFixed(1) + "% of the way still to go"}) |`] : []),
    `| headroom | ${pct(c.margin)}${c.failing ? " (failing)" : ""} |`,
    "",
    ...(c.notes ? [c.notes, ""] : []),
    ...(c.repro ? ["## Reproduce", "", "```sh", c.repro, "```", ""] : []),
    "## Score",
    "",
    "```sh", c.score, "```",
    "",
    "It appends score records to `dist/scores/<commit>.jsonl`. The runner runs it on the base and on your change.",
    "",
    "## Scope hints",
    "",
    ...c.scope.map(p => `- \`${p}\``),
    ...(c.protect.length ? ["", "Do not edit the measuring stick: " + c.protect.map(p => "`" + p + "`").join(", ") + ". The gate refuses a fix that touches it."] : []),
    "",
    "## Read first",
    "",
    ...guidesFor({ cohort: c.tool ? { tool: c.tool } : {}, metric: c.metric }).map(([p, why]) => `- \`${p}\`: ${why}`),
    "",
    "## Verification bar",
    "",
    "1. The runner records scores on the base commit and on your fix commit, then runs `npm run score -- compare <base> <head>`.",
    `2. Must improve: \`${c.metric}\` moves ${dir} past the run-to-run spread of its repeats and by at least ${+(MIN_TARGET_GAIN * 100).toFixed(2)}% of its base value (loop:fix --target). Budgets bound regressions on other keys, not this gain: a small, real move counts.`,
    "3. Must not regress: every other score key (check, tool, metric, host) holds or improves. A skipped score is not a pass.",
    c.repro ? "4. The repro command above passes on your change, and so does `npm run check:fast`." : "4. `npm run check:fast` passes on your change.",
    "5. Improve the tool itself. Changing queries, fixtures, references, thresholds or budgets to move the number is not a fix.",
    ...(c.guards ? [`6. Held out: ${c.guards === 1 ? "a guard check" : c.guards + " guard checks"} built from other cases and scored the same way, after you stop, must be no worse than on the base. You never see them. A change that only fits the cases above fails there.`] : []),
    "",
    "## Privacy rules",
    "",
    "- Telemetry sends fixed labels, counts and timings only. Never send or log user text, audio, files, transcripts, names, URLs or error messages in basic traffic.",
    "- Use synthetic input, fictional names and example domains in tests, fixtures and commits.",
    "- Keep scores and reports in `dist/`, out of Git.",
    "- This brief holds labels and numbers only.",
    "",
  ].join("\n");
}

// ---- Plan ----

// Fix-run heads that are not on the base: their scores measure a change the base does not have
// (a revert, or a pull request still waiting), so they never stand in for the base's value.
export function offBaseHeads({ root = REPO, home = loopHome(), base = DEFAULTS.base } = {}) {
  const heads = new Set(listRuns({ home }).map(r => r.summary?.head ?? r.state?.head).filter(h => typeof h === "string" && /^[0-9a-f]{40}$/.test(h)));
  for (const h of heads) if (spawnSync("git", ["merge-base", "--is-ancestor", h, base], { cwd: root }).status === 0) heads.delete(h);
  return heads;
}

export function defaultDeps({ root = REPO, base = DEFAULTS.base, home = loopHome() } = {}) {
  return {
    latest: () => latestScores({ dirs: [storeDir(), join(root, SCORES_DIR)], skip: offBaseHeads({ root, home, base }) }),
    // Head branches of open pull requests with the approval label; null when gh cannot answer.
    openPrs() {
      const r = spawnSync("gh", ["pr", "list", "--state", "open", "--label", "needs-owner-approval", "--json", "headRefName", "--limit", "200"],
        { cwd: root, encoding: "utf8", timeout: 30000 });
      if (r.status !== 0) return null;
      try { return JSON.parse(r.stdout).map(p => p.headRefName); } catch { return null; }
    },
    // npm scripts in the base's package.json; null when it cannot be read.
    baseScripts() {
      const r = spawnSync("git", ["show", base + ":package.json"], { cwd: root, encoding: "utf8" });
      try { return r.status === 0 ? new Set(Object.keys(JSON.parse(r.stdout).scripts || {})) : null; } catch { return null; }
    },
    newCommits(since, scope) {
      const r = spawnSync("git", ["log", "-1", "--format=%H", "--since=" + since, base, "--", ...scope], { cwd: root, encoding: "utf8" });
      return r.status === 0 && r.stdout.trim() !== "";
    },
  };
}

export function plan({ ledger: ledgerFile = ledgerPath(), root = REPO, home = loopHome(), max = DEFAULTS.max, only, cooldownDays = DEFAULTS.cooldownDays,
  targets = TARGETS, metrics = TOOL_METRICS, now = new Date(), deps = defaultDeps({ root, home }) } = {}) {
  const latest = deps.latest();
  const ledger = readLedger(ledgerFile);
  let candidates = mergeCandidates([findingCandidates(ledger, { root }), targetCandidates(latest, targets), benchCandidates(latest, metrics)]);
  if (only?.length) candidates = candidates.filter(c => only.includes(c.id) || only.includes(c.target));
  const openPrs = deps.openPrs();
  // Fix runs still going, from this loop or a loop:fix started by hand.
  const running = listRuns({ home }).filter(r => !r.summary && r.state.status === "running" && ownerLive(r.state)).map(r => r.state);
  const baseScripts = deps.baseScripts?.() ?? null;
  for (const c of candidates) c.skip = skipReason(c, { entry: ledger.get(c.id), openPrs, newCommits: deps.newCommits, running, baseScripts, cooldownDays, now });
  const picks = candidates.filter(c => !c.skip).slice(0, max);
  return { candidates, picks, open_prs_checked: openPrs !== null };
}

// Write the briefs for score picks and register them in the ledger.
export function writeBriefs(picks, { root = REPO, ledger = ledgerPath(), now = new Date() } = {}) {
  const written = [];
  for (const c of picks) {
    if (c.source === "finding") { c.brief = null; continue; }
    const rel = join("dist/loop/briefs", c.id + ".md");
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), renderTargetBrief(c));
    recordScoreTarget({ ledger, id: c.id, target_id: c.target, target: { check: c.check, metric: c.metric, tool: c.tool, better: c.better },
      brief: rel, now, severity: c.failing ? "high" : "medium" });
    c.brief = rel;
    written.push(rel);
  }
  return written;
}

// The loop:fix arguments for one pick.
// A score candidate's gate is its own move: --target <check>/<metric>, --repeat runs a side.
export function fixArgs(c, o, port) {
  return [c.id, "--json", ...(c.repro ? ["--repro", c.repro] : []), "--port", String(port),
    ...(scoreCommand(c.score) ? ["--score", c.score] : []),
    ...(c.source !== "finding" && c.check && c.metric ? ["--target", `${c.check}/${c.metric}`, "--repeat", String(repeatFor(c))] : []),
    ...(c.source === "target" && c.guards ? ["--guard", c.target] : []),
    ...(o.base ? ["--base", o.base] : []), ...(o.model ? ["--model", o.model] : []),
    ...(o.maxTurns ? ["--max-turns", String(o.maxTurns)] : []), ...(o.maxBudgetUsd ? ["--max-budget-usd", String(o.maxBudgetUsd)] : []),
    ...(o.timeoutMin ? ["--timeout-min", String(o.timeoutMin)] : []), ...(o.agentCmd ? ["--agent-cmd", o.agentCmd] : []),
    ...(o.pr === false ? ["--no-pr"] : []), ...(o.slot === false ? ["--no-slot"] : [])];
}

// ---- Run ----

// Ids given with --only that no target, bench gate or briefed finding has.
function unknownIds(only, { ledger, root }) {
  if (!only) return [];
  const known = mergeCandidates([findingCandidates(readLedger(ledger), { root }), targetCandidates(new Map()), benchCandidates(new Map())]).flatMap(c => [c.id, c.target]);
  return only.filter(id => !known.includes(id));
}

// Auto runs whose process died without finishing are marked interrupted.
export function reapAutoRuns({ home = loopHome(), now = new Date() } = {}) {
  const dir = runsDir(home), fixed = [];
  if (!existsSync(dir)) return fixed;
  for (const n of readdirSync(dir).filter(n => n.startsWith("auto-"))) {
    const file = join(dir, n, "summary.json");
    let s;
    try { s = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
    if (s.status !== "running" || ownerLive(s)) continue;
    writeJson(file, { ...s, status: "interrupted", reason: "process gone; found by the next start", finished: now.toISOString() });
    fixed.push(s.run);
  }
  return fixed;
}

const stampOf = d => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").toLowerCase();
const brief = c => ({ id: c.id, source: c.source, tool: c.tool, check: c.check, metric: c.metric, value: c.value, guards: c.guards ?? 0,
  threshold: c.threshold, ...(c.goal != null && { goal: c.goal, headroom: c.headroom == null ? null : +c.headroom.toFixed(4) }),
  margin: c.margin == null ? null : +c.margin.toFixed(4), failing: c.failing, skip: c.skip ?? null });

// One fixer as a child process. Resolves its result from the run registry (or its JSON output).
function startFix(c, args, { home, runId, env, log, onSpawn }) {
  return new Promise(done => {
    const child = spawn(process.execPath, [FIX, ...args], { stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env, LOOP_FIX_PARENT: String(process.pid), LOOP_AUTO_RUN: runId } });
    onSpawn(child);
    let stdout = "";
    child.stdout.on("data", d => { stdout += d; });
    child.stderr.on("data", d => log(String(d)));
    child.on("exit", (code, signal) => {
      const run = listRuns({ home }).filter(r => r.state.auto_run === runId && r.state.id === c.id).pop();
      let json = null;
      try { json = JSON.parse(stdout.trim()); } catch { /* registry is enough */ }
      const s = run?.summary, st = run?.state;
      done({ id: c.id, source: c.source, code: code ?? null, signal: signal ?? null, run: st?.run ?? json?.run ?? null,
        verdict: s?.verdict ?? (st && st.status !== "running" ? "interrupted" : json?.verdict ?? (st ? "interrupted" : "broken")),
        step: s?.step ?? st?.step ?? json?.step ?? null, reason: s?.reason ?? st?.reason ?? json?.reason ?? (st ? null : "loop:fix exited " + code + " before it registered a run"),
        ...(s?.pr && { pr: s.pr.number, pr_url: s.pr.url }), ...(s?.compare && { counts: s.compare.counts }),
        ...(s?.gates?.agent?.limited && { limited: true }),
        ...(s?.gates?.agent?.cost_usd != null && { cost_usd: s.gates.agent.cost_usd }),
        ...(s?.guards && { guards_held: s.guards.held, guards: s.guards.rows.length }) });
    });
  });
}

export async function runAuto(o, { root = REPO, home = loopHome(), ledger = ledgerPath(), deps, out = console.log, err = console.error,
  graceMs = GRACE_MS + 5000, now = new Date() } = {}) {
  deps ??= defaultDeps({ root, home, base: o.base ?? DEFAULTS.base });
  const max = o.max ?? DEFAULTS.max, parallel = Math.min(o.parallel ?? DEFAULTS.parallel, SLOT_COUNT), budget = o.maxBudgetUsd ?? DEFAULTS.maxBudgetUsd;
  const say = o.json ? () => {} : m => out("loop:auto " + m);
  const unknown = unknownIds(o.only, { ledger, root });
  if (unknown.length) {
    err(`loop:auto: no candidate is named ${unknown.join(", ")}. npm run loop:auto -- --json lists them all.`);
    return EXIT.broken;
  }

  if (!o.run && !o.reap) {
    const p = plan({ ledger, root, home, max, only: o.only, cooldownDays: o.cooldownDays, now, deps });
    const briefs = Object.fromEntries(p.picks.filter(c => c.source !== "finding").map(c => [`dist/loop/briefs/${c.id}.md`, renderTargetBrief(c)]));
    if (o.json) out(JSON.stringify({ candidates: p.candidates.map(brief), picks: p.picks.map(c => c.id), briefs, open_prs_checked: p.open_prs_checked }, null, 2));
    else {
      out(formatPlan(p));
      for (const [path, text] of Object.entries(briefs)) out(`\n----- would write ${path} -----\n${text}`);
      const n = p.picks.length, cost = n === 1 ? `1 fixer, at most $${budget}` : `${n} fixers, at most $${budget} each and $${n * budget} in all`;
      out(`\nNothing was started. ${n ? `Add --run to start ${cost}.` : "There is nothing to fix."}`);
    }
    return EXIT.done;
  }

  const runId = "auto-" + stampOf(now);
  let lock;
  try { lock = takeRunLock("auto", { home, info: { run: runId } }); } catch (e) {
    err("loop:auto: " + e.message);
    return EXIT.broken;
  }
  const runDir = join(runsDir(home), runId);
  mkdirSync(runDir, { recursive: true });
  const summaryFile = join(runDir, "summary.json");
  const summary = { run: runId, pid: process.pid, host: os.hostname(), started: now.toISOString(), status: "running",
    options: { max, parallel, max_minutes: o.maxMinutes ?? DEFAULTS.maxMinutes, cooldown_days: o.cooldownDays ?? DEFAULTS.cooldownDays,
      pr: o.pr !== false, max_budget_usd: budget, ...(o.agentCmd && { agent_cmd: true }), ...(o.only && { only: o.only }) },
    reaped: null, candidates: [], picks: [], results: [] };
  const save = () => writeJson(summaryFile, summary);
  save();

  const children = new Set();
  let stopping = null, timer = null;
  const stop = reason => {
    if (stopping) { for (const c of children) c.kill("SIGKILL"); return; }
    stopping = reason;
    err(`loop:auto: ${reason}; stopping ${children.size} fixer(s)`);
    for (const c of children) c.kill("SIGTERM");
    setTimeout(() => { for (const c of children) c.kill("SIGKILL"); }, graceMs).unref();
  };
  const handlers = { SIGINT: () => stop("SIGINT"), SIGTERM: () => stop("SIGTERM"), SIGHUP: () => stop("SIGHUP") };
  const onCrash = e => stop("error: " + (e?.message || e));
  for (const [s, h] of Object.entries(handlers)) process.on(s, h);
  process.on("uncaughtException", onCrash);
  process.on("unhandledRejection", onCrash);

  let code = EXIT.done;
  try {
    // 1. Reap what earlier runs left behind.
    // Runs first: a dead fixer's own slot is freed at once, before the 30 minute rule looks at it.
    const runs = reapRuns({ root, home, ledger, now, log: say });
    summary.reaped = { slots: reapStale({ home, maxGoneMin: 30 }), runs, auto_runs: reapAutoRuns({ home, now }) };
    if (lock.stale) say("replaced a stale auto.lock");
    for (const s of summary.reaped.slots) say(`freed slot-${s.slot}: ${s.reason}`);
    save();
    if (o.reap) {
      const r = summary.reaped.runs;
      say(`reaped: ${r.interrupted.length} dead run(s) recorded as interrupted, ${r.removed.length} worktree(s) removed, ${r.kept.length} kept with a verdict, ${summary.reaped.auto_runs.length} auto run(s) marked interrupted`);
      return code;
    }

    // 2 and 3. Plan, briefs, ledger.
    const p = plan({ ledger, root, home, max, only: o.only, cooldownDays: o.cooldownDays, now, deps });
    summary.candidates = p.candidates.map(brief);
    summary.open_prs_checked = p.open_prs_checked;
    writeBriefs(p.picks, { root, ledger, now });
    summary.picks = p.picks.map(c => ({ id: c.id, source: c.source, brief: c.brief }));
    save();
    if (!o.json) out(formatPlan(p));
    if (!p.picks.length) say("nothing to do");

    // 4. Fixers, at most `parallel` at once, each with its own port.
    const deadline = Date.now() + (o.maxMinutes ?? DEFAULTS.maxMinutes) * 60000;
    timer = setTimeout(() => stop(`--max-minutes ${o.maxMinutes ?? DEFAULTS.maxMinutes} reached`), deadline - Date.now());
    timer.unref();
    const basePort = Number(o.port ?? process.env.QA_PORT ?? DEFAULTS.port);
    const queue = p.picks.map((c, i) => ({ c, port: basePort + i }));
    if (!queue.length) clearTimeout(timer);
    const workerCount = Math.floor(Math.min(parallel, queue.length));
    const worker = async () => {
      while (queue.length && !stopping) {
        const { c, port } = queue.shift();
        const left = Math.max(1, Math.floor((deadline - Date.now()) / 60000));
        const args = fixArgs(c, { ...o, maxBudgetUsd: budget, timeoutMin: Math.min(o.timeoutMin ?? 40, left) }, port);
        say(`start ${c.id} (${c.source}) on QA_PORT ${port}`);
        const r = await startFix(c, args, { home, runId, env: { QA_PORT: String(port), ...parallelJobsEnv(workerCount) }, log: o.json ? () => {} : t => process.stderr.write(t),
          onSpawn: child => { children.add(child); child.on("exit", () => children.delete(child)); } });
        summary.results.push(r);
        if (r.limited && !summary.deferred) {
          // Do not interrupt workers already scoring a fix. Unstarted briefs stay eligible.
          summary.deferred = queue.splice(0).map(({ c }) => c.id);
          summary.reason = "agent usage limit reached";
          say("agent usage limit reached, deferred " + summary.deferred.length + " queued fix(es)");
        }
        save();
        say(`${c.id}: ${String(r.verdict).toUpperCase()}${r.pr ? " PR #" + r.pr : ""}${r.step ? " at " + r.step : ""}${r.reason ? " (" + r.reason + ")" : ""}`);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, worker));
    if (stopping) code = EXIT.interrupted;
    else code = summary.results.some(r => r.verdict === "broken" || r.verdict === "interrupted") ? EXIT.pick_broken : EXIT.done;
  } catch (e) {
    err("loop:auto: " + e.message);
    summary.error = e.message;
    code = stopping ? EXIT.interrupted : EXIT.broken;
  } finally {
    clearTimeout(timer);
    // Any fixer of this run still registered as running lost its supervisor too: clean it now.
    for (const r of listRuns({ home }).filter(r => r.state.auto_run === runId && r.state.status === "running" && !r.summary)) {
      // The ledger keeps a fixed reason, never a crash's error text.
      const reason = !stopping ? "loop:auto ended" : stopping.startsWith("error:") ? "loop:auto crashed" : stopping;
      try { interruptRun({ runDir: r.dir, root, home, ledger, reason }); } catch (e) { err("loop:auto: cleanup: " + e.message); }
    }
    Object.assign(summary, { status: stopping ? "interrupted" : code === EXIT.broken || summary.deferred ? "broken" : "done", ...(stopping && { reason: stopping }),
      finished: new Date().toISOString(), code });
    save();
    lock.release();
    for (const [s, h] of Object.entries(handlers)) process.off(s, h);
    process.off("uncaughtException", onCrash);
    process.off("unhandledRejection", onCrash);
  }
  if (o.json) out(JSON.stringify(summary, null, 2));
  else say(`summary ${summaryFile}`);
  return code;
}

export function formatPlan({ candidates, picks }) {
  const lines = [`Candidates (${candidates.length}, ranked; failing first, then the most room to a target's goal, then the least headroom):`];
  const show = candidates.slice(0, 25);
  for (const [i, c] of show.entries()) {
    const val = c.source === "finding" ? `field finding, severity ${c.severity}`
      : c.goal != null ? `${num(c.value)}, goal ${num(c.goal)}, ${c.headroom == null ? "unmeasured" : (c.headroom * 100).toFixed(1) + "% to go"}${c.failing ? ", failing" : ""}`
      : `${num(c.value)} vs ${c.threshold ? c.threshold.op + " " + num(c.threshold.value) : "no threshold"}, headroom ${pct(c.margin)}`;
    lines.push(`${String(i + 1).padStart(3)}. ${picks.includes(c) ? "PICK" : c.skip ? "skip" : "    "} ${c.id} [${c.source}] ${val}${c.skip ? " - " + c.skip : ""}`);
  }
  if (candidates.length > show.length) lines.push(`     … ${candidates.length - show.length} more`);
  lines.push(picks.length ? `Picks: ${picks.map(c => c.id).join(", ")}` : "Picks: none");
  return lines.join("\n");
}

// ---- CLI ----

const USAGE = `Usage: npm run loop:auto -- [options]

Prints the ranked plan and the briefs it would write. Starts nothing unless --run is given.

  --run                 Start the fixers: real agents that push loop/fix-* branches and open pull requests
  --reap                Only clean up after earlier runs
  --only id,id          Only these candidates
  --max N               Fixers to start (default ${DEFAULTS.max})
  --parallel N          Fixers at once, up to ${SLOT_COUNT} (default ${DEFAULTS.parallel})
  --max-budget-usd N    Most that one fixer may spend (default ${DEFAULTS.maxBudgetUsd})
  --max-minutes N       Stop the whole run after this long (default ${DEFAULTS.maxMinutes})
  --cooldown-days N     Skip a target whose fix was reverted this recently (default ${DEFAULTS.cooldownDays})
  --base REF            Branch the fixes start from (default ${DEFAULTS.base})
  --port N              QA_PORT of the first fixer (default ${DEFAULTS.port})
  --max-turns N, --timeout-min N, --model M, --agent-cmd FILE, --no-pr, --no-slot
                        Passed on to each loop:fix
  --json                Print the plan, or the summary of the run, as JSON

Exit status: 0 done, 1 a fixer broke, 2 could not run, 3 interrupted.`;

const flag = { type: "boolean" }, value = { type: "string" };
const FLAGS = { run: flag, reap: flag, json: flag, "no-pr": flag, "no-slot": flag, only: value, max: value, parallel: value, "max-minutes": value,
  "max-budget-usd": value, "max-turns": value, "timeout-min": value, "cooldown-days": value, port: value, base: value, model: value, "agent-cmd": value };

// The flags as runAuto takes them. Throws when a value cannot be right.
export function optionsFrom(flags) {
  const number = (name, zeroOk = false) => {
    if (flags[name] === undefined) return undefined;
    const n = Number(flags[name]);
    if (!(n > 0 || (zeroOk && n === 0))) throw Error(`--${name} must be ${zeroOk ? "0 or more" : "a positive number"}`);
    return n;
  };
  const only = flags.only?.split(",").map(s => s.trim()).filter(Boolean);
  if (only && !only.length) throw Error("--only needs at least one id");
  if (flags.port !== undefined && !/^\d{4,5}$/.test(flags.port)) throw Error("--port must be a number");
  return { run: flags.run, reap: flags.reap, json: flags.json, pr: !flags["no-pr"], slot: !flags["no-slot"], only,
    max: number("max"), parallel: number("parallel"), maxMinutes: number("max-minutes"), maxBudgetUsd: number("max-budget-usd"),
    maxTurns: number("max-turns"), timeoutMin: number("timeout-min"), cooldownDays: number("cooldown-days", true),
    port: flags.port, base: flags.base, model: flags.model, agentCmd: flags["agent-cmd"] && resolve(flags["agent-cmd"]) };
}

if (isMain(import.meta)) {
  const flags = readArgs("loop:auto", USAGE, FLAGS);
  let o;
  try { o = optionsFrom(flags); } catch (error) { refuse(error.message, USAGE); }
  // A full plan can exceed the stdout pipe buffer. Let Node drain it.
  process.exitCode = await runAuto(o);
}
