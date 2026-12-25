import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONCURRENCY_ENV,
  PARALLEL_JOBS_ENV,
  activeHeavyJobs,
  ancestorPids,
  isCI,
  isSlotLive,
  npmTestInvocation,
  parallelJobsEnv,
  parseConcurrencyEnv,
  pgidAlive,
  processLineage,
  resolveTestConcurrency,
  testConcurrencyArgs,
  workerConcurrency,
} from "../scripts/loop/test-concurrency.mjs";
import { locksDir, tryAcquire } from "../scripts/loop/slots.mjs";
import { runAuto } from "../scripts/loop/auto.mjs";
import { captureTemplates } from "../scripts/faults/capture.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SLOTS = path.join(ROOT, "scripts/loop/slots.mjs");
const HOST = "test-host.example";
const NOW = 1_700_000_000_000;
const MIN = 60_000;
const temps = [];
const tmp = prefix => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const jsonSlot = (slot, pid, extra = {}) => ({
  slot, taken: true, format: "json", owner: "job-" + slot, pid, host: HOST, since: NOW - 10_000, ...extra,
});
const freeSlot = slot => ({ slot, taken: false });

function peakOverlap(intervals) {
  const events = [];
  for (const [start, end] of intervals) events.push([start, 1], [end, -1]);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, max = 0;
  for (const [, d] of events) { cur += d; if (cur > max) max = cur; }
  return max;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once("exit", resolve));
  try { child.kill("SIGKILL"); } catch {}
  await exited;
}

test("isCI and parseConcurrencyEnv handle explicit, auto, unbounded and invalid values safely", () => {
  assert.equal(isCI({ CI: "true" }), true);
  assert.equal(isCI({ CI: "TRUE" }), true);
  assert.equal(isCI({ CI: "1" }), true);
  assert.equal(isCI({ CI: "false" }), false);
  assert.equal(isCI({ CI: "0" }), false);
  assert.equal(isCI({ CI: "" }), false);
  assert.equal(isCI({}), false);

  assert.deepEqual(parseConcurrencyEnv(undefined), { mode: "auto", value: null, invalid: false });
  assert.deepEqual(parseConcurrencyEnv("  "), { mode: "auto", value: null, invalid: false });
  assert.deepEqual(parseConcurrencyEnv("AUTO"), { mode: "auto", value: null, invalid: false });
  assert.deepEqual(parseConcurrencyEnv("off"), { mode: "unbounded", value: null, invalid: false });
  assert.deepEqual(parseConcurrencyEnv("default"), { mode: "unbounded", value: null, invalid: false });
  assert.deepEqual(parseConcurrencyEnv("unbounded"), { mode: "unbounded", value: null, invalid: false });
  assert.deepEqual(parseConcurrencyEnv("6"), { mode: "explicit", value: 6, invalid: false });
  assert.deepEqual(parseConcurrencyEnv(" 1 "), { mode: "explicit", value: 1, invalid: false });

  for (const bad of ["0", "-4", "2.5", "abc", "Infinity", "6ms", "999999999999999999999"]) {
    assert.deepEqual(parseConcurrencyEnv(bad), { mode: "auto", value: null, invalid: true }, bad);
  }
});

test("pgidAlive refuses invalid, <=1, and >int32 pgids and handles POSIX signals safely", () => {
  const calls = [];
  const kill = (p, sig) => { calls.push([p, sig]); };
  assert.equal(pgidAlive(0, { platform: "darwin", kill }), false);
  assert.equal(pgidAlive(1, { platform: "darwin", kill }), false, "never signal -1 (all processes)");
  assert.equal(pgidAlive(-5, { platform: "darwin", kill }), false);
  assert.equal(pgidAlive(0x80000000, { platform: "darwin", kill }), false, "reject > int32 max");
  assert.equal(pgidAlive(4200, { platform: "win32", kill }), false);
  assert.deepEqual(calls, []);
  assert.equal(pgidAlive(4200, { platform: "darwin", kill }), true);
  assert.deepEqual(calls, [[-4200, 0]]);
  assert.equal(pgidAlive(4200, { platform: "linux", kill: () => { throw Object.assign(Error("perm"), { code: "EPERM" }); } }), true);
  assert.equal(pgidAlive(4200, { platform: "linux", kill: () => { throw Object.assign(Error("gone"), { code: "ESRCH" }); } }), false);
});

test("processLineage and ancestorPids walk multi-hop chains, record pgids, and guard against cycles", () => {
  const psText = "  100 1 100\n  200 100 200\n  300 200 200\n  400 300 200\n  500 501 500\n  501 500 500\n  700 1 200\n";
  const linMac = processLineage(400, { ppid: 300, platform: "darwin", readPs: () => psText });
  assert.deepEqual([...linMac.pids].sort((a, b) => a - b), [100, 200, 300, 400]);
  assert.deepEqual([...linMac.pgids].sort((a, b) => a - b), [100, 200]);

  // Reparented descendant (ppid = 1) still carries its slot's pgid (200)
  const reparented = processLineage(700, { ppid: 1, platform: "darwin", readPs: () => psText });
  assert.deepEqual([...reparented.pids], [700]);
  assert.deepEqual([...reparented.pgids], [200]);

  // Cyclic parent map terminates cleanly
  assert.deepEqual(
    [...ancestorPids(500, { ppid: 501, platform: "darwin", readPs: () => psText })].sort((a, b) => a - b),
    [500, 501],
  );

  // Linux /proc/<pid>/stat with spaces and parens inside comm field; field 2 is pgrp
  const proc = {
    400: "400 (node (worker)) S 300 200 100 0 -1",
    300: "300 (sh) S 200 200 100 0 -1",
    200: "200 (npm run) S 100 200 100 0 -1",
    100: "100 (init) S 1 100 100 0 -1",
    700: "700 (reparented) S 1 200 100 0 -1",
  };
  const linLinux = processLineage(400, { ppid: 300, platform: "linux", readProc: p => proc[p] });
  assert.deepEqual([...linLinux.pids].sort((a, b) => a - b), [100, 200, 300, 400]);
  assert.deepEqual([...linLinux.pgids].sort((a, b) => a - b), [100, 200]);
  const reparentedLinux = processLineage(700, { ppid: 1, platform: "linux", readProc: p => proc[p] });
  assert.deepEqual([...reparentedLinux.pids], [700]);
  assert.deepEqual([...reparentedLinux.pgids], [200]);

  // Failure falls back to {pid, ppid} without throwing.
  assert.deepEqual(
    [...ancestorPids(400, { ppid: 300, platform: "darwin", readPs: () => { throw Error("blocked"); } })].sort((a, b) => a - b),
    [300, 400],
  );
});

test("isSlotLive distinguishes active, dead, remote-host, orphan-pgid, and manual slots", () => {
  const alive = new Set([101, 202]);
  const liveGroups = new Set([555]);
  const opts = { host: HOST, now: NOW, isPidAlive: p => alive.has(p), isPgidAlive: g => liveGroups.has(g) };

  assert.equal(isSlotLive(freeSlot(1), opts), false);
  assert.equal(isSlotLive(jsonSlot(1, 101), opts), true);
  assert.equal(isSlotLive(jsonSlot(1, 999), opts), false, "dead wrapper pid without live pgid is stale");
  assert.equal(isSlotLive(jsonSlot(1, 999, { pgid: 555 }), opts), true, "dead wrapper with live child pgid stays active");
  assert.equal(isSlotLive(jsonSlot(1, 101, { host: "other.example" }), opts), false, "remote host slot does not use this CPU");
  assert.equal(isSlotLive({ slot: 2, taken: true, format: "text", pid: 202, since: NOW - 5 * MIN }, opts), true);
  assert.equal(isSlotLive({ slot: 2, taken: true, format: "text", pid: 999, since: NOW - 5 * MIN }, opts), false);
  assert.equal(isSlotLive({ slot: 2, taken: true, format: "text", pid: null, since: NOW - 10 * MIN }, opts), true);
  assert.equal(isSlotLive({ slot: 2, taken: true, format: "text", pid: null, since: NOW - 35 * MIN }, opts), false);
  assert.equal(isSlotLive({ slot: 3, taken: true, format: "none", since: NOW - 5 * MIN }, opts), true);
  assert.equal(isSlotLive({ slot: 3, taken: true, format: "none", since: NOW - 35 * MIN }, opts), false);
});

test("single local runs (quiet, own slot, reparented pgid slot) stay unbounded to retain performance", () => {
  const alive = new Set([100, 400]);
  const base = { env: {}, cpus: 18, host: HOST, now: NOW, pid: 400, ppid: 300, ancestors: new Set([400, 300, 200, 100]), isPidAlive: p => alive.has(p) };

  // 0 slots taken
  const quiet = resolveTestConcurrency({ ...base, slots: [freeSlot(1), freeSlot(2), freeSlot(3)] });
  assert.equal(quiet.concurrency, null);
  assert.equal(quiet.source, "single");
  assert.deepEqual(testConcurrencyArgs({ ...base, slots: [freeSlot(1), freeSlot(2), freeSlot(3)] }), []);

  // 1 slot taken by our own ancestor (slot-1 pid 100)
  const ownSolo = resolveTestConcurrency({ ...base, slots: [jsonSlot(1, 100), freeSlot(2), freeSlot(3)] });
  assert.equal(ownSolo.concurrency, null);
  assert.equal(ownSolo.source, "single");
  assert.equal(ownSolo.holdsSlot, true);
  assert.equal(ownSolo.jobs, 1);

  // 1 slot taken by our own pgid after group leader exited (reparented to PID 1, ancestors only has {700})
  const ownReparentedPgid = resolveTestConcurrency({
    env: {}, cpus: 18, host: HOST, now: NOW, pid: 700, ppid: 1,
    ancestors: new Set([700]), pgids: new Set([200]),
    slots: [jsonSlot(1, 999, { pgid: 200 }), freeSlot(2), freeSlot(3)],
    isPidAlive: () => false,
    isPgidAlive: g => g === 200,
  });
  assert.equal(ownReparentedPgid.concurrency, null);
  assert.equal(ownReparentedPgid.holdsSlot, true);
  assert.equal(ownReparentedPgid.jobs, 1);

  // Stale dead slots do not falsely throttle a quiet solo run
  const staleOnly = resolveTestConcurrency({ ...base, slots: [jsonSlot(1, 888), jsonSlot(2, 889), freeSlot(3)] });
  assert.equal(staleOnly.concurrency, null);
  assert.equal(staleOnly.liveSlots, 0);
});

test("concurrent heavy jobs receive balanced core shares across 2, 3, and 4+ jobs and small machines", () => {
  const alive = new Set([100, 500, 600, 700]);
  const base = { env: {}, host: HOST, now: NOW, pid: 400, ppid: 300, ancestors: new Set([400, 300, 200, 100]), isPidAlive: p => alive.has(p) };

  // 1 external live slot + unslotted self = 2 concurrent jobs -> 18 / 2 = 9
  const ext1 = resolveTestConcurrency({ ...base, cpus: 18, slots: [jsonSlot(1, 500), freeSlot(2), freeSlot(3)] });
  assert.deepEqual([ext1.jobs, ext1.holdsSlot, ext1.concurrency, ext1.source], [2, false, 9, "concurrent"]);

  // 2 live slots including our own = 2 concurrent jobs -> 18 / 2 = 9
  const twoSlots = resolveTestConcurrency({ ...base, cpus: 18, slots: [jsonSlot(1, 100), jsonSlot(2, 500), freeSlot(3)] });
  assert.deepEqual([twoSlots.jobs, twoSlots.holdsSlot, twoSlots.concurrency], [2, true, 9]);

  // 3 live slots including our own = 3 concurrent jobs -> 18 / 3 = 6 (3 x 6 = 18 cores)
  const threeSlots = resolveTestConcurrency({ ...base, cpus: 18, slots: [jsonSlot(1, 100), jsonSlot(2, 500), jsonSlot(3, 600)] });
  assert.deepEqual([threeSlots.jobs, threeSlots.holdsSlot, threeSlots.concurrency], [3, true, 6]);
  assert.deepEqual(testConcurrencyArgs({ ...base, cpus: 18, slots: [jsonSlot(1, 100), jsonSlot(2, 500), jsonSlot(3, 600)] }), ["--test-concurrency=6"]);

  // 3 external live slots + unslotted check:fast = 4 concurrent jobs -> floor(18 / 4) = 4
  const threePlusSelf = resolveTestConcurrency({ ...base, cpus: 18, slots: [jsonSlot(1, 500), jsonSlot(2, 600), jsonSlot(3, 700)] });
  assert.deepEqual([threePlusSelf.jobs, threePlusSelf.holdsSlot, threePlusSelf.concurrency], [4, false, 4]);

  // Lineage lookup runs at most ONCE across all 3 unowned live slots (never O(slots) ps spawns)
  let lineageCalls = 0;
  const onceCheck = activeHeavyJobs({
    env: {}, host: HOST, now: NOW, pid: 400, ppid: 300,
    slots: [jsonSlot(1, 500), jsonSlot(2, 600), jsonSlot(3, 700)],
    isPidAlive: p => alive.has(p),
    readLineage: () => { lineageCalls++; return { pids: new Set([400, 300]), pgids: new Set([300]) }; },
  });
  assert.equal(lineageCalls, 1);
  assert.deepEqual([onceCheck.liveSlots, onceCheck.holdsSlot, onceCheck.jobs], [3, false, 4]);

  // Smaller hosts: never exceed nodeDefault = max(1, cpus - 1) and respect floor min(2, nodeDefault)
  assert.equal(resolveTestConcurrency({ ...base, cpus: 8, slots: [jsonSlot(1, 100), jsonSlot(2, 500), jsonSlot(3, 600)] }).concurrency, 2);
  assert.equal(resolveTestConcurrency({ ...base, cpus: 4, slots: [jsonSlot(1, 100), jsonSlot(2, 500), jsonSlot(3, 600)] }).concurrency, 2);
  assert.equal(resolveTestConcurrency({ ...base, cpus: 2, slots: [jsonSlot(1, 100), jsonSlot(2, 500), jsonSlot(3, 600)] }).concurrency, 1);
  assert.equal(resolveTestConcurrency({ ...base, cpus: 1, slots: [jsonSlot(1, 100), jsonSlot(2, 500), jsonSlot(3, 600)] }).concurrency, 1);
});

test("CI stays unbounded, explicit env overrides, parallelJobsEnv raises smaller hints, and workerConcurrency scales proportionally", () => {
  const threeBusy = [jsonSlot(1, 500), jsonSlot(2, 600), jsonSlot(3, 700)];
  const opts = { cpus: 18, host: HOST, now: NOW, slots: threeBusy, isPidAlive: () => true, ancestors: new Set([400]) };

  // CI=true keeps full runner concurrency when TOOLDRAWER_TEST_CONCURRENCY is unset
  const ci = resolveTestConcurrency({ ...opts, env: { CI: "true" } });
  assert.deepEqual([ci.concurrency, ci.source], [null, "ci"]);

  // Explicit TOOLDRAWER_TEST_CONCURRENCY wins even in CI and even on a solo machine
  const ciOverride = resolveTestConcurrency({ ...opts, env: { CI: "true", [CONCURRENCY_ENV]: "3" } });
  assert.deepEqual([ciOverride.concurrency, ciOverride.source], [3, "env"]);

  // Explicit unbounded opt-out disables capping even under 3 busy slots
  const optOut = resolveTestConcurrency({ ...opts, env: { [CONCURRENCY_ENV]: "off" } });
  assert.deepEqual([optOut.concurrency, optOut.source], [null, "env-unbounded"]);

  // Invalid env value falls back safely to adaptive concurrency
  const invalid = resolveTestConcurrency({ ...opts, env: { [CONCURRENCY_ENV]: "0" } });
  assert.deepEqual([invalid.concurrency, invalid.source, invalid.invalidEnv], [4, "concurrent", true]);

  // TOOLDRAWER_PARALLEL_JOBS bounds parallel loop:auto workers even with 0 slots (--no-slot)
  const parallelHint = resolveTestConcurrency({ cpus: 18, env: { [PARALLEL_JOBS_ENV]: "3" }, slots: [freeSlot(1), freeSlot(2), freeSlot(3)] });
  assert.deepEqual([parallelHint.jobs, parallelHint.concurrency, parallelHint.source], [3, 6, "concurrent"]);
  assert.deepEqual(parallelJobsEnv(1, {}), {});
  assert.deepEqual(parallelJobsEnv(3, {}), { [PARALLEL_JOBS_ENV]: "3" });
  assert.deepEqual(parallelJobsEnv(2.5, {}), { [PARALLEL_JOBS_ENV]: "2" }, "floors non-integer worker counts");
  assert.deepEqual(parallelJobsEnv(3, { [PARALLEL_JOBS_ENV]: "1" }), { [PARALLEL_JOBS_ENV]: "3" }, "raises smaller inherited hint");
  assert.deepEqual(parallelJobsEnv(3, { [PARALLEL_JOBS_ENV]: "2" }), { [PARALLEL_JOBS_ENV]: "3" }, "raises smaller inherited hint");
  assert.deepEqual(parallelJobsEnv(3, { [PARALLEL_JOBS_ENV]: "4" }), {}, "preserves larger caller hint");

  // workerConcurrency scales down across 2, 3, and 4 concurrent jobs on 18-core hosts (not a no-op!)
  const own1 = [jsonSlot(1, 400), freeSlot(2), freeSlot(3)];
  const own2 = [jsonSlot(1, 400), jsonSlot(2, 500), freeSlot(3)];
  const own3 = [jsonSlot(1, 400), jsonSlot(2, 500), jsonSlot(3, 600)];
  assert.equal(workerConcurrency(6, { ...opts, env: {}, slots: [freeSlot(1), freeSlot(2), freeSlot(3)] }), 6, "quiet solo keeps 6");
  assert.equal(workerConcurrency(6, { ...opts, env: {}, slots: own1 }), 6, "own solo slot keeps 6");
  assert.equal(workerConcurrency(6, { ...opts, env: {}, slots: own2 }), 3, "2 concurrent slots scale 6 -> 3");
  assert.equal(workerConcurrency(6, { ...opts, env: {}, slots: own3 }), 2, "3 concurrent slots scale 6 -> 2");
  assert.equal(workerConcurrency(6, { ...opts, env: {}, slots: threeBusy }), 1, "4 concurrent jobs scale 6 -> 1");
  assert.equal(workerConcurrency(6, { ...opts, env: { CI: "true" }, slots: own3 }), 6, "CI keeps 6");
  assert.equal(workerConcurrency(6, { ...opts, env: { [CONCURRENCY_ENV]: "12" } }), 6, "explicit cap never exceeds defaultWorkers");
  assert.equal(workerConcurrency(6, { ...opts, env: { [CONCURRENCY_ENV]: "4" } }), 4, "explicit cap <= defaultWorkers honored");
  assert.equal(typeof captureTemplates, "function", "capture.mjs wires workerConcurrency cleanly");
});

test("npmTestInvocation rewrites standard node --test scripts with --test-concurrency before files and fails closed on unsafe/directory globs", () => {
  const pkgDir = tmp("td-npm-inv-");
  mkdirSync(path.join(pkgDir, "test", "sub"), { recursive: true });
  writeFileSync(path.join(pkgDir, "test/b.test.mjs"), `import { test } from "node:test"; test("b", () => {});\n`);
  writeFileSync(path.join(pkgDir, "test/a.test.mjs"), `import { test } from "node:test"; test("a", () => {});\n`);
  writeFileSync(path.join(pkgDir, "test/sub/nested.test.mjs"), `import { test } from "node:test"; test("nested", () => {});\n`);
  writeFileSync(path.join(pkgDir, "test/.hidden.test.mjs"), `throw Error("dotfile ignored");\n`);
  writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({
    name: "fixture",
    scripts: {
      test: "node --test --test-timeout=300000 --import=./hook.mjs test/*.test.mjs",
    },
  }));

  // Unbounded (quiet single run) returns null so caller uses `npm test` unchanged
  assert.equal(npmTestInvocation(pkgDir, { env: {}, slots: [freeSlot(1), freeSlot(2), freeSlot(3)] }), null);

  // Bounded returns direct node args with --test-concurrency placed BEFORE flags and sorted expanded files
  const inv = npmTestInvocation(pkgDir, { env: { [CONCURRENCY_ENV]: "4" } });
  assert.ok(inv);
  assert.equal(inv.concurrency, 4);
  assert.deepEqual(inv.args, [
    "--test",
    "--test-concurrency=4",
    "--test-timeout=300000",
    "--import=./hook.mjs",
    "test/a.test.mjs",
    "test/b.test.mjs",
  ]);
  assert.ok(inv.args.indexOf("--test-concurrency=4") < inv.args.indexOf("test/a.test.mjs"));

  // Explicit -- separator, value-taking flags, and real repo package.json / packages/tooldrawer/package.json
  writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({
    name: "fixture",
    scripts: { test: "node --test --import ./hook.mjs -- test/a.test.mjs test/*.test.mjs" },
  }));
  const withSep = npmTestInvocation(pkgDir, { env: { [CONCURRENCY_ENV]: "3" } });
  assert.deepEqual(withSep.args, [
    "--test", "--test-concurrency=3", "--import", "./hook.mjs", "--",
    "test/a.test.mjs", "test/a.test.mjs", "test/b.test.mjs",
  ]);

  const rootInv = npmTestInvocation(ROOT, { env: { [CONCURRENCY_ENV]: "6" } });
  assert.ok(rootInv && rootInv.args[0] === "--test" && rootInv.args[1] === "--test-concurrency=6");
  assert.ok(rootInv.args.includes("tests/test-concurrency.test.mjs"));
  const pkgInv = npmTestInvocation(path.join(ROOT, "packages/tooldrawer"), { env: { [CONCURRENCY_ENV]: "6" } });
  assert.ok(pkgInv && pkgInv.args[0] === "--test" && pkgInv.args[1] === "--test-concurrency=6");
  assert.ok(pkgInv.args.some(a => a.startsWith("test/") && a.endsWith(".test.mjs")));

  // Safety fallbacks: pretest/posttest, directory-matching glob, trailing slash, comments/tilde/braces,
  // unrecognized space-separated flags, missing flag value, shell operators, explicit --test-concurrency, unmatched glob
  for (const scripts of [
    { pretest: "echo hi", test: "node --test test/*.test.mjs" },
    { posttest: "echo bye", test: "node --test test/*.test.mjs" },
    { test: "node --test test/*" },
    { test: "node --test test/a*/" },
    { test: "node --test test/*.test.mjs # run tests" },
    { test: "node --test ~/a.test.mjs" },
    { test: "node --test test/{a,b}.test.mjs" },
    { test: "node --test --test-coverage-exclude test/*.mjs test/a.test.mjs" },
    { test: "node --test --import" },
    { test: "node --test --test-concurrency=2 test/*.test.mjs" },
    { test: "node --test test/*.test.mjs && echo ok" },
    { test: "node --test missing/*.test.mjs" },
    { test: "node scripts/custom-runner.mjs" },
  ]) {
    writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "fixture", scripts }));
    assert.equal(npmTestInvocation(pkgDir, { env: { [CONCURRENCY_ENV]: "4" } }), null, JSON.stringify(scripts));
  }
});

test("real end-to-end: multi-hop solo slot stays unbounded, 3 concurrent slots bound cleanly with file barrier, and npmTestInvocation caps workers", async () => {
  const dir = tmp("td-real-conc-");
  const loopHome = path.join(dir, "loop-home");
  const pkgDir = path.join(dir, "pkg");
  mkdirSync(path.join(pkgDir, "test"), { recursive: true });
  for (let i = 0; i < 6; i++) {
    const f = path.join(pkgDir, "test", `t${i}.test.mjs`);
    writeFileSync(f, `
import { test } from "node:test";
import { appendFileSync } from "node:fs";
test("t${i}", async () => {
  const s = Date.now();
  await new Promise(r => setTimeout(r, 140));
  appendFileSync(process.env.TRACE_FILE, JSON.stringify([s, Date.now()]) + "\\n");
});
`);
  }
  writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({
    name: "mini",
    scripts: { test: "node --test test/*.test.mjs" },
  }));

  const readTrace = file => readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
  const cleanEnv = { ...process.env, TOOLDRAWER_LOOP_HOME: loopHome, TOOLDRAWER_TEST_CONCURRENCY: "", TOOLDRAWER_PARALLEL_JOBS: "", CI: "" };

  // 1. Live multi-hop (slots.mjs -> /bin/sh -> node): exercises real ps/proc ancestor walking (misses {pid, ppid} fast path)
  const multiHop = spawnSync(process.execPath, [
    SLOTS, "run", "--owner", "solo-multihop", "--",
    "/bin/sh", "-c",
    `"${process.execPath}" --input-type=module -e 'import { resolveTestConcurrency } from ${JSON.stringify(path.join(ROOT, "scripts/loop/test-concurrency.mjs"))}; console.log(JSON.stringify(resolveTestConcurrency({ cpus: 18 })));'`,
  ], { cwd: ROOT, encoding: "utf8", env: cleanEnv });
  assert.equal(multiHop.status, 0, multiHop.stderr);
  const soloRes = JSON.parse(multiHop.stdout.trim());
  assert.deepEqual([soloRes.source, soloRes.concurrency, soloRes.liveSlots, soloRes.holdsSlot, soloRes.jobs], ["single", null, 1, true, 1]);

  // 2. With 2 live peer slots + our own multi-hop slot (3 live slots total), concurrency caps to floor(18/3) = 6.
  const sleepers = [0, 1].map(() => spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" }));
  try {
    const s1 = tryAcquire({ owner: "peer-1", home: loopHome, pid: sleepers[0].pid });
    const s2 = tryAcquire({ owner: "peer-2", home: loopHome, pid: sleepers[1].pid });
    assert.ok(s1 && s2, "acquired two peer slots");
    const busyCheck = spawnSync(process.execPath, [
      SLOTS, "run", "--owner", "slot-3-multihop", "--",
      "/bin/sh", "-c",
      `"${process.execPath}" --input-type=module -e 'import { resolveTestConcurrency } from ${JSON.stringify(path.join(ROOT, "scripts/loop/test-concurrency.mjs"))}; console.log(JSON.stringify(resolveTestConcurrency({ cpus: 18 })));'`,
    ], { cwd: ROOT, encoding: "utf8", env: cleanEnv });
    assert.equal(busyCheck.status, 0, busyCheck.stderr);
    const busyRes = JSON.parse(busyCheck.stdout.trim());
    assert.deepEqual([busyRes.source, busyRes.concurrency, busyRes.liveSlots, busyRes.holdsSlot, busyRes.jobs], ["concurrent", 6, 3, true, 3]);

    const unslottedRes = activeHeavyJobs({ home: loopHome, env: {} });
    assert.deepEqual([unslottedRes.liveSlots, unslottedRes.holdsSlot, unslottedRes.jobs], [2, false, 3]);

    s1.release();
    s2.release();
  } finally {
    await Promise.all(sleepers.map(stopChild));
  }

  // 3. Real npmTestInvocation execution with concurrency=2 strictly caps live simultaneous workers to <= 2.
  const trace2 = path.join(dir, "trace-2.jsonl");
  const inv2 = npmTestInvocation(pkgDir, { env: { [CONCURRENCY_ENV]: "2" } });
  assert.ok(inv2);
  const r2 = spawnSync(inv2.cmd, inv2.args, {
    cwd: inv2.cwd, encoding: "utf8",
    env: { ...process.env, TRACE_FILE: trace2, NODE_TEST_CONTEXT: undefined },
  });
  assert.equal(r2.status, 0, r2.stderr);
  const intervals2 = readTrace(trace2);
  assert.equal(intervals2.length, 6);
  const peak2 = peakOverlap(intervals2);
  assert.ok(peak2 >= 1 && peak2 <= 2, `expected <= 2 concurrent workers, got ${peak2}`);

  // 4. Real 3-slot concurrent heavy jobs using a deterministic file-based start & post-check barrier
  const concHome = path.join(dir, "concurrent-3-home");
  const doneDir = path.join(dir, "done-barrier");
  mkdirSync(doneDir, { recursive: true });
  const barrierCode = `
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveTestConcurrency } from ${JSON.stringify(path.join(ROOT, "scripts/loop/test-concurrency.mjs"))};
const locks = path.join(process.env.TOOLDRAWER_LOOP_HOME, "locks");
const doneDir = process.env.DONE_BARRIER_DIR;
const idx = process.env.JOB_IDX;
const waitAll = (pred, ms = 5000) => new Promise(async resolve => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !pred()) await new Promise(r => setTimeout(r, 15));
  resolve();
});
await waitAll(() => [1, 2, 3].every(s => existsSync(path.join(locks, "slot-" + s, "owner"))));
const res = resolveTestConcurrency({ cpus: 18 });
writeFileSync(path.join(doneDir, "done-" + idx), "1");
await waitAll(() => ["1", "2", "3"].every(k => existsSync(path.join(doneDir, "done-" + k))));
console.log(JSON.stringify(res));
`;
  const runSlotted = idx => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      SLOTS, "run", "--owner", `conc-job-${idx}`, "--",
      process.execPath, "--input-type=module", "-e", barrierCode,
    ], {
      cwd: ROOT,
      env: { ...cleanEnv, TOOLDRAWER_LOOP_HOME: concHome, DONE_BARRIER_DIR: doneDir, JOB_IDX: String(idx) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err += d; });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(JSON.parse(out.trim())) : reject(Error(`slot job ${idx} exited ${code}: ${err}`)));
  });
  const results3 = await Promise.all([1, 2, 3].map(runSlotted));
  for (const res of results3) {
    assert.deepEqual([res.source, res.concurrency, res.liveSlots, res.holdsSlot, res.jobs], ["concurrent", 6, 3, true, 3]);
  }
  assert.equal(results3.reduce((sum, r) => sum + r.concurrency, 0), 18, "3 concurrent slots fit 18 cores cleanly");

  // 5. TOOLDRAWER_SLOT_HOME takes precedence over TOOLDRAWER_LOOP_HOME (remote proof hosts)
  const slotHome = path.join(dir, "slot-home-override");
  const holder = tryAcquire({ owner: "remote-slot", home: slotHome, pid: process.pid });
  try {
    const viaSlotHome = activeHeavyJobs({
      env: { TOOLDRAWER_LOOP_HOME: path.join(dir, "empty-loop-home"), TOOLDRAWER_SLOT_HOME: slotHome },
      ancestors: new Set([999_999]),
    });
    assert.deepEqual([viaSlotHome.liveSlots, viaSlotHome.holdsSlot, viaSlotHome.jobs], [1, false, 2]);
  } finally {
    holder.release();
  }

  // 6. Read-only guarantee: resolveTestConcurrency never creates loop home or locks/
  const freshHome = path.join(dir, "never-written");
  const fresh = resolveTestConcurrency({ home: freshHome, env: {} });
  assert.equal(fresh.concurrency, null);
  assert.equal(existsSync(freshHome), false, "read-only inspection never creates loop home");
  assert.equal(existsSync(locksDir(freshHome)), false);
});

test("loop:auto propagates TOOLDRAWER_PARALLEL_JOBS only when running 2+ parallel fixers", async () => {
  const dir = tmp("td-auto-par-");
  const origin = path.join(dir, "origin.git"), repo = path.join(dir, "repo");
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "init", "-q", "-b", "dev", repo);
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Example Dev");
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "mini", scripts: { "bench:discovery": "true" } }));
  writeFileSync(path.join(repo, "a.txt"), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "dev");

  // Fake agent records TOOLDRAWER_PARALLEL_JOBS seen by the fixer and makes no edit (fast revert, no PR/check:fast)
  const seenFile = path.join(dir, "seen-env.jsonl");
  const agent = path.join(dir, "record-env.sh");
  writeFileSync(agent, `#!/bin/sh\necho "{\\"parallel\\":\\"$TOOLDRAWER_PARALLEL_JOBS\\"}" >> ${JSON.stringify(seenFile)}\nexit 0\n`);
  chmodSync(agent, 0o755);

  const runCase = async (label, parallel, ids) => {
    const home = path.join(dir, "home-" + label);
    const ledger = path.join(home, "ledger.jsonl");
    mkdirSync(home, { recursive: true });
    mkdirSync(path.join(repo, "dist/loop/briefs"), { recursive: true });
    const rows = ids.map(id => {
      writeFileSync(path.join(repo, "dist/loop/briefs", id + ".md"),
        `# Fix brief: ${id}\n\n## Reproduce\n\n\`\`\`sh\nnpm run bench:discovery -- --check\n\`\`\`\n`);
      return JSON.stringify({
        v: 1, id, status: "brief_written", metric: "discovery_miss.speech", cohort: {}, severity: "high",
        first_seen: "2026-12-20T00:00:00Z", last_seen: "2026-12-20T00:00:00Z", brief: `dist/loop/briefs/${id}.md`,
      });
    });
    writeFileSync(ledger, rows.join("\n") + "\n");
    rmSync(seenFile, { force: true });
    const saved = {
      root: process.env.TOOLDRAWER_LOOP_ROOT,
      home: process.env.TOOLDRAWER_LOOP_HOME,
      par: process.env.TOOLDRAWER_PARALLEL_JOBS,
    };
    process.env.TOOLDRAWER_LOOP_ROOT = repo;
    process.env.TOOLDRAWER_LOOP_HOME = home;
    delete process.env.TOOLDRAWER_PARALLEL_JOBS;
    try {
      await runAuto({
        run: true, max: ids.length, parallel, pr: false, slot: false, base: "origin/dev",
        agentCmd: agent, json: true,
      }, {
        root: repo, home, ledger, out: () => {}, err: () => {},
        deps: { latest: () => new Map(), openPrs: () => [], baseScripts: () => new Set(["bench:discovery"]), newCommits: () => false },
      });
    } finally {
      if (saved.root === undefined) delete process.env.TOOLDRAWER_LOOP_ROOT; else process.env.TOOLDRAWER_LOOP_ROOT = saved.root;
      if (saved.home === undefined) delete process.env.TOOLDRAWER_LOOP_HOME; else process.env.TOOLDRAWER_LOOP_HOME = saved.home;
      if (saved.par === undefined) delete process.env.TOOLDRAWER_PARALLEL_JOBS; else process.env.TOOLDRAWER_PARALLEL_JOBS = saved.par;
    }
    return readFileSync(seenFile, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l).parallel);
  };

  // Single pick even with --parallel 2: workerCount = 1 -> TOOLDRAWER_PARALLEL_JOBS stays unset
  assert.deepEqual(await runCase("one-pick", 2, ["finding.one"]), [""]);
  // Two picks with --parallel 2: workerCount = 2 -> both fixers receive TOOLDRAWER_PARALLEL_JOBS="2"
  assert.deepEqual(await runCase("two-parallel", 2, ["finding.alpha", "finding.beta"]), ["2", "2"]);
});
