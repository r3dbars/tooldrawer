// Score records (scripts/loop/contracts.mjs) from one bench:models result row. The shipped
// adapter writes check "bench.<task>" with the tool's thresholds; a candidate writes
// "bench.<task>.<adapter>" without them, so the two never share a scoreKey. A guard run
// (run.mjs --guard) writes "guard.bench.<task>": quality values only, no gates, no costs.
import { score } from "../loop/contracts.mjs";
import { TOOL_METRICS, SHIPPED, toolOf } from "./tool-metrics.mjs";
import { DOC_QUALITY } from "./scores-docs.mjs";
import { AUDIO_QUALITY } from "./tasks/audio-refs.mjs";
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

const facesPooled = (s) => {
  const faces = s.reduce((t, x) => t + (x.faces ?? 0), 0), covered = s.reduce((t, x) => t + (x.covered ?? 0), 0);
  return { metric: "face_recall", value: faces ? covered / faces : null, unit: "ratio", better: "higher", n: faces };
};

// Quality values per task, from the row's scores array (see scripts/bench/browser.mjs).
const QUALITY = {
  // roundtrip_wer pools the three fixed sentences, as it has since December 2026; each seeded
  // passage gets its own key (scripts/bench/tasks/legacy.mjs voiceCases).
  voice: (s) => [pooled(s.filter((x) => !Number.isInteger(x.seed)).map((x) => x.wer ?? {}), "roundtrip_wer"),
    ...s.filter((x) => Number.isInteger(x.seed)).map((x) => ({ metric: "roundtrip_wer." + key(x.name), value: x.wer?.rate ?? null,
      unit: "ratio", better: "lower", seed: x.seed }))],
  transcribe: (s) => each(s, "wer", "rate", "ratio", "lower"),
  "transcribe-hard": (s) => [...each(s, "wer", "rate", "ratio", "lower"), pooled(s, "wer_hard")],
  // cer pools the fixed invoice at two scales, as before; each seeded page gets its own key.
  ocr: (s) => [pooled(s.filter((x) => !Number.isInteger(x.seed)), "cer"), ...each(s.filter((x) => Number.isInteger(x.seed)), "cer", "rate", "ratio", "lower")],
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
  // empty_cues counts the committed tiers' cues, as before; seeded tiers count their own.
  "translate-subtitles": (s) => {
    const fixed = s.filter((x) => !Number.isInteger(x.seed));
    return [...each(s, "chrf", "chrf", "score", "higher"),
      { metric: "empty_cues", value: fixed.reduce((t, x) => t + (x.empty ?? 0), 0), unit: "count", better: "lower",
        n: fixed.reduce((t, x) => t + (x.cues ?? 0), 0) },
      ...each(s.filter((x) => Number.isInteger(x.seed)), "empty_cues", "empty", "count", "lower")];
  },
  upscale: (s) => [...each(s, "psnr_gain_db", "gainDb", "db", "higher"), ...each(s, "psnr_db", "psnr", "db", "higher")],
  "depth-pop": (s) => each(s, "depth_contrast", "contrast", "ratio", "higher"),
  trace: (s) => [...each(s, "line_f", "f", "ratio", "higher"), ...each(s, "line_precision", "precision", "ratio", "higher"),
    ...each(s, "line_recall", "recall", "ratio", "higher")],
  "split-song": (s) => ["stem", "reconstruction", "drums", "bass", "other", "vocals"].flatMap(
    id => each(s, id + "_snr_db", id + "Db", "db", "higher")),
  "speaker-turns": (s) => each(s, "speaker_accuracy", "accuracy", "ratio", "higher"),
  "clean-contacts": (s) => [...each(s, "pair_f1", "f1", "ratio", "higher"), ...each(s, "pair_precision", "precision", "ratio", "higher"),
    ...each(s, "merge_recall", "recall", "ratio", "higher")],
  "find-screenshot": (s) => [...each(s, "top1_words", "wordsTop1", "ratio", "higher"), ...each(s, "top1_related", "relatedTop1", "ratio", "higher"),
    ...each(s, "mrr_words", "wordsMrr", "ratio", "higher"), ...each(s, "mrr_related", "relatedMrr", "ratio", "higher")],
};
QUALITY["missing-receipts"] = QUALITY.spreadsheet;
// Text tools (scripts/bench/text-quality.mjs).
const agreement = (s) => [...each(s, "ari", "ari", "ratio", "higher"), ...each(s, "v_measure", "vMeasure", "ratio", "higher"),
  ...s.map((x) => ({ metric: "topic_count_error." + key(x.name), value: Math.abs(x.countError ?? NaN), unit: "count", better: "lower", seed: x.seed }))];
Object.assign(QUALITY, {
  compare: (s) => [...each(s, "change_f1", "f1", "ratio", "higher"), ...each(s, "change_precision", "precision", "ratio", "higher"),
    ...each(s, "change_recall", "recall", "ratio", "higher"), ...each(s, "false_changes", "falseChanges", "count", "lower")],
  "client-check": (s) => [...each(s, "name_recall", "recall", "ratio", "higher"), ...each(s, "flag_precision", "precision", "ratio", "higher"),
    ...each(s, "names_listed", "nameRecall", "ratio", "higher"), ...each(s, "false_flags", "falseFlags", "count", "lower")],
  "private-copy": (s) => [...each(s, "span_recall", "recall", "ratio", "higher"), ...each(s, "leaked", "leaked", "count", "lower"),
    ...each(s, "consistency", "consistency", "ratio", "higher"), ...each(s, "replace_precision", "precision", "ratio", "higher")],
  "fit-thread": (s) => [...each(s, "excerpt_recall", "recall", "ratio", "higher"), ...each(s, "excerpt_precision", "precision", "ratio", "higher"),
    ...each(s, "kept_ratio", "keptRatio", "ratio", "none"),
    ...each(s.filter((x) => x.reversalRecall != null), "reversal_recall", "reversalRecall", "ratio", "higher")],
  cluster: agreement,
  feedback: (s) => [...each(s, "quotes_verbatim", "verbatim", "ratio", "higher"), ...each(s, "invented_quotes", "invented", "count", "lower"),
    ...agreement(s)],
  "find-source": (s) => QUALITY["find-screenshot"](s),
});
// Image tools (scripts/bench/image-tasks.mjs).
Object.assign(QUALITY, {
  erase: (s) => [...each(s, "psnr_db", "psnr", "db", "higher"), ...each(s, "psnr_gain_db", "gainDb", "db", "higher"),
    ...each(s, "leak_px", "leak", "count", "lower")],
  dumpling: (s) => [...each(s, "field_accuracy", "fieldAccuracy", "ratio", "higher"), ...each(s, "eye_accuracy", "eyeAccuracy", "ratio", "higher"),
    ...each(s, "mouth_accuracy", "mouthAccuracy", "ratio", "higher"), ...each(s, "faces_found", "found", "ratio", "higher")],
  "product-photos": (s) => [...each(s, "iou", "iou", "ratio", "higher"), ...each(s, "boundary_f", "boundaryF", "ratio", "higher"),
    ...each(s, "product_found", "found", "ratio", "higher"),
    ...each(s, "center_offset_px", "offsetPx", "px", "lower"), ...each(s, "fill_error", "fillError", "ratio", "lower"),
    ...each(s, "white_share", "whiteShare", "ratio", "higher")],
  attention: (s) => [...each(s, "hit_rate", "hitRate", "ratio", "higher"), ...each(s, "place_rate", "placeRate", "ratio", "higher"),
    ...each(s, "nss", "nss", "score", "higher"), ...each(s, "auc", "auc", "ratio", "higher")],
  grab: (s) => [...each(s, "iou", "iou", "ratio", "higher"), ...each(s, "boundary_f", "boundaryF", "ratio", "higher"),
    ...each(s, "hit_rate", "hitRate", "ratio", "higher"), ...each(s, "min_iou", "minIou", "ratio", "higher")],
  whiteboard: (s) => [...each(s, "corner_mean_px", "cornerMeanPx", "px", "lower"), ...each(s, "corner_max_px", "cornerMaxPx", "px", "lower"),
    ...each(s, "ink_f", "inkF", "ratio", "higher"), ...each(s, "paper_spread", "paperSpread", "score", "lower")],
  takes: (s) => [...each(s, "take_f1", "f1", "ratio", "higher"), ...each(s, "take_precision", "precision", "ratio", "higher"),
    ...each(s, "take_recall", "recall", "ratio", "higher"), ...each(s, "boundary_s", "boundaryS", "s", "lower"),
    ...each(s, "frame_recall", "frameRecall", "ratio", "higher"), ...each(s, "frame_precision", "framePrecision", "ratio", "higher")],
});
QUALITY["takes-camera"] = QUALITY.takes;
Object.assign(QUALITY, DOC_QUALITY);
Object.assign(QUALITY, AUDIO_QUALITY);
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
