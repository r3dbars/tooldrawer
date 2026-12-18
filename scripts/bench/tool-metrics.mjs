// Which tools have a continuous quality metric, where its reference fixture lives and which
// threshold the shipped model must keep. `npm run bench:models -- --run <task>` measures them;
// scores.mjs turns each result into score records (docs/agent-loop.md).
//
// Each entry:
//   tasks      bench tasks in scripts/bench/run.mjs that measure this tool
//   reference  the generator or small JSON the fixture is built from
//   thresholds proposed gates for the shipped model, by task and then metric name (see scores.mjs)
//   same       another tool whose bench covers this one (same model and output path)
//   info       a reason the metric is reported without a gate
//   todo       set by `npm run new-tool`: tests/tool-metrics.test.mjs fails until it is filled
//
// Thresholds were set from the shipped model's December 18, 2026 run with some headroom (see
// docs/model-benchmarks.md#tool-quality-metrics). Move one only with a new measured run.
export const TOOL_METRICS = {
  caption: {
    tasks: ["caption"], reference: "scripts/bench/references.mjs",
    // Measured: 87% of words found, mean 171 ms clean and 190 ms at 10 dB. Whisper's spans run
    // edge to edge, so they absorb the pauses between words.
    thresholds: { caption: {
      "word_match.clean": { op: ">=", value: 0.8 },
      "word_mean_ms.clean": { op: "<=", value: 250 },
      "word_mean_ms.10db": { op: "<=", value: 270 },
    } },
  },
  clip: { same: "caption" },
  bleep: { same: "caption" },
  "edit-audio": { same: "caption" },
  spreadsheet: {
    tasks: ["spreadsheet"], reference: "scripts/bench/references.mjs",
    // Measured cell F1: clean 1.00, dense 0.83 (Fast 0.78).
    thresholds: { spreadsheet: {
      "cell_f1.clean": { op: ">=", value: 0.95 },
      "cell_f1.dense": { op: ">=", value: 0.75 },
    } },
  },
  "missing-receipts": {
    tasks: ["missing-receipts"], reference: "scripts/bench/references.mjs",
    // Measured field F1: clean 1.00, small and grainy 0.52 (Fast 0.96). The small tier has no
    // gate yet: it is where a better recognizer would show.
    thresholds: { "missing-receipts": {
      "cell_f1.clean": { op: ">=", value: 0.95 },
    } },
  },
  "blur-faces": {
    tasks: ["blur-faces"], reference: "scripts/bench/references.mjs",
    // Measured faces covered: one 1/1, group 2/4, small and tilted 0/6. The short-range detector
    // misses faces under about 190 px here; the gates only stop it getting worse.
    thresholds: { "blur-faces": {
      "face_recall.one": { op: ">=", value: 1 },
      "face_recall.group": { op: ">=", value: 0.5 },
    } },
  },
  "translate-subtitles": {
    tasks: ["translate-subtitles"], reference: "scripts/bench/references/translate-es-en.json",
    // Measured chrF: everyday 83.9, hard 75.5.
    thresholds: { "translate-subtitles": {
      "chrf.everyday": { op: ">=", value: 80 },
      "chrf.hard": { op: ">=", value: 70 },
    } },
  },
  transcribe: {
    tasks: ["transcribe", "transcribe-hard"], reference: "scripts/bench/references.mjs",
    // Measured WER: clean 0%; harder tier 13.9% (two voices, 5 dB), 72.2% (babble) and 141.7%
    // (small voices, 0 dB, repetition loops), 75.0% pooled.
    thresholds: {
      transcribe: { "wer.clean": { op: "<=", value: 0.05 } },
      "transcribe-hard": { "wer.two-voices-5db": { op: "<=", value: 0.2 }, wer_hard: { op: "<=", value: 0.85 } },
    },
  },
  cutout: {
    tasks: ["cutout", "cutout-hard"], reference: "scripts/bench/references.mjs",
    // Measured: hair IoU 0.989 and boundary F 1.00 on plain ground; 0.840 and 0.70 on a busy one.
    thresholds: {
      cutout: { iou: { op: ">=", value: 0.95 } },
      "cutout-hard": { "boundary_f.hair": { op: ">=", value: 0.95 }, "iou.hair-busy": { op: ">=", value: 0.8 } },
    },
  },
  // Earlier tasks: thresholds from the proposed swap gates and the December 11 and 17 runs.
  voice: { tasks: ["voice"], reference: "scripts/bench/fixtures.mjs", thresholds: { voice: { roundtrip_wer: { op: "<=", value: 0.05 } } } },
  "clean-audio": { tasks: ["cleanup"], reference: "scripts/bench/fixtures.mjs", thresholds: { cleanup: { "aligned_gain_db.0db": { op: ">=", value: 3 } } } },
  extract: { tasks: ["ocr"], reference: "scripts/bench/fixtures.mjs", thresholds: { ocr: { cer: { op: "<=", value: 0.05 } } } },
  redact: { same: "extract" },
};

// Tools with only pass/fail sample checks so far. Shrink this list; never grow it: a new tool
// gets a TOOL_METRICS entry from `npm run new-tool` instead.
export const PENDING = [
  "youtube", "audiobook", "trace", "erase", "compare", "client-check", "fit-thread", "dumpling", "upscale",
  "cluster", "find-source", "private-copy", "clip-proof", "support-ticket", "compare-estimates", "speaker-turns",
  "product-photos", "searchable-pdf", "clean-contacts", "feedback", "fill-forms", "find-screenshot", "handwriting",
  "listening-queue", "find-sound", "attention", "charts", "grab", "whiteboard", "takes",
];

// The adapter in scripts/bench/run.mjs that matches what each task's tool ships.
export const SHIPPED = {
  voice: "kokoro", transcribe: "moonshine", ocr: "best-int", cutout: "ormbg", cleanup: "rnnoise",
  caption: "whisper-words", spreadsheet: "best-int", "missing-receipts": "best-int", "blur-faces": "blazeface",
  "translate-subtitles": "opus-mt", "transcribe-hard": "moonshine", "cutout-hard": "ormbg",
};

// The tool a task's scores belong to.
export function toolOf(task) {
  for (const [tool, entry] of Object.entries(TOOL_METRICS)) if (entry.tasks?.includes(task)) return tool;
  return null;
}
