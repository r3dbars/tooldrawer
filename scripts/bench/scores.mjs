// Score records (scripts/loop/contracts.mjs) from one bench:models result row. The shipped
// adapter writes check "bench.<task>" with the tool's thresholds; a candidate writes
// "bench.<task>.<adapter>" without them, so the two never share a scoreKey. A guard run
// (run.mjs --guard) writes "guard.bench.<task>": quality values only, no gates, no costs.
import { score } from "../loop/contracts.mjs";
import { gitRunner } from "../loop/history.mjs";
import { TOOL_METRICS, SHIPPED, toolOf } from "./tool-metrics.mjs";
import { editVideoQuality } from "./tasks/edit-video-refs.mjs";
import { reframeVideoQuality } from "./tasks/reframe-video-refs.mjs";

const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-");
const avg = (list, f) => (list.length ? list.reduce((t, s) => t + f(s), 0) / list.length : null);
const each = (scores, metric, field, unit, better) =>
  scores.map((s) => ({ metric: metric + "." + key(s.name), value: s[field] ?? null, unit, better, seed: s.seed }));
const pooled = (scores, metric, unit = "ratio") => {
  const edits = scores.reduce((t, s) => t + (s.edits ?? 0), 0), count = scores.reduce((t, s) => t + (s.count ?? 0), 0);
  return { metric, value: count ? edits / count : null, unit, better: "lower", n: count };
};

// Quality values per task, from the row's scores array (see scripts/bench/browser.mjs).
export const QUALITY = {
  // roundtrip_wer pools the three fixed sentences, as it has since December 2026; each seeded
  // passage gets its own key (scripts/bench/tasks/legacy.mjs voiceCases).
  voice: (s) => [pooled(s.filter((x) => !Number.isInteger(x.seed)).map((x) => x.wer ?? {}), "roundtrip_wer"),
    ...s.filter((x) => Number.isInteger(x.seed)).map((x) => ({ metric: "roundtrip_wer." + key(x.name), value: x.wer?.rate ?? null,
      unit: "ratio", better: "lower", seed: x.seed }))],
  transcribe: (s) => each(s, "wer", "rate", "ratio", "lower"),
  "transcribe-hard": (s) => [...each(s, "wer", "rate", "ratio", "lower"), pooled(s, "wer_hard")],
  cutout: (s) => [
    { metric: "iou", value: avg(s, (x) => x.iou), unit: "ratio", better: "higher", n: s.length },
    { metric: "alpha_mae", value: avg(s, (x) => x.alphaMAE), unit: "ratio", better: "lower", n: s.length },
  ],
  "cutout-hard": (s) => [...each(s, "iou", "iou", "ratio", "higher"), ...each(s, "alpha_mae", "alphaMAE", "ratio", "lower"),
    ...each(s, "boundary_f", "boundaryF", "ratio", "higher"), ...each(s, "false_holes", "falseHoles", "count", "lower")],
  cleanup: (s) => each(s, "aligned_gain_db", "alignedGainDb", "db", "higher"),
  upscale: (s) => [...each(s, "psnr_gain_db", "gainDb", "db", "higher"), ...each(s, "psnr_db", "psnr", "db", "higher")],
};
QUALITY["add-captions"] = editVideoQuality;
QUALITY["edit-video"] = editVideoQuality;
QUALITY["reframe-video"] = reframeVideoQuality;
QUALITY["find-moments"] = (s) => [
  ...each(s, "precision_at_1", "precisionAt1", "ratio", "higher"),
  ...each(s, "precision_at_3", "precisionAt3", "ratio", "higher"),
];
QUALITY["identify-speakers"] = (s) => [
  ...each(s, "der_250ms", "der250ms", "ratio", "lower"),
  ...each(s, "speaker_count_error", "speakerCountError", "count", "lower"),
];
QUALITY["remove-music"] = (s) => [
  ...each(s, "vocal_sisdr_db", "vocalSisdrDb", "db", "higher"),
  ...each(s, "music_suppression_db", "musicSuppressionDb", "db", "higher"),
];

// A later score:collect reads the saved report independently of the gate writer.
// Once the checkout changes, every subsequent snapshot of this run stays dirty.
export function benchCheckpoint(report, git = gitRunner()) {
  report.dirty ||= git("rev-parse", "HEAD") !== report.head || !!git("status", "--porcelain");
  return { commit: report.head, dirty: report.dirty };
}

export function benchScores(row, { run_id, git, at } = {}) {
  const shipped = SHIPPED[row.task] === row.id;
  const tool = toolOf(row.task);
  if (row.guard && !shipped) throw Error("A guard run measures the shipped adapter only");
  const check = (row.guard ? "guard." : "") + "bench." + row.task + (shipped ? "" : "." + key(row.id));
  const thresholds = (shipped && !row.guard && TOOL_METRICS[tool]?.thresholds?.[row.task]) || {};
  const base = { check, tool, ...(run_id && { run_id }), ...(git && { git }), ...(at && { at }) };
  const values = row.error || !Array.isArray(row.scores) ? [] : (QUALITY[row.task]?.(row.scores) ?? []);
  const seen = new Set(values.map((v) => v.metric));
  // A gate whose metric is missing or not a number. On a failed row it is not measured (skip),
  // since `completed` already fails. On a row that finished it fails: a gate with no value is not met.
  for (const metric of Object.keys(thresholds))
    if (!seen.has(metric)) values.push({ metric, value: null, unit: "ratio", better: "none" });
  const missing = row.error ? "skip" : "fail";
  const cost = row.error || row.guard ? [] : [
    { metric: "first_ms", value: row.firstMs ?? null, unit: "ms", better: "lower" },
    { metric: "repeat_ms", value: row.medianMs ?? null, unit: "ms", better: "lower" },
    { metric: "cold_bytes", value: row.coldBytes ?? null, unit: "bytes", better: "lower" },
  ];
  return [
    score({ ...base, metric: "completed", value: row.error ? 0 : 1, unit: "bool", better: "higher", threshold: { op: ">=", value: 1 } }),
    ...[...values, ...cost].map(({ metric, value, unit, better, n, seed }) => score({
      ...base, metric, unit, better, n: Number.isInteger(n) ? n : row.scores?.length, ...(Number.isInteger(seed) && { seed }),
      value: Number.isFinite(value) ? value : null, threshold: thresholds[metric], missing,
    })),
  ];
}
