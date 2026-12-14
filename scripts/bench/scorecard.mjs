// Regenerate the table without touching the network or reloading a model.
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const TASKS = new Set(["cleanup", "cutout", "transcribe", "voice", "ocr"]);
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

function finiteNumber(value, field, context, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw Error(`Invalid ${field} in ${context}: expected finite number, got ${describe(value)}`);
  }
  if (integer && !Number.isInteger(value)) {
    throw Error(`Invalid ${field} in ${context}: expected integer, got ${value}`);
  }
  if (value < min || value > max) {
    throw Error(`Out-of-range ${field} in ${context}: ${value}`);
  }
  return value;
}

function scoreField(entry, key, context, opts) {
  if (!isRecord(entry) || !Object.hasOwn(entry, key)) {
    throw Error(`Missing ${key} in ${context}`);
  }
  return finiteNumber(entry[key], key, context, opts);
}

function optionalField(entry, key, context, opts) {
  if (Object.hasOwn(entry, key) && entry[key] !== undefined) {
    finiteNumber(entry[key], key, context, opts);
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
  for (const [i, entry] of scores.entries()) {
    if (!isRecord(entry)) throw Error(`Invalid score entry [${i}] in ${ctx}`);
  }

  if (task === "cleanup") {
    const gains = scores.map((s, i) => scoreField(s, "alignedGainDb", `${ctx} scores[${i}]`).toFixed(1));
    return "Aligned gain " + gains.join(" / ") + " dB";
  }

  if (task === "cutout") {
    let iouSum = 0;
    let maeSum = 0;
    for (const [i, s] of scores.entries()) {
      const c = `${ctx} scores[${i}]`;
      iouSum += scoreField(s, "iou", c, { min: 0, max: 1 });
      maeSum += scoreField(s, "alphaMAE", c, { min: 0, max: 1 });
    }
    return "IoU " + (iouSum / scores.length).toFixed(3) + ", MAE " + (maeSum / scores.length).toFixed(4);
  }

  if (task === "transcribe") {
    const rates = scores.map((s, i) => {
      const c = `${ctx} scores[${i}]`;
      optionalField(s, "edits", c, { min: 0, integer: true });
      optionalField(s, "count", c, { min: 1, integer: true });
      return (scoreField(s, "rate", c, { min: 0 }) * 100).toFixed(1);
    });
    return "WER " + rates.join(" / ") + "%";
  }

  const items = task === "voice"
    ? scores.map((s, i) => {
        if (!Object.hasOwn(s, "wer") || !isRecord(s.wer)) {
          throw Error(`Missing Voice grading pass in ${ctx} scores[${i}]`);
        }
        return s.wer;
      })
    : scores;

  let edits = 0;
  let count = 0;
  for (const [i, item] of items.entries()) {
    const c = `${ctx} scores[${i}]${task === "voice" ? ".wer" : ""}`;
    edits += scoreField(item, "edits", c, { min: 0, integer: true });
    count += scoreField(item, "count", c, { min: 1, integer: true });
    optionalField(item, "rate", c, { min: 0 });
  }
  return (task === "voice" ? "Round-trip WER " : "CER ") +
    (100 * edits / count).toFixed(1) + "% (" + edits + "/" + count + ")";
}

function roundMetric(value, field, context, opts) {
  if (value == null) return "—";
  return Math.round(finiteNumber(value, field, context, opts));
}

function coldBytesCell(value, context) {
  if (value == null) return "—";
  return finiteNumber(value, "coldBytes", context, { min: 0 });
}

export function formatScorecard(report) {
  if (!isRecord(report) || !Array.isArray(report.results) || !report.results.length) {
    throw Error("Invalid or empty benchmark results");
  }
  const lines = [...HEADER];
  for (const [i, row] of report.results.entries()) {
    if (!isRecord(row)) throw Error(`Invalid benchmark row at index ${i}`);
    if (row.error) {
      const id = typeof row.id === "string" && row.id.trim() ? row.id : `row[${i}]`;
      throw Error(id + " failed: " + row.error);
    }
    if (typeof row.id !== "string" || !row.id.trim() || /[|\r\n]/.test(row.id)) {
      throw Error(`Invalid adapter id at row ${i}`);
    }
    const ctx = `${typeof row.task === "string" ? row.task : "unknown"}/${row.id}`;
    const q = quality(row);
    const cells = [
      row.task,
      row.id,
      coldBytesCell(row.coldBytes, ctx),
      roundMetric(row.firstMs, "firstMs", ctx, { min: 0 }),
      roundMetric(row.medianMs, "medianMs", ctx, { min: 0 }),
      roundMetric(row.deltaMiB, "deltaMiB", ctx),
      q,
    ];
    lines.push("| " + cells.join(" | ") + " |");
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
