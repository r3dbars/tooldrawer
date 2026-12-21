// Held-out guards for the quality hill-climb targets (scripts/loop/targets.mjs, "guard"; the guard
// sets in scripts/bench/guards.mjs). A fixer tunes on a target's own cases and never sees its guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { TARGETS, validateTarget, guardsOf, guardPaths, protectedPaths, guardCommands, isGuardRecord, guardVerdicts,
  guardRows, measureTargets, commandRefs, BENCH_MEASURE_PATHS, GUARD_FILES, SEALED_SETS } from "../scripts/loop/targets.mjs";
import * as G from "../scripts/bench/guards.mjs";
import { MERCHANTS, ITEMS, FIRST, LAST, CITIES, CAPTION_SENTENCES, SPEECH_TEXTS, HARD_SPEECH, DIALOGUES, SCREENSHOTS,
  SCREENSHOT_LOOKALIKES, tableReference, receiptReferences, contactList, captionGaps, faceLayout } from "../scripts/bench/references.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { SHIPPED, toolOf } from "../scripts/bench/tool-metrics.mjs";
import { score, validateScore } from "../scripts/loop/contracts.mjs";
import { gateFor } from "../scripts/loop/gate-scores.mjs";
import { DISCOVERY_SETS } from "./discovery-bench.mjs";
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
  assert.ok(quality.length >= 11, `${quality.length} quality targets`);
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
  // A guard may read the other direction: Caption's match rate guards its timing error.
  const caption = TARGETS.find(x => x.id === "caption-word-timing");
  assert.deepEqual(guardsOf(caption).map(x => [x.metric, x.better]), [["word_mean_ms.clean", "lower"], ["word_match.clean", "higher"]]);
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
        if (task === "blur-faces") assert.match(g.metric, /^(face_recall|(?:face_recall|iou)\.(?:one|group|small-tilted))$/);
        else assert.equal(g.metric.split(".")[1] ?? null, t.metric.split(".")[1] ?? null, `${t.id}: the guard reads the same case`);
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
  assert.ok(guardCommands().length >= 10);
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

test("guard sets: deterministic for a seed", () => {
  for (const { seed, count, templates } of G.GUARD_TRANSLATE) {
    const a = G.guardCues(seed, count, templates), b = G.guardCues(seed, count, templates);
    assert.deepEqual(a, b);
    assert.equal(a.length, count);
    assert.notDeepEqual(G.guardCues(seed + 1, count, templates), a, "another seed gives other cues");
    for (const [es, en] of a) assert.ok(es.trim() && en.trim() && es !== en);
  }
  for (const c of G.GUARD_TABLES) assert.deepEqual(tableReference(c.seed, c.rows, c.vocab), tableReference(c.seed, c.rows, c.vocab));
  for (const c of G.GUARD_RECEIPTS) assert.deepEqual(receiptReferences(c.seed, c.count, c.vocab), receiptReferences(c.seed, c.count, c.vocab));
  for (const c of G.GUARD_CONTACTS) assert.deepEqual(contactList(c.seed, c.opts), contactList(c.seed, c.opts));
  for (const c of G.GUARD_FACES) assert.deepEqual(faceLayout(c.seed, c.layout), faceLayout(c.seed, c.layout));
  assert.deepEqual(captionGaps(G.GUARD_CAPTION.gapSeed, G.GUARD_CAPTION.sentences), captionGaps(G.GUARD_CAPTION.gapSeed, G.GUARD_CAPTION.sentences));
  // The tuning cases are unchanged by the guard options (the same fixtures hash as before).
  assert.deepEqual(tableReference(5, 12), tableReference(5, 12, { merchants: MERCHANTS, items: ITEMS }));
  assert.deepEqual(contactList(43, { people: 18, duplicates: 10, variants: ["email"] }),
    contactList(43, { people: 18, duplicates: 10, variants: ["email"], first: FIRST, last: LAST, cities: CITIES }));
});

test("guard sets: disjoint from the tuning sets", () => {
  // Seeds: no guard case reuses a tuning seed.
  const tuneSeeds = new Set([...fixtureSource.matchAll(/Case\("[a-z-]+", (\d+)/g)].map(m => +m[1]).concat(DIALOGUES.map(d => d.seed), 11));
  const guardSeeds = [...G.GUARD_TABLES, ...G.GUARD_RECEIPTS, ...G.GUARD_FACES, ...G.GUARD_CONTACTS, ...G.GUARD_DIALOGUES,
    ...G.GUARD_SCREENSHOT_CASES, ...G.GUARD_TRANSLATE].map(c => c.seed).concat(G.GUARD_CAPTION.gapSeed);
  assert.ok(tuneSeeds.size >= 10);
  assert.deepEqual(overlap(guardSeeds, tuneSeeds), []);
  // Words: shops, items, people and towns.
  assert.deepEqual(overlap(G.GUARD_MERCHANTS, MERCHANTS), []);
  assert.deepEqual(overlap(G.GUARD_ITEMS, ITEMS), []);
  assert.deepEqual(overlap(G.GUARD_PEOPLE.first, FIRST), []);
  assert.deepEqual(overlap(G.GUARD_PEOPLE.last, LAST), []);
  assert.deepEqual(overlap(G.GUARD_PEOPLE.cities, CITIES), []);
  const tuneTable = tableReference(5, 12).slice(1).flatMap(r => [r[1], r[2]]);
  for (const c of G.GUARD_TABLES) assert.deepEqual(overlap(tableReference(c.seed, c.rows, c.vocab).slice(1).flatMap(r => [r[1], r[2]]), tuneTable), []);
  const people = (list) => list.rows.map(r => norm(r[0]));
  for (const c of G.GUARD_CONTACTS) assert.deepEqual(overlap(people(contactList(c.seed, c.opts)),
    people(contactList(43, { people: 18, duplicates: 10, variants: ["email", "typo", "spacing", "order"], lookalikes: 3 }))), []);
  // Speech: other sentences and other recordings.
  assert.deepEqual(overlap(G.GUARD_CAPTION.sentences.map(norm), CAPTION_SENTENCES.map(norm)), []);
  assert.deepEqual(overlap(Object.keys(G.GUARD_SPEECH_TEXTS), Object.keys(SPEECH_TEXTS)), []);
  const clips = (list) => list.flatMap(c => [...c.clips, ...(c.babble ?? [])]);
  assert.deepEqual(overlap(clips(G.GUARD_HARD_SPEECH).map(c => c.split("-").at(-1)), clips(HARD_SPEECH).map(c => c.split("-").at(-1))), []);
  for (const c of clips(G.GUARD_HARD_SPEECH)) {
    assert.ok(existsSync(`public/examples/speech/v1/${c}.mp3`), c);
    assert.ok(G.guardSpeechText(c), c);
  }
  const pair = (d) => Object.values(d.voices).sort().join("+");
  assert.deepEqual(overlap(G.GUARD_DIALOGUES.map(pair), DIALOGUES.map(pair)), []);
  for (const d of G.GUARD_DIALOGUES) {
    assert.deepEqual(overlap(d.clips, ["draft", "story"]), [], d.name);
    for (const v of Object.values(d.voices)) for (const c of d.clips) assert.ok(existsSync(`public/examples/speech/v1/${v}-${c}.mp3`));
  }
  // Screens and questions.
  const shots = (list) => list.flatMap(s => [s.key, s.words, s.related].filter(Boolean).map(norm));
  assert.deepEqual(overlap(shots([...G.GUARD_SCREENSHOTS, ...G.GUARD_SCREENSHOT_LOOKALIKES]), shots([...SCREENSHOTS, ...SCREENSHOT_LOOKALIKES])), []);
  assert.equal(G.GUARD_SCREENSHOTS.length, G.GUARD_SCREENSHOT_LOOKALIKES.length);
  for (const s of G.GUARD_SCREENSHOTS) assert.ok(norm(s.key).includes(norm(s.words)), s.title + ": the remembered words are on the screen");
  // Subtitles: no cue, Spanish or English, appears in the tuning file.
  const { tiers } = JSON.parse(readFileSync("scripts/bench/references/translate-es-en.json", "utf8"));
  const tune = Object.values(tiers).flat().flat().map(norm);
  for (const { seed, count, templates } of G.GUARD_TRANSLATE) {
    for (let s = seed; s < seed + 20; s++) assert.deepEqual(overlap(G.guardCues(s, count, templates).flat().map(norm), tune), []);
  }
  // Discovery: the sealed sets share no request with a training set.
  const read = (set) => readdirSync(`tests/${set}`).filter(f => f.endsWith(".json"))
    .flatMap(f => JSON.parse(readFileSync(`tests/${set}/${f}`, "utf8"))).map(norm);
  const training = Object.keys(DISCOVERY_SETS).filter(s => !SEALED_SETS.includes(s)).flatMap(read);
  for (const s of SEALED_SETS) assert.deepEqual(overlap(read(s), training), [], s);
});

test("guard sets: each bench guard has the case its metric names", () => {
  const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-");
  const cases = { "blur-faces": G.GUARD_FACES, "missing-receipts": G.GUARD_RECEIPTS, spreadsheet: G.GUARD_TABLES,
    "transcribe-hard": G.GUARD_HARD_SPEECH, "translate-subtitles": G.GUARD_TRANSLATE, "clean-contacts": G.GUARD_CONTACTS,
    "speaker-turns": G.GUARD_DIALOGUES, "find-screenshot": G.GUARD_SCREENSHOT_CASES };
  for (const t of quality.filter(t => t.check.startsWith("bench."))) {
    const task = benchTask(t.score), suffix = t.metric.split(".")[1];
    if (!suffix || task === "caption") continue; // pooled metrics, and Caption's clean and 10 dB copies of one clip
    assert.ok(cases[task].some(c => key(c.name) === suffix), `${t.id}: guard set has no ${suffix} case`);
  }
});

test("bench: a guard run writes guard.bench records, quality only, no gates", () => {
  const row = { task: "missing-receipts", id: SHIPPED["missing-receipts"], guard: true, firstMs: 1, medianMs: null, coldBytes: 0,
    scores: [{ name: "small", f1: 0.5, precision: 0.5, recall: 0.5, exactRowRate: 0.25 }] };
  const rs = benchScores(row, { git, at: "2026-12-18T12:00:00.000Z" });
  for (const r of rs) {
    validateScore(r);
    assert.equal(r.check, "guard.bench.missing-receipts");
    if (r.metric !== "completed") assert.equal(r.threshold, undefined, r.metric);
    assert.ok(!["first_ms", "repeat_ms", "cold_bytes"].includes(r.metric));
  }
  assert.equal(rs.find(r => r.metric === "cell_f1.small").value, 0.5);
  assert.ok(gateFor("bench").checks.includes("guard.bench.*"));
  assert.throws(() => benchScores({ ...row, id: "fast" }), /shipped adapter/);
  // Tuning records are unchanged.
  assert.equal(benchScores({ ...row, guard: undefined })[0].check, "bench.missing-receipts");
});

test("records: guard values are told apart from tuning values", () => {
  assert.ok(isGuardRecord(rec({ check: "guard.bench.caption", metric: "word_mean_ms.clean" })));
  assert.ok(isGuardRecord(rec({ check: "discovery", tool: "cutout", metric: "holdout_v3_top1_rate" })));
  assert.ok(isGuardRecord(rec({ check: "discovery", metric: "adversarial_v2_top1_rate" })));
  assert.ok(!isGuardRecord(rec({ check: "bench.caption", metric: "word_mean_ms.clean" })));
  assert.ok(!isGuardRecord(rec({ check: "discovery", tool: "youtube", metric: "adversarial_top1_rate" })));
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
  const targets = quality.filter(t => ["contacts-messy-f1", "youtube-discovery", "grab-discovery"].includes(t.id));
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
  assert.ok(seen.indexOf(guards[0]) > seen.indexOf(targets.find(t => t.id === "grab-discovery").score));
  assert.ok(seen.indexOf(guards[1]) > seen.indexOf(targets.find(t => t.id === "contacts-messy-f1").score));
});

test("Blur Faces cannot trade group mask overlap for higher overall recall", () => {
  const t = TARGETS.find(x => x.id === "blur-faces-recall");
  const rows = (recall, group) => guardsOf(t).map(({ check, tool, metric }) =>
    rec({ check, tool, metric, value: metric === "face_recall" ? recall : metric === "iou.group" ? group : 1 }));
  const base = rows(0.73, 0.53);
  assert.equal(guardVerdicts(t, base, rows(0.91, 0.52)).held, true);
  assert.equal(guardVerdicts(t, base, rows(0.91, 0.51)).held, false);
  assert.equal(guardsOf(t).length, 7);
  assert.equal(guardCommands([t]).length, 1);
});

test("held-out subtitle files round-trip through the panel parser in reference order", async () => {
  const { toolFixtures } = await import("../scripts/bench/tool-fixtures.mjs");
  const { parseCues } = await import("../src/tools/subtitle-cues.js");
  const cases = await toolFixtures("translate-subtitles", { guard: true });
  assert.equal(cases.length, G.GUARD_TRANSLATE.length);
  for (const [i, { input, reference }] of cases.entries()) {
    const { seed, count, templates } = G.GUARD_TRANSLATE[i];
    const pairs = G.guardCues(seed, count, templates);
    assert.equal(typeof input, "string");
    assert.deepEqual(parseCues(input).map(cue => cue.text), pairs.map(([source]) => source.replaceAll("\n", " ")));
    assert.deepEqual(reference, pairs.map(([, target]) => target));
  }
});
