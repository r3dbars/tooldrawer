import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { benchMetrics, checkBudgets, formatBudgets, SHIPPED } from "../scripts/bench/scorecard.mjs";
import { BUDGETS } from "../scripts/loop/budgets.mjs";

const SCORECARD = fileURLToPath(new URL("../scripts/bench/scorecard.mjs", import.meta.url));
const MCP_PERF = fileURLToPath(new URL("../scripts/bench/mcp-perf.mjs", import.meta.url));
const RUN = fileURLToPath(new URL("../scripts/bench/run.mjs", import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "bench-budgets-"));
const run = (file, args) => spawnSync(process.execPath, [file, ...args], { encoding: "utf8" });

const cutout = (id, iou, mae, costs = {}) => ({ task: "cutout", id, coldBytes: 30e6, firstMs: 9000, medianMs: 8000, deltaMiB: 300, ...costs,
  scores: [{ name: "plain", iou, alphaMAE: mae }, { name: "striped", iou, alphaMAE: mae }] });
const voice = (id, edits, costs = {}) => ({ task: "voice", id, coldBytes: 40e6, firstMs: 1500, medianMs: 600, deltaMiB: 100, ...costs,
  scores: [{ name: "s0", wer: { edits, count: 100 } }, { name: "s1", wer: { edits: 0, count: 100 } }] });

test("shipped adapters match the first id of each benchmark group", () => {
  const src = readFileSync(RUN, "utf8");
  const groups = /const groups = \{([\s\S]*?)\};/.exec(src)[1];
  for (const [task, id] of Object.entries(SHIPPED)) assert.match(groups, RegExp(`${task}: \\["${id}"`), task);
});

test("bench metrics use budget names and ratio units", () => {
  const voice = { task: "voice", id: "kokoro", firstMs: 1, medianMs: 1, coldBytes: 1, deltaMiB: null,
    scores: [{ wer: { edits: 1, count: 10 } }, { wer: { edits: 0, count: 15 } }] };
  const m = Object.fromEntries(benchMetrics(voice).map(x => [x.metric, x]));
  assert.equal(m.wer.value, 0.04);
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
