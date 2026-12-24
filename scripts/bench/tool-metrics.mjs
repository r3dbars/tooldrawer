// Which tools have a continuous quality metric, where its reference fixture lives and which
// threshold the shipped model must keep. `npm run bench:models -- --run <task>` measures them;
// scores.mjs turns each result into score records (docs/agent-loop.md).
//
// Each entry:
//   tasks      bench tasks (GROUPS below) that measure this tool
//   reference  the generator or small JSON the fixture is built from
//   thresholds proposed gates for the shipped model, by task and then metric name (see scores.mjs)
//   info       a reason the metric is reported without a gate
//   todo       set by `npm run new-tool`: tests/tool-quality.test.mjs fails until it is filled
//
// Thresholds were set from the shipped model's December 18, 2026 run with some headroom (see
// docs/model-benchmarks.md#tool-quality-metrics). Move one only with a new measured run.

export const TOOL_METRICS = {
  "add-captions": {
    tasks: ["add-captions"], reference: "scripts/bench/references/add-captions.json",
    thresholds: { "add-captions": {
      "transcript_wer.clean": { op: "<=", value: 0.1 },
      "phrase_edge_ms.clean": { op: "<=", value: 120 },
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
    // false_holes counts holes cut through the subject (enclosedHoles in quality.mjs): the cartoon
    // dog's dark eyes and nose must stay solid. OR-MBG keeps them; BiRefNet lite opens all three.
    // On a backdrop as dark as the eyes (pet-dark) OR-MBG alone opens both eyes; the app's
    // second opinion (IS-Net, cutout-holes.js) must close them.
    thresholds: {
      cutout: { iou: { op: ">=", value: 0.95 } },
      "cutout-hard": { "boundary_f.hair": { op: ">=", value: 0.95 }, "iou.hair-busy": { op: ">=", value: 0.8 },
        "false_holes.pet-flat": { op: "<=", value: 0 }, "false_holes.pet-dark": { op: "<=", value: 0 } },
    },
  },
  upscale: {
    tasks: ["upscale"], reference: "scripts/bench/references.mjs",
    // Measured at the panel's default Detail: +1.16 dB over the smooth enlargement on text,
    // +1.18 dB on shapes (25.4 and 31.3 dB PSNR).
    thresholds: { upscale: {
      "psnr_gain_db.text": { op: ">=", value: 1 },
      "psnr_gain_db.shapes": { op: ">=", value: 1 },
    } },
  },
  "edit-video": {
    tasks: ["edit-video"], reference: "scripts/bench/references/edit-video.json",
    thresholds: { "edit-video": {
      "filler_recall.clean": { op: ">=", value: 1 },
      "pause_recall.clean": { op: ">=", value: 1 },
      "speech_cut_ms.clean": { op: "<=", value: 60 },
      "phrase_removed.clean": { op: ">=", value: 0.9 },
      "kept_wer.clean": { op: "<=", value: 0.1 },
      "false_cuts.leave-alone": { op: "<=", value: 0 },
      "speech_cut_ms.leave-alone": { op: "<=", value: 60 },
    } },
  },
  // Measures the planner only, on made-up face boxes and speaker scores. It says nothing about
  // how well the models find faces or speakers. Measured: the speaker's whole face is shown 100%
  // of the time in the clean and walking talks and 96.4% in the hard one, with no false cut.
  "reframe-video": {
    tasks: ["reframe-video"], reference: "scripts/bench/references/reframe-video.json",
    thresholds: { "reframe-video": {
      "speaker_shown.clean": { op: ">=", value: 0.98 },
      "speaker_shown.hard": { op: ">=", value: 0.9 },
      "speaker_shown.walk": { op: ">=", value: 0.97 },
      "false_cuts.clean": { op: "<=", value: 0 },
      "false_cuts.hard": { op: "<=", value: 1 },
      "cut_late_ms.clean": { op: "<=", value: 100 },
      "cut_late_ms.hard": { op: "<=", value: 300 },
    } },
  },
  // Earlier tasks: thresholds from the proposed swap gates and the December 11 and 17 runs.
  // Text to Speech through the app's engine worker and compact Kokoro, graded by the app's
  // Moonshine. Measured round-trip WER: the three fixed sentences 0; a seeded everyday passage 0;
  // a seeded passage of long sentences with dates, money, times, abbreviations and names 5.6% in
  // the default voice and 4.7% in George ("Rd." read as letters, a name misheard).
  voice: { tasks: ["voice"], reference: "scripts/bench/references-legacy.mjs", thresholds: { voice: {
    roundtrip_wer: { op: "<=", value: 0.05 },
    "roundtrip_wer.everyday": { op: "<=", value: 0.05 },
    "roundtrip_wer.hard": { op: "<=", value: 0.1 },
    "roundtrip_wer.hard-second-voice": { op: "<=", value: 0.1 },
  } } },
  // The cleanup cases are the shipped story sample under white noise from NOISE_SEED (metrics.mjs).
  "clean-audio": { tasks: ["cleanup"], reference: "scripts/bench/metrics.mjs", thresholds: { cleanup: { "aligned_gain_db.0db": { op: ">=", value: 3 } } } },
  "find-moments": {
    tasks: ["find-moments"], reference: "scripts/bench/references/find-moments.json",
    thresholds: { "find-moments": {
      "precision_at_1.synthetic": { op: ">=", value: 0.9 },
      "precision_at_3.interview": { op: ">=", value: 0.9 },
    } },
  },
  "identify-speakers": {
    tasks: ["identify-speakers"], reference: "scripts/bench/references/identify-speakers.json",
    thresholds: { "identify-speakers": {
      "der_250ms.two_speaker": { op: "<=", value: 0.05 },
      "der_250ms.three_speaker": { op: "<=", value: 0.05 },
    } },
  },
  "remove-music": {
    tasks: ["remove-music"], reference: "scripts/bench/references/remove-music.json",
    thresholds: { "remove-music": {
      "vocal_sisdr_db.0db": { op: ">=", value: 16 },
      "music_suppression_db.pauses": { op: ">=", value: 40 },
    } },
  },
};

// Tools with only pass/fail sample checks so far. Shrink this list; never grow it: a new tool
// gets a TOOL_METRICS entry from `npm run new-tool` instead.
export const PENDING = [
];

// Every bench task and the adapters it compares. The first is the one the task's tool ships.
export const GROUPS = {
  voice: ["kokoro", "kitten", "kitten08"],
  transcribe: ["moonshine", "whisper"],
  cutout: ["ormbg", "modnet"],
  cleanup: ["rnnoise", "jitsi"],
  "transcribe-hard": ["moonshine", "whisper"],
  "cutout-hard": ["ormbg", "modnet"],
  upscale: ["espcn"],
  "add-captions": ["cohere-words"],
  "edit-video": ["cohere-nano"],
  "reframe-video": ["framing-planner"],
  "find-moments": ["tinyclip-40m-32"],
  "identify-speakers": ["nemotron-3-diarization"],
  "remove-music": ["scnet"],
};
export const SHIPPED = Object.fromEntries(Object.entries(GROUPS).map(([task, [shipped]]) => [task, shipped]));

// The tool a task's scores belong to.
export function toolOf(task) {
  for (const [tool, entry] of Object.entries(TOOL_METRICS)) if (entry.tasks?.includes(task)) return tool;
  return null;
}
