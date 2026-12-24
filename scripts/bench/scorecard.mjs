// Regenerate the table without touching the network or reloading a model.
//
//   node scripts/bench/scorecard.mjs [results.json] [--budgets[=file.mjs]]
//
// --budgets checks each adapter against the shipped one for its task with the budgets in
// scripts/loop/budgets.mjs (the proposed swap gates) and exits 1 when any fails.
import { readFile } from "node:fs/promises";
import { guardArgs, isMain } from "../args.mjs";
import { loadBudgets, SWAP_MIN_GAIN } from "../loop/budgets.mjs";
import { compareGroup, FAILING, median } from "../loop/score-cli.mjs";
import { QUALITY } from "./scores.mjs";
import { EDIT_VIDEO_SCORECARD } from "./tasks/edit-video-refs.mjs";
import { REFRAME_VIDEO_SCORECARD } from "./tasks/reframe-video-refs.mjs";
import { SHIPPED } from "./tool-metrics.mjs";

// Tool quality tasks: one short summary per case, "case value / case value".
const pct = v => (100 * v).toFixed(1) + "%";
const TOOL_TASKS = {
  "add-captions": ["Word error rate and mean edge error", s => pct(s.wer) + " / " + Math.round(s.edgeMs) + " ms"],
  "transcribe-hard": ["WER", s => pct(s.rate)],
  "cutout-hard": ["IoU", s => s.iou.toFixed(3) + " (boundary F " + s.boundaryF.toFixed(2) + ")"],
  upscale: ["PSNR gain dB", s => s.gainDb.toFixed(2) + " (" + s.psnr.toFixed(1) + " dB)"],
  ...EDIT_VIDEO_SCORECARD,
  ...REFRAME_VIDEO_SCORECARD,
  "find-moments": ["P@1 / P@3", s => pct(s.precisionAt1) + " / " + pct(s.precisionAt3)],
  "identify-speakers": ["DER (250ms)", s => pct(s.der250ms) + " (err " + s.speakerCountError + ")"],
  "remove-music": ["Vocal SI-SDR / suppression", s => s.vocalSisdrDb.toFixed(1) + " / " + s.musicSuppressionDb.toFixed(1) + " dB"],
};
const TASKS = new Set(["cleanup", "cutout", "transcribe", "voice", ...Object.keys(TOOL_TASKS)]);
const BAD_ID_RE = /[|\r\n]/;
const HEADER = [
  "| Task | Adapter | Cold bytes | First ms | Repeat ms | RSS Δ MiB | Quality |",
  "| --- | --- | ---: | ---: | ---: | ---: | --- |",
];

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

function describe(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "object") {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

function finiteNumber(value, field, ctx, idx, suffix, min, max, integer) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    const context = idx >= 0 ? `${ctx} scores[${idx}]${suffix}` : ctx;
    throw Error(`Invalid ${field} in ${context}: expected finite number, got ${describe(value)}`);
  }
  if (integer && !Number.isInteger(value)) {
    const context = idx >= 0 ? `${ctx} scores[${idx}]${suffix}` : ctx;
    throw Error(`Invalid ${field} in ${context}: expected integer, got ${value}`);
  }
  if (value < min || value > max) {
    const context = idx >= 0 ? `${ctx} scores[${idx}]${suffix}` : ctx;
    throw Error(`Out-of-range ${field} in ${context}: ${value}`);
  }
  return value;
}

function scoreField(entry, key, ctx, idx, suffix = "", min = -Infinity, max = Infinity, integer = false) {
  if (!isRecord(entry) || !Object.hasOwn(entry, key)) {
    const context = idx >= 0 ? `${ctx} scores[${idx}]${suffix}` : ctx;
    throw Error(`Missing ${key} in ${context}`);
  }
  return finiteNumber(entry[key], key, ctx, idx, suffix, min, max, integer);
}

function optionalField(entry, key, ctx, idx, suffix, min, max, integer) {
  if (Object.hasOwn(entry, key) && entry[key] !== undefined) {
    finiteNumber(entry[key], key, ctx, idx, suffix, min, max, integer);
  }
}

export function quality(row) {
  if (!isRecord(row)) throw Error("Invalid benchmark row");
  const { task, scores } = row;
  if (typeof task !== "string" || !TASKS.has(task)) {
    throw Error(`Unknown benchmark task: ${describe(task)}`);
  }
  const id = typeof row.id === "string" && row.id.trim() ? row.id : "unknown";
  const ctx = `${task}/${id}`;
  if (!Array.isArray(scores) || !scores.length) {
    throw Error(`Missing or empty scores in ${ctx}`);
  }
  const len = scores.length;
  for (let i = 0; i < len; i++) {
    if (!isRecord(scores[i])) throw Error(`Invalid score entry [${i}] in ${ctx}`);
  }

  if (Object.hasOwn(TOOL_TASKS, task)) {
    const [label, format] = TOOL_TASKS[task];
    const base = label + " " + scores.map(item => {
      try { return String(item.name).replace(BAD_ID_RE, " ") + " " + format(item); } catch { throw Error(`Invalid scores in ${ctx}`); }
    }).join(" / ");
    const missing = Array.isArray(row.missingFixtures) && row.missingFixtures.length
      ? " (missing: " + row.missingFixtures.map(m => String(m.name).replace(BAD_ID_RE, " ")).join(", ") + ")"
      : "";
    return base + missing;
  }

  if (task === "cleanup") {
    let out = "Aligned gain ";
    for (let i = 0; i < len; i++) {
      if (i) out += " / ";
      out += scoreField(scores[i], "alignedGainDb", ctx, i).toFixed(1);
    }
    return out + " dB";
  }

  if (task === "cutout") {
    let iouSum = 0;
    let maeSum = 0;
    for (let i = 0; i < len; i++) {
      const s = scores[i];
      iouSum += scoreField(s, "iou", ctx, i, "", 0, 1, false);
      maeSum += scoreField(s, "alphaMAE", ctx, i, "", 0, 1, false);
    }
    return "IoU " + (iouSum / len).toFixed(3) + ", MAE " + (maeSum / len).toFixed(4);
  }

  if (task === "transcribe") {
    let out = "WER ";
    for (let i = 0; i < len; i++) {
      const s = scores[i];
      optionalField(s, "edits", ctx, i, "", 0, Infinity, true);
      optionalField(s, "count", ctx, i, "", 1, Infinity, true);
      if (i) out += " / ";
      out += (scoreField(s, "rate", ctx, i, "", 0, Infinity, false) * 100).toFixed(1);
    }
    return out + "%";
  }

  // Voice.
  let edits = 0;
  let count = 0;
  for (let i = 0; i < len; i++) {
    const s = scores[i];
    if (!Object.hasOwn(s, "wer") || !isRecord(s.wer)) {
      throw Error(`Missing Voice grading pass in ${ctx} scores[${i}]`);
    }
  }
  for (let i = 0; i < len; i++) {
    const item = scores[i].wer;
    edits += scoreField(item, "edits", ctx, i, ".wer", 0, Infinity, true);
    count += scoreField(item, "count", ctx, i, ".wer", 1, Infinity, true);
    optionalField(item, "rate", ctx, i, ".wer", 0, Infinity, false);
  }
  return "Round-trip WER " + (100 * edits / count).toFixed(1) + "% (" + edits + "/" + count + ")";
}

function roundMetric(value, field, context, min = -Infinity) {
  if (value == null) return "—";
  return Math.round(finiteNumber(value, field, context, -1, "", min, Infinity, false));
}

function coldBytesCell(value, context) {
  if (value == null) return "—";
  return finiteNumber(value, "coldBytes", context, -1, "", 0, Infinity, false);
}

export function formatScorecard(report) {
  if (!isRecord(report) || !Array.isArray(report.results) || !report.results.length) {
    throw Error("Invalid or empty benchmark results");
  }
  const results = report.results;
  const len = results.length;
  const lines = new Array(len + 2);
  lines[0] = HEADER[0];
  lines[1] = HEADER[1];
  for (let i = 0; i < len; i++) {
    const row = results[i];
    if (!isRecord(row)) throw Error(`Invalid benchmark row at index ${i}`);
    if (row.error) {
      const id = typeof row.id === "string" && row.id.trim() ? row.id : `row[${i}]`;
      throw Error(id + " failed: " + row.error);
    }
    if (typeof row.id !== "string" || !row.id.trim() || BAD_ID_RE.test(row.id)) {
      throw Error(`Invalid adapter id at row ${i}`);
    }
    const ctx = `${typeof row.task === "string" ? row.task : "unknown"}/${row.id}`;
    const q = quality(row);
    lines[i + 2] = "| " + row.task + " | " + row.id + " | " + coldBytesCell(row.coldBytes, ctx) + " | " +
      roundMetric(row.firstMs, "firstMs", ctx, 0) + " | " + roundMetric(row.medianMs, "medianMs", ctx, 0) + " | " +
      roundMetric(row.deltaMiB, "deltaMiB", ctx) + " | " + q + " |";
  }
  return lines.join("\n");
}

const COSTS = [["first_ms", "firstMs", "ms"], ["repeat_ms", "medianMs", "ms"], ["cold_bytes", "coldBytes", "bytes"], ["rss_delta_mib", "deltaMiB", "mib"]];
const band = name => String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "case";

// Named metrics for one benchmark row, in the units the budgets use (rates as ratios).
export function benchMetrics(row) {
  quality(row); // validates the scores
  const { task, scores } = row, out = [];
  const add = (metric, value, unit, better) => out.push({ metric, value, unit, better });
  const pooled = items => items.reduce((a, s) => a + s.edits, 0) / items.reduce((a, s) => a + s.count, 0);
  if (task === "voice") {
    add("wer", pooled(scores.map(s => s.wer)), "ratio", "lower");
    // The worst clip: an average would hide it behind the clean ones.
    add("clipped_ratio", Math.max(...scores.map((s, i) => scoreField(s, "clipped", "voice/" + row.id, i, "", 0, 1))), "ratio", "lower");
  } else if (task === "transcribe") for (const s of scores) add("wer_" + band(s.name), s.rate, "ratio", "lower");
  else if (task === "cleanup") for (const s of scores) add("aligned_gain_db_" + band(s.name), s.alignedGainDb, "db", "higher");
  else if (task === "cutout") {
    add("iou", scores.reduce((a, s) => a + s.iou, 0) / scores.length, "ratio", "higher");
    add("alpha_mae", scores.reduce((a, s) => a + s.alphaMAE, 0) / scores.length, "ratio", "lower");
  } else for (const { metric, value, unit, better } of QUALITY[task](scores)) add(metric, value, unit, better);
  for (const [metric, field, unit] of COSTS) add(metric, Number.isFinite(row[field]) ? row[field] : null, unit, "lower");
  return out;
}

// One group per metric over an adapter's rows. A run with --repeat has several: their median counts.
function adapterGroups(task, rows) {
  const byMetric = Map.groupBy(rows.flatMap(benchMetrics), m => m.metric);
  return new Map([...byMetric].map(([metric, list]) => {
    const value = median(list.map(m => m.value).filter(v => v !== null));
    return [metric, { key: `bench.${task}|${metric}`, check: "bench." + task, tool: null, metric, unit: list[0].unit,
      better: list[0].better, n: list.length, values: value === null ? [] : [value], median: value, sigma: null, threshold: null, verdict: "info" }];
  }));
}

// What only a candidate must show: a shipped result to be judged by, and SWAP_MIN_GAIN off the
// first time, repeat time or cold bytes.
function candidateRow(base, head, shippedId) {
  const row = { metric: "swap_gain", unit: "ratio", better: "higher", base: null, head: null, delta: null, tolerance: null };
  if (!base) return { ...row, metric: "shipped_result", status: "missing", reason: `no ${shippedId} result to compare with: run the task without --candidates` };
  const gains = COSTS.slice(0, 3).map(([metric]) => [base.get(metric).median, head.get(metric).median])
    .filter(([x, y]) => x > 0 && y !== null).map(([x, y]) => (x - y) / x);
  if (gains.length) row.head = Math.max(...gains);
  return row.head >= SWAP_MIN_GAIN ? { ...row, status: "improved", reason: "" }
    : { ...row, status: "regressed", reason: `needs ${SWAP_MIN_GAIN * 100}% lower first time, repeat time or cold bytes` };
}

// Check every adapter against the shipped one for its task. The shipped one is held to the budget
// limits only. Every run of a task must cover the same cases: an average over fewer of them can
// leave out the hard one. Returns rows shaped like score compare rows, plus task and id.
export function checkBudgets(report, budgets, shipped = SHIPPED) {
  if (!isRecord(report) || !Array.isArray(report.results) || !report.results.length) throw Error("Invalid or empty benchmark results");
  for (const row of report.results) if (!isRecord(row) || row.error) throw Error(`Benchmark row ${row?.id ?? "?"} failed or is invalid`);
  const rows = [];
  for (const [task, results] of Map.groupBy(report.results, r => r.task)) {
    const adapters = new Map([...Map.groupBy(results, r => r.id)].map(([id, list]) => [id, adapterGroups(task, list)]));
    const base = adapters.get(shipped[task]), cases = new Set(results.flatMap(r => r.scores.map(s => s.name)));
    for (const [id, head] of adapters) {
      for (const metric of new Set([...(base?.keys() ?? []), ...head.keys()])) {
        const r = compareGroup(base?.get(metric), head.get(metric), budgets, null, "swap");
        if (base === head && !FAILING.has(r.status)) r.reason = "";
        rows.push({ task, id, ...r });
      }
      const gaps = [...cases].filter(name => results.some(r => r.id === id && !r.scores.some(s => s.name === name)));
      if (gaps.length) rows.push({ task, id, metric: "cases", status: "missing", reason: `a run has no result for ${gaps.join(", ")}: run the task again` });
      const missingFixtures = [...new Set(results.filter(r => r.id === id).flatMap(r => (r.missingFixtures ?? []).map(m => m.name)))];
      if (missingFixtures.length) rows.push({ task, id, metric: "missing_fixtures", status: "missing", reason: `missing required fixture(s): ${missingFixtures.join(", ")}` });
      if (base !== head) rows.push({ task, id, ...candidateRow(base, head, shipped[task]) });
    }
  }
  return rows;
}

export function formatBudgets(rows) {
  const num = v => v == null ? "-" : Number.isInteger(v) ? String(v) : Math.abs(v) >= 1000 ? v.toFixed(0) : String(+v.toPrecision(4));
  const lines = ["| Task | Adapter | Metric | Shipped | Adapter value | Tolerance | Status | Note |", "| --- | --- | --- | ---: | ---: | ---: | --- | --- |"];
  for (const r of rows) lines.push(`| ${r.task} | ${r.id} | ${r.metric} | ${num(r.base)} | ${num(r.head)} | ${num(r.tolerance)} | ${r.status} | ${r.reason} |`);
  const failed = [...new Set(rows.filter(r => FAILING.has(r.status)).map(r => r.id))];
  lines.push("", failed.length ? `Budgets: FAIL (${failed.join(", ")})` : "Budgets: pass");
  return lines.join("\n");
}


if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const args = process.argv.slice(2);
  const budgetArg = args.find(a => a === "--budgets" || a.startsWith("--budgets="));
  const input = args.find(a => !a.startsWith("--")) ?? "dist/bench-" + (process.env.QA_PORT || 8978) + "/results.json";
  const report = JSON.parse(await readFile(input, "utf8"));
  console.log(formatScorecard(report));
  const missingRows = report.results.filter(r => Array.isArray(r.missingFixtures) && r.missingFixtures.length);
  if (missingRows.length) {
    for (const r of missingRows) {
      console.error(`Missing required fixture(s) for ${r.task}: ` + r.missingFixtures.map(m => `${m.name} (${m.blocker})`).join("; "));
    }
    process.exitCode = 1;
  }
  if (budgetArg) {
    const rows = checkBudgets(report, await loadBudgets(budgetArg.split("=")[1] || undefined));
    console.log("\n" + formatBudgets(rows));
    if (rows.some(r => FAILING.has(r.status))) process.exitCode = 1;
  }
}
