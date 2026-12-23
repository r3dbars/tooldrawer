// Regenerate the table without touching the network or reloading a model.
//
//   node scripts/bench/scorecard.mjs [results.json] [--budgets[=file.mjs]]
//
// --budgets checks each adapter against the shipped one for its task with the budgets in
// scripts/loop/budgets.mjs (the proposed swap gates) and exits 1 when any fails.
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadBudgets, SWAP_MIN_GAIN } from "../loop/budgets.mjs";
import { compareGroup, FAILING } from "../loop/score-cli.mjs";
import { AUDIO_SCORECARD } from "./tasks/audio-refs.mjs";
import { EDIT_VIDEO_SCORECARD } from "./tasks/edit-video-refs.mjs";
import { REFRAME_VIDEO_SCORECARD } from "./tasks/reframe-video-refs.mjs";

// Tool quality tasks: one short summary per case, "case value / case value".
const pct = v => (100 * v).toFixed(1) + "%";
const TOOL_TASKS = {
  "add-captions": ["Word error rate and mean edge error", s => pct(s.wer) + " / " + Math.round(s.edgeMs) + " ms"],
  caption: ["Word p95 ms", s => (s.p95Ms == null ? "—" : Math.round(s.p95Ms)) + " (match " + pct(s.matchRate) + ")"],
  spreadsheet: ["Cell F1", s => pct(s.f1) + " (exact rows " + pct(s.exactRowRate) + ")"],
  "missing-receipts": ["Field F1", s => pct(s.f1)],
  "blur-faces": ["Faces covered", s => s.covered + "/" + s.faces + " (IoU " + s.iou.toFixed(2) + ")"],
  "translate-subtitles": ["chrF", s => s.chrf.toFixed(1)],
  "transcribe-hard": ["WER", s => pct(s.rate)],
  "cutout-hard": ["IoU", s => s.iou.toFixed(3) + " (boundary F " + s.boundaryF.toFixed(2) + ")"],
  upscale: ["PSNR gain dB", s => s.gainDb.toFixed(2) + " (" + s.psnr.toFixed(1) + " dB)"],
  "depth-pop": ["Near minus far depth", s => s.contrast.toFixed(3)],
  trace: ["Line F", s => s.f.toFixed(2) + " (P " + s.precision.toFixed(2) + ", R " + s.recall.toFixed(2) + ")"],
  "split-song": ["Mean stem SNR dB", s => s.stemDb.toFixed(2) + " (mix " + s.reconstructionDb.toFixed(2) + " dB)"],
  "speaker-turns": ["Speaker accuracy", s => pct(s.accuracy) + " (" + s.turns + " turns)"],
  "clean-contacts": ["Pair F1", s => pct(s.f1) + " (" + s.right + "/" + s.pairs + " right, " + s.made + "/" + s.needed + " merges)"],
  "find-screenshot": ["Top 1", s => pct(s.wordsTop1) + " words, " + pct(s.relatedTop1) + " related"],
  // Text tools (scripts/bench/text-quality.mjs).
  compare: ["Change F1", s => pct(s.f1) + " (" + s.right + "/" + s.edits + " edits, " + s.falseChanges + " false)"],
  "client-check": ["Names caught", s => s.caught + "/" + s.names + " (" + s.falseFlags + " false flags)"],
  "private-copy": ["Replaced", s => pct(s.recall) + " (" + s.leaked + " leaked, consistency " + pct(s.consistency) + ")"],
  "fit-thread": ["Excerpt recall", s => pct(s.recall) + " (precision " + pct(s.precision) + ")"],
  cluster: ["ARI", s => s.ari.toFixed(2) + " (V " + s.vMeasure.toFixed(2) + ", " + s.groups + "/" + s.topics + " groups)"],
  feedback: ["Quotes verbatim", s => pct(s.verbatim) + " (ARI " + s.ari.toFixed(2) + ", " + s.groups + "/" + s.topics + " themes)"],
  "find-source": ["Top 1", s => pct(s.wordsTop1) + " words, " + pct(s.relatedTop1) + " related"],
  // Image tools (scripts/bench/image-tasks.mjs).
  erase: ["PSNR in marks dB", s => s.psnr.toFixed(1) + " (+" + s.gainDb.toFixed(1) + ", leak " + s.leak + ")"],
  dumpling: ["Fields right", s => pct(s.fieldAccuracy) + " (eyes " + pct(s.eyeAccuracy) + ", mouth " + pct(s.mouthAccuracy) + ")"],
  "product-photos": ["IoU", s => s.iou.toFixed(3) + (s.found ? " (offset " + s.offsetPx.toFixed(1) + " px, white " + pct(s.whiteShare) + ")" : " (no product)")],
  attention: ["Peak on target", s => pct(s.hitRate) + " (NSS " + s.nss.toFixed(2) + ", AUC " + s.auc.toFixed(3) + ")"],
  grab: ["IoU", s => s.iou.toFixed(3) + " (boundary F " + s.boundaryF.toFixed(2) + ")"],
  whiteboard: ["Corner error px", s => s.cornerMeanPx.toFixed(1) + " (ink F " + s.inkF.toFixed(2) + ")"],
  takes: ["Take F1", s => pct(s.f1) + " (" + s.right + "/" + s.takes + " takes)"],
  "takes-camera": ["Thumbs-up frames found", s => pct(s.frameRecall) + " (take F1 " + pct(s.f1) + ")"],
  "searchable-pdf": ["CER", s => pct(s.cer) + " (word boxes " + pct(s.wordHitRate) + ", pages " + (s.pagesOk ? "ok" : "wrong") + ")"],
  "support-ticket": ["Field F1", s => pct(s.fieldF1) + " (errors P " + pct(s.errorPrecision) + " R " + pct(s.errorRecall) + ", masked " + pct(s.maskRecall) + ")"],
  "compare-estimates": ["Left out F1", s => pct(s.leftF1) + " (P " + pct(s.leftPrecision) + " R " + pct(s.leftRecall) + ", items F1 " + pct(s.itemF1) + ")"],
  handwriting: ["CER", s => pct(s.cer) + " (WER " + pct(s.wer) + ")"],
  "fill-forms": ["Fields right", s => pct(s.fieldMatch) + " (reuse " + pct(s.reuseRecall) + ", untouched " + pct(s.untouched) + ")"],
  charts: ["Box F1", s => pct(s.f1) + " (P " + pct(s.precision) + " R " + pct(s.recall) + ", IoU " + s.meanIoU.toFixed(2) + ")"],
  redact: ["Spans hidden", s => s.hidden + "/" + s.spans + " (precision " + pct(s.wordPrecision) + ", legible " + s.legible + ")"],
  ...AUDIO_SCORECARD,
  ...EDIT_VIDEO_SCORECARD,
  ...REFRAME_VIDEO_SCORECARD,
};
const TASKS = new Set(["cleanup", "cutout", "transcribe", "voice", "ocr", ...Object.keys(TOOL_TASKS)]);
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
    return label + " " + scores.map(item => {
      try { return String(item.name).replace(BAD_ID_RE, " ") + " " + format(item); } catch { throw Error(`Invalid scores in ${ctx}`); }
    }).join(" / ");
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

  const isVoice = task === "voice";
  let edits = 0;
  let count = 0;
  if (isVoice) {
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

  for (let i = 0; i < len; i++) {
    const item = scores[i];
    edits += scoreField(item, "edits", ctx, i, "", 0, Infinity, true);
    count += scoreField(item, "count", ctx, i, "", 1, Infinity, true);
    optionalField(item, "rate", ctx, i, "", 0, Infinity, false);
  }
  return "CER " + (100 * edits / count).toFixed(1) + "% (" + edits + "/" + count + ")";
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

// The shipped adapter per task: the first id of each group in scripts/bench/run.mjs.
export const SHIPPED = { voice: "kokoro", transcribe: "moonshine", cutout: "ormbg", cleanup: "rnnoise" };
const COSTS = [["first_ms", "firstMs", "ms"], ["repeat_ms", "medianMs", "ms"], ["cold_bytes", "coldBytes", "bytes"], ["rss_delta_mib", "deltaMiB", "mib"]];
const band = name => String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "case";

// Named metrics for one benchmark row, in the units the budgets use (rates as ratios).
export function benchMetrics(row) {
  quality(row); // validates the scores
  const { task, scores } = row, out = [];
  const add = (metric, value, unit, better) => out.push({ metric, value, unit, better });
  const pooled = items => items.reduce((a, s) => a + s.edits, 0) / items.reduce((a, s) => a + s.count, 0);
  if (task === "voice") add("wer", pooled(scores.map(s => s.wer)), "ratio", "lower");
  if (task === "ocr") add("cer", pooled(scores), "ratio", "lower");
  if (task === "transcribe") for (const s of scores) add("wer_" + band(s.name), s.rate, "ratio", "lower");
  if (task === "cleanup") for (const s of scores) add("aligned_gain_db_" + band(s.name), s.alignedGainDb, "db", "higher");
  if (task === "cutout") {
    add("iou", scores.reduce((a, s) => a + s.iou, 0) / scores.length, "ratio", "higher");
    add("alpha_mae", scores.reduce((a, s) => a + s.alphaMAE, 0) / scores.length, "ratio", "lower");
  }
  for (const [metric, field, unit] of COSTS) add(metric, Number.isFinite(row[field]) ? row[field] : null, unit, "lower");
  return out;
}

const group = (task, m) => ({ key: `bench.${task}|${m.metric}`, check: "bench." + task, tool: null, metric: m.metric, unit: m.unit,
  better: m.better, n: 1, values: m.value === null ? [] : [m.value], median: m.value, sigma: null, threshold: null, verdict: "info" });

// Check every row against the shipped adapter of its task. The shipped row is held to the
// budget limits only. A candidate must also cut first time, repeat time or cold bytes by
// SWAP_MIN_GAIN. Returns rows shaped like score compare rows, plus task and id.
export function checkBudgets(report, budgets, shipped = SHIPPED) {
  if (!isRecord(report) || !Array.isArray(report.results) || !report.results.length) throw Error("Invalid or empty benchmark results");
  const rows = [];
  for (const row of report.results) {
    if (!isRecord(row) || row.error) throw Error(`Benchmark row ${row?.id ?? "?"} failed or is invalid`);
    const base = report.results.find(r => r.task === row.task && r.id === shipped[row.task]);
    const head = benchMetrics(row), baseMetrics = base ? benchMetrics(base) : head;
    for (const m of head) {
      const b = baseMetrics.find(x => x.metric === m.metric);
      const r = compareGroup(b && group(row.task, b), group(row.task, m), budgets, null, "swap");
      if (!FAILING.has(r.status) && base === row) r.reason = "";
      if (!FAILING.has(r.status) && !base) r.reason = "no shipped row; limits only";
      rows.push({ task: row.task, id: row.id, ...r });
    }
    if (base && base !== row) {
      const gains = COSTS.slice(0, 3).map(([metric]) => {
        const x = baseMetrics.find(m => m.metric === metric)?.value, y = head.find(m => m.metric === metric)?.value;
        return x > 0 && y != null ? (x - y) / x : null;
      });
      const best = Math.max(...gains.filter(g => g !== null));
      const ok = best >= SWAP_MIN_GAIN;
      rows.push({ task: row.task, id: row.id, key: `bench.${row.task}|swap_gain`, metric: "swap_gain", unit: "ratio", better: "higher",
        base: null, head: Number.isFinite(best) ? best : null, delta: null, tolerance: null, status: ok ? "improved" : "regressed",
        reason: ok ? "" : `needs ${SWAP_MIN_GAIN * 100}% lower first time, repeat time or cold bytes` });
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

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const args = process.argv.slice(2);
  const budgetArg = args.find(a => a === "--budgets" || a.startsWith("--budgets="));
  const input = args.find(a => !a.startsWith("--")) ?? "dist/bench-" + (process.env.QA_PORT || 8978) + "/results.json";
  const report = JSON.parse(await readFile(input, "utf8"));
  console.log(formatScorecard(report));
  if (budgetArg) {
    const rows = checkBudgets(report, await loadBudgets(budgetArg.split("=")[1] || undefined));
    console.log("\n" + formatBudgets(rows));
    if (rows.some(r => FAILING.has(r.status))) process.exitCode = 1;
  }
}
