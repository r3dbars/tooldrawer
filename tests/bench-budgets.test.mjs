import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { benchMetrics, checkBudgets, formatBudgets } from "../scripts/bench/scorecard.mjs";
import { SHIPPED } from "../scripts/bench/tool-metrics.mjs";
import { BUDGETS } from "../scripts/loop/budgets.mjs";
import { FAILING } from "../scripts/loop/score-cli.mjs";

const SCORECARD = fileURLToPath(new URL("../scripts/bench/scorecard.mjs", import.meta.url));
const MCP_PERF = fileURLToPath(new URL("../scripts/bench/mcp-perf.mjs", import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "bench-budgets-"));
const run = (file, args) => spawnSync(process.execPath, [file, ...args], { encoding: "utf8" });

const cutout = (id, iou, mae, costs = {}) => ({ task: "cutout", id, coldBytes: 30e6, firstMs: 9000, medianMs: 8000, deltaMiB: 300, ...costs,
  scores: [{ name: "plain", iou, alphaMAE: mae }, { name: "striped", iou, alphaMAE: mae }] });
const voice = (id, edits, costs = {}, clipped = 0) => ({ task: "voice", id, coldBytes: 40e6, firstMs: 1500, medianMs: 600, deltaMiB: 100, ...costs,
  scores: [{ name: "s0", clipped: 0, wer: { edits, count: 100 } }, { name: "s1", clipped, wer: { edits: 0, count: 100 } }] });

test("bench metrics use budget names and ratio units", () => {
  const voice = { task: "voice", id: "kokoro", firstMs: 1, medianMs: 1, coldBytes: 1, deltaMiB: null,
    scores: [{ clipped: 0.2, wer: { edits: 1, count: 10 } }, { clipped: 0, wer: { edits: 0, count: 15 } }] };
  const m = Object.fromEntries(benchMetrics(voice).map(x => [x.metric, x]));
  assert.equal(m.wer.value, 0.04);
  assert.equal(m.clipped_ratio.value, 0.2, "the worst clip counts, not the average");
  assert.equal(m.rss_delta_mib.value, null);
  const tr = benchMetrics({ task: "transcribe", id: "moonshine", scores: [{ name: "clean", rate: 0 }, { name: "0dB", rate: 0.5 }] });
  assert.deepEqual(tr.filter(x => x.metric.startsWith("wer")).map(x => x.metric), ["wer_clean", "wer_0db"]);
  const cl = benchMetrics({ task: "cleanup", id: "rnnoise", scores: [{ name: "10dB", alignedGainDb: 5.7 }] });
  assert.equal(cl[0].metric, "aligned_gain_db_10db");
  assert.equal(cl[0].better, "higher");
  assert.throws(() => benchMetrics({ task: "voice", id: "x", scores: [{ wer: { edits: 1 } }] }), /Missing count/);
});

test("candidates are held to the swap gates against the shipped adapter", () => {
  const report = { results: [
    cutout("ormbg", 0.97, 0.01),
    cutout("modnet", 0.9, 0.05, { firstMs: 3000, medianMs: 2000, coldBytes: 10e6, deltaMiB: 100 }),
    voice("kokoro", 2),
    voice("kitten", 2, { medianMs: 300, coldBytes: 44e6 }), // same WER, 50% faster repeat, 10% more bytes
  ] };
  const rows = checkBudgets(report, BUDGETS);
  const get = (id, metric) => rows.find(r => r.id === id && r.metric === metric);
  assert.equal(get("ormbg", "iou").status, "unchanged");
  assert.equal(get("modnet", "iou").status, "regressed");
  assert.match(get("modnet", "iou").reason, /fails budget >= 0.95/);
  assert.equal(get("modnet", "alpha_mae").status, "regressed");
  assert.equal(get("modnet", "first_ms").status, "improved");
  assert.equal(get("kitten", "wer").status, "unchanged");
  assert.equal(get("kitten", "cold_bytes").status, "unchanged"); // exactly 10%
  assert.equal(get("kitten", "swap_gain").status, "improved");
  assert.ok(!rows.some(r => r.id === "kitten" && ["regressed", "missing"].includes(r.status)));
  assert.equal(rows.filter(r => r.metric === "swap_gain").length, 2, "only candidates need a cost gain");
  assert.match(formatBudgets(rows), /Budgets: FAIL \(modnet\)/);
});

// One case per task as the shipped model scores it, and what a far worse model gets there.
const WORSE = {
  voice: [{ name: "s0", clipped: 0, wer: { edits: 0, count: 100 } }, { wer: { edits: 60, count: 100 } }],
  transcribe: [{ name: "clean", rate: 0 }, { rate: 0.6 }],
  cutout: [{ name: "plain", iou: 0.99, alphaMAE: 0.01 }, { iou: 0.2, alphaMAE: 0.6 }],
  cleanup: [{ name: "10dB", alignedGainDb: 6 }, { alignedGainDb: -2 }],
  "transcribe-hard": [{ name: "babble", rate: 0.1, edits: 10, count: 100 }, { rate: 0.95, edits: 95 }],
  "cutout-hard": [{ name: "hair", iou: 0.97, alphaMAE: 0.01, boundaryF: 1, falseHoles: 0 }, { iou: 0.2, alphaMAE: 0.6, boundaryF: 0.1 }],
  upscale: [{ name: "text", gainDb: 1.2, psnr: 25 }, { gainDb: -3, psnr: 20 }],
  "add-captions": [{ name: "clean", wer: 0.02, edgeMs: 60 }, { wer: 0.7, edgeMs: 600 }],
  "edit-video": [{ name: "clean", fillerRecall: 1, pauseRecall: 1, falseCuts: 0, speechCutMs: 10 }, { fillerRecall: 0.1, speechCutMs: 900 }],
  "reframe-video": [{ name: "hard", shown: 0.96, cuts: 5, falseCuts: 0, lateMs: 100 }, { shown: 0.3, falseCuts: 4 }],
  "find-moments": [{ name: "interview", precisionAt1: 0.95, precisionAt3: 1 }, { precisionAt1: 0.2, precisionAt3: 0.4 }],
  "identify-speakers": [{ name: "two-speaker", der250ms: 0.02, speakerCountError: 0 }, { der250ms: 0.45, speakerCountError: 2 }],
  "remove-music": [{ name: "mix", vocalSisdrDb: 19.5, musicSuppressionDb: 45 }, { vocalSisdrDb: 4, musicSuppressionDb: 8 }],
};
// A result at a share of the shipped model's costs.
const row = (task, id, cost, ...scores) => ({ task, id, coldBytes: 30e6 * cost, firstMs: 9000 * cost, medianMs: 8000 * cost, deltaMiB: 300 * cost, scores });
const failures = (...results) => checkBudgets({ results }, BUDGETS).filter(r => FAILING.has(r.status)).map(r => r.id + " " + r.metric);

test("every task refuses a far worse model, and one with no shipped result beside it", () => {
  assert.deepEqual(Object.keys(WORSE).sort(), Object.keys(SHIPPED).sort());
  for (const [task, [good, bad]] of Object.entries(WORSE)) {
    const second = { ...good, name: "second" };
    const shipped = row(task, SHIPPED[task], 1, good), cheaper = row(task, "small", 0.5, good), worse = row(task, "small", 0.5, { ...good, ...bad });
    assert.deepEqual(failures(shipped, cheaper), [], task + ": as good at half the cost");
    assert.notDeepEqual(failures(shipped, worse), [], task + ": half the cost does not excuse a far worse result");
    assert.deepEqual(failures(cheaper), ["small shipped_result"], task);
    assert.deepEqual(failures(row(task, SHIPPED[task], 1, good, second), row(task, "small", 0.5, good, second), cheaper), ["small cases"], task + ": one repeat never ran the second case");
    assert.deepEqual(failures(shipped, row(task, "small", 0.5, good, second)), [SHIPPED[task] + " cases"], task + ": the shipped model never ran the second case");
  }
});

test("a quality score in milliseconds gets none of the 10% that costs are allowed", () => {
  for (const [task, field] of [["add-captions", "edgeMs"], ["edit-video", "speechCutMs"], ["reframe-video", "lateMs"]]) {
    const [good] = WORSE[task];
    assert.equal(failures(row(task, SHIPPED[task], 1, good), row(task, "small", 0.5, { ...good, [field]: good[field] * 1.09 })).length, 1, field + " 9% worse");
  }
});

test("a voice that clips fails, and a stray clipped sample does not", () => {
  const kitten = clipped => voice("kitten", 2, { medianMs: 300 }, clipped);
  assert.deepEqual(failures(voice("kokoro", 2), kitten(0.2)), ["kitten clipped_ratio"]);
  assert.deepEqual(failures(voice("kokoro", 2), kitten(0.0005)), []);
});

test("a case the candidate never ran fails, and repeats count as their median", () => {
  const short = voice("kitten", 2, { medianMs: 300 }), clip = (id, names) => ({ ...short, task: "transcribe", id, scores: names.map(name => ({ name, rate: 0 })) });
  assert.deepEqual(failures(clip("moonshine", ["clean", "0dB"]), { ...clip("whisper", ["clean"]), medianMs: 100 }), ["whisper wer_0db", "whisper cases"]);
  const five = (id, times) => times.map(medianMs => voice(id, 2, { medianMs }));
  assert.deepEqual(failures(...five("kokoro", [600, 590, 2000]), ...five("kitten", [1900, 300, 310])), [], "one slow repeat a side");
  assert.deepEqual(failures(...five("kokoro", [600, 590, 2000]), ...five("kitten", [100, 600, 610])), ["kitten swap_gain"], "one fast repeat is not a gain");
});

test("a candidate with no cost gain or a missing cost fails", () => {
  const rows = checkBudgets({ results: [voice("kokoro", 2), voice("kitten", 2, { coldBytes: null })] }, BUDGETS);
  assert.equal(rows.find(r => r.metric === "swap_gain").status, "regressed");
  assert.equal(rows.find(r => r.metric === "cold_bytes" && r.id === "kitten").status, "missing");
});

test("scorecard --budgets exits 1 on a failing candidate and 0 when all pass", () => {
  const dir = tmp();
  const bad = join(dir, "bad.json"), good = join(dir, "good.json");
  writeFileSync(bad, JSON.stringify({ results: [cutout("ormbg", 0.97, 0.01), cutout("modnet", 0.9, 0.05, { medianMs: 2000 })] }));
  writeFileSync(good, JSON.stringify({ results: [voice("kokoro", 2), voice("kitten", 2, { medianMs: 300 })] }));
  const plain = run(SCORECARD, [bad]);
  assert.equal(plain.status, 0, "without --budgets the table alone prints");
  assert.doesNotMatch(plain.stdout, /Budgets/);
  const failed = run(SCORECARD, [bad, "--budgets"]);
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stdout, /\| cutout \| modnet \| iou \|.*regressed/);
  assert.match(failed.stdout, /Budgets: FAIL \(modnet\)/);
  const passed = run(SCORECARD, ["--budgets", good]);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /Budgets: pass/);
  const loose = join(dir, "loose.mjs");
  writeFileSync(loose, "export const BUDGETS = [{ abs: 1 }];\n");
  assert.equal(run(SCORECARD, [bad, "--budgets=" + loose]).status, 0, "a looser budgets file passes the same report");
});

const perf = (sha, server, app) => ({ schema: 1, meta: { sha, dirty: false, branch: "dev" }, moduleInit: { medianMs: 40 },
  server: { "/mcp": server }, ...(app && { app }) });

test("mcp-perf --compare exits 1 on a regression beyond --min-pct, 0 otherwise", () => {
  const dir = tmp();
  const write = (name, report) => { const f = join(dir, name); writeFileSync(f, JSON.stringify(report)); return f; };
  const base = write("a.json", perf("aaaaaaa", { "tools/list": { medianMs: 1, coldMs: 20, bytes: { raw: 1000, gzip: 400, brotli: 350 } } },
    { "app|/mcp|voice": { "1x": { readyMs: 300, fcpMs: 100 } } }));
  const same = write("b.json", perf("bbbbbbb", { "tools/list": { medianMs: 1.01, coldMs: 20.5, bytes: { raw: 1000, gzip: 400, brotli: 350 } } },
    { "app|/mcp|voice": { "1x": { readyMs: 305, fcpMs: 100 } } }));
  const bigger = write("c.json", perf("ccccccc", { "tools/list": { medianMs: 1, coldMs: 20, bytes: { raw: 1000, gzip: 480, brotli: 350 } } },
    { "app|/mcp|voice": { "1x": { readyMs: 300, fcpMs: 100 } } }));
  const smaller = write("d.json", perf("ddddddd", { "tools/list": { medianMs: 0.5, coldMs: 10, bytes: { raw: 800, gzip: 300, brotli: 250 } } },
    { "app|/mcp|voice": { "1x": { readyMs: 200, fcpMs: 80 } } }));
  const notReady = write("e.json", perf("eeeeeee", { "tools/list": { medianMs: 1, coldMs: 20, bytes: { raw: 1000, gzip: 400, brotli: 350 } } },
    { "app|/mcp|voice": { "1x": { fcpMs: 100 }, notReady: 1 } }));
  const noApp = write("f.json", perf("fffffff", { "tools/list": { medianMs: 1, coldMs: 20, bytes: { raw: 1000, gzip: 400, brotli: 350 } } }));

  assert.equal(run(MCP_PERF, ["--compare", base, same]).status, 0, "noise below the floor");
  const r = run(MCP_PERF, ["--compare", base, bigger]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL: 1 value\(s\) regressed by 5% or more/);
  assert.match(r.stdout, /server > \/mcp > tools\/list > bytes > gzip/);
  assert.equal(run(MCP_PERF, ["--compare", base, bigger, "--min-pct", "25"]).status, 0, "20% growth under a 25% threshold");
  assert.equal(run(MCP_PERF, ["--compare", base, smaller]).status, 0, "improvements pass");
  assert.equal(run(MCP_PERF, ["--compare", base, notReady]).status, 1, "a case that never got ready fails");
  const gone = run(MCP_PERF, ["--compare", base, noApp]);
  assert.equal(gone.status, 1);
  assert.match(gone.stdout, /missing from the candidate/);
  assert.equal(run(MCP_PERF, ["--compare", base, noApp, "--allow-missing"]).status, 0);
  assert.equal(run(MCP_PERF, ["--compare", base]).status, 2);
  assert.equal(run(MCP_PERF, ["--compare", base, join(dir, "nope.json")]).status, 2);
});
