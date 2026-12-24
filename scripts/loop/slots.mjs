#!/usr/bin/env node
// Heavy-job slots shared by every thread on this machine. At most three heavy jobs (Playwright,
// bench:models, wrangler dev, npm run check, headless Chrome, claude -p fixer runs) run at once.
// A slot is the directory <loop home>/locks/slot-<1|2|3>; whoever creates it holds it. This module
// writes an `owner` file inside as JSON: { owner, pid, host, started }. People also take slots by
// hand (`mkdir .../slot-2`, then a line of text in `owner`), so any slot directory counts as
// taken, whatever is inside it. The command is `npm run loop:slot`, with USAGE below.
//
// Reaping removes a slot only when its owner is certainly gone: the owner pid (same host) has been
// dead for more than maxGoneMin minutes, or the slot has had no owner file for that long. A live
// owner's slot is never removed. The minutes a pid has been gone are counted from the first reap
// that saw it dead, in locks/.gone/, so nothing is written inside another thread's slot.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { parseArgs } from "node:util";
import { guardArgs, isMain } from "../args.mjs";
import { loopHome } from "./history.mjs";

export const SLOT_COUNT = 3;
export const DEFAULT_POLL_MS = 3000; // one mkdir and three stats a round: cheap, and fair against hand-written retry loops
const MIN = 60000;

export const locksDir = (home = loopHome()) => join(home, "locks");
const slotDir = (home, n) => join(locksDir(home), "slot-" + n);
const goneFile = (home, n) => join(locksDir(home), ".gone", "slot-" + n);

// True while a process with this pid exists (EPERM means it exists but belongs to someone else).
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// The pid a hand-written owner line names: "pid 123", or a lone trailing number ("goal-3 check 99174").
export function pidFromText(text) {
  const s = String(text || "").trim();
  const m = s.match(/\bpid[ =:]*(\d{1,7})\b/i) || s.match(/(?:^|\s)(\d{2,7})$/);
  return m ? Number(m[1]) : null;
}

// One slot as it stands: free, ours (JSON owner), hand-written (text owner) or without an owner file.
export function readSlot(n, { home = loopHome() } = {}) {
  const dir = slotDir(home, n);
  let st;
  try { st = statSync(dir); } catch { return { slot: n, dir, taken: false }; }
  const ownerFile = join(dir, "owner");
  let raw = null;
  try { raw = readFileSync(ownerFile, "utf8"); } catch { /* none yet */ }
  if (raw === null) return { slot: n, dir, taken: true, format: "none", since: st.mtimeMs };
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === "object" && Number.isInteger(o.pid)) return { slot: n, dir, taken: true, format: "json", ...o, since: st.mtimeMs };
  } catch { /* hand-written */ }
  return { slot: n, dir, taken: true, format: "text", owner: raw.trim().slice(0, 200), pid: pidFromText(raw), since: st.mtimeMs };
}

export const listSlots = ({ home = loopHome() } = {}) => Array.from({ length: SLOT_COUNT }, (_, i) => readSlot(i + 1, { home }));

function handle(n, home, mine) {
  return {
    slot: n, dir: slotDir(home, n),
    // Removes the slot only while it is still ours, so a release after a reap never frees someone else's.
    release() {
      const now = readSlot(n, { home });
      if (now.taken && now.format === "json" && now.pid === mine.pid && now.token === mine.token) rmSync(now.dir, { recursive: true, force: true });
    },
  };
}

// Take the first free slot now, or return null.
export function tryAcquire({ owner, home = loopHome(), pid = process.pid, now = new Date() } = {}) {
  if (!owner) throw Error("A slot needs an owner label");
  mkdirSync(locksDir(home), { recursive: true });
  for (let n = 1; n <= SLOT_COUNT; n++) {
    try { mkdirSync(slotDir(home, n)); } catch (e) { if (e.code === "EEXIST") continue; throw e; }
    const mine = { owner: String(owner).slice(0, 120), pid, host: os.hostname(), started: now.toISOString(), token: Math.random().toString(36).slice(2, 10) };
    writeFileSync(join(slotDir(home, n), "owner"), JSON.stringify(mine) + "\n");
    rmSync(goneFile(home, n), { force: true });
    return handle(n, home, mine);
  }
  return null;
}

const span = ms => ms < 2 * MIN ? Math.round(ms / 1000) + " s" : Math.round(ms / MIN) + " min";
const describe = s => !s.taken ? `slot-${s.slot}: free`
  : `slot-${s.slot}: ${s.owner ?? "(no owner file)"}${s.pid ? ` pid ${s.pid}${pidAlive(s.pid) ? "" : " (gone)"}` : ""}, held ${span(Date.now() - s.since)}`;
export const waitingFor = slots => ["All heavy-job slots are taken; waiting.", ...slots.map(describe)].join("\n");
const sayWaiting = slots => console.error(waitingFor(slots));

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitError = (owner, ms) => Object.assign(Error(`No heavy-job slot came free within ${span(ms)} for ${owner}. See who holds them: npm run loop:slot -- status`), { code: "SLOT_TIMEOUT" });

// Take a slot, waiting (and reaping stale ones each round) until one is free. Resolves { slot, dir, release() }.
// onWait gets the three slots once, when the wait starts.
export async function acquireSlot({ owner, wait = true, pollMs = DEFAULT_POLL_MS, timeoutMs = Infinity, home = loopHome(), maxGoneMin = 30, onWait = sayWaiting } = {}) {
  const start = Date.now();
  for (let round = 0; ; round++) {
    const got = tryAcquire({ owner, home });
    if (got) return got;
    if (!wait) return null;
    if (Date.now() - start >= timeoutMs) throw waitError(owner, timeoutMs);
    if (round === 0) onWait(listSlots({ home }));
    reapStale({ home, maxGoneMin });
    await new Promise(r => setTimeout(r, Math.min(pollMs, Math.max(1, timeoutMs - (Date.now() - start)))));
  }
}

// The same, blocking the thread: for synchronous runners such as loop:fix.
export function acquireSlotSync({ owner, wait = true, pollMs = DEFAULT_POLL_MS, timeoutMs = Infinity, home = loopHome(), maxGoneMin = 30, onWait = sayWaiting } = {}) {
  const start = Date.now();
  for (let round = 0; ; round++) {
    const got = tryAcquire({ owner, home });
    if (got) return got;
    if (!wait) return null;
    if (Date.now() - start >= timeoutMs) throw waitError(owner, timeoutMs);
    if (round === 0) onWait(listSlots({ home }));
    reapStale({ home, maxGoneMin });
    sleepSync(Math.min(pollMs, Math.max(1, timeoutMs - (Date.now() - start))));
  }
}

// Run fn (sync or async) while holding a slot; the slot is released however fn ends.
export async function withSlot(owner, fn, opts = {}) {
  const s = await acquireSlot({ owner, ...opts });
  try { return await fn(s); } finally { s.release(); }
}

// Remove the slots whose owners are certainly gone. Returns [{ slot, reason }].
export function reapStale({ maxGoneMin = 30, home = loopHome(), now = Date.now(), host = os.hostname() } = {}) {
  const removed = [];
  if (!existsSync(locksDir(home))) return removed;
  for (const s of listSlots({ home })) {
    const gone = goneFile(home, s.slot);
    if (!s.taken) { rmSync(gone, { force: true }); continue; }
    if (s.format === "none") {
      // mkdir comes a moment before the owner file; only a long-empty slot is abandoned.
      if (now - s.since > maxGoneMin * MIN) { rmSync(s.dir, { recursive: true, force: true }); removed.push({ slot: s.slot, reason: "no owner file" }); }
      continue;
    }
    if (!s.pid || (s.format === "json" && s.host !== host) || pidAlive(s.pid)) { rmSync(gone, { force: true }); continue; }
    // The owner pid is dead. Count from the first time a reap saw that, for this same owner.
    const mark = `${s.pid} ${s.since}`;
    let firstSeen = now;
    try {
      const [m, at] = readFileSync(gone, "utf8").trim().split("\n");
      if (m === mark && Number(at) > 0) firstSeen = Number(at);
    } catch { /* first sighting */ }
    if (firstSeen === now) { mkdirSync(join(locksDir(home), ".gone"), { recursive: true }); writeFileSync(gone, `${mark}\n${now}\n`); }
    if (now - firstSeen >= maxGoneMin * MIN) {
      rmSync(s.dir, { recursive: true, force: true });
      rmSync(gone, { force: true });
      removed.push({ slot: s.slot, reason: `owner pid ${s.pid} gone ${Math.round((now - firstSeen) / MIN)} min`, owner: s.owner });
    }
  }
  return removed;
}

// Free the slots a process of ours held, once it is dead (a fixer killed mid-run). Only JSON
// owners on this host with exactly this pid; a live pid is never touched.
export function releaseSlotsOf(pid, { home = loopHome(), host = os.hostname() } = {}) {
  const freed = [];
  for (const s of listSlots({ home })) {
    if (s.taken && s.format === "json" && s.pid === pid && s.host === host && !pidAlive(pid)) {
      rmSync(s.dir, { recursive: true, force: true });
      freed.push(s.slot);
    }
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
  if (cmd === "run" && !command.length) throw Error("Put the command to run after --.");
  return { cmd, values, command };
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
  const timeoutMin = Number(values["timeout-min"] ?? 0);
  const s = await acquireSlot({ owner: values.owner, home, timeoutMs: timeoutMin > 0 ? timeoutMin * MIN : Infinity })
    .catch(e => { if (e.code !== "SLOT_TIMEOUT") throw e; err(e.message); });
  if (!s) return 2;
  err(`Holding slot-${s.slot} for ${values.owner}.`);
  const child = spawn(command[0], command.slice(1), { stdio: "inherit" });
  const forward = sig => () => child.kill(sig);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, forward(sig));
  const [code, signal] = await new Promise(r => child.on("exit", (c, sg) => r([c, sg])).on("error", () => r([127, null])));
  s.release();
  return code ?? (signal ? 128 + (os.constants.signals[signal] || 1) : 1);
}

if (isMain(import.meta)) {
  guardArgs("loop:slot", USAGE);
  process.exitCode = await main();
}
