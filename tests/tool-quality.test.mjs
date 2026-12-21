// Offline checks for the tool quality metrics, their seeded references and the registry that
// says which tools have one. The benchmark itself (npm run bench:models) needs Chrome and network.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { rng, percentile, alignTokens, wordTiming, boxMask, binaryMask, regionScores, coverage, cellKey,
  tableScores, parseCSV, chrF, psnr, lineScores, labelEdges, speakerAccuracy, pairScores, rankScores } from "../scripts/bench/quality.mjs";
import { CAPTION_SENTENCES, captionGaps, SPEECH_TEXTS, HARD_SPEECH, speechText, tableReference,
  receiptReferences, faceLayout, strokeLayout, upscaleScene, toyLayout, toyLabels, DIALOGUES, dialogueTurns,
  contactList, SCREENSHOTS, SCREENSHOT_LOOKALIKES } from "../scripts/bench/references.mjs";
import { lumaDiff, applyDetail, traceThreshold } from "../src/tools/photo-detail.js";
import { TOOL_METRICS, PENDING, SHIPPED, toolOf } from "../scripts/bench/tool-metrics.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { csv, tableRows, receipt } from "../src/tools/formats.js";

const git = { commit: "abcdef0", dirty: false };

test("seeded draws repeat and percentiles use nearest rank", () => {
  const a = rng(7), b = rng(7);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.notEqual(rng(8)(), rng(7)());
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([10, 20, 30, 40], 95), 40);
  assert.equal(percentile([], 95), null);
});

test("word timing aligns by text and reports absolute offsets in ms", () => {
  const ref = [{ text: "Pack", start: 0.5, end: 0.8 }, { text: "the", start: 0.9, end: 1.0 }, { text: "tent.", start: 1.2, end: 1.6 }];
  assert.deepEqual(alignTokens(["a", "b", "c"], ["a", "x", "c"]), [[0, 0], [2, 2]]);
  const exact = wordTiming(ref, ref);
  assert.equal(exact.matchRate, 1);
  assert.equal(exact.p95Ms, 0);
  const late = wordTiming(ref, ref.map((w) => ({ ...w, start: w.start + 0.1, end: w.end + 0.05 })));
  assert.ok(Math.abs(late.startMeanMs - 100) < 1e-9 && Math.abs(late.endMeanMs - 50) < 1e-9);
  assert.ok(Math.abs(late.p95Ms - 100) < 1e-9);
  // A dropped word lowers the match rate without shifting the others.
  const dropped = wordTiming(ref, [ref[0], { text: "TENT", start: 1.2, end: 1.6 }]);
  assert.equal(dropped.matched, 2);
  assert.ok(Math.abs(dropped.matchRate - 2 / 3) < 1e-9);
  assert.equal(dropped.meanMs, 0);
  // A chunk with two words keeps its start on the first and its end on the last.
  const joined = wordTiming(ref.slice(0, 2), [{ text: "pack the", start: 0.5, end: 1.0 }]);
  assert.equal(joined.matched, 2);
  assert.equal(joined.meanMs, 0);
  const none = wordTiming(ref, []);
  assert.equal(none.matchRate, 0);
  assert.equal(none.p95Ms, null);
  assert.throws(() => wordTiming([], ref));
});

test("mask IoU and boundary F-score reward close edges and catch shifted ones", () => {
  const w = 40, h = 30, box = boxMask([[10, 8, 12, 10]], w, h);
  assert.equal(box.reduce((a, b) => a + b, 0), 120);
  assert.deepEqual(regionScores(box, box, w, h), { iou: 1, boundaryPrecision: 1, boundaryRecall: 1, boundaryF: 1 });
  const near = regionScores(box, boxMask([[11, 8, 12, 10]], w, h), w, h, 2);
  assert.ok(near.iou < 1 && near.boundaryF === 1);
  const far = regionScores(box, boxMask([[16, 8, 12, 10]], w, h), w, h, 2);
  assert.ok(far.boundaryF < 0.6, String(far.boundaryF));
  assert.equal(regionScores(new Uint8Array(w * h), new Uint8Array(w * h), w, h).iou, 1);
  assert.equal(regionScores(box, new Uint8Array(w * h), w, h).boundaryF, 0);
  assert.deepEqual([...binaryMask([0, 127, 128, 255])], [0, 0, 1, 1]);
  // Boxes are clipped to the image.
  assert.equal(boxMask([[-5, -5, 10, 10]], 8, 8).reduce((a, b) => a + b, 0), 25);
  assert.throws(() => regionScores(box, box.subarray(1), w, h));
});

test("coverage counts objects hidden by at least the given share", () => {
  const a = boxMask([[0, 0, 4, 4]], 10, 10), b = boxMask([[6, 6, 4, 4]], 10, 10);
  const mask = boxMask([[0, 0, 4, 4], [6, 6, 4, 2]], 10, 10);
  assert.deepEqual(coverage([a, b], mask), { objects: 2, covered: 1, recall: 0.5 });
  assert.equal(coverage([a, b], mask, 0.5).covered, 2);
  assert.equal(coverage([], mask).recall, 1);
});

test("table scores align rows and count cells, exact rows and CSV export quirks", () => {
  const ref = [["Item", "Qty", "Amount"], ["Desk lamp", "2", "18.50"], ["Ink", "1", "-4.00"]];
  assert.deepEqual(tableScores(ref, ref), { rows: 3, refCells: 9, outCells: 9, matched: 9, precision: 1, recall: 1, f1: 1, exactRows: 3, exactRowRate: 1 });
  // Case, spacing and a trailing empty cell do not matter. A wrong cell costs one cell.
  const wrong = tableScores(ref, [["item", " Qty ", "Amount", ""], ["Desk  lamp", "2", "18.5O"], ["Ink", "1", "-4.00"]]);
  assert.equal(wrong.matched, 8);
  assert.equal(wrong.exactRows, 2);
  // A missing row costs its cells only, not every later row.
  const missing = tableScores(ref, [ref[0], ref[2]]);
  assert.equal(missing.matched, 6);
  assert.equal(missing.precision, 1);
  assert.ok(Math.abs(missing.recall - 6 / 9) < 1e-9);
  // An extra junk row lowers precision only.
  assert.equal(tableScores(ref, [...ref, ["~~", "", ""]]).recall, 1);
  // A CSV round trip through the app's own export scores perfectly, formula guard included.
  assert.equal(tableScores(ref, parseCSV("\ufeff" + csv(ref))).f1, 1);
  assert.equal(cellKey("'-4.00"), "-4.00");
  assert.deepEqual(parseCSV('a,"b ""c""",d\r\n"x\ny",z'), [["a", 'b "c"', "d"], ["x\ny", "z"]]);
  assert.equal(tableScores(ref, []).f1, 0);
  assert.throws(() => tableScores([], ref));
});

test("chrF matches the sacreBLEU definition on worked examples", () => {
  assert.equal(chrF(["The cat sat."], ["The cat sat."]), 100);
  // n=1: 2/3 both ways; n=2: 1/2; n=3: 0; longer orders are absent on both sides.
  assert.ok(Math.abs(chrF(["abc"], ["abd"]) - 100 * (2 / 3 + 1 / 2) / 3) < 1e-9);
  // Whitespace is ignored and statistics are summed over segments.
  assert.equal(chrF(["a b", "cd"], ["ab", "c d"]), 100);
  assert.equal(chrF([""], ["hello"]), 0);
  assert.ok(chrF(["Good morning, did you sleep well?"], ["Good morning. Did you sleep well?"]) > 80);
  assert.throws(() => chrF(["a"], []));
});

test("seeded references are fixed, fictional and in bounds", () => {
  assert.deepEqual(tableReference(3, 6), tableReference(3, 6));
  assert.notDeepEqual(tableReference(3, 6), tableReference(4, 6));
  const table = tableReference(5, 12);
  assert.equal(table.length, 13);
  assert.ok(table.slice(1).every((r) => /^2026-\d\d-\d\d$/.test(r[0]) && /^\d+\.\d\d$/.test(r[4])));
  const receipts = receiptReferences(7, 4);
  assert.ok(receipts.every((r) => r.contact.endsWith("@example.com") && Number(r.total) > Number(r.subtotal)));
  for (const opts of [{ count: 4, width: 960, height: 640, min: 110, max: 190 }, { count: 6, width: 960, height: 640, min: 50, max: 90, tilt: 0.35 }]) {
    const faces = faceLayout(23, opts);
    assert.equal(faces.length, opts.count);
    for (const f of faces) assert.ok(f.cx >= 0 && f.cx <= opts.width && f.cy >= 0 && f.cy <= opts.height && f.size <= opts.max);
  }
  assert.equal(strokeLayout(31, { count: 160, cx: 256, cy: 280, radius: 125, length: 70 }).length, 160);
  const gaps = captionGaps(11);
  assert.deepEqual(gaps.map((g) => g.length), CAPTION_SENTENCES.map((s) => s.split(" ").length));
  assert.ok(gaps.flat().every((g) => g > 0.05 && g < 0.81));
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

test("translation references are well formed and use fictional names", () => {
  const { tiers } = JSON.parse(readFileSync("scripts/bench/references/translate-es-en.json", "utf8"));
  assert.deepEqual(Object.keys(tiers), ["everyday", "hard"]);
  for (const pairs of Object.values(tiers)) {
    assert.ok(pairs.length >= 10);
    for (const [es, en] of pairs) assert.ok(es.trim() && en.trim() && es !== en && es.length < 500);
  }
});

test("every tool has a quality metric or is listed as pending, and no slot is left unfilled", () => {
  const ids = TOOL_REGISTRY.map((t) => t.id);
  const run = readFileSync("scripts/bench/run.mjs", "utf8");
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
      assert.match(run, new RegExp('^  "?' + task + '"?: \\[', "m"), id + ": task not in run.mjs groups: " + task);
      assert.ok(SHIPPED[task], task + ": no shipped adapter");
      assert.equal(toolOf(task), id);
    }
    for (const task of Object.keys(entry.thresholds || {})) assert.ok(entry.tasks.includes(task), id + ": thresholds for unknown task " + task);
    if (!entry.info) assert.ok(Object.values(entry.thresholds || {}).some((t) => Object.keys(t).length), id + ": no threshold; set one or give info");
  }
});

test("bench rows become valid score records with gates on the shipped model only", () => {
  const row = { task: "upscale", id: "realesrgan", firstMs: 900, medianMs: 120, coldBytes: 4e6,
    scores: [{ name: "text", seed: 71, gainDb: 1.75, psnr: 25.96 }, { name: "shapes", seed: 72, gainDb: -0.5, psnr: 28.0 }] };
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
  const failed = benchScores({ task: "upscale", id: "realesrgan", error: "180s deadline" }, { git });
  assert.deepEqual(failed.map((r) => [r.metric, r.verdict]), [["completed", "fail"], ["psnr_gain_db.text", "skip"], ["psnr_gain_db.shapes", "skip"]]);
});

test("a finished run with a missing or non-numeric gated metric fails that gate", () => {
  // No error, but no scores at all: every gate fails, so a run that measured nothing is not green.
  const empty = benchScores({ task: "upscale", id: "realesrgan", coldBytes: 1, firstMs: 2, medianMs: 3 }, { git });
  empty.forEach(validateScore);
  assert.deepEqual(empty.filter((r) => r.threshold).map((r) => [r.metric, r.verdict]),
    [["completed", "pass"], ["psnr_gain_db.text", "fail"], ["psnr_gain_db.shapes", "fail"]]);
  // NaN and null values from a scorer fail their gate; an ungated NaN stays not measured.
  const nan = benchScores({ task: "upscale", id: "realesrgan", scores: [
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

test("the scorecard summarizes the tool tasks", () => {
  const table = formatScorecard({ results: [
    { task: "upscale", id: "realesrgan", coldBytes: 1, firstMs: 2, medianMs: 3, deltaMiB: 4, scores: [{ name: "text", gainDb: 1.16, psnr: 25.4 }] },
  ] });
  assert.match(table, /PSNR gain dB text 1\.16/);
});

test("PSNR, line scores and colour borders score images", () => {
  const w = 6, h = 5, a = new Uint8ClampedArray(w * h * 4).fill(200), b = Uint8ClampedArray.from(a);
  assert.equal(psnr(a, b, w, h), Infinity);
  b[0] = b[1] = b[2] = 190; // one pixel 10 levels off
  assert.ok(Math.abs(psnr(a, b, w, h) - 10 * Math.log10((255 * 255 * 30) / 100)) < 1e-9);
  assert.equal(psnr(a, b, w, h, 1), Infinity, "the border is left out");
  assert.throws(() => psnr(a, b.subarray(4), w, h));
  // A two-colour label map has one line of edge pixels; ink on it scores 1, ink 5 px away 0.
  const labels = Uint8Array.from({ length: 20 * 10 }, (_, i) => (i % 20 < 10 ? 1 : 2));
  const edge = labelEdges(labels, 20, 10);
  assert.equal(edge.reduce((t, v) => t + v, 0), 10);
  assert.deepEqual(lineScores(edge, edge, 20, 10), { inked: 10, outline: 10, precision: 1, recall: 1, f: 1 });
  const off = Uint8Array.from({ length: 200 }, (_, i) => (i % 20 === 15 ? 1 : 0));
  assert.equal(lineScores(edge, off, 20, 10, 3).f, 0);
  assert.equal(lineScores(edge, new Uint8Array(200), 20, 10).recall, 0);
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
  assert.ok(Math.abs(traceThreshold() - 0.53) < 1e-9);
});

test("upscale task becomes score records with seeds and gates", () => {
  const rows = [
    { task: "upscale", id: "realesrgan", scores: [{ name: "text", seed: 71, psnr: 25.96, smoothPsnr: 24.21, gainDb: 1.75 }] },
  ];
  const by = Object.fromEntries(rows.flatMap((row) => benchScores(row, { git })).map((r) => [r.check + " " + r.metric, r]));
  Object.values(by).forEach(validateScore);
  assert.equal(by["bench.upscale psnr_gain_db.text"].verdict, "pass");
  assert.equal(by["bench.upscale psnr_gain_db.text"].seed, 71);
  assert.equal(by["bench.upscale psnr_gain_db.shapes"].verdict, "fail", "a gated case the run did not produce fails");
  const table = formatScorecard({ results: rows.map((r) => ({ ...r, coldBytes: 1, firstMs: 2, medianMs: 3, deltaMiB: 4 })) });
  assert.match(table, /PSNR gain dB text 1\.75/);
});
