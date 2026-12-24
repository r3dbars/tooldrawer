// Shared records for agent loops: one score record per measured value and one finding per
// field regression. Every gate, benchmark and report that an agent reads writes these shapes,
// so a loop can compare a candidate with a baseline without knowing which script produced it.
//
// Records hold fixed labels and numbers only. Never put user text, file names, URLs, error
// messages or anything a person typed into a record. See docs/agent-loop.md.
import { appendFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import os from "node:os";

export const VERSION = 1;
export const SCORES_DIR = "dist/scores";
export const LABEL = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
export const VERDICTS = ["pass", "fail", "info", "skip"];
export const BETTER = ["higher", "lower", "none"];
export const SOURCES = ["local", "fleet", "ci", "field", "device", "host"];
export const SEVERITIES = ["high", "medium", "low"];
// persistent: still above the evidence threshold with no measurable move from the baseline.
export const TRAFFIC = ["field", "audit"];
export const DIRECTIONS = ["regressed", "improved", "new", "gone", "persistent"];
// Cohort dimensions a finding may slice by. Values are telemetry labels, never free text.
export const COHORT_KEYS = ["tool", "surface", "host_app", "client", "platform", "device_class", "browser",
  "os_major", "major", "gpu_vendor", "backend", "model", "model_rev", "variant", "model_variant", "runtime", "fallback_reason", "cpu_reason",
  "stage", "err_code", "err_name", "status", "route", "method", "app_build", "release", "destination"];

const fail = (what, why) => { throw Error(`Invalid ${what}: ${why}`); };
const label = (v, what, optional = false) => {
  if (v == null && optional) return;
  if (typeof v !== "string" || !LABEL.test(v)) fail(what, "expected a fixed label, got " + JSON.stringify(v));
};
const finite = (v, what, nullable = false) => {
  if (v === null && nullable) return;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(what, "expected a finite number");
};
const oneOf = (v, list, what) => { if (!list.includes(v)) fail(what, "expected one of " + list.join(", ")); };
const iso = (v, what) => { if (typeof v !== "string" || Number.isNaN(Date.parse(v))) fail(what, "expected an ISO time"); };

// A score: one measured value from one check at one commit.
//   check    which gate or benchmark, e.g. "discovery", "bench.transcribe", "voice-gate"
//   tool     tool id or null for app-wide values
//   metric   what was measured, e.g. "top1_rate", "wer_clean", "p95_ms", "passed"
//   value    number, or null when the check could not measure (verdict must then be skip or fail)
//   unit     "ratio", "ms", "db", "count", "bool", "bytes", "x"
//   better   which direction is an improvement; "none" for pass/fail facts
//   verdict  pass | fail against `threshold`, info when no threshold, skip when not measured
//   threshold optional { op: ">=" | "<=" | "==" , value }
//   n        sample count behind the value, when it is an aggregate
export function validateScore(r) {
  if (!r || typeof r !== "object") fail("score", "not an object");
  if (r.v !== VERSION) fail("score.v", "expected " + VERSION);
  label(r.check, "score.check");
  label(r.tool, "score.tool", true);
  label(r.metric, "score.metric");
  finite(r.value, "score.value", true);
  label(r.unit, "score.unit");
  oneOf(r.better, BETTER, "score.better");
  oneOf(r.verdict, VERDICTS, "score.verdict");
  if (r.value === null && !["skip", "fail"].includes(r.verdict)) fail("score.verdict", "a missing value must be skip or fail");
  if (r.threshold != null) {
    oneOf(r.threshold.op, [">=", "<=", "=="], "score.threshold.op");
    finite(r.threshold.value, "score.threshold.value");
  }
  if (!/^[0-9a-f]{7,40}$/.test(r.commit || "")) fail("score.commit", "expected a git sha");
  if (typeof r.dirty !== "boolean") fail("score.dirty", "expected boolean");
  oneOf(r.source, SOURCES, "score.source");
  iso(r.at, "score.at");
  if (r.n != null && !(Number.isInteger(r.n) && r.n >= 0)) fail("score.n", "expected a count");
  if (r.seed != null && !Number.isInteger(r.seed)) fail("score.seed", "expected an integer");
  label(r.run_id, "score.run_id", true);
  if (!r.env || typeof r.env !== "object") fail("score.env", "missing");
  for (const k of ["os", "arch", "node"]) label(r.env[k], "score.env." + k);
  label(r.env.host, "score.env.host", true);
  const extra = Object.keys(r).filter(k => !["v", "check", "tool", "metric", "value", "unit", "better", "verdict",
    "threshold", "commit", "dirty", "source", "at", "n", "seed", "run_id", "env"].includes(k));
  if (extra.length) fail("score", "unknown keys " + extra.join(", "));
  return r;
}

export function verdictFor(value, threshold) {
  if (value === null) return "skip";
  if (!threshold) return "info";
  const { op, value: t } = threshold;
  return (op === ">=" ? value >= t : op === "<=" ? value <= t : value === t) ? "pass" : "fail";
}

// HEAD when this process started. A run that outlives a checkout or commit measures the old tree
// but would label its records with whichever HEAD it read last, so appendScores marks such records
// dirty (see headGuard). Null outside a git checkout.
const readHead = cwd => {
  try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return null; }
};
export const RUN_START = { cwd: process.cwd(), head: readHead(process.cwd()) };

// Records about this run's HEAD (at start or now) are marked dirty when HEAD moved during the run:
// they may measure one tree under another tree's commit. A dirty record never counts for the
// release gate or a clean comparison. Records for other commits (a report collected from an
// earlier run) pass through unchanged. Returns { records, moved }.
export function headGuard(records, { start = RUN_START.head, now = readHead(RUN_START.cwd) } = {}) {
  if (!start || !now || start === now) return { records, moved: false };
  const ours = c => c && (start.startsWith(c) || now.startsWith(c) || c.startsWith(start) || c.startsWith(now));
  let moved = false;
  records = records.map(r => {
    if (!ours(r.commit) || r.dirty) return r;
    moved = true;
    return { ...r, dirty: true };
  });
  return { records, moved };
}

let cachedGit;
export function gitState(cwd = process.cwd()) {
  return cachedGit ??= readGitState(cwd);
}

export function readGitState(cwd) {
  try {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd, encoding: "utf8" }).trim() !== "";
    return { commit, dirty };
  } catch { return { commit: "0000000", dirty: true }; }
}

export function envLabels(host) {
  const clean = s => String(s).toLowerCase().replace(/[^a-z0-9_.:-]/g, "-").slice(0, 64);
  return { os: clean(os.platform()), arch: clean(os.arch()), node: clean(process.versions.node), ...(host && { host: clean(host) }) };
}

// Build a valid score with commit, environment and verdict filled in.
// missing: the verdict for a gated value that is null. "skip" when the check could not run at all
// (its own failure is recorded elsewhere); "fail" when it ran but produced no value for a gate,
// since a gate with nothing to judge has not been met.
export function score({ check, tool = null, metric, value, unit, better = "none", threshold, n, seed, run_id,
  source = "local", host, at = new Date().toISOString(), git = gitState(), missing = "skip" }) {
  const verdict = (value ?? null) === null && threshold && missing === "fail" ? "fail" : verdictFor(value ?? null, threshold);
  const r = { v: VERSION, check, tool, metric, value: value ?? null, unit, better,
    verdict, commit: git.commit, dirty: git.dirty, source, at, env: envLabels(host) };
  if (threshold) r.threshold = threshold;
  if (n != null) r.n = n;
  if (seed != null) r.seed = seed;
  if (run_id) r.run_id = run_id;
  return validateScore(r);
}

// Append scores to dist/scores/<commit>.jsonl. Returns the file path.
export function appendScores(records, { dir = SCORES_DIR, guard = headGuard, warn = m => console.error(m) } = {}) {
  if (!records.length) return null;
  records.forEach(validateScore);
  const guarded = guard(records);
  if (guarded.moved) warn(`HEAD moved from ${RUN_START.head?.slice(0, 7)} during this run, so its scores are marked dirty. Rerun on a checkout that stays put.`);
  records = guarded.records;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, records[0].commit + ".jsonl");
  appendFileSync(file, records.map(r => JSON.stringify(r)).join("\n") + "\n");
  return file;
}

// Read every score for a commit, or all commits when commit is omitted. Invalid lines throw.
export function readScores({ commit, dir = SCORES_DIR } = {}) {
  if (!existsSync(dir)) return [];
  const files = commit ? [commit + ".jsonl"] : readdirSync(dir).filter(f => f.endsWith(".jsonl"));
  return files.filter(f => existsSync(join(dir, f))).flatMap(f =>
    readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map(line => validateScore(JSON.parse(line))));
}

// The key two scores share when they measure the same thing.
export const scoreKey = r => [r.check, r.tool ?? "-", r.metric, r.env.host ?? r.env.os].join("|");

// A finding: one field cohort whose metric moved, with a way to reproduce it.
//   cohort   { [COHORT_KEYS]: label } describing who is affected
//   current/baseline  rates or values over the two windows; lower/upper are confidence bounds
//   repro    { qa_flow, device_profile, url_path, host_app } as far as known; all labels or paths
//   traffic  optional: "audit" when the finding comes from synthetic audit traffic
//            (loop:triage --cohort audit), with qa_runs naming the runs. Absent means field data.
export function validateFinding(f) {
  if (!f || typeof f !== "object") fail("finding", "not an object");
  if (f.v !== VERSION) fail("finding.v", "expected " + VERSION);
  label(f.id, "finding.id");
  label(f.metric, "finding.metric");
  if (!f.cohort || typeof f.cohort !== "object") fail("finding.cohort", "missing");
  for (const [k, v] of Object.entries(f.cohort)) {
    if (!COHORT_KEYS.includes(k)) fail("finding.cohort", "unknown dimension " + k);
    label(v, "finding.cohort." + k);
  }
  finite(f.current, "finding.current", true);
  finite(f.baseline, "finding.baseline", true);
  finite(f.lower, "finding.lower", true);
  finite(f.upper, "finding.upper", true);
  if (!(Number.isInteger(f.n) && f.n >= 0)) fail("finding.n", "expected a count");
  oneOf(f.severity, SEVERITIES, "finding.severity");
  oneOf(f.direction, DIRECTIONS, "finding.direction");
  if (!f.window) fail("finding.window", "missing");
  iso(f.window.from, "finding.window.from");
  iso(f.window.to, "finding.window.to");
  if (f.traffic !== undefined) oneOf(f.traffic, TRAFFIC, "finding.traffic");
  if (f.qa_runs !== undefined) {
    if (f.traffic !== "audit" || !Array.isArray(f.qa_runs) || !f.qa_runs.length || f.qa_runs.length > 20)
      fail("finding.qa_runs", "expected 1-20 QA run ids on an audit finding");
    f.qa_runs.forEach((r, i) => label(r, "finding.qa_runs." + i));
  }
  if (f.repro != null) {
    const allowed = ["qa_flow", "device_profile", "url_path", "host_app"];
    for (const [k, v] of Object.entries(f.repro)) {
      if (!allowed.includes(k)) fail("finding.repro", "unknown key " + k);
      if (k === "url_path" ? !(typeof v === "string" && /^\/[A-Za-z0-9/_.-]*$/.test(v)) : (label(v, "finding.repro." + k), false))
        fail("finding.repro.url_path", "expected a site path without query");
    }
  }
  return f;
}
