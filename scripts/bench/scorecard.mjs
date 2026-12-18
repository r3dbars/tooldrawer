// Regenerate the table without touching the network or reloading a model.
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Tool quality tasks: one short summary per case, "case value / case value".
const pct = v => (100 * v).toFixed(1) + "%";
const TOOL_TASKS = {
  caption: ["Word p95 ms", s => (s.p95Ms == null ? "—" : Math.round(s.p95Ms)) + " (match " + pct(s.matchRate) + ")"],
  spreadsheet: ["Cell F1", s => pct(s.f1) + " (exact rows " + pct(s.exactRowRate) + ")"],
  "missing-receipts": ["Field F1", s => pct(s.f1)],
  "blur-faces": ["Faces covered", s => s.covered + "/" + s.faces + " (IoU " + s.iou.toFixed(2) + ")"],
  "translate-subtitles": ["chrF", s => s.chrf.toFixed(1)],
  "transcribe-hard": ["WER", s => pct(s.rate)],
  "cutout-hard": ["IoU", s => s.iou.toFixed(3) + " (boundary F " + s.boundaryF.toFixed(2) + ")"],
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

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const input = process.argv[2] ?? "dist/bench-" + (process.env.QA_PORT || 8978) + "/results.json";
  const report = JSON.parse(await readFile(input, "utf8"));
  console.log(formatScorecard(report));
}
