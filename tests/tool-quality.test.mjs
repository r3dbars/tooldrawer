// Offline checks for the tool quality metrics, their seeded references and the registry that
// says which tools have one. The benchmark itself (npm run bench:models) needs Chrome and network.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { rng, alignTokens, binaryMask, regionScores, psnr } from "../scripts/bench/quality.mjs";
import { SPEECH_TEXTS, HARD_SPEECH, speechText, strokeLayout } from "../scripts/bench/references.mjs";
import { fixtures } from "../scripts/bench/fixtures.mjs";
import { lumaDiff, applyDetail } from "../src/tools/photo-detail.js";
import { GROUPS, TOOL_METRICS, PENDING, toolOf } from "../scripts/bench/tool-metrics.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { scriptsAt } from "../scripts/loop/seed-scores.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";

const git = { commit: "abcdef0", dirty: false };

test("seeded draws repeat, and another seed draws something else", () => {
  const a = rng(7), b = rng(7);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.notEqual(rng(8)(), rng(7)());
});

test("seeded layouts are complete and tokens align by equality", () => {
  assert.equal(strokeLayout(31, { count: 160, cx: 256, cy: 280, radius: 125, length: 70 }).length, 160);
  assert.deepEqual(alignTokens(["a", "b", "c"], ["a", "x", "c"]), [[0, 0], [2, 2]]);
});

test("mask IoU and boundary F-score reward close edges and catch shifted ones", () => {
  const w = 40, h = 30, at = (x) => Uint8Array.from({ length: w * h }, (_, i) => +(i % w >= x && i % w < x + 12 && i >= 8 * w && i < 18 * w)), box = at(10);
  assert.equal(box.reduce((a, b) => a + b, 0), 120);
  assert.deepEqual(regionScores(box, box, w, h), { iou: 1, boundaryPrecision: 1, boundaryRecall: 1, boundaryF: 1 });
  const near = regionScores(box, at(11), w, h, 2);
  assert.ok(near.iou < 1 && near.boundaryF === 1);
  const far = regionScores(box, at(16), w, h, 2);
  assert.ok(far.boundaryF < 0.6, String(far.boundaryF));
  assert.equal(regionScores(new Uint8Array(w * h), new Uint8Array(w * h), w, h).iou, 1);
  assert.equal(regionScores(box, new Uint8Array(w * h), w, h).boundaryF, 0);
  assert.deepEqual([...binaryMask([0, 127, 128, 255])], [0, 0, 1, 1]);
  assert.throws(() => regionScores(box, box.subarray(1), w, h));
});

test("the harder speech tier uses shipped sample recordings with their real scripts", () => {
  const voice = readFileSync("src/tools/voice.js", "utf8");
  for (const text of Object.values(SPEECH_TEXTS))
    for (const sentence of text.split(/(?<=[.?]) /)) assert.ok(voice.includes(sentence), sentence);
  const timing = JSON.parse(readFileSync("public/examples/speech/v1/timing.json", "utf8"));
  for (const c of HARD_SPEECH) {
    for (const clip of [...c.clips, ...(c.babble || [])]) {
      assert.ok(existsSync("public/examples/speech/v1/" + clip + ".mp3"), clip);
      assert.ok(timing[clip], clip);
    }
    assert.ok(c.clips.every((clip) => speechText(clip)));
  }
});

test("a task with no cases fails with the file to add them to", async () => {
  await assert.rejects(fixtures("new-tool"), /No fixture for new-tool: add its cases in scripts\/bench\/fixtures\.mjs/);
});

test("every tool has a quality metric or is listed as pending, and no slot is left unfilled", () => {
  const ids = TOOL_REGISTRY.map((t) => t.id);
  for (const id of ids) assert.ok(Object.hasOwn(TOOL_METRICS, id) !== PENDING.includes(id), id + ": in exactly one of TOOL_METRICS and PENDING");
  for (const id of PENDING) assert.ok(ids.includes(id), "pending tool no longer exists: " + id);
  for (const [id, entry] of Object.entries(TOOL_METRICS)) {
    assert.ok(ids.includes(id), "unknown tool " + id);
    assert.ok(!entry.todo, `${id}: fill the metric slot that npm run new-tool made (docs/model-benchmarks.md#tool-quality-metrics)`);
    if (entry.same) {
      assert.ok(TOOL_METRICS[entry.same]?.tasks?.length, id + " points at a tool without a bench");
      continue;
    }
    assert.ok(entry.tasks?.length, id + ": no bench task");
    assert.ok(existsSync(entry.reference), id + ": missing reference " + entry.reference);
    for (const task of entry.tasks) {
      assert.ok(GROUPS[task]?.length, `${id}: add ${task} to GROUPS in scripts/bench/tool-metrics.mjs`);
      assert.equal(toolOf(task), id);
    }
    for (const task of Object.keys(entry.thresholds || {})) assert.ok(entry.tasks.includes(task), id + ": thresholds for unknown task " + task);
    if (!entry.info) assert.ok(Object.values(entry.thresholds || {}).some((t) => Object.keys(t).length), id + ": no threshold; set one or give info");
  }
});

test("a score seed finds the bench tasks of a checkout laid out like this one", () => {
  assert.deepEqual([...scriptsAt(".").tasks], Object.keys(GROUPS));
});

test("bench rows become valid score records with gates on the shipped model only", () => {
  const row = { task: "upscale", id: "espcn", firstMs: 900, medianMs: 120, coldBytes: 4e6,
    scores: [{ name: "text", seed: 71, gainDb: 1.16, psnr: 25.4 }, { name: "shapes", seed: 72, gainDb: 0.5, psnr: 29.0 }] };
  const records = benchScores(row, { git });
  records.forEach(validateScore);
  const by = Object.fromEntries(records.map((r) => [r.metric, r]));
  assert.equal(by.completed.verdict, "pass");
  assert.equal(by["psnr_gain_db.text"].verdict, "pass");
  assert.equal(by["psnr_gain_db.shapes"].verdict, "fail");
  assert.equal(by["psnr_gain_db.shapes"].better, "higher");
  assert.equal(by["psnr_db.shapes"].verdict, "info");
  assert.equal(by.first_ms.unit, "ms");
  assert.ok(records.every((r) => r.check === "bench.upscale" && r.tool === "upscale"));
  // A candidate adapter has its own check and no gate.
  const other = benchScores({ ...row, id: "other" }, { git });
  assert.ok(other.every((r) => r.check === "bench.upscale.other" && (r.metric === "completed" || !r.threshold)));
  // A failed run is never a pass: completed fails and each gate is skipped.
  const failed = benchScores({ task: "upscale", id: "espcn", error: "180s deadline" }, { git });
  assert.deepEqual(failed.map((r) => [r.metric, r.verdict]), [["completed", "fail"], ["psnr_gain_db.text", "skip"], ["psnr_gain_db.shapes", "skip"]]);
});

test("a finished run with a missing or non-numeric gated metric fails that gate", () => {
  // No error, but no scores at all: every gate fails, so a run that measured nothing is not green.
  const empty = benchScores({ task: "upscale", id: "espcn", coldBytes: 1, firstMs: 2, medianMs: 3 }, { git });
  empty.forEach(validateScore);
  assert.deepEqual(empty.filter((r) => r.threshold).map((r) => [r.metric, r.verdict]),
    [["completed", "pass"], ["psnr_gain_db.text", "fail"], ["psnr_gain_db.shapes", "fail"]]);
  // NaN and null values from a scorer fail their gate; an ungated NaN stays not measured.
  const nan = benchScores({ task: "upscale", id: "espcn", scores: [
    { name: "text", gainDb: NaN, psnr: NaN }, { name: "shapes", gainDb: null, psnr: 29.0 }] }, { git });
  nan.forEach(validateScore);
  const by = Object.fromEntries(nan.map((r) => [r.metric, r]));
  assert.equal(by["psnr_gain_db.text"].value, null);
  assert.equal(by["psnr_gain_db.text"].verdict, "fail");
  assert.equal(by["psnr_gain_db.shapes"].verdict, "fail");
  assert.ok(nan.filter((r) => !r.threshold && r.value === null).every((r) => r.verdict === "skip"));
  // A candidate adapter has no gates, so its missing values are not failures.
  const candidate = benchScores({ task: "upscale", id: "other", scores: [] }, { git });
  assert.ok(candidate.every((r) => r.metric === "completed" || r.verdict !== "fail"));
});

test("PSNR scores images", () => {
  const w = 6, h = 5, a = new Uint8ClampedArray(w * h * 4).fill(200), b = Uint8ClampedArray.from(a);
  assert.equal(psnr(a, b, w, h), Infinity);
  b[0] = b[1] = b[2] = 190; // one pixel 10 levels off
  assert.ok(Math.abs(psnr(a, b, w, h) - 10 * Math.log10((255 * 255 * 30) / 100)) < 1e-9);
  assert.equal(psnr(a, b, w, h, 1), Infinity, "the border is left out");
  assert.throws(() => psnr(a, b.subarray(4), w, h));
});

test("the upscale benchmark uses the app's own photo-detail code", () => {
  const read = (f) => readFileSync(f, "utf8");
  assert.ok(read("src/tools/photos.js").includes('from "./photo-detail.js"'));
  const bench = read("scripts/bench/models.mjs") + read("scripts/bench/browser.mjs");
  assert.ok(bench.includes('from "/photo-detail.js"'));
  assert.ok(read("scripts/bench/run.mjs").includes('"photo-detail.js"'));
  const base = new Uint8ClampedArray([100, 100, 100, 255, 10, 20, 30, 0]);
  const diff = lumaDiff(base, [120, 255]);
  assert.deepEqual([...applyDetail(base, diff, 0.5, new Uint8ClampedArray(8))], [110, 110, 110, 255, 10, 20, 30, 0]);
});

test("a tool task becomes score records with seeds and gates, and a scorecard line", () => {
  const row = { task: "upscale", id: "espcn", scores: [{ name: "text", seed: 71, psnr: 25.4, smoothPsnr: 24.2, gainDb: 1.16 }] };
  const by = Object.fromEntries(benchScores(row, { git }).map((r) => [r.check + " " + r.metric, r]));
  Object.values(by).forEach(validateScore);
  assert.equal(by["bench.upscale psnr_gain_db.text"].verdict, "pass");
  assert.equal(by["bench.upscale psnr_gain_db.text"].seed, 71);
  assert.equal(by["bench.upscale psnr_gain_db.shapes"].verdict, "fail", "a gated case the run did not produce fails");
  const table = formatScorecard({ results: [{ ...row, coldBytes: 1, firstMs: 2, medianMs: 3, deltaMiB: 4 }] });
  assert.match(table, /PSNR gain dB text 1\.16/);
});
