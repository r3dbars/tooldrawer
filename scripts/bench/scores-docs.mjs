// Score record values for the document, OCR and data tool tasks, by task, from a bench row's
// scores (scripts/bench/tasks/docs.mjs and tasks/youtube.mjs). Merged into QUALITY in scores.mjs.
const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-");
const each = (scores, metric, field, unit, better) =>
  scores.map((s) => ({ metric: metric + "." + key(s.name), value: s[field] ?? null, unit, better, seed: s.seed }));

export const DOC_QUALITY = {
  "searchable-pdf": (s) => [...each(s, "cer", "cer", "ratio", "lower"), ...each(s, "page_count_ok", "pagesOk", "bool", "higher"),
    ...each(s, "word_box_hit", "wordHitRate", "ratio", "higher"), ...each(s, "word_box_iou", "meanIoU", "ratio", "higher")],
  "support-ticket": (s) => [...each(s, "field_f1", "fieldF1", "ratio", "higher"), ...each(s, "step_recall", "stepRecall", "ratio", "higher"),
    ...each(s, "order_accuracy", "orderAccuracy", "ratio", "higher"), ...each(s, "error_precision", "errorPrecision", "ratio", "higher"),
    ...each(s, "error_recall", "errorRecall", "ratio", "higher"), ...each(s, "mask_recall", "maskRecall", "ratio", "higher")],
  "compare-estimates": (s) => [...each(s, "item_f1", "itemF1", "ratio", "higher"), ...each(s, "item_precision", "itemPrecision", "ratio", "higher"),
    ...each(s, "item_recall", "itemRecall", "ratio", "higher"), ...each(s, "left_out_f1", "leftF1", "ratio", "higher"),
    ...each(s, "left_out_precision", "leftPrecision", "ratio", "higher"), ...each(s, "left_out_recall", "leftRecall", "ratio", "higher")],
  handwriting: (s) => [...each(s, "cer", "cer", "ratio", "lower"), ...each(s, "wer", "wer", "ratio", "lower")],
  "fill-forms": (s) => [...each(s, "field_match", "fieldMatch", "ratio", "higher"), ...each(s, "values_exact", "exactRate", "ratio", "higher"),
    ...each(s, "reuse_recall", "reuseRecall", "ratio", "higher"), ...each(s, "merge_precision", "mergePrecision", "ratio", "higher"),
    ...each(s, "untouched", "untouched", "ratio", "higher")],
  charts: (s) => [...each(s, "box_f1", "f1", "ratio", "higher"), ...each(s, "box_precision", "precision", "ratio", "higher"),
    ...each(s, "box_recall", "recall", "ratio", "higher"), ...each(s, "box_iou", "meanIoU", "ratio", "higher"),
    ...each(s, "whole_figure", "wholeRate", "ratio", "higher")],
  redact: (s) => [...each(s, "span_recall", "spanRecall", "ratio", "higher"), ...each(s, "word_precision", "wordPrecision", "ratio", "higher"),
    ...each(s, "legible_spans", "legible", "count", "lower"), ...each(s, "export_clean", "exportClean", "bool", "higher")],
  youtube: (s) => [...each(s, "cue_match", "matchRate", "ratio", "higher"), ...each(s, "cue_text_match", "textMatchRate", "ratio", "higher"),
    ...each(s, "cue_exact", "exactRate", "ratio", "higher"),
    ...each(s, "start_mae_ms", "startMaeMs", "ms", "lower"), ...each(s, "transcript_wer", "wer", "ratio", "lower"),
    ...s.map((x) => ({ metric: "stamp_error_ms." + key(x.name), value: x.stampErrorS == null ? null : x.stampErrorS * 1000, unit: "ms", better: "lower", seed: x.seed })),
    ...each(s, "extra_cues", "extra", "count", "lower")],
};
