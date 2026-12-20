// Crash safety for the fixer and hill-climb loops: a registry of runs, a run lock, interrupt
// cleanup and a reaper for whatever a killed run left behind.
//
// Every loop:fix run writes fix-runs/<run>/state.json in the loop home before it creates anything:
// its pid, host, worktrees, branch, slot and step. summary.json beside it means the run reached a
// verdict. A run with state but no summary is either live (its pid exists on this host) or dead.
//
// - interruptRun(): what a signal handler (or a parent that killed the run) does: records the run
//   as interrupted in the ledger, removes the base worktree, frees the run's slot and marks the
//   head worktree `interrupted`. The next start's reaper removes that worktree.
// - reapRuns(): what every loop start does first: `git worktree prune`, then interrupts dead runs
//   that never got that far (SIGKILL), removes interrupted runs' worktrees and branches that hold no
//   commits, and removes worktrees under the loop home that no run owns. A live run and a kept
//   verdict's worktree are never touched.
// - takeRunLock(): an exclusive lock file with the holder's pid; stale once that pid is gone.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import os from "node:os";
import { loopHome } from "./history.mjs";
import { locksDir, pidAlive, releaseSlotsOf } from "./slots.mjs";
import { readLedger, recordFixRun } from "./ledger.mjs";

const HOUR = 3600000;
export const runsDir = (home = loopHome()) => join(home, "fix-runs");
export const worktreesDir = (home = loopHome()) => join(home, "worktrees");

const readJson = file => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
// Write through a temp file so a kill mid-write never leaves half a JSON file.
export function writeJson(file, value) {
  const tmp = file + ".tmp-" + process.pid;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

export const readState = runDir => readJson(join(runDir, "state.json"));
export const readSummary = runDir => readJson(join(runDir, "summary.json"));
export function updateState(runDir, patch) {
  const s = { ...readState(runDir), ...patch };
  writeJson(join(runDir, "state.json"), s);
  return s;
}

// A run's owner is live when its pid exists on this host. Another host's run is treated as live.
export const ownerLive = (s, host = os.hostname()) => !!s && (s.host !== host || pidAlive(s.pid));

// Every fix run with a state file: [{ dir, state, summary }].
export function listRuns({ home = loopHome() } = {}) {
  const dir = runsDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(n => !n.startsWith("auto-")).map(n => join(dir, n))
    .map(d => ({ dir: d, state: readState(d), summary: readSummary(d) })).filter(r => r.state);
}

const gitIn = (root, args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });

// Remove a worktree folder and its git registration. Falls back to deleting the folder and pruning.
export function removeWorktree(root, dir) {
  if (!dir || !existsSync(dir)) return false;
  const r = gitIn(root, ["worktree", "remove", "--force", dir]);
  if (r.status !== 0 || existsSync(dir)) { rmSync(dir, { recursive: true, force: true }); gitIn(root, ["worktree", "prune"]); }
  return true;
}

// Delete a loop/fix-* branch that holds nothing beyond its base. A branch with commits stays.
function dropEmptyBranch(root, s) {
  if (!s.branch?.startsWith("loop/fix-") || !s.base) return false;
  const tip = gitIn(root, ["rev-parse", "--verify", "--quiet", "refs/heads/" + s.branch]).stdout?.trim();
  if (!tip || tip !== s.base) return false;
  return gitIn(root, ["branch", "-D", s.branch]).status === 0;
}

// Clean up a run that stopped without a verdict. Safe to call twice and on a run that finished.
export function interruptRun({ runDir, root, home = loopHome(), ledger, reason = "interrupted", now = new Date(), force = false }) {
  const s = readState(runDir);
  if (!s) return null;
  if (readSummary(runDir)) {
    // It reached a verdict: only the base worktree could be left over.
    removeWorktree(root, s.base_dir);
    return { run: s.run, verdict: "finished" };
  }
  if (!force && s.status === "running" && ownerLive(s)) return { run: s.run, verdict: "live" };
  const out = { run: s.run, id: s.id, verdict: "interrupted", step: s.step, reason };
  if (s.status === "running") {
    removeWorktree(root, s.base_dir);
    out.slots = releaseSlotsOf(s.pid, { home });
    updateState(runDir, { status: "interrupted", interrupted_at: now.toISOString(), reason });
    if (ledger && s.id && readLedger(ledger).has(s.id)) {
      recordFixRun({ ledger, id: s.id, now, run: { run: s.run, verdict: "interrupted", step: s.step, reason,
        ...(s.base && { base: s.base }), ...(s.branch && { branch: s.branch }), ...(s.auto_run && { auto_run: s.auto_run }) } });
      out.recorded = true;
    }
  }
  return out;
}

// What every loop start does first. Returns a report of what it found and removed.
export function reapRuns({ root, home = loopHome(), ledger, now = new Date(), unregisteredHours = 6, log = () => {} } = {}) {
  const report = { pruned: false, interrupted: [], removed: [], kept: [], skipped: [] };
  report.pruned = gitIn(root, ["worktree", "prune"]).status === 0;
  const owned = new Map(); // worktree path -> run
  for (const r of listRuns({ home })) {
    const s = r.state;
    for (const d of [s.head_dir, s.base_dir]) if (d) owned.set(d, r);
    if (r.summary) {
      // A verdict: the head worktree stays for inspection; the base never does.
      if (removeWorktree(root, s.base_dir)) report.removed.push(s.base_dir);
      if (s.head_dir && existsSync(s.head_dir)) report.kept.push(s.head_dir);
      continue;
    }
    if (s.status === "running") {
      if (ownerLive(s)) { report.skipped.push({ run: s.run, why: "live" }); continue; }
      const i = interruptRun({ runDir: r.dir, root, home, ledger, now, reason: "owner process gone; found by the next start" });
      report.interrupted.push(i);
      log(`run ${s.run}: owner pid ${s.pid} is gone; recorded as interrupted`);
    }
    const st = readState(r.dir);
    if (st.status === "interrupted") {
      if (removeWorktree(root, st.head_dir)) report.removed.push(st.head_dir);
      if (removeWorktree(root, st.base_dir)) report.removed.push(st.base_dir);
      const dropped = dropEmptyBranch(root, st);
      updateState(r.dir, { status: "reaped", reaped_at: now.toISOString(), ...(dropped && { branch_deleted: true }) });
      log(`run ${st.run}: removed its worktree${dropped ? " and empty branch " + st.branch : ""}`);
    }
  }
  // Worktrees under the loop home that no run registered. Older runners wrote no state, so only
  // folders untouched for unregisteredHours count as orphans.
  const wdir = worktreesDir(home);
  if (existsSync(wdir)) {
    for (const name of readdirSync(wdir)) {
      const d = join(wdir, name);
      if (owned.has(d)) continue;
      const runDir = join(runsDir(home), name.replace(/-base$/, ""));
      if (existsSync(join(runDir, "summary.json")) && !name.endsWith("-base")) { report.kept.push(d); continue; }
      let age = Infinity;
      try { age = now.getTime() - Math.max(statSync(d).mtimeMs, existsSync(runDir) ? statSync(runDir).mtimeMs : 0); } catch { /* gone */ }
      if (age < unregisteredHours * HOUR) { report.skipped.push({ dir: d, why: "unregistered but recently active" }); continue; }
      if (removeWorktree(root, d)) { report.removed.push(d); log(`removed unregistered worktree ${basename(d)}`); }
    }
  }
  gitIn(root, ["worktree", "prune"]);
  return report;
}

// ---- Run lock ----

// An exclusive lock file holding { pid, host, started, ... }. Returns { path, release() } or throws
// with code LOCKED and the holder when a live process holds it. A dead holder's lock is replaced.
export function takeRunLock(name, { home = loopHome(), info = {}, now = new Date() } = {}) {
  mkdirSync(locksDir(home), { recursive: true });
  const path = join(locksDir(home), name + ".lock");
  const mine = { pid: process.pid, host: os.hostname(), started: now.toISOString(), ...info };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, "wx");
      writeFileSync(fd, JSON.stringify(mine) + "\n");
      closeSync(fd);
      return { path, stale: attempt > 0 ? "replaced a stale lock" : null,
        release() { const h = readJson(path); if (h?.pid === mine.pid && h?.started === mine.started) rmSync(path, { force: true }); } };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const holder = readJson(path);
      if (holder && ownerLive(holder)) throw Object.assign(Error(`${name} is already running (pid ${holder.pid} since ${holder.started})`), { code: "LOCKED", holder });
      // Dead holder, or a half-written file older than a minute.
      if (!holder) { try { if (Date.now() - statSync(path).mtimeMs < 60000) throw Object.assign(Error(`${name}.lock is being written`), { code: "LOCKED" }); } catch (x) { if (x.code === "LOCKED") throw x; } }
      rmSync(path, { force: true });
    }
  }
  throw Error("Could not take " + path);
}

export const readLock = (name, { home = loopHome() } = {}) => readJson(join(locksDir(home), name + ".lock"));
