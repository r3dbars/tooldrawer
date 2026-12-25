// Adaptive test and worker concurrency for multi-agent shared hosts (Compute Proposal 3).
//
// Node's `node --test` defaults to `availableParallelism() - 1` worker processes per run (17 on an
// 18-core Mac). When multiple heavy-job slots or parallel loops run at once, unbounded test runners
// oversubscribe CPU cores and drive tail-latency spikes and Worker startup timeouts.
//
// This module reads heavy-job slot occupancy read-only (never writing to the loop home):
// - Quiet solo runs (0 live slots, or only 1 live slot owned by our own process tree/group) stay
//   unbounded (`concurrency: null`) so local single-run performance is fully retained.
// - CI (`CI=true` / `CI=1`) stays unbounded unless `TOOLDRAWER_TEST_CONCURRENCY` is explicitly set.
// - When 2+ concurrent heavy jobs are active (live slots on this host + unslotted self, or
//   `TOOLDRAWER_PARALLEL_JOBS`), each run gets a fair share `floor(cpus / jobs)` clamped between
//   `min(2, nodeDefault)` and `nodeDefault`.
// - `TOOLDRAWER_TEST_CONCURRENCY` explicitly overrides (`<positive int>`, `auto`, or `off`/`default`/`unbounded`).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loopHome } from "./history.mjs";
import { listSlots, pidAlive } from "./slots.mjs";

export const CONCURRENCY_ENV = "TOOLDRAWER_TEST_CONCURRENCY";
export const PARALLEL_JOBS_ENV = "TOOLDRAWER_PARALLEL_JOBS";
export const DEFAULT_MIN_CONCURRENCY = 2;
export const DEFAULT_MAX_GONE_MIN = 30;
const MIN_MS = 60_000;
const MAX_ANCESTOR_HOPS = 32;
const MAX_POSIX_PID = 0x7fffffff;
const POS_INT = /^[1-9]\d*$/;
const UNBOUNDED_VALUES = new Set(["off", "default", "unbounded"]);
// Shell syntax, quotes, comments, tilde/brace expansion, or complex globs fall back safely to npm.
const UNSAFE_SCRIPT_SYNTAX = /['"`;|&<>()$\r\n\\?[\]{}#~]|\*\*/;
const VALUE_FLAGS = new Set([
  "--import", "--require", "-r", "--test-reporter", "--test-reporter-destination",
  "--test-global-setup", "--test-name-pattern", "--test-skip-pattern", "--test-shard", "--test-timeout",
]);
const KNOWN_BOOL_FLAGS = new Set([
  "--test-only", "--test-force-exit", "--experimental-test-coverage", "--experimental-test-module-mocks",
  "--experimental-strip-types", "--no-warnings", "--enable-source-maps", "--expose-gc",
]);

export function isCI(env = process.env) {
  const v = String(env?.CI ?? "").trim().toLowerCase();
  return v === "true" || v === "1";
}

export function parseConcurrencyEnv(raw) {
  if (raw == null) return { mode: "auto", value: null, invalid: false };
  const text = String(raw).trim();
  if (!text || text.toLowerCase() === "auto") return { mode: "auto", value: null, invalid: false };
  if (UNBOUNDED_VALUES.has(text.toLowerCase())) return { mode: "unbounded", value: null, invalid: false };
  if (POS_INT.test(text)) {
    const n = Number(text);
    if (Number.isSafeInteger(n) && n >= 1) return { mode: "explicit", value: n, invalid: false };
  }
  return { mode: "auto", value: null, invalid: true };
}

function parseParallelJobsEnv(raw) {
  const text = String(raw ?? "").trim();
  if (!POS_INT.test(text)) return 1;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

// Forward-compatible liveness check for process-group-tracked slots (pgid > 1 only: -1 signals all processes).
export function pgidAlive(pgid, { platform = process.platform, kill = process.kill } = {}) {
  if (platform === "win32" || !Number.isInteger(pgid) || pgid <= 1 || pgid > MAX_POSIX_PID) return false;
  try { kill(-pgid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function parseProcStat(statText) {
  const close = String(statText).lastIndexOf(")");
  if (close < 0) return null;
  const fields = String(statText).slice(close + 1).trim().split(/\s+/);
  const ppid = Number(fields[1]);
  const pgid = Number(fields[2]);
  return {
    ppid: Number.isInteger(ppid) && ppid > 0 ? ppid : null,
    pgid: Number.isInteger(pgid) && pgid > 1 ? pgid : null,
  };
}

function parsePsTable(psText) {
  const table = new Map();
  for (const line of String(psText).split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)(?:\s+(\d+))?$/);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), pgid: m[3] ? Number(m[3]) : null });
  }
  return table;
}

// Collect `pid`, its ancestor chain up to PID 1, and any process group IDs along that chain
// (so a reparented descendant still recognizes its own pgid-tracked slot). Never throws.
export function processLineage(pid = process.pid, {
  ppid = pid === process.pid ? process.ppid : null,
  platform = process.platform,
  readProc = p => readFileSync(`/proc/${p}/stat`, "utf8"),
  readPs = () => execFileSync("ps", ["-ax", "-o", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }),
} = {}) {
  const pids = new Set();
  const pgids = new Set();
  if (!Number.isInteger(pid) || pid <= 0) return { pids, pgids };
  pids.add(pid);
  if (Number.isInteger(ppid) && ppid > 1) pids.add(ppid);

  if (platform === "linux") {
    const visited = new Set([pid]);
    let cur = pid;
    for (let i = 0; i < MAX_ANCESTOR_HOPS && cur > 1; i++) {
      let info = null;
      try { info = parseProcStat(readProc(cur)); } catch { break; }
      if (!info) break;
      if (info.pgid && info.pgid > 1) pgids.add(info.pgid);
      const next = info.ppid;
      if (!next || next <= 1 || visited.has(next)) break;
      visited.add(next);
      pids.add(next);
      cur = next;
    }
    return { pids, pgids };
  }

  if (platform !== "win32") {
    let table;
    try { table = parsePsTable(readPs()); } catch { return { pids, pgids }; }
    const visited = new Set([pid]);
    let cur = pid;
    for (let i = 0; i < MAX_ANCESTOR_HOPS && cur > 1; i++) {
      const info = table.get(cur);
      if (!info) break;
      if (Number.isInteger(info.pgid) && info.pgid > 1) pgids.add(info.pgid);
      const next = info.ppid;
      if (!next || next <= 1 || visited.has(next)) break;
      visited.add(next);
      pids.add(next);
      cur = next;
    }
  }
  return { pids, pgids };
}

// PID set of `pid` and its ancestor chain up to PID 1. Never throws; falls back to {pid, ppid}.
export function ancestorPids(pid = process.pid, options = {}) {
  return processLineage(pid, options).pids;
}

// True when a slot directory represents a live heavy job consuming CPU on this host.
export function isSlotLive(slot, {
  host = os.hostname(),
  now = Date.now(),
  maxGoneMin = DEFAULT_MAX_GONE_MIN,
  isPidAlive = pidAlive,
  isPgidAlive = pgidAlive,
} = {}) {
  if (!slot?.taken) return false;
  if (slot.format === "json") {
    if (slot.host && slot.host !== host) return false;
    if (isPidAlive(slot.pid)) return true;
    return Number.isInteger(slot.pgid) && slot.pgid > 1 && isPgidAlive(slot.pgid);
  }
  if (slot.format === "text") {
    if (Number.isInteger(slot.pid) && slot.pid > 0) return isPidAlive(slot.pid);
    return Number.isFinite(slot.since) && (now - slot.since) < maxGoneMin * MIN_MS;
  }
  if (slot.format === "none") {
    return Number.isFinite(slot.since) && (now - slot.since) < maxGoneMin * MIN_MS;
  }
  return false;
}

function slotMatchesLineage(slot, pids, pgids = null) {
  if (Number.isInteger(slot.pid) && pids.has(slot.pid)) return true;
  if (Number.isInteger(slot.pgid) && slot.pgid > 1 && (pids.has(slot.pgid) || pgids?.has(slot.pgid))) return true;
  return false;
}

function readSlotsSafe(home) {
  try { return listSlots({ home }); } catch { return []; }
}

// Count concurrent heavy jobs on this host including the current process.
export function activeHeavyJobs({
  env = process.env,
  home = env?.TOOLDRAWER_SLOT_HOME || loopHome(env),
  slots,
  pid = process.pid,
  ppid = pid === process.pid ? process.ppid : null,
  host = os.hostname(),
  now = Date.now(),
  maxGoneMin = DEFAULT_MAX_GONE_MIN,
  isPidAlive = pidAlive,
  isPgidAlive = pgidAlive,
  ancestors,
  pgids,
  readLineage = processLineage,
  inSlot,
  parallelJobs,
} = {}) {
  const all = slots ?? readSlotsSafe(home);
  const live = all.filter(s => isSlotLive(s, { host, now, maxGoneMin, isPidAlive, isPgidAlive }));

  let holdsSlot = false;
  if (typeof inSlot === "boolean") {
    holdsSlot = inSlot && live.length > 0;
  } else if (live.length > 0) {
    if (ancestors != null) {
      holdsSlot = live.some(s => slotMatchesLineage(s, ancestors, pgids));
    } else {
      // Fast path: direct pid/ppid match avoids spawning `ps` when our immediate parent holds the slot.
      const quick = new Set([pid, ...(Number.isInteger(ppid) && ppid > 1 ? [ppid] : [])]);
      holdsSlot = live.some(s => slotMatchesLineage(s, quick, pgids));
      if (!holdsSlot) {
        // Compute lineage ONCE for all live slots (never inside `.some()`).
        const lineage = readLineage(pid, { ppid });
        holdsSlot = live.some(s => slotMatchesLineage(s, lineage.pids, pgids ?? lineage.pgids));
      }
    }
  }

  const slotJobs = live.length === 0 ? 1 : (holdsSlot ? live.length : live.length + 1);
  const hintJobs = Number.isInteger(parallelJobs) && parallelJobs > 0
    ? parallelJobs
    : parseParallelJobsEnv(env?.[PARALLEL_JOBS_ENV]);
  return { jobs: Math.max(1, slotJobs, hintJobs), liveSlots: live.length, holdsSlot, hintJobs };
}

function detectCpus(override) {
  if (Number.isInteger(override) && override >= 1) return override;
  const n = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Number.isInteger(n) && n >= 1 ? n : 1);
}

// Compute the safe --test-concurrency value, or null to retain Node's native default parallelism.
export function resolveTestConcurrency(options = {}) {
  const env = options.env ?? process.env;
  const cpus = detectCpus(options.cpus);
  const nodeDefault = Math.max(1, cpus - 1);
  const minConcurrency = Number.isInteger(options.minConcurrency) && options.minConcurrency >= 1
    ? options.minConcurrency
    : DEFAULT_MIN_CONCURRENCY;

  if (options.concurrency === null || options.concurrency === false) {
    return { concurrency: null, source: "option", cpus, jobs: 1, liveSlots: 0, holdsSlot: false };
  }
  if (Number.isInteger(options.concurrency) && options.concurrency >= 1) {
    return { concurrency: options.concurrency, source: "option", cpus, jobs: 1, liveSlots: 0, holdsSlot: false };
  }

  const parsed = parseConcurrencyEnv(env?.[CONCURRENCY_ENV]);
  if (parsed.mode === "explicit") {
    return { concurrency: parsed.value, source: "env", cpus, jobs: null, liveSlots: null, holdsSlot: null };
  }
  if (parsed.mode === "unbounded") {
    return { concurrency: null, source: "env-unbounded", cpus, jobs: null, liveSlots: null, holdsSlot: null };
  }
  if (isCI(env)) {
    return { concurrency: null, source: "ci", cpus, jobs: 1, liveSlots: 0, holdsSlot: false, ...(parsed.invalid && { invalidEnv: true }) };
  }

  const state = activeHeavyJobs({ ...options, env });
  if (state.jobs <= 1) {
    return { concurrency: null, source: "single", cpus, ...state, ...(parsed.invalid && { invalidEnv: true }) };
  }

  const floor = Math.min(minConcurrency, nodeDefault);
  const concurrency = Math.min(nodeDefault, Math.max(floor, Math.floor(cpus / state.jobs)));
  return { concurrency, source: "concurrent", cpus, ...state, ...(parsed.invalid && { invalidEnv: true }) };
}

export function testConcurrencyArgs(options = {}) {
  const { concurrency } = resolveTestConcurrency(options);
  return concurrency == null ? [] : [`--test-concurrency=${concurrency}`];
}

// Scale a fixed-size worker pool (e.g. worker_threads) proportionally across concurrent heavy jobs,
// preserving `defaultWorkers` on solo runs and CI, and never exceeding `defaultWorkers`.
export function workerConcurrency(defaultWorkers, options = {}) {
  const fallback = Math.max(1, Number.isInteger(defaultWorkers) && defaultWorkers >= 1 ? defaultWorkers : 1);
  const resolved = resolveTestConcurrency(options);
  if (resolved.concurrency == null) return fallback;
  if (resolved.source === "concurrent" && resolved.jobs > 1) {
    return Math.max(1, Math.min(fallback, resolved.concurrency, Math.floor(fallback / resolved.jobs)));
  }
  return Math.max(1, Math.min(fallback, resolved.concurrency));
}

// Environment addition for orchestrators (e.g. loop:auto --parallel N) launching sibling workers.
// Raises an inherited smaller count to match the real sibling count while preserving a larger one.
export function parallelJobsEnv(count, env = process.env) {
  const n = Number.isFinite(count) ? Math.floor(count) : 0;
  if (n <= 1) return {};
  const existing = parseParallelJobsEnv(env?.[PARALLEL_JOBS_ENV]);
  if (existing >= n) return {};
  return { [PARALLEL_JOBS_ENV]: String(n) };
}

function expandSimpleGlob(cwd, pattern) {
  if (pattern.endsWith("/")) return null;
  const dirPart = path.dirname(pattern);
  const basePart = path.basename(pattern);
  if (dirPart.includes("*")) return null;
  const regex = new RegExp("^" + basePart.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*") + "$");
  const absDir = path.resolve(cwd, dirPart);
  let entries;
  try { entries = readdirSync(absDir, { withFileTypes: true }); } catch { return null; }
  const includeHidden = basePart.startsWith(".");
  const matched = [];
  for (const entry of entries) {
    if (!includeHidden && entry.name.startsWith(".")) continue;
    if (!regex.test(entry.name)) continue;
    let isFile = entry.isFile();
    let isDir = entry.isDirectory();
    if (!isFile && !isDir && entry.isSymbolicLink()) {
      try {
        const st = statSync(path.join(absDir, entry.name));
        isFile = st.isFile();
        isDir = st.isDirectory();
      } catch {
        isFile = false;
      }
    }
    // Never silently drop matching subdirectories: fall back to npm so Node's directory discovery stays intact.
    if (isDir) return null;
    if (!isFile) continue;
    matched.push(dirPart === "." ? entry.name : path.posix.join(dirPart, entry.name));
  }
  matched.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return matched.length ? matched : null;
}

// Build a direct `node --test --test-concurrency=N ...` invocation from a package's `scripts.test`
// without editing package.json. Returns null when unbounded (so callers keep `npm test` unchanged)
// or when the script has lifecycle hooks, custom syntax, unrecognized flags, or already sets
// `--test-concurrency`. Callers needing `npm_lifecycle_event="test"` (e.g. root stale-UI-build
// warnings in scripts/test-reporter.mjs) should include it in the child env.
export function npmTestInvocation(pkgDir, options = {}) {
  const resolved = resolveTestConcurrency(options);
  if (resolved.concurrency == null) return null;

  let pkg;
  try { pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")); } catch { return null; }
  const scripts = pkg?.scripts;
  if (!scripts || typeof scripts.test !== "string" || scripts.pretest || scripts.posttest) return null;

  const raw = scripts.test.trim();
  if (!raw || UNSAFE_SCRIPT_SYNTAX.test(raw)) return null;
  const tokens = raw.split(/\s+/);
  if (tokens[0] !== "node" || tokens[1] !== "--test") return null;
  if (tokens.some(t => t === "--test-concurrency" || t.startsWith("--test-concurrency="))) return null;

  const args = ["--test", `--test-concurrency=${resolved.concurrency}`];
  let i = 2;
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") { args.push(t); i++; break; }
    if (!t.startsWith("-")) break;
    if (t.includes("=")) {
      args.push(t);
    } else if (VALUE_FLAGS.has(t)) {
      if (i + 1 >= tokens.length) return null;
      args.push(t, tokens[++i]);
    } else if (KNOWN_BOOL_FLAGS.has(t)) {
      args.push(t);
    } else {
      // Unrecognized bare flag may take a space-separated value; fall back safely to npm test.
      return null;
    }
  }
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.includes("*")) {
      const expanded = expandSimpleGlob(pkgDir, t);
      if (!expanded) return null;
      args.push(...expanded);
    } else {
      args.push(t);
    }
  }
  return { cmd: options.execPath ?? process.execPath, args, cwd: pkgDir, concurrency: resolved.concurrency, source: resolved.source };
}
