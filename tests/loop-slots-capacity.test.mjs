import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_GRACE_MS, acquireSlot, acquireSlotSync, groupAlive, listSlots, locksDir, ownedGroupMembers,
  ownerProcessState, parseGraceMs, pidAlive, readProcessInfo, readSlot, reapStale, releaseSlotsOf,
  stopGroup, tryAcquire, waitingFor, withSlot,
} from "../scripts/loop/slots.mjs";

const SLOTS = fileURLToPath(new URL("../scripts/loop/slots.mjs", import.meta.url));
const makeHome = (tag = "cap") => mkdtempSync(join(tmpdir(), `loop-slots-${tag}-`));
const deadPid = () => Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);

async function waitFor(fn, timeoutMs = 4000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, stepMs));
  }
  return null;
}

function killSafe(pid, sig = "SIGKILL", group = false) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  try { process.kill(group ? -pid : pid, sig); } catch {}
}

function hasOverlappingHolds(winners) {
  for (let i = 0; i < winners.length; i++) {
    for (let j = i + 1; j < winners.length; j++) {
      if (winners[i].acquiredAt < winners[j].releasedAt && winners[j].acquiredAt < winners[i].releasedAt) return true;
    }
  }
  return false;
}

test("reapStale frees a pgid-tracked dead slot immediately, without waiting 30 minutes", () => {
  const h = makeHome("dead-pgid");
  try {
    const dead = deadPid();
    const deadGroup = deadPid();
    const slot1 = join(locksDir(h), "slot-1");
    mkdirSync(slot1, { recursive: true });
    writeFileSync(join(slot1, "owner"), JSON.stringify({
      owner: "crashed qa", pid: dead, pgid: deadGroup, host: hostname(), started: new Date().toISOString(), token: "abc123",
    }) + "\n");
    const removed = reapStale({ home: h });
    assert.equal(removed.length, 1);
    assert.equal(removed[0].slot, 1);
    assert.match(removed[0].reason, new RegExp(`owner pid ${dead} and process group ${deadGroup} gone`));
    assert.equal(readSlot(1, { home: h }).taken, false);
    assert.deepEqual(readdirSync(locksDir(h)), []);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("reapStale keeps a slot while its owned detached process group is still alive, then frees it once gone", async () => {
  const h = makeHome("live-pgid");
  const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  try {
    assert.ok(orphan.pid && groupAlive(orphan.pid));
    const info = readProcessInfo(orphan.pid);
    assert.equal(info.ok, true);
    const dead = deadPid();
    const slot1 = join(locksDir(h), "slot-1");
    mkdirSync(slot1, { recursive: true });
    writeFileSync(join(slot1, "owner"), JSON.stringify({
      owner: "orphaned worker", pid: dead, pgid: orphan.pid, pgidStartMs: info.proc.startMs, uid: info.proc.uid,
      host: hostname(), started: new Date().toISOString(), token: "xyz",
    }) + "\n");
    assert.deepEqual(reapStale({ home: h, maxGoneMin: 0 }), []);
    assert.equal(readSlot(1, { home: h }).taken, true);
    assert.match(waitingFor(listSlots({ home: h })), new RegExp(`pid ${dead} \\(gone, group ${orphan.pid} still running\\)`));

    stopGroup(orphan.pid, "SIGKILL");
    await new Promise(r => orphan.once("exit", r));
    assert.equal(await waitFor(() => !groupAlive(orphan.pid)), true);

    const removed = reapStale({ home: h });
    assert.deepEqual(removed.map(r => r.slot), [1]);
    assert.equal(readSlot(1, { home: h }).taken, false);
  } finally {
    if (orphan.pid && groupAlive(orphan.pid)) killSafe(orphan.pid, "SIGKILL", true);
    rmSync(h, { recursive: true, force: true });
  }
});

test("acquireSlot and acquireSlotSync claim reapable slots immediately without sleeping (wait:true and wait:false)", async () => {
  const h = makeHome("fast-claim");
  try {
    const held = [1, 2].map(() => tryAcquire({ owner: "live", home: h }));
    const dead = deadPid();
    const slot3 = join(locksDir(h), "slot-3");
    const putDead = tok => {
      mkdirSync(slot3, { recursive: true });
      writeFileSync(join(slot3, "owner"), JSON.stringify({
        owner: "dead run", pid: dead, pgid: dead, host: hostname(), started: new Date().toISOString(), token: tok,
      }) + "\n");
    };

    putDead("tok-async");
    let waited = 0;
    const t0 = Date.now();
    const got = await acquireSlot({ owner: "fast-async", home: h, pollMs: 10000, onWait: () => { waited++; } });
    assert.equal(got.slot, 3);
    assert.equal(waited, 1, "reports initial occupied state once before reaping");
    assert.ok(Date.now() - t0 < 1500, "async wait:true reaps and claims without sleeping pollMs");
    got.release();

    putDead("tok-sync-wait");
    const t1 = Date.now();
    const gotSyncWait = acquireSlotSync({ owner: "fast-sync-wait", home: h, wait: true, pollMs: 10000, onWait: () => { waited++; } });
    assert.equal(gotSyncWait.slot, 3);
    assert.equal(waited, 2);
    assert.ok(Date.now() - t1 < 1500, "sync wait:true reaps and claims without sleeping pollMs");
    gotSyncWait.release();

    putDead("tok-sync-nowait");
    const t2 = Date.now();
    const gotSync = acquireSlotSync({ owner: "fast-sync", home: h, wait: false, pollMs: 10000, onWait: () => { waited++; } });
    assert.equal(gotSync?.slot, 3);
    assert.equal(waited, 2);
    assert.ok(Date.now() - t2 < 1500);
    gotSync.release();
    for (const s of held) s.release();
    assert.deepEqual(readdirSync(locksDir(h)), []);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("concurrent multi-process acquireSlot preserves strict mutual exclusion on dead pgid slot (wait:false and wait:true)", async () => {
  async function runRace({ rounds, wait }) {
    const dead = deadPid();
    let overlapRounds = 0, vanished = 0, zeroWinner = 0;
    for (let round = 0; round < rounds; round++) {
      const h = makeHome(`race-${wait ? "w" : "nw"}-${round}`);
      const held = [1, 2].map(() => tryAcquire({ owner: "live-holder", home: h }));
      const slot3 = join(locksDir(h), "slot-3");
      mkdirSync(slot3, { recursive: true });
      writeFileSync(join(slot3, "owner"), JSON.stringify({
        owner: "dead-prev", pid: dead, pgid: dead, host: hostname(), started: new Date().toISOString(), token: `tok-${round}`,
      }) + "\n");
      const readyDir = join(h, "ready");
      mkdirSync(readyDir, { recursive: true });
      const goFile = join(h, "go");
      const workerCode = `
        import { existsSync, writeFileSync } from "node:fs";
        import { join } from "node:path";
        import { acquireSlot, readSlot } from ${JSON.stringify(SLOTS)};
        const home = ${JSON.stringify(h)};
        const id = process.argv[1];
        writeFileSync(join(${JSON.stringify(readyDir)}, id), "1");
        while (!existsSync(${JSON.stringify(goFile)})) await new Promise(r => setTimeout(r, 5));
        let s = null;
        try {
          s = await acquireSlot({ owner: "w-" + process.pid, home, wait: ${wait}, pollMs: 40, timeoutMs: 180, onWait: () => {} });
        } catch (e) {
          if (e.code !== "SLOT_TIMEOUT") throw e;
        }
        if (!s) { process.stdout.write(JSON.stringify({ acquired: false }) + "\\n"); process.exit(0); }
        const acquiredAt = Date.now();
        await new Promise(r => setTimeout(r, ${wait ? 240 : 90}));
        const dirExists = existsSync(s.dir);
        const after = readSlot(s.slot, { home });
        const releasedAt = Date.now();
        s.release();
        process.stdout.write(JSON.stringify({
          acquired: true, pid: process.pid, slot: s.slot, acquiredAt, releasedAt,
          dirExists, ownerPidAfter: after.taken ? after.pid : null,
        }) + "\\n");
      `;
      const contenders = 6;
      const procs = Array.from({ length: contenders }, (_, i) =>
        spawn(process.execPath, ["--input-type=module", "-e", workerCode, String(i)], { stdio: ["ignore", "pipe", "pipe"] })
      );
      try {
        const results = procs.map(p => new Promise(resolve => {
          let out = "", error = "";
          p.stdout.on("data", d => { out += d; });
          p.stderr.on("data", d => { error += d; });
          p.on("close", code => resolve({ code, out, error }));
        }));
        assert.ok(await waitFor(() => readdirSync(readyDir).length === contenders, 4000, 10));
        writeFileSync(goFile, "1");
        const winners = (await Promise.all(results)).map(({ code, out, error }) => {
          assert.equal(code, 0, error);
          return JSON.parse(out);
        }).filter(r => r.acquired);
        if (winners.length === 0) zeroWinner++;
        if (hasOverlappingHolds(winners)) overlapRounds++;
        if (winners.some(w => !w.dirExists || w.ownerPidAfter !== w.pid)) vanished++;
      } finally {
        for (const p of procs) if (p.exitCode === null) killSafe(p.pid);
        for (const s of held) s.release();
        rmSync(h, { recursive: true, force: true });
      }
    }
    return { overlapRounds, vanished, zeroWinner };
  }

  assert.deepEqual(await runRace({ rounds: 10, wait: false }), { overlapRounds: 0, vanished: 0, zeroWinner: 0 });
  assert.deepEqual(await runRace({ rounds: 8, wait: true }), { overlapRounds: 0, vanished: 0, zeroWinner: 0 });
});

test("reapStale keeps freshly created empty dirs at maxGoneMin=0, recovers stale per-slot locks, and recordGroup ignores retaken slots", () => {
  const h = makeHome("lock-recovery");
  try {
    mkdirSync(join(locksDir(h), "slot-1"), { recursive: true });
    assert.deepEqual(reapStale({ home: h, maxGoneMin: 0 }), [], "in-flight mkdir survives maxGoneMin=0");
    assert.equal(readSlot(1, { home: h }).taken, true);

    const s2 = tryAcquire({ owner: "first", home: h });
    assert.equal(s2.slot, 2);
    assert.deepEqual(readdirSync(s2.dir), ["owner"]);

    // Plant a dead-holder stale .lock-slot-2 and verify release() breaks it and frees slot-2.
    const lock2 = join(locksDir(h), ".gone", ".lock-slot-2");
    mkdirSync(lock2, { recursive: true });
    writeFileSync(join(lock2, "holder"), JSON.stringify({ pid: deadPid(), host: hostname() }) + "\n");
    assert.equal(s2.release(), true, "release recovers dead-holder per-slot lock");
    assert.equal(readSlot(2, { home: h }).taken, false);

    // An empty lock left by a crash can be replaced atomically.
    const s2New = tryAcquire({ owner: "second", home: h });
    assert.equal(s2New.slot, 2);
    assert.equal(s2.recordGroup(process.pid + 100), false, "stale handle cannot update retaken slot");
    assert.equal(readSlot(2, { home: h }).owner, "second");

    mkdirSync(lock2, { recursive: true });
    const old = new Date(Date.now() - 3000);
    utimesSync(lock2, old, old);
    assert.equal(s2New.release(), true, "release recovers aged holder-less per-slot lock");
    assert.equal(readSlot(2, { home: h }).taken, false);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("PID and PGID reuse: reapStale and releaseSlotsOf recover dead slots without touching live unrelated processes", async () => {
  const h = makeHome("pid-reuse");
  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  try {
    const info = await waitFor(() => {
      const r = readProcessInfo(unrelated.pid);
      return r.ok && r.proc && r.proc.pgid === unrelated.pid ? r.proc : null;
    });
    assert.ok(info, "unrelated detached process running");
    const staleTime = info.startMs - 120000;

    const slot1 = join(locksDir(h), "slot-1");
    mkdirSync(slot1, { recursive: true });
    writeFileSync(join(slot1, "owner"), JSON.stringify({
      owner: "old crashed run", pid: unrelated.pid, pidStartMs: staleTime, pgid: unrelated.pid, pgidStartMs: staleTime,
      uid: info.uid, host: hostname(), started: new Date(staleTime).toISOString(), token: "stale-tok-1",
    }) + "\n");

    const dead = deadPid();
    const oldDate = new Date(Date.now() - 48 * 3600 * 1000);
    const slot2 = join(locksDir(h), "slot-2");
    mkdirSync(slot2, { recursive: true });
    writeFileSync(join(slot2, "owner"), JSON.stringify({
      owner: "wedged-legacy-pgid", pid: dead, pgid: unrelated.pid, host: hostname(), started: oldDate.toISOString(), token: "stale-tok-2",
    }) + "\n");
    utimesSync(slot2, oldDate, oldDate);

    const liveSlot = tryAcquire({ owner: "real-unrelated-job", home: h, pid: unrelated.pid });
    assert.equal(liveSlot.slot, 3);

    const removed = reapStale({ home: h });
    assert.deepEqual(removed.map(r => r.slot), [1, 2], "both reused-PID/PGID slots reaped immediately");
    assert.match(removed[0].reason, /reused/);
    assert.match(removed[1].reason, /reused/);
    assert.equal(readSlot(3, { home: h }).owner, "real-unrelated-job", "genuine live slot kept");
    assert.equal(pidAlive(unrelated.pid), true, "unrelated process completely untouched");

    mkdirSync(slot1, { recursive: true });
    writeFileSync(join(slot1, "owner"), JSON.stringify({
      owner: "dead fixer reused pid", pid: unrelated.pid, pidStartMs: staleTime, uid: info.uid,
      host: hostname(), started: new Date(staleTime).toISOString(), token: "stale-fixer",
    }) + "\n");
    assert.deepEqual(releaseSlotsOf(unrelated.pid, { home: h }), [1]);
    assert.equal(readSlot(1, { home: h }).taken, false);
    assert.equal(readSlot(3, { home: h }).taken, true);
    assert.equal(pidAlive(unrelated.pid), true);

    assert.equal(stopGroup(unrelated.pid, "SIGKILL", { expectedStartMs: staleTime, uid: info.uid }), false);
    assert.equal(stopGroup(unrelated.pid, "SIGKILL", { startedMs: staleTime, uid: info.uid }), false);
    assert.equal(stopGroup(unrelated.pid, "SIGKILL", { leaderExited: true, uid: info.uid }), false);
    assert.equal(pidAlive(unrelated.pid), true, "unrelated process received zero signals");
    liveSlot.release();
  } finally {
    killSafe(unrelated.pid, "SIGKILL", true);
    rmSync(h, { recursive: true, force: true });
  }
});

test("unrelated process safety: pgid<=1, own pid/pgid, Seatbelt EPERM, negative UID, zombies, malicious JSON, and broken ps", () => {
  const selfInfo = readProcessInfo(process.pid);
  assert.equal(selfInfo.ok, true);

  // Stub process.kill so every dangerous target check is verified without risking the test runner.
  const calls = [];
  const origKill = process.kill;
  process.kill = (target, sig) => {
    calls.push([target, sig]);
    const e = Error("EPERM");
    e.code = "EPERM";
    throw e;
  };
  try {
    assert.equal(groupAlive(1), false);
    assert.equal(groupAlive(0), false);
    assert.equal(groupAlive(-5), false);
    assert.equal(stopGroup(1, "SIGKILL"), false);
    assert.equal(stopGroup(0, "SIGKILL"), false);
    assert.equal(stopGroup(process.pid, "SIGKILL"), false);
    if (selfInfo.proc && selfInfo.proc.pgid > 1) assert.equal(stopGroup(selfInfo.proc.pgid, "SIGTERM"), false);
    assert.deepEqual(calls, [], "dangerous targets never reach process.kill");

    // Seatbelt sandbox: EPERM on same-UID live process stays "alive" when ps confirms matching uid/startMs.
    const sameUidLive = {
      format: "json", pid: process.pid, uid: selfInfo.proc.uid, pidStartMs: selfInfo.proc.startMs, host: hostname(),
    };
    assert.equal(ownerProcessState(sameUidLive, { inspect: { readProcessInfo: () => selfInfo } }), "alive");
    assert.equal(ownerProcessState(sameUidLive, { inspect: { readProcessInfo: () => ({ ok: false, reason: "EPERM" }) } }), "alive");
    // Cross-UID reuse confirmed via ps (including negative macOS UID like nobody = -2).
    assert.equal(ownerProcessState(sameUidLive, {
      inspect: { readProcessInfo: () => ({ ok: true, proc: { ...selfInfo.proc, uid: -2 } }) },
    }), "reused");
    // Zombie owner counts as dead.
    assert.equal(ownerProcessState(sameUidLive, {
      inspect: { readProcessInfo: () => ({ ok: true, proc: { ...selfInfo.proc, stat: "Z+", zombie: true } }) },
    }), "dead");

    // stopGroup catches EPERM cleanly without throwing uncaught.
    assert.equal(stopGroup(999999, "SIGTERM"), false);
  } finally {
    process.kill = origKill;
  }

  // ownedGroupMembers: pure read-only returns own group, zombie reused leader proves reuse, broken ps is "unknown".
  const ownPgid = selfInfo.proc.pgid;
  if (ownPgid > 1) {
    // Under a full suite the group leader can predate this test by minutes.
    // A group can also outlive its leader, leaving no start time to compare.
    const leader = readProcessInfo(ownPgid);
    assert.ok(leader.ok);
    const pureRes = ownedGroupMembers(ownPgid, { pgidStartMs: leader.proc?.startMs, uid: selfInfo.proc.uid });
    assert.ok(pureRes.members.some(member => member.pid === process.pid));
    assert.equal(pureRes.state, "alive", "pure ownedGroupMembers does not hide caller's own live pgid");
  }
  const zombieLeaderInspect = {
    groupAlive: () => true,
    listAllProcesses: () => ({
      ok: true,
      procs: [
        { pid: 40000, pgid: 40000, ppid: 1, uid: selfInfo.proc.uid, stat: "Z", zombie: true, startMs: 200000 },
        { pid: 40001, pgid: 40000, ppid: 40000, uid: selfInfo.proc.uid, stat: "S", zombie: false, startMs: 200000 },
      ],
    }),
  };
  assert.equal(ownedGroupMembers(40000, { pgidStartMs: 100000, uid: selfInfo.proc.uid, inspect: zombieLeaderInspect }).state, "reused");
  assert.equal(ownedGroupMembers(40000, { pgidStartMs: 200000, uid: selfInfo.proc.uid, leaderExited: true, inspect: zombieLeaderInspect }).state, "reused");

  const brokenInspect = {
    readProcessInfo: () => ({ ok: false, reason: "EAGAIN" }),
    listAllProcesses: () => ({ ok: false, reason: "EAGAIN" }),
    groupAlive: () => true,
  };
  assert.equal(ownerProcessState({ format: "json", pid: process.pid, pidStartMs: 1, host: hostname() }, { inspect: brokenInspect }), "alive");
  assert.equal(ownedGroupMembers(99999, { pgidStartMs: 1, inspect: brokenInspect }).state, "unknown");
  assert.equal(stopGroup(99999, "SIGKILL", { expectedStartMs: 1, inspect: brokenInspect }), false);

  // Malicious owner JSON cannot overwrite dir/slot/taken/format.
  const h = makeHome("spoof");
  try {
    const slot1 = join(locksDir(h), "slot-1");
    mkdirSync(slot1, { recursive: true });
    writeFileSync(join(slot1, "owner"), JSON.stringify({
      pid: process.pid, dir: "/tmp/should-never-be-used", slot: 99, taken: false, format: "spoofed", host: hostname(),
    }) + "\n");
    const s = readSlot(1, { home: h });
    assert.equal(s.dir, slot1);
    assert.equal(s.slot, 1);
    assert.equal(s.taken, true);
    assert.equal(s.format, "json");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("loop:slot run terminates grandchild processes in the slot process group on SIGTERM and frees the slot", async () => {
  const h = makeHome("group-term");
  const readyFile = join(h, "grandchild.pid");
  const script = `
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    writeFileSync(${JSON.stringify(readyFile)}, String(gc.pid));
    setInterval(() => {}, 1000);
  `;
  const runner = spawn(process.execPath, [SLOTS, "run", "--owner", "group-test", "--", process.execPath, "-e", script], {
    env: { ...process.env, TOOLDRAWER_LOOP_HOME: h, TOOLDRAWER_SLOT_GRACE_MS: "500" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let gcPid = null;
  try {
    gcPid = await waitFor(() => existsSync(readyFile) ? Number(readFileSync(readyFile, "utf8").trim()) : null);
    assert.ok(Number.isInteger(gcPid) && gcPid > 0, "grandchild started");
    const slot = await waitFor(() => {
      const s = readSlot(1, { home: h });
      return s.taken && Number.isInteger(s.pgid) && s.pgid > 1 ? s : null;
    });
    assert.ok(slot && Number.isFinite(slot.pgidStartMs), "slot records child pgid and pgidStartMs");

    runner.kill("SIGTERM");
    await new Promise(r => runner.once("exit", r));

    assert.equal(pidAlive(gcPid), false, "grandchild already stopped before slot released");
    assert.equal(readSlot(1, { home: h }).taken, false, "slot released after cancel");
  } finally {
    if (gcPid && pidAlive(gcPid)) killSafe(gcPid, "SIGKILL");
    if (runner.exitCode === null) killSafe(runner.pid);
    rmSync(h, { recursive: true, force: true });
  }
});

test("loop:slot run escalates to SIGKILL when a child ignores SIGTERM (including TOOLDRAWER_SLOT_GRACE_MS=0)", async () => {
  for (const graceEnv of ["200", "0"]) {
    const h = makeHome(`stubborn-${graceEnv}`);
    const readyFile = join(h, "stubborn.pid");
    const script = `
      const { writeFileSync } = require("node:fs");
      process.on("SIGTERM", () => {});
      writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));
      setInterval(() => {}, 1000);
    `;
    const runner = spawn(process.execPath, [SLOTS, "run", "--owner", "stubborn-test", "--", process.execPath, "-e", script], {
      env: { ...process.env, TOOLDRAWER_LOOP_HOME: h, TOOLDRAWER_SLOT_GRACE_MS: graceEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let childPid = null;
    try {
      childPid = await waitFor(() => existsSync(readyFile) ? Number(readFileSync(readyFile, "utf8").trim()) : null);
      assert.ok(Number.isInteger(childPid) && childPid > 0);
      await waitFor(() => readSlot(1, { home: h }).pgid > 1);
      const t0 = Date.now();
      runner.kill("SIGTERM");
      const [code] = await new Promise(r => runner.once("exit", (c, s) => r([c, s])));
      assert.notEqual(code, 0);
      if (graceEnv === "0") assert.ok(Date.now() - t0 < 1500, "GRACE_MS=0 does not fall back to 10s");
      assert.equal(pidAlive(childPid), false, "stubborn child killed after grace period");
      assert.equal(readSlot(1, { home: h }).taken, false, "slot released after SIGKILL escalation");
    } finally {
      if (childPid && pidAlive(childPid)) killSafe(childPid, "SIGKILL");
      if (runner.exitCode === null) killSafe(runner.pid);
      rmSync(h, { recursive: true, force: true });
    }
  }
});

test("double SIGTERM, real npm run group-SIGINT, and compound sh -c SIGINT honor grace so wrappers stop detached servers", async () => {
  const wrapper = (srvFile, rdyFile) => `
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    writeFileSync(${JSON.stringify(srvFile)}, String(server.pid));
    const stop = () => { try { process.kill(-server.pid, "SIGTERM"); } catch {} };
    process.once("exit", stop);
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(sig, () => { setTimeout(() => process.exit(1), 80); });
    }
    writeFileSync(${JSON.stringify(rdyFile)}, String(process.pid));
    setInterval(() => {}, 1000);
  `;

  // Part A: double SIGTERM 10ms apart
  const h1 = makeHome("double-sig");
  const srv1 = join(h1, "server.pid"), rdy1 = join(h1, "ready");
  let sPid1 = null;
  const runner1 = spawn(process.execPath, [SLOTS, "run", "--owner", "double-sig", "--", process.execPath, "-e", wrapper(srv1, rdy1)], {
    env: { ...process.env, TOOLDRAWER_LOOP_HOME: h1, TOOLDRAWER_SLOT_GRACE_MS: "2000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await waitFor(() => existsSync(rdy1) && existsSync(srv1));
    sPid1 = Number(readFileSync(srv1, "utf8").trim());
    await waitFor(() => readSlot(1, { home: h1 }).pgid > 1);
    runner1.kill("SIGTERM");
    await new Promise(r => setTimeout(r, 10));
    runner1.kill("SIGTERM");
    const [code1] = await new Promise(r => runner1.once("exit", (c, s) => r([c, s])));
    assert.equal(code1, 1);
    assert.equal(await waitFor(() => !pidAlive(sPid1)), true, "detached server cleanly stopped on double SIGTERM");
    assert.equal(readSlot(1, { home: h1 }).taken, false);
  } finally {
    killSafe(sPid1, "SIGKILL", true);
    if (runner1.exitCode === null) killSafe(runner1.pid);
    rmSync(h1, { recursive: true, force: true });
  }

  // Part B: real `npm run` group-SIGINT forwarding (quoted paths for space safety)
  const h2 = makeHome("npm-sig");
  const pkgDir = join(h2, "pkg");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
    name: "slots-npm-sig-test", private: true,
    scripts: { "loop:slot": `${JSON.stringify(process.execPath)} ${JSON.stringify(SLOTS)}` },
  }));
  const srv2 = join(h2, "server.pid"), rdy2 = join(h2, "ready");
  let sPid2 = null;
  const npmProc = spawn("npm", ["run", "loop:slot", "--", "run", "--owner", "npm-sig", "--", process.execPath, "-e", wrapper(srv2, rdy2)], {
    cwd: pkgDir, detached: true,
    env: { ...process.env, TOOLDRAWER_LOOP_HOME: h2, TOOLDRAWER_SLOT_GRACE_MS: "2000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    assert.ok(await waitFor(() => existsSync(rdy2) && existsSync(srv2), 8000));
    sPid2 = Number(readFileSync(srv2, "utf8").trim());
    await waitFor(() => readSlot(1, { home: h2 }).pgid > 1);
    process.kill(-npmProc.pid, "SIGINT");
    await new Promise(r => npmProc.once("exit", r));
    assert.equal(await waitFor(() => !pidAlive(sPid2)), true, "detached server cleanly stopped on real npm group-SIGINT");
    assert.equal(readSlot(1, { home: h2 }).taken, false);
  } finally {
    killSafe(sPid2, "SIGKILL", true);
    if (npmProc.exitCode === null) killSafe(npmProc.pid, "SIGKILL", true);
    rmSync(h2, { recursive: true, force: true });
  }

  // Part C: compound `/bin/sh -c "node ... && true"` + SIGINT (POSIX shell WCE must not deadlock to SIGKILL)
  const h3 = makeHome("sh-wce");
  const srv3 = join(h3, "server.pid"), rdy3 = join(h3, "ready"), script3 = join(h3, "wrap.cjs");
  writeFileSync(script3, wrapper(srv3, rdy3));
  let sPid3 = null;
  const runner3 = spawn(process.execPath, [SLOTS, "run", "--owner", "sh-wce", "--", "/bin/sh", "-c",
    `${JSON.stringify(process.execPath)} ${JSON.stringify(script3)} && true`], {
    env: { ...process.env, TOOLDRAWER_LOOP_HOME: h3, TOOLDRAWER_SLOT_GRACE_MS: "3000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    assert.ok(await waitFor(() => existsSync(rdy3) && existsSync(srv3)));
    sPid3 = Number(readFileSync(srv3, "utf8").trim());
    await waitFor(() => readSlot(1, { home: h3 }).pgid > 1);
    const t0 = Date.now();
    runner3.kill("SIGINT");
    await new Promise(r => runner3.once("exit", r));
    assert.ok(Date.now() - t0 < 2000, "compound sh -c exited gracefully without waiting for SIGKILL");
    assert.equal(await waitFor(() => !pidAlive(sPid3)), true, "detached server cleanly stopped under sh -c SIGINT");
    assert.equal(readSlot(1, { home: h3 }).taken, false);
  } finally {
    killSafe(sPid3, "SIGKILL", true);
    if (runner3.exitCode === null) killSafe(runner3.pid);
    rmSync(h3, { recursive: true, force: true });
  }
});

test("SIGTERM and shell-wrapped SIGHUP preserve qa/run.mjs translation so Playwright-style servers stop cleanly", async () => {
  async function runQaCase(wrapInParent, sig) {
    const h = makeHome(`qa-${sig}`);
    const serverPidFile = join(h, "server.pid");
    const pwScript = join(h, "fake-playwright.cjs");
    const qaRunScript = join(h, "fake-qa-run.cjs");

    writeFileSync(pwScript, `
      const { spawn } = require("node:child_process");
      const { writeFileSync } = require("node:fs");
      const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
      writeFileSync(${JSON.stringify(serverPidFile)}, String(server.pid));
      process.on("SIGINT", () => { try { process.kill(-server.pid, "SIGTERM"); } catch {} process.exit(130); });
      setInterval(() => {}, 1000);
    `);
    writeFileSync(qaRunScript, `
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, [${JSON.stringify(pwScript)}], { stdio: "inherit" });
      for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => child.kill("SIGINT"));
      child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 1));
    `);

    const cmd = wrapInParent
      // Simulates npm dying immediately on SIGHUP without forwarding, leaving qa/run.mjs -> playwright in pgid.
      ? [process.execPath, "-e", `require("node:child_process").spawn(process.execPath, [${JSON.stringify(qaRunScript)}], { stdio: "inherit" }); setInterval(() => {}, 1000);`]
      : [process.execPath, qaRunScript];

    let serverPid = null;
    const runner = spawn(process.execPath, [SLOTS, "run", "--owner", "qa-test", "--", ...cmd], {
      env: { ...process.env, TOOLDRAWER_LOOP_HOME: h, TOOLDRAWER_SLOT_GRACE_MS: "1500" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await waitFor(() => existsSync(serverPidFile));
      serverPid = Number(readFileSync(serverPidFile, "utf8").trim());
      await waitFor(() => readSlot(1, { home: h }).pgid > 1);
      await new Promise(r => setTimeout(r, 80));

      runner.kill(sig);
      const [code] = await new Promise(r => runner.once("exit", (c, s) => r([c, s])));
      assert.notEqual(code, 0);
      assert.equal(await waitFor(() => !pidAlive(serverPid)), true, `Playwright-like server stopped on ${sig} (wrapped=${wrapInParent})`);
      assert.equal(readSlot(1, { home: h }).taken, false);
    } finally {
      killSafe(serverPid, "SIGKILL", true);
      if (runner.exitCode === null) killSafe(runner.pid);
      rmSync(h, { recursive: true, force: true });
    }
  }

  await runQaCase(false, "SIGTERM");
  await runQaCase(true, "SIGHUP");
});

test("direct child crash drains surviving same-pgid grandchildren before releasing slot", async () => {
  const h = makeHome("crash-drain");
  const gcPidFile = join(h, "gc.pid");
  const script = `
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    const gc = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
    writeFileSync(${JSON.stringify(gcPidFile)}, String(gc.pid));
    setTimeout(() => process.exit(1), 60);
  `;
  let gcPid = null;
  const runner = spawn(process.execPath, [SLOTS, "run", "--owner", "crash-test", "--", process.execPath, "-e", script], {
    env: { ...process.env, TOOLDRAWER_LOOP_HOME: h, TOOLDRAWER_SLOT_GRACE_MS: "200" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const [code] = await new Promise(r => runner.once("exit", (c, s) => r([c, s])));
    gcPid = Number(readFileSync(gcPidFile, "utf8").trim());
    assert.equal(code, 1);
    assert.equal(pidAlive(gcPid), false, "stubborn same-pgid grandchild drained after parent crash");
    assert.equal(readSlot(1, { home: h }).taken, false);
  } finally {
    killSafe(gcPid, "SIGKILL");
    if (runner.exitCode === null) killSafe(runner.pid);
    rmSync(h, { recursive: true, force: true });
  }
});

test("edge cases: empty/missing command, unwritable recordGroup, cancelled exit-0, graceMs, withSlot null/abort, cancel while waiting", async () => {
  const h = makeHome("edge");
  try {
    const rEmpty = spawnSync(process.execPath, [SLOTS, "run", "--owner", "empty-cmd", "--", ""], {
      env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, encoding: "utf8",
    });
    assert.equal(rEmpty.status, 2);
    assert.equal(readSlot(1, { home: h }).taken, false);

    const rMissing = spawnSync(process.execPath, [SLOTS, "run", "--owner", "missing-cmd", "--", "/nonexistent-tooldrawer-cmd-xyz"], {
      env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, encoding: "utf8",
    });
    assert.equal(rMissing.status, 127);
    assert.equal(readSlot(1, { home: h }).taken, false);

    // Unwritable slot dir in recordGroup returns false rather than throwing (skip chmod assertion as root).
    if (typeof process.getuid !== "function" || process.getuid() !== 0) {
      const got = tryAcquire({ owner: "ro-test", home: h });
      chmodSync(got.dir, 0o555);
      try {
        assert.equal(got.recordGroup(process.pid + 500), false);
      } finally {
        chmodSync(got.dir, 0o755);
        got.release();
      }
    }

    assert.equal(parseGraceMs("0"), 0);
    assert.equal(parseGraceMs("250"), 250);
    assert.equal(parseGraceMs(""), DEFAULT_GRACE_MS);
    assert.equal(parseGraceMs("  "), DEFAULT_GRACE_MS);
    assert.equal(parseGraceMs("-1"), DEFAULT_GRACE_MS);
    assert.equal(parseGraceMs("abc"), DEFAULT_GRACE_MS);
    assert.equal(parseGraceMs(undefined), DEFAULT_GRACE_MS);

    // withSlot returns null cleanly when aborted or wait:false while full (never TypeError).
    const heldFull = [1, 2, 3].map(() => tryAcquire({ owner: "busy", home: h }));
    try {
      const ac = new AbortController();
      ac.abort();
      let ran = false;
      assert.equal(await withSlot("aborted", () => { ran = true; }, { home: h, signal: ac.signal }), null);
      assert.equal(await withSlot("nowait", () => { ran = true; }, { home: h, wait: false }), null);
      assert.equal(ran, false);
    } finally {
      for (const s of heldFull) s.release();
    }

    // Child exiting 0 on SIGTERM does not report false success (returns 143).
    const ready = join(h, "exit0.ready");
    const exit0Script = `
      const { writeFileSync } = require("node:fs");
      process.on("SIGTERM", () => process.exit(0));
      writeFileSync(${JSON.stringify(ready)}, "1");
      setInterval(() => {}, 1000);
    `;
    const rExit0 = spawn(process.execPath, [SLOTS, "run", "--owner", "exit0", "--", process.execPath, "-e", exit0Script], {
      env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await waitFor(() => existsSync(ready));
      await waitFor(() => readSlot(1, { home: h }).pgid > 1);
      rExit0.kill("SIGTERM");
      const [code] = await new Promise(r => rExit0.once("exit", (c, s) => r([c, s])));
      assert.equal(code, 143, "cancelled run never returns exit 0");
      assert.equal(readSlot(1, { home: h }).taken, false);
    } finally {
      if (rExit0.exitCode === null) killSafe(rExit0.pid);
    }

    // Cancelling loop:slot run while waiting for a slot exits 143 without leaking a slot.
    const held = [1, 2, 3].map(() => tryAcquire({ owner: "busy", home: h }));
    const waiter = spawn(process.execPath, [SLOTS, "run", "--owner", "waiter-sig", "--", process.execPath, "-e", "process.exit(0)"], {
      env: { ...process.env, TOOLDRAWER_LOOP_HOME: h }, stdio: ["ignore", "pipe", "pipe"],
    });
    let waiterErr = "";
    waiter.stderr.on("data", d => { waiterErr += d; });
    try {
      assert.ok(await waitFor(() => /All heavy-job slots are taken/.test(waiterErr)));
      waiter.kill("SIGTERM");
      const [code] = await new Promise(r => waiter.once("exit", (c, s) => r([c, s])));
      assert.equal(code, 143);
    } finally {
      if (waiter.exitCode === null) killSafe(waiter.pid);
      for (const s of held) s.release();
    }
    assert.deepEqual(readdirSync(locksDir(h)), []);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("an old lock with a live holder survives until the holder releases it", () => {
  const home = makeHome("paused-holder");
  try {
    const s = tryAcquire({ home, owner: "paused" });
    const lock = join(locksDir(home), ".gone", ".lock-slot-1");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "holder"), JSON.stringify({ pid: process.pid, host: hostname() }));
    const old = new Date(Date.now() - 60000);
    utimesSync(lock, old, old);
    assert.equal(s.release(), false);
    assert.equal(readSlot(1, { home }).owner, "paused");
    assert.deepEqual(readdirSync(lock), ["holder"]);
    rmSync(lock, { recursive: true });
    assert.equal(s.release(), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("delayed stale cleanup and unlock cannot remove a successor's lock", () => {
  for (const stale of [true, false]) {
    const home = makeHome("successor");
    const lock = join(locksDir(home), ".gone", ".lock-slot-1");
    const successor = "holder-" + "a".repeat(32);
    const original = fs.unlinkSync;
    let swapped = false;
    try {
      const s = stale ? null : tryAcquire({ home, owner: "first" });
      if (stale) {
        mkdirSync(lock, { recursive: true });
        writeFileSync(join(lock, "holder-" + "b".repeat(32)), JSON.stringify({ pid: deadPid(), host: hostname() }));
      }
      // Simulate another reaper finishing and a new holder publishing between
      // stale inspection and unlink, or between our unlink and empty rmdir.
      fs.unlinkSync = path => {
        if (swapped || !path.startsWith(join(lock, "holder-"))) return original(path);
        swapped = true;
        original(path);
        fs.rmdirSync(lock);
        mkdirSync(lock);
        writeFileSync(join(lock, successor), JSON.stringify({ pid: process.pid, host: hostname() }));
        if (stale) original(path);
      };
      syncBuiltinESMExports();
      if (stale) assert.equal(tryAcquire({ home, owner: "contender" }).slot, 2);
      else assert.equal(s.release(), true);
      assert.ok(swapped);
      assert.deepEqual(readdirSync(lock), [successor]);
    } finally {
      fs.unlinkSync = original;
      syncBuiltinESMExports();
      rmSync(home, { recursive: true, force: true });
    }
  }
});
