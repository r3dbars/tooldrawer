// Score records (scripts/loop/contracts.mjs) from one bench:models result row. The shipped
// adapter writes check "bench.<task>" with the tool's thresholds; a candidate writes
// "bench.<task>.<adapter>" without them, so the two never share a scoreKey. A guard run
// (run.mjs --guard) writes "guard.bench.<task>": quality values only, no gates, no costs.
import { score } from "../loop/contracts.mjs";
import { TOOL_METRICS, SHIPPED, toolOf } from "./tool-metrics.mjs";

const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-");
const avg = (list, f) => (list.length ? list.reduce((t, s) => t + f(s), 0) / list.length : null);
const each = (scores, metric, field, unit, better) =>
  scores.map((s) => ({ metric: metric + "." + key(s.name), value: s[field] ?? null, unit, better, seed: s.seed }));
const pooled = (scores, metric, unit = "ratio") => {
  const edits = scores.reduce((t, s) => t + (s.edits ?? 0), 0), count = scores.reduce((t, s) => t + (s.count ?? 0), 0);
  return { metric, value: count ? edits / count : null, unit, better: "lower", n: count };
};

const facesPooled = (s) => {
  const faces = s.reduce((t, x) => t + (x.faces ?? 0), 0), covered = s.reduce((t, x) => t + (x.covered ?? 0), 0);
  return { metric: "face_recall", value: faces ? covered / faces : null, unit: "ratio", better: "higher", n: faces };
};

// Quality values per task, from the row's scores array (see scripts/bench/browser.mjs).
const QUALITY = {
  voice: (s) => [pooled(s.map((x) => x.wer ?? {}), "roundtrip_wer")],
  transcribe: (s) => each(s, "wer", "rate", "ratio", "lower"),
  "transcribe-hard": (s) => [...each(s, "wer", "rate", "ratio", "lower"), pooled(s, "wer_hard")],
  ocr: (s) => [pooled(s, "cer")],
  cutout: (s) => [
    { metric: "iou", value: avg(s, (x) => x.iou), unit: "ratio", better: "higher", n: s.length },
    { metric: "alpha_mae", value: avg(s, (x) => x.alphaMAE), unit: "ratio", better: "lower", n: s.length },
  ],
  "cutout-hard": (s) => [...each(s, "iou", "iou", "ratio", "higher"), ...each(s, "alpha_mae", "alphaMAE", "ratio", "lower"),
    ...each(s, "boundary_f", "boundaryF", "ratio", "higher"), ...each(s, "false_holes", "falseHoles", "count", "lower")],
  cleanup: (s) => each(s, "aligned_gain_db", "alignedGainDb", "db", "higher"),
  caption: (s) => [...each(s, "word_match", "matchRate", "ratio", "higher"), ...each(s, "word_mean_ms", "meanMs", "ms", "lower"),
    ...each(s, "word_p95_ms", "p95Ms", "ms", "lower"), ...each(s, "word_start_p95_ms", "startP95Ms", "ms", "lower"),
    ...each(s, "word_end_p95_ms", "endP95Ms", "ms", "lower")],
  spreadsheet: (s) => [...each(s, "cell_f1", "f1", "ratio", "higher"), ...each(s, "cell_precision", "precision", "ratio", "higher"),
    ...each(s, "cell_recall", "recall", "ratio", "higher"), ...each(s, "exact_rows", "exactRowRate", "ratio", "higher")],
  // Masks are padded boxes by design, so a boundary score against the face outline means nothing here.
  "blur-faces": (s) => [...each(s, "face_recall", "faceRecall", "ratio", "higher"), ...each(s, "iou", "iou", "ratio", "higher"),
    facesPooled(s)],
  "translate-subtitles": (s) => [...each(s, "chrf", "chrf", "score", "higher"),
    { metric: "empty_cues", value: s.reduce((t, x) => t + (x.empty ?? 0), 0), unit: "count", better: "lower",
      n: s.reduce((t, x) => t + (x.cues ?? 0), 0) }],
  upscale: (s) => [...each(s, "psnr_gain_db", "gainDb", "db", "higher"), ...each(s, "psnr_db", "psnr", "db", "higher")],
  trace: (s) => [...each(s, "line_f", "f", "ratio", "higher"), ...each(s, "line_precision", "precision", "ratio", "higher"),
    ...each(s, "line_recall", "recall", "ratio", "higher")],
  "speaker-turns": (s) => each(s, "speaker_accuracy", "accuracy", "ratio", "higher"),
  "clean-contacts": (s) => [...each(s, "pair_f1", "f1", "ratio", "higher"), ...each(s, "pair_precision", "precision", "ratio", "higher"),
    ...each(s, "merge_recall", "recall", "ratio", "higher")],
  "find-screenshot": (s) => [...each(s, "top1_words", "wordsTop1", "ratio", "higher"), ...each(s, "top1_related", "relatedTop1", "ratio", "higher"),
    ...each(s, "mrr_words", "wordsMrr", "ratio", "higher"), ...each(s, "mrr_related", "relatedMrr", "ratio", "higher")],
};
QUALITY["missing-receipts"] = QUALITY.spreadsheet;

export function benchScores(row, { run_id, git, at } = {}) {
  const shipped = SHIPPED[row.task] === row.id;
  const tool = toolOf(row.task);
  if (row.guard && !shipped) throw Error("A guard run measures the shipped adapter only");
  const check = (row.guard ? "guard." : "") + "bench." + row.task + (shipped ? "" : "." + key(row.id));
  const thresholds = (shipped && !row.guard && TOOL_METRICS[tool]?.thresholds?.[row.task]) || {};
  const base = { check, tool, ...(run_id && { run_id }), ...(git && { git }), ...(at && { at }) };
  const values = row.error || !Array.isArray(row.scores) ? [] : (QUALITY[row.task]?.(row.scores) ?? []);
  const seen = new Set(values.map((v) => v.metric));
  // A gate whose metric is missing (a failed row or case) is recorded as not measured.
  for (const metric of Object.keys(thresholds))
    if (!seen.has(metric)) values.push({ metric, value: null, unit: "ratio", better: "none" });
  const cost = row.error || row.guard ? [] : [
    { metric: "first_ms", value: row.firstMs ?? null, unit: "ms", better: "lower" },
    { metric: "repeat_ms", value: row.medianMs ?? null, unit: "ms", better: "lower" },
    { metric: "cold_bytes", value: row.coldBytes ?? null, unit: "bytes", better: "lower" },
  ];
  return [
    score({ ...base, metric: "completed", value: row.error ? 0 : 1, unit: "bool", better: "higher", threshold: { op: ">=", value: 1 } }),
    ...[...values, ...cost].map(({ metric, value, unit, better, n, seed }) => score({
      ...base, metric, unit, better, n: Number.isInteger(n) ? n : row.scores?.length, ...(Number.isInteger(seed) && { seed }),
      value: Number.isFinite(value) ? value : null, threshold: thresholds[metric],
    })),
  ];
}
