import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loopTemp } from "./loop-temp.mjs";
import { SLOT_COUNT, acquireSlot, acquireSlotSync, listSlots, locksDir, pidAlive, pidFromText, readSlot, reapStale, releaseSlotsOf,
  tryAcquire, waitingFor, withSlot } from "../scripts/loop/slots.mjs";

const SLOTS = fileURLToPath(new URL("../scripts/loop/slots.mjs", import.meta.url));
const home = () => loopTemp("loop-slots-");
// A pid that certainly belonged to a process and is gone now.
const deadPid = () => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout * 1;
const MIN = 60000;

test("three slots, first come first served; release frees only your own", () => {
  const h = home();
  const held = [1, 2, 3].map(() => tryAcquire({ owner: "test", home: h }));
  assert.deepEqual(held.map(s => s.slot), [1, 2, 3]);
  assert.equal(SLOT_COUNT, 3);
  assert.equal(tryAcquire({ owner: "test", home: h }), null);
  const o = JSON.parse(readFileSync(join(locksDir(h), "slot-2", "owner"), "utf8"));
  assert.equal(o.owner, "test");
  assert.equal(o.pid, process.pid);
  assert.equal(o.host, hostname());
  assert.ok(Date.parse(o.started));
  held[1].release();
  assert.equal(readSlot(2, { home: h }).taken, false);
  // Someone else took slot 2 after a reap: a late release of the old handle leaves it alone.
  const again = tryAcquire({ owner: "other", home: h });
  assert.equal(again.slot, 2);
  held[1].release();
  assert.equal(readSlot(2, { home: h }).owner, "other");
});

test("slots taken by hand with mkdir count as taken, whatever is inside", () => {
  const h = home();
  mkdirSync(join(locksDir(h), "slot-1"), { recursive: true });
  mkdirSync(join(locksDir(h), "slot-2"));
  writeFileSync(join(locksDir(h), "slot-2", "owner"), "goal-3 H npm-run-check 99174\n");
  const s = listSlots({ home: h });
  assert.deepEqual(s.map(x => [x.taken, x.format ?? null]), [[true, "none"], [true, "text"], [false, null]]);
  assert.equal(s[1].pid, 99174);
  assert.equal(tryAcquire({ owner: "t", home: h }).slot, 3);
  assert.equal(pidFromText("goal-8 coordinator check pid 70003 2026-12-18T20:22:25Z"), 70003);
  assert.equal(pidFromText("distribution-search-pages 25931"), 25931);
  assert.equal(pidFromText("goal-3 thread"), null);
});

test("reapStale removes only slots whose owner is certainly gone", () => {
  const h = home(), now = Date.now(), dead = deadPid();
  assert.equal(pidAlive(dead), false);
  assert.equal(pidAlive(process.pid), true);
  const put = (n, owner) => { mkdirSync(join(locksDir(h), "slot-" + n), { recursive: true }); if (owner != null) writeFileSync(join(locksDir(h), "slot-" + n, "owner"), owner); };
  put(1, JSON.stringify({ owner: "live", pid: process.pid, host: hostname(), started: new Date().toISOString() }));
  put(2, JSON.stringify({ owner: "dead", pid: dead, host: hostname(), started: new Date().toISOString() }));
  put(3, `old thread pid ${dead}`);
  // First sighting of the dead owners: counted from now, nothing removed yet.
  assert.deepEqual(reapStale({ home: h, now }), []);
  assert.deepEqual(reapStale({ home: h, now: now + 29 * MIN }), []);
  const removed = reapStale({ home: h, now: now + 31 * MIN });
  assert.deepEqual(removed.map(r => r.slot), [2, 3]);
  assert.equal(readSlot(1, { home: h }).taken, true, "a live owner's slot is never removed");
  assert.deepEqual(reapStale({ home: h, now: now + 999 * MIN }), []);
});

test("reapStale: another host's slot stays, an empty slot goes after 30 minutes, maxGoneMin 0 is immediate", () => {
  const h = home(), dead = deadPid();
  const slot1 = join(locksDir(h), "slot-1"), slot2 = join(locksDir(h), "slot-2"), slot3 = join(locksDir(h), "slot-3");
  mkdirSync(slot1, { recursive: true });
  writeFileSync(join(slot1, "owner"), JSON.stringify({ owner: "x", pid: dead, host: "elsewhere.example", started: "2026-12-18T00:00:00Z" }));
  mkdirSync(slot2);
  mkdirSync(slot3);
  writeFileSync(join(slot3, "owner"), JSON.stringify({ owner: "y", pid: dead, host: hostname(), started: "2026-12-18T00:00:00Z" }));
  const old = new Date(Date.now() - 31 * MIN);
  utimesSync(slot2, old, old);
  assert.deepEqual(reapStale({ home: h, maxGoneMin: 0 }).map(r => [r.slot, r.reason.split(" ")[0]]), [[2, "no"], [3, "owner"]]);
  assert.equal(readSlot(1, { home: h }).taken, true);
  // A fresh empty slot (mkdir a moment before the owner file) is not abandoned.
  mkdirSync(slot2);
  assert.deepEqual(reapStale({ home: h }), []);
});

test("releaseSlotsOf frees a dead fixer's slots and never a live one's", () => {
  const h = home(), dead = deadPid();
  tryAcquire({ owner: "fixer", home: h, pid: dead });
  tryAcquire({ owner: "me", home: h });
  assert.deepEqual(releaseSlotsOf(process.pid, { home: h }), []);
  assert.deepEqual(releaseSlotsOf(dead, { home: h }), [1]);
  assert.equal(readSlot(2, { home: h }).owner, "me");
});

test("acquireSlot waits for a free slot; the sync form times out; withSlot releases on error", async () => {
  const h = home();
  const held = [1, 2, 3].map(() => tryAcquire({ owner: "busy", home: h }));
  let waited = null;
  setTimeout(() => held[2].release(), 80);
  const got = await acquireSlot({ owner: "waiter", home: h, pollMs: 10, onWait: s => { waited = s.length; } });
  assert.equal(got.slot, 3);
  assert.equal(waited, 3);
  assert.throws(() => acquireSlotSync({ owner: "sync", home: h, pollMs: 5, timeoutMs: 30 }), e => e.code === "SLOT_TIMEOUT");
  assert.equal(await acquireSlot({ owner: "now", home: h, wait: false }), null);
  got.release();
  await assert.rejects(withSlot("boom", () => { throw Error("boom"); }, { home: h }), /boom/);
  assert.equal(readSlot(3, { home: h }).taken, false);
  assert.equal(await withSlot("ok", s => s.slot, { home: h }), 3);
});

test("a waiter says once who holds the slots and for how long, and a timeout says where to look", () => {
  const h = home(), old = new Date(Date.now() - 42 * MIN);
  mkdirSync(join(locksDir(h), "slot-1"), { recursive: true });
  writeFileSync(join(locksDir(h), "slot-1", "owner"), "by hand 99174\n");
  tryAcquire({ owner: "score:candidate 0123456", home: h });
  tryAcquire({ owner: "loop:fix clean-tail", home: h });
  for (const n of [1, 2]) utimesSync(join(locksDir(h), "slot-" + n), old, old);
  assert.match(waitingFor(listSlots({ home: h })), /^All heavy-job slots are taken; waiting\.\nslot-1: by hand 99174 .*held 42 min\nslot-2: score:candidate 0123456 pid \d+, held 42 min\nslot-3: loop:fix clean-tail pid \d+, held \d+ s$/);
  const r = spawnSync(process.execPath, [SLOTS, "run", "--owner", "waiter", "--timeout-min", "0.002", "--", "true"],
    { env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.equal(r.stderr.match(/slots are taken/g).length, 1);
  assert.match(r.stderr, /\nNo heavy-job slot came free within 0 s for waiter\. See who holds them: npm run loop:slot -- status\n$/);
});

// Number("5m") is no number, and a wait without an end is what that used to mean.
test("loop:slot refuses a typo or a wrong number and says which", () => {
  const h = home();
  for (const [args, reason] of [[[], /Name a command\.$/], [["stat"], /Unknown command stat\.$/], [["status", "--jsn"], /Unknown option '--jsn'$/],
    [["reap", "--max-gone-min", "soon"], /--max-gone-min takes a number of minutes\.$/], [["run", "--", "true"], /--owner\.$/],
    [["run", "--owner", "x", "--timeout-min", "5m", "--", "true"], /--timeout-min takes a number of minutes\.$/], [["run", "--owner", "x"], /after --\.$/]]) {
    const r = spawnSync(process.execPath, [SLOTS, ...args], { env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, encoding: "utf8" });
    assert.deepEqual([r.status, r.stdout], [2, ""], args.join(" "));
    assert.match(r.stderr.trim(), reason);
  }
  assert.deepEqual(listSlots({ home: h }).map(s => s.taken), [false, false, false]);
});

test("loop:slot run holds a slot while the command runs and frees it after", () => {
  const h = home();
  const r = spawnSync(process.execPath, [SLOTS, "run", "--owner", "unit test", "--", process.execPath, "-e",
    `const fs=require("fs");process.exit(fs.existsSync(${JSON.stringify(join(locksDir(h), "slot-1", "owner"))})?7:1)`],
    { env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, encoding: "utf8" });
  assert.equal(r.status, 7, r.stderr);
  assert.match(r.stderr, /Holding slot-1 for unit test/);
  assert.equal(existsSync(join(locksDir(h), "slot-1")), false);
  const st = spawnSync(process.execPath, [SLOTS, "status"], { env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, encoding: "utf8" });
  assert.match(st.stdout, /slot-1: free/);
});
