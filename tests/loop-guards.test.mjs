// Held-out guards for the quality hill-climb targets (scripts/loop/targets.mjs, "guard"; the guard
// sets in scripts/bench/guards.mjs). A fixer tunes on a target's own cases and never sees its guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { TARGETS, validateTarget, guardsOf, guardPaths, protectedPaths, guardCommands, isGuardRecord, guardVerdicts,
  guardRows, measureTargets, commandRefs, BENCH_MEASURE_PATHS, GUARD_FILES, SEALED_SETS } from "../scripts/loop/targets.mjs";
import * as G from "../scripts/bench/guards.mjs";
import { SPEECH_TEXTS, HARD_SPEECH } from "../scripts/bench/references.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { SHIPPED, toolOf } from "../scripts/bench/tool-metrics.mjs";
import { score, validateScore } from "../scripts/loop/contracts.mjs";
import { gateFor } from "../scripts/loop/gate-scores.mjs";
import { DISCOVERY_SETS } from "./discovery-sets.mjs";
import { DISCOVERY_PREFIX } from "../scripts/loop/collect.mjs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const runSource = readFileSync("scripts/bench/run.mjs", "utf8");
const fixtureSource = readFileSync("scripts/bench/tool-fixtures.mjs", "utf8");
const quality = TARGETS.filter(t => t.kind === "quality");
const git = { commit: "abcdef1234567", dirty: false };
const rec = (o) => score({ git, at: "2026-12-18T12:00:00.000Z", unit: "ratio", better: "higher", ...o });
const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");
const overlap = (a, b) => [...new Set(a)].filter(x => new Set(b).has(x));
const benchTask = (t) => /bench:models -- --run --(?:shipped|guard) ([a-z-]+)/.exec(t)?.[1];

test("contract: every quality target has a guard, and validation demands one", () => {
  assert.ok(quality.length >= 2, `${quality.length} quality targets`);
  for (const t of quality) assert.ok(guardsOf(t).length, t.id + " has no guard");
  const t = quality[0];
  assert.throws(() => validateTarget({ ...t, guard: undefined }), /needs a guard/);
  assert.throws(() => validateTarget({ ...t, guard: [] }), /must not be empty/);
  assert.throws(() => validateTarget({ ...t, guard: { ...guardsOf(t)[0], check: t.check, metric: t.metric, tool: undefined, better: undefined } }),
    /own score|unknown guard keys/);
  const g = { check: "guard.x", metric: "m", score: "node scripts/x.mjs", paths: ["scripts/x.mjs"] };
  assert.throws(() => validateTarget({ ...t, guard: { ...g, score: t.score } }), /its own command/);
  assert.throws(() => validateTarget({ ...t, guard: { ...g, tolerance: -1 } }), /tolerance/);
  assert.throws(() => validateTarget({ ...t, guard: { ...g, paths: [] } }), /paths/);
  assert.throws(() => validateTarget({ ...t, guard: { ...g, extra: 1 } }), /unknown guard keys/);
  assert.throws(() => validateTarget({ ...t, guard: { ...g, better: "none" } }), /better/);
  assert.doesNotThrow(() => validateTarget({ ...t, guard: g }));
});

test("contract: guard commands exist and run only the guard set", () => {
  for (const t of quality) {
    for (const g of guardsOf(t)) {
      const { scripts, files } = commandRefs(g.score);
      assert.ok(scripts.length + files.length, `${t.id}: guard command names nothing checkable`);
      for (const s of scripts) assert.ok(pkg.scripts[s], `${t.id}: npm script ${s} missing`);
      for (const f of files) assert.ok(existsSync(f), `${t.id}: ${f} missing`);
      assert.notEqual(g.score, t.score, t.id);
      if (t.check.startsWith("bench.")) {
        const task = benchTask(t.score);
        assert.equal(benchTask(g.score), task, `${t.id}: guard scores the same task`);
        assert.match(g.score, /--guard /, t.id);
        assert.ok(G.GUARD_TASKS.includes(task), `${t.id}: no guard set for ${task}`);
        assert.equal(g.check, "guard." + t.check, t.id);
        assert.equal(g.metric.split(".")[1] ?? null, t.metric.split(".")[1] ?? null, `${t.id}: the guard reads the same case`);
        assert.equal(g.tool, toolOf(task), t.id);
        // Its tuning command never scores the guard set, so the base a fixer reads holds no guard value.
        assert.doesNotMatch(t.score, /--guard/, t.id);
      } else {
        assert.equal(t.check, "discovery");
        const set = /--set ([a-z0-9-]+)/.exec(t.score)?.[1];
        assert.ok(set && !SEALED_SETS.includes(set), `${t.id}: tunes on a training set, not ${set}`);
        assert.ok(t.metric.startsWith(DISCOVERY_PREFIX[set]), `${t.id}: metric of set ${set}`);
        for (const s of SEALED_SETS) assert.ok(g.score.includes("--set " + s), `${t.id}: guard scores ${s}`);
        assert.ok(SEALED_SETS.some(s => g.metric === DISCOVERY_PREFIX[s] + "top1_rate"), `${t.id}: ${g.metric}`);
        assert.ok(!SEALED_SETS.some(s => t.score.includes("--set " + s)), `${t.id}: never tunes on a sealed set`);
      }
    }
    // The first guard reads the target's own metric on the guard set.
    if (t.check.startsWith("bench.")) assert.equal(guardsOf(t)[0].metric, t.metric, t.id);
    // Discovery guards also hold the combined sealed rates, not only the tool's own.
    if (t.check === "discovery") assert.ok(guardsOf(t).some(g => g.tool === null), t.id);
  }
  assert.ok(guardCommands().length >= 2);
  assert.match(runSource, /--guard/);
  assert.match(runSource, /"dist\/guard-"/, "guard results never land in dist/bench-<port>, which a fixer reads");
  // The bench page serves every module the fixtures import, the guard sets included.
  const served = JSON.parse(/\[("browser"[^\]]*)\]\.some\(n => path === n \+ "\.mjs"\)/.exec(runSource)[0].split("].some")[0] + "]");
  for (const m of fixtureSource.matchAll(/import\("\.\/([a-z-]+)\.mjs"\)|from "\.\/([a-z-]+)\.mjs"/g)) assert.ok(served.includes(m[1] ?? m[2]), m[0]);
});

test("contract: guard paths exist and every one is protected", () => {
  for (const t of quality) {
    const hidden = guardPaths(t), safe = protectedPaths(t);
    assert.ok(hidden.length, t.id);
    for (const p of hidden) {
      assert.ok(existsSync(p), `${t.id}: guard path ${p} missing`);
      assert.ok(safe.includes(p), `${t.id}: guard path ${p} not protected`);
    }
    for (const p of safe) assert.ok(existsSync(p), `${t.id}: protected path ${p} missing`);
    assert.ok(safe.includes("scripts/loop/targets.mjs"), t.id);
    if (t.check.startsWith("bench.")) {
      assert.deepEqual(hidden, GUARD_FILES, t.id);
      for (const p of BENCH_MEASURE_PATHS) assert.ok(safe.includes(p), `${t.id}: ${p} not protected`);
      // The adapters stay editable: making the bench call the app's shared code is a real fix.
      assert.ok(!safe.includes("scripts/bench/models.mjs"), t.id);
    } else {
      for (const s of Object.keys(DISCOVERY_SETS)) assert.ok(safe.includes(`tests/${s}/`), `${t.id}: tests/${s}/ not protected`);
      assert.ok(safe.includes("tests/discovery-bench.mjs"), t.id);
      for (const s of SEALED_SETS) assert.ok(hidden.includes(`tests/${s}/`), `${t.id}: sealed set ${s} not hidden`);
    }
    // Nothing a fixer is pointed at is hidden from it.
    assert.deepEqual(overlap(t.scope, hidden), [], t.id);
  }
});

test("guard sets: disjoint from the tuning sets", () => {
  // Speech: other sentences and other recordings.
  assert.deepEqual(overlap(Object.keys(G.GUARD_SPEECH_TEXTS), Object.keys(SPEECH_TEXTS)), []);
  const clips = (list) => list.flatMap(c => [...c.clips, ...(c.babble ?? [])]);
  assert.deepEqual(overlap(clips(G.GUARD_HARD_SPEECH).map(c => c.split("-").at(-1)), clips(HARD_SPEECH).map(c => c.split("-").at(-1))), []);
  for (const c of clips(G.GUARD_HARD_SPEECH)) {
    assert.ok(existsSync(`public/examples/speech/v1/${c}.mp3`), c);
    assert.ok(G.guardSpeechText(c), c);
  }
  // Discovery: the sealed sets share no request with a training set.
  const read = (set) => readdirSync(`tests/${set}`).filter(f => f.endsWith(".json"))
    .flatMap(f => JSON.parse(readFileSync(`tests/${set}/${f}`, "utf8"))).map(norm);
  const training = Object.keys(DISCOVERY_SETS).filter(s => !SEALED_SETS.includes(s)).flatMap(read);
  for (const s of SEALED_SETS) assert.deepEqual(overlap(read(s), training), [], s);
});

test("guard sets: every one belongs to a target and has the cases its tuning set has", () => {
  assert.deepEqual(G.GUARD_TASKS, quality.map(t => benchTask(t.score)).filter(Boolean));
  assert.deepEqual(G.GUARD_HARD_SPEECH.map(c => c.name), HARD_SPEECH.map(c => c.name));
});

test("bench: a guard run writes guard.bench records, quality only, no gates", () => {
  const row = { task: "transcribe-hard", id: SHIPPED["transcribe-hard"], guard: true, firstMs: 1, medianMs: null, coldBytes: 0,
    scores: [{ name: "two-voices-5dB", rate: 0.5, edits: 5, count: 10 }] };
  const rs = benchScores(row, { git, at: "2026-12-18T12:00:00.000Z" });
  for (const r of rs) {
    validateScore(r);
    assert.equal(r.check, "guard.bench.transcribe-hard");
    if (r.metric !== "completed") assert.equal(r.threshold, undefined, r.metric);
    assert.ok(!["first_ms", "repeat_ms", "cold_bytes"].includes(r.metric));
  }
  assert.equal(rs.find(r => r.metric === "wer_hard").value, 0.5);
  assert.ok(gateFor("bench").checks.includes("guard.bench.*"));
  assert.throws(() => benchScores({ ...row, id: "whisper" }), /shipped adapter/);
  // Tuning records are unchanged.
  assert.equal(benchScores({ ...row, guard: undefined })[0].check, "bench.transcribe-hard");
});

test("records: guard values are told apart from tuning values", () => {
  assert.ok(isGuardRecord(rec({ check: "guard.bench.transcribe-hard", metric: "wer_hard" })));
  assert.ok(isGuardRecord(rec({ check: "discovery", tool: "cutout", metric: "holdout_v3_top1_rate" })));
  assert.ok(isGuardRecord(rec({ check: "discovery", metric: "adversarial_v2_top1_rate" })));
  assert.ok(!isGuardRecord(rec({ check: "bench.transcribe-hard", metric: "wer_hard" })));
  assert.ok(!isGuardRecord(rec({ check: "discovery", tool: "cutout", metric: "dev3_top1_rate" })));
});

test("verdicts: a guard holds within its tolerance and fails closed when unmeasured", () => {
  const up = { id: "t", tool: "x", check: "bench.x", metric: "f1", better: "higher",
    guard: { check: "guard.bench.x", metric: "f1", score: "s", paths: ["p"], tolerance: 0.01 } };
  const side = (...values) => values.map(value => rec({ check: "guard.bench.x", tool: "x", metric: "f1", value }));
  assert.deepEqual(guardVerdicts(up, side(0.8, 0.8), side(0.8)).held, true);
  assert.equal(guardVerdicts(up, side(0.8), side(0.795)).rows[0].verdict, "held");
  assert.equal(guardVerdicts(up, side(0.8), side(0.78)).rows[0].verdict, "regressed");
  assert.equal(guardVerdicts(up, side(0.8), side(0.9)).rows[0].verdict, "held");
  const missing = guardVerdicts(up, side(0.8), []);
  assert.equal(missing.rows[0].verdict, "unmeasured");
  assert.equal(missing.held, false);
  const down = { ...up, better: "lower", guard: { ...up.guard, tolerance: 0 } };
  const ms = (value) => [rec({ check: "guard.bench.x", tool: "x", metric: "f1", value, unit: "ms", better: "lower" })];
  assert.equal(guardVerdicts(down, ms(100), ms(101)).rows[0].verdict, "regressed");
  assert.equal(guardVerdicts(down, ms(100), ms(90)).rows[0].verdict, "held");
  // Several guards: all must hold. Another tool's record does not count.
  const two = { ...up, guard: [up.guard, { ...up.guard, tool: null }] };
  const v = guardVerdicts(two, side(0.8), side(0.8));
  assert.deepEqual(v.rows.map(r => r.verdict), ["held", "unmeasured"]);
  assert.equal(v.held, false);
  assert.deepEqual(guardRows(side(0.7, 0.8), { targets: [up] }).map(r => [r.value, r.n, +r.spread.toFixed(3)]), [[0.75, 2, 0.1]]);
});

test("measure: guard commands run once each, after the tuning ones, only when asked", async () => {
  const targets = quality.filter(t => ["transcribe-hard-wer", "cutout-discovery"].includes(t.id));
  const seen = [];
  const runner = (command) => { seen.push(command); return { status: 0, seconds: 0 }; };
  const slot = async (owner, fn) => fn(1);
  await measureTargets(targets, { runner, slot, log: () => {} });
  assert.ok(seen.every(c => !c.includes("--guard") && !SEALED_SETS.some(s => c.includes(s))), seen.join("\n"));
  seen.length = 0;
  await measureTargets(targets, { guards: true, runner, slot, log: () => {} });
  const guards = seen.filter(c => c.includes("--guard") || SEALED_SETS.some(s => c.includes(s)));
  assert.equal(guards.length, 2, seen.join("\n"));
  assert.equal(new Set(seen).size, seen.length, "each command once");
  // Cheap guard (sealed sets) after cheap tuning commands; heavy guard after the heavy tuning one.
  assert.ok(seen.indexOf(guards[0]) > seen.indexOf(targets.find(t => t.id === "cutout-discovery").score));
  assert.ok(seen.indexOf(guards[1]) > seen.indexOf(targets.find(t => t.id === "transcribe-hard-wer").score));
});
