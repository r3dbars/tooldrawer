#!/usr/bin/env node
// Heavy-job slots shared by every thread on this machine. At most three heavy jobs (Playwright,
// bench:models, wrangler dev, npm run check, headless Chrome, claude -p fixer runs) run at once.
// A slot is the directory <loop home>/locks/slot-<1|2|3>; whoever creates it holds it. This module
// writes an `owner` file inside as JSON: { owner, pid, host, started, token, uid?, pidStartMs?,
// pgid?, pgidStartMs?, pgidRecordedAt? }. People also take slots by hand (`mkdir .../slot-2`, then
// a line of text in `owner`), so any slot directory counts as taken, whatever is inside it. The
// command is `npm run loop:slot`, with USAGE below.
//
// Reaping removes a slot only when its owner is certainly gone, verified against OS process start
// time and UID so a recycled PID or PGID neither wedges a dead slot nor causes an unrelated process
// to be signaled. Every slot mutation (release, reap, recordGroup) serializes through a short-lived
// lock under locks/.gone/ and removes slot directories via atomic rename after verifying inode and
// ownership, preventing concurrent reap/acquire races. A process-group-tracked JSON slot whose owner
// pid and child process group are both dead (or reused) on this host is freed immediately while a
// live owned process group keeps the slot; note that a detached grandchild in a separate PGID/session
// cannot be observed via pgid if both wrapper and direct child are SIGKILLed. Any other dead owner
// pid (same host) or empty slot is removed after maxGoneMin minutes (with a short creation grace for
// empty dirs), counted from the first reap that saw it dead in locks/.gone/.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { parseArgs } from "node:util";
import { guardArgs, isMain } from "../args.mjs";
import { loopHome } from "./history.mjs";

export const SLOT_COUNT = 3;
export const DEFAULT_POLL_MS = 3000; // one mkdir and three stats a round: cheap, and fair against hand-written retry loops
export const DEFAULT_GRACE_MS = 10000;
const MIN = 60000;
const START_TIME_TOLERANCE_MS = 2000; // absorbs 1s lstart resolution and Linux btime rounding
const LEGACY_START_SLACK_MS = 10000; // for older JSON slots without pidStartMs/pgidStartMs
const EMPTY_SLOT_GRACE_MS = 5000; // protects in-flight tryAcquire() between mkdir and owner rename
const LOCK_STALE_MS = 2000; // lock critical section is <1 ms of pure fs ops; >2 s means crashed holder
const LOCK_WAIT_MS = 3500; // strictly > LOCK_STALE_MS so single-shot callers can always recover a stale lock
const CLEAN_EXIT_GRACE_MS = 200;
const SIGKILL_DRAIN_MS = 2000;
const PS_POLL_MS = 200;
const SELF_FAIL_BACKOFF_MS = 5000;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

export const locksDir = (home = loopHome()) => join(home, "locks");
const goneDir = home => join(locksDir(home), ".gone");
const slotDir = (home, n) => join(locksDir(home), "slot-" + n);
const goneFile = (home, n) => join(goneDir(home), "slot-" + n);
const slotLockDir = (home, n) => join(goneDir(home), ".lock-slot-" + n);
const isValidPgid = pgid => Number.isInteger(pgid) && pgid > 1;
const randHex = (bytes = 6) => randomBytes(bytes).toString("hex");
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const cleanupGoneDir = home => { try { rmdirSync(goneDir(home)); } catch { /* non-empty or absent */ } };
const sameInode = (a, b) => a && b && a.ino === b.ino && a.dev === b.dev;

const groupOptsOf = (s, extra = {}) => ({
  pgidStartMs: s.pgidStartMs,
  startedMs: typeof s.started === "string" ? Date.parse(s.started) : NaN,
  pgidRecordedAt: s.pgidRecordedAt,
  uid: s.uid,
  ...extra,
});

export function parseGraceMs(raw = process.env.TOOLDRAWER_SLOT_GRACE_MS) {
  if (raw === undefined || raw === null) return DEFAULT_GRACE_MS;
  const text = String(raw).trim();
  if (!text) return DEFAULT_GRACE_MS;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_GRACE_MS;
}

// True while a process with this pid exists (EPERM means it exists but belongs to someone else).
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// True while any process in process group `pgid` exists on POSIX (falls back to pidAlive on Windows).
// Rejects pgid <= 1 because kill(-1, ...) broadcasts to every process of the current user.
export function groupAlive(pgid) {
  if (!isValidPgid(pgid)) return false;
  if (process.platform === "win32") return pidAlive(pgid);
  try { process.kill(-pgid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function parseLstart(text) {
  const s = String(text || "").trim();
  const m = s.match(/^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/);
  if (m && Object.hasOwn(MONTHS, m[1])) {
    return Date.UTC(Number(m[6]), MONTHS[m[1]], Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  }
  const parsed = Date.parse(s + " UTC");
  return Number.isFinite(parsed) ? parsed : null;
}

function parsePsLine(line) {
  // UID may be negative on macOS (e.g. `nobody` is -2).
  const m = String(line || "").trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.+)$/);
  if (!m) return null;
  const startMs = parseLstart(m[6]);
  if (startMs === null) return null;
  const stat = m[5];
  return {
    pid: Number(m[1]), pgid: Number(m[2]), ppid: Number(m[3]), uid: Number(m[4]),
    stat, zombie: stat.startsWith("Z") || stat.startsWith("X"), startMs,
  };
}

export function readProcessInfo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return { ok: true, proc: null };
  if (process.platform === "win32") return { ok: false, reason: "unsupported" };
  const r = spawnSync("ps", ["-o", "pid=,pgid=,ppid=,uid=,stat=,lstart=", "-p", String(pid)], {
    env: { ...process.env, TZ: "UTC", LC_ALL: "C" }, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024,
  });
  if (r.error || r.signal) return { ok: false, reason: r.error?.code || r.signal };
  if (r.status === 0) {
    const line = r.stdout.split("\n").find(l => l.trim());
    const proc = line ? parsePsLine(line) : null;
    return proc && proc.pid === pid ? { ok: true, proc } : { ok: false, reason: "parse" };
  }
  if (r.status === 1 && !r.stdout.trim()) {
    const errText = r.stderr.trim();
    if (!errText || /process id (?:too large|out of range)/i.test(errText)) return { ok: true, proc: null };
  }
  return { ok: false, reason: "ps_status_" + r.status };
}

export function listAllProcesses() {
  if (process.platform === "win32") return { ok: false, reason: "unsupported" };
  const r = spawnSync("ps", ["-A", "-o", "pid=,pgid=,ppid=,uid=,stat=,lstart="], {
    env: { ...process.env, TZ: "UTC", LC_ALL: "C" }, encoding: "utf8", timeout: 5000, maxBuffer: 8 * 1024 * 1024,
  });
  if (r.error || r.signal || r.status !== 0) return { ok: false, reason: r.error?.code || r.signal || ("ps_status_" + r.status) };
  const procs = [];
  for (const line of r.stdout.split("\n")) {
    const p = parsePsLine(line);
    if (p) procs.push(p);
  }
  return procs.length ? { ok: true, procs } : { ok: false, reason: "empty" };
}

let cachedSelf = null, cachedSelfFailedAt = 0;
function selfProcessInfo() {
  if (cachedSelf && cachedSelf.pid === process.pid) return cachedSelf;
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (cachedSelfFailedAt && Date.now() - cachedSelfFailedAt < SELF_FAIL_BACKOFF_MS) {
    return { pid: process.pid, pgid: null, uid, startMs: null };
  }
  const res = readProcessInfo(process.pid);
  if (res.ok && res.proc) {
    cachedSelf = { pid: process.pid, pgid: res.proc.pgid, uid: res.proc.uid, startMs: res.proc.startMs };
    cachedSelfFailedAt = 0;
    return cachedSelf;
  }
  cachedSelfFailedAt = Date.now();
  return { pid: process.pid, pgid: null, uid, startMs: null };
}

const selfPgid = () => selfProcessInfo().pgid;

// Determines whether a slot's recorded owner pid is still the same live process ("alive"),
// certainly terminated ("dead"), recycled to a different process ("reused"), on another host
// ("other_host"), or uncheckable ("unknown"). Conservative on EPERM/ps failures: never falsely dead.
export function ownerProcessState(s, { host = os.hostname(), inspect } = {}) {
  if (!Number.isInteger(s?.pid) || s.pid <= 0) return "unknown";
  if (s.format === "json" && s.host !== host) return "other_host";
  if (!pidAlive(s.pid)) return "dead";
  // Do not infer reuse from EPERM alone: sandboxes (e.g. macOS Seatbelt) return EPERM even for
  // same-UID live processes. Always confirm via ps uid/startMs, staying conservatively "alive" if ps fails.
  const readInfo = inspect?.readProcessInfo || readProcessInfo;
  const res = readInfo(s.pid);
  if (!res.ok) return "alive";
  if (!res.proc) return pidAlive(s.pid) ? "alive" : "dead";
  if (res.proc.zombie) return "dead";
  if (s.format === "json" && Number.isInteger(s.uid) && res.proc.uid !== s.uid) return "reused";
  if (s.format === "json" && Number.isFinite(s.pidStartMs)) {
    return Math.abs(res.proc.startMs - s.pidStartMs) > START_TIME_TOLERANCE_MS ? "reused" : "alive";
  }
  if (s.format === "json" && typeof s.started === "string") {
    const startedMs = Date.parse(s.started);
    if (Number.isFinite(startedMs) && res.proc.startMs > startedMs + LEGACY_START_SLACK_MS) return "reused";
  }
  return "alive";
}

// Verifies whether process group `pgid` still has live non-zombie members belonging to this slot.
// Returns { state: "gone" | "reused" | "alive" | "unknown", members }. Pure unless excludeSelf: true.
export function ownedGroupMembers(pgid, { pgidStartMs, startedMs, pgidRecordedAt, uid, leaderExited = false, excludeSelf = false, inspect } = {}) {
  if (!isValidPgid(pgid)) return { state: "gone", members: [] };
  const probeAlive = inspect?.groupAlive || groupAlive;
  if (!probeAlive(pgid)) return { state: "gone", members: [] };
  if (process.platform === "win32" && !inspect?.listAllProcesses) return { state: "unknown", members: [] };
  const listAll = inspect?.listAllProcesses || listAllProcesses;
  const res = listAll();
  if (!res.ok) return { state: "unknown", members: [] };

  // POSIX kernels never reuse PID P while any member of process group P still exists.
  // Match leader including zombies so a zombie reused leader still proves our old group ended.
  const leader = res.procs.find(p => p.pid === pgid);
  if (leader) {
    if (leaderExited) return { state: "reused", members: [] };
    if (Number.isInteger(uid) && leader.uid !== uid) return { state: "reused", members: [] };
    if (Number.isFinite(pgidStartMs)) {
      if (Math.abs(leader.startMs - pgidStartMs) > START_TIME_TOLERANCE_MS) return { state: "reused", members: [] };
    } else {
      const boundMs = Number.isFinite(pgidRecordedAt) ? pgidRecordedAt : startedMs;
      if (Number.isFinite(boundMs) && leader.startMs > boundMs + LEGACY_START_SLACK_MS) return { state: "reused", members: [] };
    }
  }

  let members = res.procs.filter(p => p.pgid === pgid && !p.zombie);
  if (!members.length) return { state: "gone", members: [] };
  if (Number.isInteger(uid)) {
    members = members.filter(p => p.uid === uid);
    if (!members.length) return { state: "reused", members: [] };
  }
  if (Number.isFinite(pgidStartMs)) {
    members = members.filter(p => p.startMs >= pgidStartMs - START_TIME_TOLERANCE_MS);
    if (!members.length) return { state: "reused", members: [] };
  }
  if (excludeSelf) {
    const own = res.procs.find(p => p.pid === process.pid)?.pgid ?? selfPgid();
    if (!own) return { state: "unknown", members: [] };
    members = members.filter(p => p.pid > 1 && p.pid !== process.pid && p.pgid !== own);
    if (!members.length) return { state: "gone", members: [] };
  }
  return { state: "alive", members };
}

function signalPidSafe(pid, sig) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  try { process.kill(pid, sig); return true; }
  catch (e) { if (e.code === "ESRCH" || e.code === "EPERM") return false; throw e; }
}

// Send a signal to a detached child's whole process group on POSIX (or its pid on Windows).
// Refuses pgid <= 1, our own pid, and our own process group (failing closed if own pgid is unknown);
// never throws on ESRCH or EPERM. When identity opts are supplied, verifies ownership first and
// signals only individual verified members whenever the group leader is absent/exited.
export function stopGroup(pgid, sig = "SIGTERM", opts = {}) {
  if (!isValidPgid(pgid) || pgid === process.pid) return false;
  if (process.platform !== "win32") {
    const own = selfPgid();
    if (!own || pgid === own) return false;
  }
  const verify = opts && (opts.expectedStartMs !== undefined || opts.startedMs !== undefined
    || opts.pgidRecordedAt !== undefined || opts.uid !== undefined || opts.leaderExited || opts.inspect);
  if (verify) {
    const res = ownedGroupMembers(pgid, {
      pgidStartMs: opts.expectedStartMs, startedMs: opts.startedMs, pgidRecordedAt: opts.pgidRecordedAt,
      uid: opts.uid, leaderExited: !!opts.leaderExited, excludeSelf: process.platform !== "win32", inspect: opts.inspect,
    });
    if (res.state !== "alive") return false;
    if (opts.leaderExited || !res.members.some(m => m.pid === pgid)) {
      let sent = false;
      for (const m of res.members) if (m.pid !== pgid && signalPidSafe(m.pid, sig)) sent = true;
      return sent;
    }
  }
  try { process.kill(process.platform === "win32" ? pgid : -pgid, sig); return true; }
  catch (e) { if (e.code === "ESRCH" || e.code === "EPERM") return false; throw e; }
}

// Write a file atomically via a temp file inside locks/.gone/ (never inside slot-N/, so readers
// like scripts/loop/status.mjs that concatenate all files in slot-N/ never see a stray temp file).
function writeFileAtomicInGone(home, destPath, content) {
  let lastErr = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const gdir = goneDir(home);
    const tmp = join(gdir, `.tmp-${process.pid}-${randHex()}`);
    try {
      mkdirSync(gdir, { recursive: true });
      writeFileSync(tmp, content);
      renameSync(tmp, destPath);
      cleanupGoneDir(home);
      return;
    } catch (e) {
      lastErr = e;
      rmSync(tmp, { force: true });
      cleanupGoneDir(home);
      if (e.code === "ENOENT" && existsSync(locksDir(home)) && attempt < 7) continue;
      throw e;
    }
  }
  throw lastErr;
}

// Short-lived per-slot mutex in locks/.gone/.lock-slot-<n> serializing removals and owner updates.
function withSlotLock(home, n, fn) {
  if (!existsSync(locksDir(home))) return { locked: false, value: null };
  // Resolve self identity BEFORE taking the lock so no ps fork ever runs inside the critical section.
  const self = selfProcessInfo();
  const lockDir = slotLockDir(home, n);
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() <= deadline) {
    try {
      mkdirSync(goneDir(home), { recursive: true });
      mkdirSync(lockDir);
    } catch (e) {
      if (e.code === "ENOENT") {
        if (!existsSync(locksDir(home))) return { locked: false, value: null };
        continue;
      }
      if (e.code !== "EEXIST") throw e;
      let stale = false, observed = null;
      try {
        observed = statSync(lockDir);
        if (Date.now() - observed.mtimeMs > LOCK_STALE_MS) stale = true;
        else {
          try {
            const h = JSON.parse(readFileSync(join(lockDir, "holder"), "utf8"));
            if (h && typeof h === "object" && Number.isInteger(h.pid)) {
              const hs = ownerProcessState({ format: "json", ...h });
              if (hs === "dead" || hs === "reused") stale = true;
            }
          } catch { /* holder file not written yet */ }
        }
      } catch { /* lock vanished */ }
      if (stale && observed) {
        try {
          if (sameInode(statSync(lockDir), observed)) {
            const aside = join(goneDir(home), `.stale-lock-${n}-${process.pid}-${randHex()}`);
            renameSync(lockDir, aside);
            rmSync(aside, { recursive: true, force: true });
          }
        } catch { /* another broke or released it */ }
        continue;
      }
      sleepSync(5);
      continue;
    }
    let lockSt = null;
    try { lockSt = statSync(lockDir); } catch { /* vanished */ }
    try {
      try {
        writeFileSync(join(lockDir, "holder"), JSON.stringify({
          pid: process.pid, host: os.hostname(),
          ...(self.uid != null && { uid: self.uid }),
          ...(self.startMs != null && { pidStartMs: self.startMs }),
        }) + "\n");
      } catch { /* mtime fallback still protects against stale locks */ }
      return { locked: true, value: fn(lockDir) };
    } finally {
      // Only remove lockDir if it is still the exact inode we created.
      try {
        if (lockSt && sameInode(statSync(lockDir), lockSt)) {
          const aside = join(goneDir(home), `.unlock-${n}-${process.pid}-${randHex()}`);
          try { renameSync(lockDir, aside); rmSync(aside, { recursive: true, force: true }); }
          catch { rmSync(lockDir, { recursive: true, force: true }); }
        }
      } catch { /* already gone */ }
      cleanupGoneDir(home);
    }
  }
  return { locked: false, value: null };
}

// The pid a hand-written owner line names: "pid 123", or a lone trailing number ("goal-3 check 99174").
export function pidFromText(text) {
  const s = String(text || "").trim();
  const m = s.match(/\bpid[ =:]*(\d{1,7})\b/i) || s.match(/(?:^|\s)(\d{2,7})$/);
  return m ? Number(m[1]) : null;
}

function inspectSlot(n, { home = loopHome() } = {}) {
  const dir = slotDir(home, n);
  let st;
  try { st = statSync(dir); } catch { return { slot: n, dir, taken: false }; }
  let raw = null;
  try { raw = readFileSync(join(dir, "owner"), "utf8"); } catch (e) {
    if (e.code === "ENOENT" && !existsSync(dir)) return { slot: n, dir, taken: false };
  }
  if (raw === null) return { slot: n, dir, taken: true, format: "none", since: st.mtimeMs, ino: st.ino, dev: st.dev, raw: null };
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === "object" && !Array.isArray(o) && Number.isInteger(o.pid) && o.pid > 0) {
      return { ...o, slot: n, dir, taken: true, format: "json", since: st.mtimeMs, ino: st.ino, dev: st.dev, raw };
    }
  } catch { /* hand-written */ }
  return { slot: n, dir, taken: true, format: "text", owner: raw.trim().slice(0, 200), pid: pidFromText(raw), since: st.mtimeMs, ino: st.ino, dev: st.dev, raw };
}

// One slot as it stands: free, ours (JSON owner), hand-written (text owner) or without an owner file.
export function readSlot(n, { home = loopHome() } = {}) {
  const s = inspectSlot(n, { home });
  if (!s.taken) return { slot: s.slot, dir: s.dir, taken: false };
  const { ino: _ino, dev: _dev, raw: _raw, ...pub } = s;
  return pub;
}

export const listSlots = ({ home = loopHome() } = {}) => Array.from({ length: SLOT_COUNT }, (_, i) => readSlot(i + 1, { home }));

function slotMatches(cur, expected) {
  if (!cur.taken || cur.format !== expected.format) return false;
  if (expected.ino !== undefined && cur.ino !== expected.ino) return false;
  if (expected.dev !== undefined && cur.dev !== expected.dev) return false;
  if (expected.format === "json") {
    return cur.pid === expected.pid
      && (expected.token === undefined || cur.token === expected.token)
      && (expected.raw === undefined || cur.raw === expected.raw);
  }
  if (expected.format === "text") return cur.raw === expected.raw;
  return expected.since === undefined || cur.since === expected.since;
}

function removeSlotIfMatches(home, expected, { clearGone = false } = {}) {
  const { locked, value } = withSlotLock(home, expected.slot, lockDir => {
    const cur = inspectSlot(expected.slot, { home });
    if (!slotMatches(cur, expected)) return false;
    try {
      renameSync(cur.dir, join(lockDir, "removing"));
    } catch (e) {
      if (e.code === "ENOENT") return false;
      if (process.platform === "win32" && (e.code === "EPERM" || e.code === "EBUSY")) {
        rmSync(cur.dir, { recursive: true, force: true });
      } else throw e;
    }
    if (clearGone) rmSync(goneFile(home, expected.slot), { force: true });
    return true;
  });
  return locked && !!value;
}

function handle(n, home, mine, dirIno, dirDev) {
  const owns = cur => cur.taken && cur.format === "json" && cur.ino === dirIno && cur.dev === dirDev
    && cur.pid === mine.pid && cur.token === mine.token;
  return {
    slot: n, dir: slotDir(home, n),
    // Records the child's process group id (and kernel start time) while the slot is still ours.
    // Returns false rather than throwing on unwritable/full-disk errors so callers never leak child/slot.
    recordGroup(pgid, { pgidStartMs } = {}) {
      if (!isValidPgid(pgid) || pgid === process.pid) return false;
      const own = selfPgid();
      if (own && pgid === own) return false;
      let startMs = Number.isFinite(pgidStartMs) ? pgidStartMs : null;
      if (startMs === null) {
        const info = readProcessInfo(pgid);
        if (info.ok && info.proc && info.proc.pgid === pgid) startMs = info.proc.startMs;
      }
      try {
        const { locked, value } = withSlotLock(home, n, () => {
          const cur = inspectSlot(n, { home });
          if (!owns(cur)) return false;
          const updated = { ...mine, pgid, pgidRecordedAt: Date.now(), ...(startMs !== null && { pgidStartMs: startMs }) };
          writeFileAtomicInGone(home, join(cur.dir, "owner"), JSON.stringify(updated) + "\n");
          Object.assign(mine, updated);
          return true;
        });
        return locked && !!value;
      } catch { return false; }
    },
    // Removes the slot only while it is still ours, atomically via per-slot lock + rename.
    release() {
      if (!owns(inspectSlot(n, { home }))) return false;
      return removeSlotIfMatches(home, {
        slot: n, format: "json", pid: mine.pid, token: mine.token, ino: dirIno, dev: dirDev,
      }, { clearGone: true });
    },
  };
}

// Take the first free slot now, or return null.
export function tryAcquire({ owner, home = loopHome(), pid = process.pid, now = new Date() } = {}) {
  if (!owner) throw Error("A slot needs an owner label");
  mkdirSync(locksDir(home), { recursive: true });
  let uid = null, pidStartMs = null;
  if (pid === process.pid) {
    ({ uid, startMs: pidStartMs } = selfProcessInfo());
  } else if (Number.isInteger(pid) && pid > 0) {
    const info = readProcessInfo(pid);
    if (info.ok && info.proc && !info.proc.zombie) { uid = info.proc.uid; pidStartMs = info.proc.startMs; }
  }
  for (let n = 1; n <= SLOT_COUNT; n++) {
    const dir = slotDir(home, n);
    try { mkdirSync(dir); } catch (e) { if (e.code === "EEXIST") continue; throw e; }
    const st = statSync(dir);
    const mine = {
      owner: String(owner).slice(0, 120), pid, host: os.hostname(), started: now.toISOString(), token: randHex(8),
      ...(uid !== null && { uid }), ...(pidStartMs !== null && { pidStartMs }),
    };
    try {
      writeFileAtomicInGone(home, join(dir, "owner"), JSON.stringify(mine) + "\n");
    } catch (e) {
      if (!removeSlotIfMatches(home, { slot: n, format: "none", ino: st.ino, dev: st.dev, since: st.mtimeMs })) {
        try { rmdirSync(dir); } catch { /* ignore */ }
      }
      throw e;
    }
    rmSync(goneFile(home, n), { force: true });
    cleanupGoneDir(home);
    return handle(n, home, mine, st.ino, st.dev);
  }
  return null;
}

const span = ms => ms < 2 * MIN ? Math.round(ms / 1000) + " s" : Math.round(ms / MIN) + " min";
const ownerState = s => {
  if (!s.pid) return "";
  const st = ownerProcessState(s);
  if (st === "alive" || st === "other_host") return ` pid ${s.pid}`;
  if (s.format === "json" && isValidPgid(s.pgid) && ownedGroupMembers(s.pgid, groupOptsOf(s)).state === "alive") {
    return ` pid ${s.pid} (gone, group ${s.pgid} still running)`;
  }
  return ` pid ${s.pid} (gone)`;
};
const describe = s => !s.taken ? `slot-${s.slot}: free`
  : `slot-${s.slot}: ${s.owner ?? "(no owner file)"}${ownerState(s)}, held ${span(Date.now() - s.since)}`;
export const waitingFor = slots => ["All heavy-job slots are taken; waiting.", ...slots.map(describe)].join("\n");
const sayWaiting = slots => console.error(waitingFor(slots));
const waitError = (owner, ms) => Object.assign(Error(`No heavy-job slot came free within ${span(ms)} for ${owner}. See who holds them: npm run loop:slot -- status`), { code: "SLOT_TIMEOUT" });

function sleepAbortable(ms, signal) {
  if (!signal) return new Promise(r => setTimeout(r, ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise(r => {
    const onAbort = () => { clearTimeout(t); r(); };
    const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); r(); }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Take a slot, reaping stale ones each round and claiming freed slots immediately without sleeping.
// Resolves { slot, dir, recordGroup(pgid), release() }. onWait gets the three slots once, when all are taken.
export async function acquireSlot({ owner, wait = true, pollMs = DEFAULT_POLL_MS, timeoutMs = Infinity, home = loopHome(), maxGoneMin = 30, onWait = sayWaiting, signal } = {}) {
  const start = Date.now();
  for (let round = 0; ; round++) {
    if (signal?.aborted) return null;
    let got = tryAcquire({ owner, home });
    if (got) return got;
    if (!wait) { reapStale({ home, maxGoneMin }); return tryAcquire({ owner, home }); }
    if (round === 0) onWait(listSlots({ home }));
    reapStale({ home, maxGoneMin });
    if (signal?.aborted) return null;
    got = tryAcquire({ owner, home });
    if (got) return got;
    const remaining = timeoutMs - (Date.now() - start);
    if (remaining <= 0) throw waitError(owner, timeoutMs);
    await sleepAbortable(Math.min(pollMs, Math.max(1, remaining)), signal);
  }
}

// The same, blocking the thread: for synchronous runners such as loop:fix.
export function acquireSlotSync({ owner, wait = true, pollMs = DEFAULT_POLL_MS, timeoutMs = Infinity, home = loopHome(), maxGoneMin = 30, onWait = sayWaiting } = {}) {
  const start = Date.now();
  for (let round = 0; ; round++) {
    let got = tryAcquire({ owner, home });
    if (got) return got;
    if (!wait) { reapStale({ home, maxGoneMin }); return tryAcquire({ owner, home }); }
    if (round === 0) onWait(listSlots({ home }));
    reapStale({ home, maxGoneMin });
    got = tryAcquire({ owner, home });
    if (got) return got;
    const remaining = timeoutMs - (Date.now() - start);
    if (remaining <= 0) throw waitError(owner, timeoutMs);
    sleepSync(Math.min(pollMs, Math.max(1, remaining)));
  }
}

// Run fn (sync or async) while holding a slot; the slot is released however fn ends.
export async function withSlot(owner, fn, opts = {}) {
  const s = await acquireSlot({ owner, ...opts });
  if (!s) return null;
  try { return await fn(s); } finally { s.release(); }
}

// Remove the slots whose owners are certainly gone. Returns [{ slot, reason }].
export function reapStale({ maxGoneMin = 30, home = loopHome(), now = Date.now(), host = os.hostname(), inspect } = {}) {
  const removed = [];
  if (!existsSync(locksDir(home))) return removed;
  for (let n = 1; n <= SLOT_COUNT; n++) {
    const s = inspectSlot(n, { home });
    const gone = goneFile(home, n);
    if (!s.taken) { rmSync(gone, { force: true }); cleanupGoneDir(home); continue; }
    if (s.format === "none") {
      if (now - s.since > Math.max(maxGoneMin * MIN, EMPTY_SLOT_GRACE_MS)) {
        if (removeSlotIfMatches(home, s, { clearGone: true })) removed.push({ slot: n, reason: "no owner file" });
      }
      continue;
    }
    const oState = ownerProcessState(s, { host, inspect });
    if (oState !== "dead" && oState !== "reused") { rmSync(gone, { force: true }); cleanupGoneDir(home); continue; }
    const pidLabel = oState === "reused" ? `${s.pid} (reused)` : `${s.pid}`;
    if (s.format === "json" && isValidPgid(s.pgid)) {
      const g = ownedGroupMembers(s.pgid, groupOptsOf(s, { inspect }));
      if (g.state === "alive" || (g.state === "unknown" && process.platform !== "win32")) {
        rmSync(gone, { force: true });
        cleanupGoneDir(home);
        continue;
      }
      if (g.state === "gone" || g.state === "reused") {
        const groupLabel = g.state === "reused" ? `${s.pgid} (reused)` : `${s.pgid}`;
        if (removeSlotIfMatches(home, s, { clearGone: true })) {
          removed.push({ slot: n, reason: `owner pid ${pidLabel} and process group ${groupLabel} gone`, owner: s.owner });
        }
        continue;
      }
    }
    // Non-pgid dead owner pid (or Windows fallback). Count from first sighting for this owner.
    const mark = `${s.pid} ${s.since}`;
    let firstSeen = now;
    try {
      const [m, at] = readFileSync(gone, "utf8").trim().split("\n");
      if (m === mark && Number(at) > 0) firstSeen = Number(at);
    } catch { /* first sighting */ }
    if (firstSeen === now) {
      try { writeFileAtomicInGone(home, gone, `${mark}\n${now}\n`); } catch { /* ignore */ }
    }
    if (now - firstSeen >= maxGoneMin * MIN && removeSlotIfMatches(home, s, { clearGone: true })) {
      removed.push({ slot: n, reason: `owner pid ${pidLabel} gone ${Math.round((now - firstSeen) / MIN)} min`, owner: s.owner });
    }
  }
  return removed;
}

// Free the slots a process of ours held, once that incarnation is dead (or its pid was reused).
// Only JSON owners on this host with this pid; a live owner or live owned process group is untouched.
export function releaseSlotsOf(pid, { home = loopHome(), host = os.hostname(), inspect } = {}) {
  const freed = [];
  if (!Number.isInteger(pid) || pid <= 0 || !existsSync(locksDir(home))) return freed;
  for (let n = 1; n <= SLOT_COUNT; n++) {
    const s = inspectSlot(n, { home });
    if (!s.taken || s.format !== "json" || s.pid !== pid || s.host !== host) continue;
    const oState = ownerProcessState(s, { host, inspect });
    if (oState !== "dead" && oState !== "reused") continue;
    if (isValidPgid(s.pgid)) {
      const g = ownedGroupMembers(s.pgid, groupOptsOf(s, { inspect }));
      if (g.state === "alive" || g.state === "unknown") continue;
    }
    if (removeSlotIfMatches(home, s, { clearGone: true })) freed.push(n);
  }
  return freed;
}

// ---- CLI ----

const USAGE = `Usage: npm run loop:slot -- status [--json]
       npm run loop:slot -- reap [--max-gone-min 30] [--json]
       npm run loop:slot -- run --owner "<thread or task>" [--timeout-min N] -- <command> [args...]`;
const OPTIONS = {
  status: { json: { type: "boolean" } },
  reap: { json: { type: "boolean" }, "max-gone-min": { type: "string", default: "30" } },
  run: { owner: { type: "string" }, "timeout-min": { type: "string" } },
};

// { cmd, values, command }, or an error that says what is wrong. A typo in --timeout-min would wait for ever.
function read([cmd, ...rest]) {
  if (!Object.hasOwn(OPTIONS, cmd ?? "")) throw Error(cmd ? `Unknown command ${cmd}.` : "Name a command.");
  const dash = rest.indexOf("--"), command = dash < 0 ? [] : rest.slice(dash + 1);
  const { values } = parseArgs({ args: dash < 0 ? rest : rest.slice(0, dash), options: OPTIONS[cmd] });
  for (const name of ["max-gone-min", "timeout-min"])
    if (values[name] !== undefined && !/^\d+(\.\d+)?$/.test(values[name])) throw Error(`--${name} takes a number of minutes.`);
  if (cmd === "run" && !values.owner) throw Error("Say who holds the slot with --owner.");
  if (cmd === "run" && (!command.length || !command[0])) throw Error("Put the command to run after --.");
  return { cmd, values, command };
}

const signalExitCode = sig => 128 + (os.constants.signals[sig] || 1);

// Select top-most surviving members (those whose ppid is not in members) so wrappers like qa/run.mjs
// receive SIGTERM/SIGHUP first and can translate it to SIGINT for children like Playwright.
function topLevelMembers(members) {
  const pids = new Set(members.map(m => m.pid));
  const roots = members.filter(m => !pids.has(m.ppid));
  return roots.length ? roots : members;
}

async function drainOwnedMembers(pgid, { pgidStartMs, startedMs, uid, signaledAt, cancelSignal, code, signal, graceMs, inspect }) {
  const probeAlive = inspect?.groupAlive || groupAlive;
  if (!probeAlive(pgid)) return true;
  const check = () => ownedGroupMembers(pgid, { pgidStartMs, startedMs, uid, leaderExited: true, excludeSelf: true, inspect });
  const isDone = cur => cur.state === "gone" || cur.state === "reused";

  // Poll fast on zero-fork groupAlive(pgid), invoking ps -A only on a coarser cadence and retrying transient ps errors.
  const waitUntil = async (deadline, onAlive) => {
    let lastPs = 0;
    for (;;) {
      if (!probeAlive(pgid)) return { done: true, cur: { state: "gone", members: [] } };
      const now = Date.now();
      if (now - lastPs >= PS_POLL_MS || lastPs === 0) {
        lastPs = now;
        const cur = check();
        if (isDone(cur)) return { done: true, cur };
        if (cur.state === "alive" && onAlive) onAlive(cur.members);
      }
      const rem = deadline - Date.now();
      if (rem <= 0) break;
      await new Promise(r => setTimeout(r, Math.min(40, rem)));
    }
    if (!probeAlive(pgid)) return { done: true, cur: { state: "gone", members: [] } };
    const cur = check();
    return { done: isDone(cur), cur };
  };

  if (!signaledAt && code === 0 && !signal) {
    const quiet = await waitUntil(Date.now() + Math.min(CLEAN_EXIT_GRACE_MS, graceMs));
    if (quiet.done) return true;
  }

  const start = signaledAt || Date.now();
  const stopSig = cancelSignal || "SIGTERM";
  const signaledPids = new Set();
  const sendGraceful = members => {
    // For SIGINT, signal all verified members (matching TTY Ctrl-C); for SIGTERM/SIGHUP, signal
    // top-most roots first so wrappers can translate signals, cascading as roots exit.
    const targets = stopSig === "SIGINT" ? members : topLevelMembers(members);
    for (const m of targets) {
      if (m.pid !== pgid && !signaledPids.has(m.pid)) {
        signaledPids.add(m.pid);
        signalPidSafe(m.pid, stopSig);
      }
    }
  };

  const graceful = await waitUntil(start + graceMs, sendGraceful);
  if (graceful.done) return true;

  // Grace period expired: escalate to SIGKILL on verified surviving members only (never blind -pgid).
  const killDeadline = Date.now() + SIGKILL_DRAIN_MS;
  for (let pass = 0; pass < 8; pass++) {
    if (!probeAlive(pgid)) return true;
    const cur = check();
    if (isDone(cur)) return true;
    if (cur.state === "alive") {
      for (const m of cur.members) if (m.pid !== pgid) signalPidSafe(m.pid, "SIGKILL");
    }
    const waitEnd = Math.min(killDeadline, Date.now() + 250);
    while (Date.now() < waitEnd) {
      if (!probeAlive(pgid)) return true;
      await new Promise(r => setTimeout(r, 25));
    }
    if (Date.now() >= killDeadline) break;
  }
  if (!probeAlive(pgid)) return true;
  return isDone(check());
}

export async function main(argv = process.argv.slice(2), { home = loopHome(), out = console.log, err = console.error } = {}) {
  let cmd, values, command;
  try { ({ cmd, values, command } = read(argv)); } catch (e) { err(USAGE + "\n\n" + e.message); return 2; }
  if (cmd === "status") {
    const slots = listSlots({ home });
    if (values.json) out(JSON.stringify(slots, null, 2)); else slots.forEach(s => out(describe(s)));
    return 0;
  }
  if (cmd === "reap") {
    const removed = reapStale({ home, maxGoneMin: Number(values["max-gone-min"]) });
    if (values.json) out(JSON.stringify(removed)); else out(removed.length ? removed.map(r => `removed slot-${r.slot}: ${r.reason}`).join("\n") : "Nothing stale.");
    return 0;
  }

  // Keep ONE continuous set of signal handlers from before acquireSlot() through outer finally,
  // closing any unprotected window during startup, ps inspection, spawn, or recordGroup.
  const ac = new AbortController();
  const graceMs = parseGraceMs();
  const isPosix = process.platform !== "win32";
  let phase = "waiting"; // "waiting" -> "starting" -> "running" -> "draining"
  let s = null, child = null, pgid = null, pgidStartMs = null, childSpawnedAt = 0, myUid = null;
  let childExited = false, cancelSignal = null, signaledAt = 0, groupGone = false, killTimer = null;

  const escalateGroupKill = () => {
    killTimer = null;
    if (!pgid || groupGone || childExited || child.exitCode !== null || child.signalCode !== null) return;
    const res = ownedGroupMembers(pgid, {
      pgidStartMs: pgidStartMs ?? undefined, startedMs: childSpawnedAt, uid: myUid ?? undefined,
      leaderExited: false, excludeSelf: true,
    });
    if (res.state === "reused" || res.state === "gone") { groupGone = true; return; }
    if (res.state === "alive") {
      if (res.members.some(m => m.pid === pgid)) stopGroup(pgid, "SIGKILL");
      else for (const m of res.members) if (m.pid !== pgid) signalPidSafe(m.pid, "SIGKILL");
      return;
    }
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
  };

  const deliverCancel = sig => {
    if (childExited || groupGone || !child || child.exitCode !== null || child.signalCode !== null) return;
    if (!pgid) { try { child.kill(sig); } catch { /* already gone */ } return; }
    // Child is still our unreaped direct child, so pgid cannot be reused by POSIX rules.
    // On SIGINT, signal the whole child process group (like TTY Ctrl-C) so compound /bin/sh WCE
    // scripts deliver SIGINT to their foreground child; on SIGTERM/SIGHUP, signal child.pid first
    // so wrappers like scripts/qa/run.mjs can translate SIGTERM -> SIGINT for Playwright.
    if (sig === "SIGINT") stopGroup(pgid, "SIGINT");
    else signalPidSafe(pgid, sig);
    killTimer = setTimeout(escalateGroupKill, graceMs);
    killTimer.unref();
  };

  const onSignal = sig => () => {
    // Absorb duplicate signals during active shutdown (npm forwards SIGINT/SIGTERM a second time
    // ~10 ms after a process-group signal; immediate SIGKILL would skip detached-server cleanup).
    if (cancelSignal) return;
    cancelSignal = sig;
    signaledAt = Date.now();
    if (phase === "waiting") { ac.abort(sig); return; }
    if (phase === "running") deliverCancel(sig);
  };

  const onExit = () => {
    if (pgid && !groupGone) {
      const exited = childExited || !child || child.exitCode !== null || child.signalCode !== null;
      const g = ownedGroupMembers(pgid, {
        pgidStartMs: pgidStartMs ?? undefined, startedMs: childSpawnedAt, uid: myUid ?? undefined,
        leaderExited: exited, excludeSelf: true,
      });
      if (g.state === "gone" || g.state === "reused") groupGone = true;
      else if (g.state === "alive") {
        stopGroup(pgid, "SIGTERM", {
          expectedStartMs: pgidStartMs ?? undefined, startedMs: childSpawnedAt, uid: myUid ?? undefined, leaderExited: exited,
        });
        if (!groupAlive(pgid)) groupGone = true;
      }
    }
    if (s && (!pgid || !isPosix || groupGone)) s.release();
  };

  const handlers = { SIGINT: onSignal("SIGINT"), SIGTERM: onSignal("SIGTERM"), SIGHUP: onSignal("SIGHUP") };
  for (const [sig, fn] of Object.entries(handlers)) process.on(sig, fn);
  process.once("exit", onExit);

  try {
    const timeoutMin = Number(values["timeout-min"] ?? 0);
    s = await acquireSlot({ owner: values.owner, home, timeoutMs: timeoutMin > 0 ? timeoutMin * MIN : Infinity, signal: ac.signal })
      .catch(e => { if (e.code !== "SLOT_TIMEOUT") throw e; err(e.message); return null; });
    phase = "starting";
    if (cancelSignal) { groupGone = true; return signalExitCode(cancelSignal); }
    if (!s) return 2;

    err(`Holding slot-${s.slot} for ${values.owner}.`);
    myUid = selfProcessInfo().uid;
    if (cancelSignal) { groupGone = true; return signalExitCode(cancelSignal); }

    try {
      childSpawnedAt = Date.now();
      child = spawn(command[0], command.slice(1), { stdio: "inherit", detached: isPosix });
    } catch (e) {
      err(e.message);
      groupGone = true;
      return 127;
    }

    const exitPromise = new Promise(resolve => {
      let settled = false;
      const done = pair => {
        if (settled) return;
        settled = true;
        childExited = true;
        if (killTimer) { clearTimeout(killTimer); killTimer = null; }
        resolve(pair);
      };
      child.once("exit", (c, sg) => done([c, sg]));
      child.once("error", e => { err(e.message); groupGone = true; done([127, null]); });
    });

    pgid = isPosix && isValidPgid(child.pid) ? child.pid : null;
    if (pgid) {
      // Allow zombie here: even if a fast child exited in <10 ms before ps ran, it is still our
      // unreaped direct child and its kernel lstart is valid for draining its grandchildren.
      const info = readProcessInfo(pgid);
      if (info.ok && info.proc && info.proc.pgid === pgid) pgidStartMs = info.proc.startMs;
      s.recordGroup(pgid, { pgidStartMs });
    }

    phase = "running";
    if (cancelSignal) deliverCancel(cancelSignal);

    const [code, signal] = await exitPromise;
    phase = "draining";

    if (isPosix && pgid && !groupGone) {
      groupGone = await drainOwnedMembers(pgid, {
        pgidStartMs, startedMs: childSpawnedAt, uid: myUid, signaledAt, cancelSignal, code, signal, graceMs,
      });
      if (!groupGone) err(`Leaving slot-${s.slot} held while surviving group ${pgid} finishes shutting down.`);
    } else {
      groupGone = true;
    }

    if (cancelSignal && code === 0) return signalExitCode(cancelSignal);
    return code ?? (signal ? signalExitCode(signal) : (cancelSignal ? signalExitCode(cancelSignal) : 1));
  } finally {
    if (killTimer) clearTimeout(killTimer);
    for (const [sig, fn] of Object.entries(handlers)) process.off(sig, fn);
    process.off("exit", onExit);
    if (s && (!isPosix || !pgid || groupGone)) s.release();
  }
}

if (isMain(import.meta)) {
  guardArgs("loop:slot", USAGE);
  process.exitCode = await main();
}
