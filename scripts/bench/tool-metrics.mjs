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
const DOCS = "scripts/bench/references-docs.mjs";

export const TOOL_METRICS = {
  "split-song": {
    tasks: ["split-song"], reference: "scripts/bench/references/split-song.json",
    // Five identical CPU runs at c5f223ae. Round down to 0.01 dB per stem and mix.
    thresholds: { "split-song": {
      "stem_snr_db.synthetic-groove": { op: ">=", value: 10.29 },
      "stem_snr_db.crowded": { op: ">=", value: 4.07 },
      "reconstruction_snr_db.synthetic-groove": { op: ">=", value: 28.1 },
      "reconstruction_snr_db.crowded": { op: ">=", value: 32.55 },
      "drums_snr_db.synthetic-groove": { op: ">=", value: 15.35 },
      "drums_snr_db.crowded": { op: ">=", value: 8.98 },
      "bass_snr_db.synthetic-groove": { op: ">=", value: 9.36 },
      "bass_snr_db.crowded": { op: ">=", value: 2.19 },
      "other_snr_db.synthetic-groove": { op: ">=", value: 3.32 },
      "other_snr_db.crowded": { op: ">=", value: 0.02 },
      "vocals_snr_db.synthetic-groove": { op: ">=", value: 13.11 },
      "vocals_snr_db.crowded": { op: ">=", value: 5.07 },
    } },
  },
  "depth-pop": {
    tasks: ["depth-pop"], reference: "scripts/bench/references/depth-pop.json",
    // Five identical CPU runs at c5f223ae. Round down to 0.001 contrast.
    thresholds: { "depth-pop": {
      "depth_contrast.foreground-card": { op: ">=", value: 0.867 },
      "depth_contrast.two-planes": { op: ">=", value: 0.671 },
    } },
  },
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
  // Audio tools (scripts/bench/tasks/audio.mjs): each scores its own panel's post-processing.
  // Measured December 18, 2026 (docs/model-benchmarks.md#tool-quality-metrics): five runs at one
  // commit gave the same quality numbers each time. Ratios of a few items move in whole steps,
  // so a gate on one sits at today's count: one more miss fails.
  clip: {
    tasks: ["clip"], reference: "scripts/bench/tasks/audio-refs.mjs",
    // Measured: 2 of 4 quotes found and kept whole clean, 1 of 4 found at 10 dB. Whisper hears
    // "harbor map" as "Tabithmapped" even clean. Edge error with each end of a missed quote
    // counted 1000 ms (2026-12-19, 5 runs at ad6d0c5, σ 0): 562 ms clean (124 ms over the two
    // found quotes), 792 ms at 10 dB.
    thresholds: { clip: {
      "quote_found.clean": { op: ">=", value: 0.5 },
      "quote_intact.clean": { op: ">=", value: 0.5 },
      "clip_edge_ms.clean": { op: "<=", value: 580 },
      "quote_found.10db": { op: ">=", value: 0.25 },
    } },
  },
  "clip-proof": {
    tasks: ["clip-proof"], reference: "scripts/bench/tasks/audio-refs.mjs",
    // Measured: 2 of 4 quotes found and kept whole clean, 1 of 4 at 10 dB. Edge error with each
    // end of a missed quote counted 1000 ms (2026-12-19, 5 runs at ad6d0c5, σ 0): 549 ms clean
    // (99 ms over the two found), 891 ms at 10 dB.
    thresholds: { "clip-proof": {
      "quote_found.clean": { op: ">=", value: 0.5 },
      "quote_intact.clean": { op: ">=", value: 0.5 },
      "clip_edge_ms.clean": { op: "<=", value: 570 },
      "quote_found.10db": { op: ">=", value: 0.25 },
    } },
  },
  bleep: {
    tasks: ["bleep"], reference: "scripts/bench/tasks/audio-refs.mjs",
    // Measured: 5 of 8 planted words hidden clean, 4 of 8 at 10 dB; coverage 0.69 / 0.59;
    // collateral 0 clean, 0.016 at 10 dB.
    thresholds: { bleep: {
      "bleep_recall.clean": { op: ">=", value: 0.6 },
      "bleep_coverage.clean": { op: ">=", value: 0.65 },
      "bleep_collateral.clean": { op: "<=", value: 0.02 },
      "bleep_recall.10db": { op: ">=", value: 0.5 },
    } },
  },
  "edit-audio": {
    tasks: ["edit-audio"], reference: "scripts/bench/tasks/audio-refs.mjs",
    // Measured: 76% of planted samples cut clean, 18% at 10 dB; 0.3% of kept words cut; round-trip
    // WER 22% of the kept words at both levels. Join error against a cut of exactly the planted
    // words (2026-12-19, 5 runs at ad6d0c5, σ 0): 91 ms clean, 680 ms at 10 dB, where most
    // planted cuts are missed and count 1000 ms.
    thresholds: { "edit-audio": {
      "join_error_ms.clean": { op: "<=", value: 100 },
      "removed_coverage.clean": { op: ">=", value: 0.7 },
      "kept_cut.clean": { op: "<=", value: 0.01 },
      "kept_wer.clean": { op: "<=", value: 0.25 },
      "removed_coverage.10db": { op: ">=", value: 0.15 },
    } },
  },
  "find-sound": {
    tasks: ["find-sound"], reference: "scripts/bench/tasks/audio-refs.mjs",
    // Measured: 6 of 6 sounds found between speech (frame F1 0.90), 2 of 6 under speech (F1 0.40).
    thresholds: { "find-sound": {
      "event_recall.clear": { op: ">=", value: 1 },
      "frame_f1.clear": { op: ">=", value: 0.85 },
      "event_recall.under-speech": { op: ">=", value: 0.33 },
      "frame_f1.under-speech": { op: ">=", value: 0.35 },
    } },
  },
  audiobook: {
    tasks: ["audiobook"], reference: "scripts/bench/tasks/audio-refs.mjs",
    // Measured: plain article exact, round-trip WER 2.4%; hard article chapter-start F1 0.40,
    // 87% of sentences narrated whole, WER 3.3%.
    // Text only: chapter_match, boundary_f1 and utterance_match score the app's bookChapters on
    // the fixture text and need no voice; they move only when chapter or sentence splitting
    // changes. Only roundtrip_wer hears audio, and it narrates with kokoro-js (Q8, the
    // default voice) loaded directly, not through the app's voice engine and compact model
    // files, which the bench cannot start outside the page's own player yet.
    thresholds: { audiobook: {
      "chapter_match.plain": { op: ">=", value: 1 },
      "roundtrip_wer.plain": { op: "<=", value: 0.04 },
      "boundary_f1.hard": { op: ">=", value: 0.4 },
      "utterance_match.hard": { op: ">=", value: 0.85 },
      "roundtrip_wer.hard": { op: "<=", value: 0.05 },
    } },
  },
  "listening-queue": {
    tasks: ["listening-queue"], reference: "scripts/bench/tasks/audio-refs.mjs",
    // Measured: plain queue exact, WER 1.5%; nine short sections 2 of 9 chapters one to one,
    // chapter-start F1 0.62, 56% of sentences whole.
    // Text only, as for Audiobook: chapter_match, boundary_f1 and utterance_match (queueText and
    // bookChapters on the sections). roundtrip_wer and the join gaps come from kokoro-js audio
    // assembled as the panel assembles chapters, not from the app's voice engine.
    thresholds: { "listening-queue": {
      "chapter_match.plain": { op: ">=", value: 1 },
      "roundtrip_wer.plain": { op: "<=", value: 0.03 },
      "boundary_f1.short": { op: ">=", value: 0.6 },
      "utterance_match.short": { op: ">=", value: 0.55 },
    } },
  },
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
    tasks: ["translate-subtitles"], reference: "scripts/bench/references-legacy.mjs",
    // Measured chrF through the app's translation worker and cue parser: committed everyday
    // cues 83.9, committed hard cues 75.5; seeded held-out cues 91.5, seeded hard cues (idioms,
    // subjunctives, two-line cues) 68.9.
    thresholds: { "translate-subtitles": {
      "chrf.everyday": { op: ">=", value: 80 },
      "chrf.hard": { op: ">=", value: 70 },
      "chrf.seeded": { op: ">=", value: 88 },
      "chrf.seeded-hard": { op: ">=", value: 65 },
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
    thresholds: {
      cutout: { iou: { op: ">=", value: 0.95 } },
      "cutout-hard": { "boundary_f.hair": { op: ">=", value: 0.95 }, "iou.hair-busy": { op: ">=", value: 0.8 },
        "false_holes.pet-flat": { op: "<=", value: 0 } },
    },
  },
  upscale: {
    tasks: ["upscale"], reference: "scripts/bench/references.mjs",
    // Measured with the compact 4x model at the panel's default Detail (100): +1.75 dB over the
    // smooth enlargement on text, +0.16 dB on flat shapes (26.0 and 30.2 dB PSNR). The ESPCN
    // fallback gave +1.16 and +1.18. Sharper edges on box-averaged flat shapes earn little
    // PSNR; the held-out LPIPS in docs/model-benchmarks.md is where the new model wins.
    thresholds: { upscale: {
      "psnr_gain_db.text": { op: ">=", value: 1.5 },
      "psnr_gain_db.shapes": { op: ">=", value: 1 },
    } },
  },
  trace: {
    tasks: ["trace"], reference: "scripts/bench/references.mjs",
    // Measured line F (3 px): plain 1.00, soft (faded, out of focus, grainy) 0.97.
    thresholds: { trace: {
      "line_f.plain": { op: ">=", value: 0.97 },
      "line_f.soft": { op: ">=", value: 0.93 },
    } },
  },
  "speaker-turns": {
    tasks: ["speaker-turns"], reference: "scripts/bench/references.mjs",
    // Measured speaker accuracy of the panel's A/B labels: 1.00 for a male and a female voice,
    // 0.69 for two similar voices at 10 dB.
    thresholds: { "speaker-turns": {
      "speaker_accuracy.two-voices": { op: ">=", value: 0.97 },
      "speaker_accuracy.similar-voices-10db": { op: ">=", value: 0.65 },
    } },
  },
  "clean-contacts": {
    tasks: ["clean-contacts"], reference: "scripts/bench/references.mjs",
    // Measured pair F1: easy 1.00; messy 0.56 (5 of 8 suggestions right, 5 of 10 merges found:
    // swapped letters and reversed names are missed, one-letter look-alikes are suggested).
    thresholds: { "clean-contacts": {
      "pair_f1.easy": { op: ">=", value: 0.95 },
      "pair_f1.messy": { op: ">=", value: 0.5 },
    } },
  },
  "find-screenshot": {
    tasks: ["find-screenshot"], reference: "scripts/bench/references.mjs",
    // Measured top 1 of 10: light 10/10 words and related; crowded and dark 10/10 words, 4/10
    // related (MRR 0.67).
    thresholds: { "find-screenshot": {
      "top1_words.light": { op: ">=", value: 0.9 },
      "top1_related.light": { op: ">=", value: 0.9 },
      "top1_words.crowded-dark": { op: ">=", value: 0.9 },
      "mrr_related.crowded-dark": { op: ">=", value: 0.6 },
    } },
  },
  // Text tools: seeded text through the app's own workers and the panels' shared modules
  // (scripts/bench/text-bench.mjs). Measured December 18, 2026 (docs/model-benchmarks.md).
  compare: {
    tasks: ["compare"], reference: "scripts/bench/text-references.mjs",
    // Measured (again 2026-12-19, 5 runs at ad6d0c5, σ 0): every planted edit found on easy
    // drafts (15/15) but change F1 0.52, because an
    // added or removed line renumbers the lines after it and each is reported as moved (28 false);
    // rewording alone 1.00; heavy rewording and a moved section F1 0.49, 29/36 edits found.
    // Without the model (every vector zero) the exact-match rules alone score easy recall 0.60,
    // rewording 0, hard recall 0.75 and F1 0.45, so each tier's gates sit above that baseline
    // (tests/tool-quality-text.test.mjs checks the baseline fails them).
    thresholds: { compare: {
      "change_recall.easy": { op: ">=", value: 0.95 },
      "change_f1.easy": { op: ">=", value: 0.45 },
      "change_recall.paraphrase": { op: ">=", value: 0.95 },
      "change_f1.paraphrase": { op: ">=", value: 0.95 },
      "change_recall.hard": { op: ">=", value: 0.78 },
      "change_f1.hard": { op: ">=", value: 0.47 },
    } },
  },
  "client-check": {
    tasks: ["client-check"], reference: "scripts/bench/text-references.mjs",
    // Measured: easy 9/9 other clients caught, 1 false flag (precision 0.90); hard 4/12 caught
    // (lowercase, possessive, split over two lines, everyday-word names), precision 0.44.
    // A missed name is the failure that matters, so easy allows none.
    thresholds: { "client-check": {
      "name_recall.easy": { op: ">=", value: 0.95 },
      "flag_precision.easy": { op: ">=", value: 0.85 },
      "name_recall.hard": { op: ">=", value: 0.25 },
    } },
  },
  "private-copy": {
    tasks: ["private-copy"], reference: "scripts/bench/text-references.mjs",
    // Measured: easy 32/32 mentions replaced, nothing leaked, every entity consistent; hard 42/44
    // replaced, 2 strings leaked (a nickname), 4/16 consistent (each form of a name gets its own
    // alias), and one ordinary word partly replaced (precision 0.99).
    thresholds: { "private-copy": {
      "span_recall.easy": { op: ">=", value: 0.95 },
      "leaked.easy": { op: "<=", value: 0 },
      "consistency.easy": { op: ">=", value: 0.95 },
      "span_recall.hard": { op: ">=", value: 0.9 },
      "leaked.hard": { op: "<=", value: 2 },
      "replace_precision.hard": { op: ">=", value: 0.97 },
    } },
  },
  "fit-thread": {
    tasks: ["fit-thread"], reference: "scripts/bench/text-references.mjs",
    // Measured at the 500-character default: short thread 4/4 planted lines kept (precision
    // 0.27); long thread with late corrections and questions in other words 5/10 kept, 3/5
    // corrections kept.
    thresholds: { "fit-thread": {
      "excerpt_recall.short": { op: ">=", value: 0.95 },
      "excerpt_recall.long-reversals": { op: ">=", value: 0.4 },
      "reversal_recall.long-reversals": { op: ">=", value: 0.5 },
    } },
  },
  cluster: {
    tasks: ["cluster"], reference: "scripts/bench/text-references.mjs",
    // Measured (again 2026-12-19, 5 runs at ad6d0c5, σ 0): four distinct topics split into 16
    // groups (ARI 0.163, V 0.648); seven topics with
    // shared money words and uneven sizes ARI 0.92 (11 groups). "Distinct" names the topics, not
    // the difficulty: its notes are short and each topic's notes share few words, so the panel's
    // 0.58 similarity cut splits them, while the longer money notes stay together. It is the
    // harder tier in practice; the names stay so the scores keep their history.
    // Trivial answers: every note alone scores ARI 0, V 0.61, 20 groups too many on "distinct";
    // all in one group ARI 0. The distinct gates sit above both, just under the measured value.
    thresholds: { cluster: {
      "ari.distinct": { op: ">=", value: 0.15 },
      "v_measure.distinct": { op: ">=", value: 0.63 },
      "topic_count_error.distinct": { op: "<=", value: 12 },
      "ari.overlapping": { op: ">=", value: 0.85 },
    } },
  },
  feedback: {
    tasks: ["feedback"], reference: "scripts/bench/text-references.mjs",
    // Measured: every reply quoted once, word for word with its row, none invented, on both
    // tiers; theme ARI 0.70 easy and 0.67 short and mixed replies (6 themes for 4).
    thresholds: { feedback: {
      "quotes_verbatim.easy": { op: ">=", value: 1 },
      "quotes_verbatim.short-mixed": { op: ">=", value: 1 },
      "invented_quotes.short-mixed": { op: "<=", value: 0 },
      "ari.easy": { op: ">=", value: 0.6 },
      "ari.short-mixed": { op: ">=", value: 0.6 },
    } },
  },
  "find-source": {
    tasks: ["find-source"], reference: "scripts/bench/text-references.mjs",
    // Measured page top 1 of 8: plain PDF 8/8 words, 7/8 related; look-alikes on other pages and
    // narrow wrapping 8/8 words, 5/8 related (MRR 0.70).
    thresholds: { "find-source": {
      "top1_words.plain": { op: ">=", value: 0.95 },
      "top1_related.plain": { op: ">=", value: 0.75 },
      "top1_words.lookalikes-wrapped": { op: ">=", value: 0.95 },
      "mrr_related.lookalikes-wrapped": { op: ">=", value: 0.6 },
    } },
  },
  // Image tools (scripts/bench/image-tasks.mjs): each panel's own model file, worker program and
  // post-processing on seeded drawings. Thresholds from the five-run measurement on December 18,
  // 2026 (docs/model-benchmarks.md#tool-quality-metrics); every run gave the same quality numbers.
  erase: {
    tasks: ["erase"], reference: "scripts/bench/image-metrics.mjs",
    // Measured PSNR inside the brush marks against the scene without the object: 36.2 dB on a
    // smooth scene (+14.9 over leaving it, which scores 21.3), 20.6 dB on brick (+2.6; leaving it
    // scores 18.0). The gain over doing nothing is what the model adds, so it is gated on both
    // tiers, and brick's PSNR gate sits 2 dB above doing nothing. leak_px (pixels changed outside
    // the marks) guards the panel's shared composite step, not the model, which cannot cause it.
    thresholds: { erase: {
      "psnr_db.small-plain": { op: ">=", value: 34 },
      "psnr_gain_db.small-plain": { op: ">=", value: 13 },
      "psnr_db.large-busy": { op: ">=", value: 20 },
      "psnr_gain_db.large-busy": { op: ">=", value: 2 },
      "leak_px.small-plain": { op: "<=", value: 0 },
      "leak_px.large-busy": { op: "<=", value: 0 },
    } },
  },
  dumpling: {
    tasks: ["dumpling"], reference: "scripts/bench/image-metrics.mjs",
    // Measured share of fields the dumpling copies right (each eye, smile, open mouth) over
    // eight drawn faces, large and front on: 88%, every face found. A single shut eye reads 0.40
    // to 0.45, under the panel's 0.5 cut, so winks are drawn open; that is most of what is
    // missed. The held-out tier is twelve other faces (heldOutFaces: eight winks, six open
    // mouths), small, dim and tilted. Measured 2026-12-19 (5 runs at ad6d0c5, σ 0): fields
    // right 83.3%, eyes 70.8% (winks read as open), mouths 95.8%, every face found.
    thresholds: { dumpling: {
      "field_accuracy.front": { op: ">=", value: 0.84 },
      "faces_found.front": { op: ">=", value: 1 },
      "field_accuracy.held-out": { op: ">=", value: 0.8 },
      "eye_accuracy.held-out": { op: ">=", value: 0.68 },
      "faces_found.held-out": { op: ">=", value: 1 },
    } },
  },
  "product-photos": {
    tasks: ["product-photos"], reference: "scripts/bench/image-metrics.mjs",
    // Measured on a coloured bottle: cutout IoU 0.869, product 2.3 px from the square's centre,
    // 99.92% of the background pure white. A pale product on near-white ground: IoU 0.769, and
    // the cutout keeps part of the table, so the product lands 314 px off centre and 54% of
    // the background is white.
    // A product the panel cannot find stops it, so product_found is gated on both tiers and the
    // placement scores have no value then (their gates fail).
    thresholds: { "product-photos": {
      "product_found.bottle": { op: ">=", value: 1 },
      "product_found.pale-on-white": { op: ">=", value: 1 },
      "iou.bottle": { op: ">=", value: 0.85 },
      "center_offset_px.bottle": { op: "<=", value: 5 },
      "white_share.bottle": { op: ">=", value: 0.995 },
      "iou.pale-on-white": { op: ">=", value: 0.72 },
    } },
  },
  attention: {
    tasks: ["attention"], reference: "scripts/bench/image-metrics.mjs",
    // Measured over six layouts each: the peak lands on the planted target 6/6 alone (AUC
    // 0.999) and 3/6 among four rivals (AUC 0.984).
    thresholds: { attention: {
      "hit_rate.one-focal": { op: ">=", value: 1 },
      "auc.one-focal": { op: ">=", value: 0.99 },
      "hit_rate.competing": { op: ">=", value: 0.5 },
    } },
  },
  grab: {
    tasks: ["grab"], reference: "scripts/bench/image-metrics.mjs",
    // Measured mean IoU of the tapped object's mask: 0.976 for four separate objects, 0.939
    // for touching objects with thin stems and tines (worst 0.852).
    thresholds: { grab: {
      "iou.separate": { op: ">=", value: 0.96 },
      "hit_rate.separate": { op: ">=", value: 1 },
      "iou.touching-thin": { op: ">=", value: 0.92 },
    } },
  },
  whiteboard: {
    tasks: ["whiteboard"], reference: "scripts/bench/image-metrics.mjs",
    // Measured mean corner error 11.9 px on a mild board (the picker takes the frame's outer
    // edge) and 45.9 px with steep perspective and a shelf and door frame near the edges. Soften
    // shadows keeps every stroke (ink F 1.00 / 0.90) and evens the paper (luminance spread
    // 2.1 against 17.4 without it).
    thresholds: { whiteboard: {
      "corner_mean_px.mild": { op: "<=", value: 14 },
      "corner_mean_px.steep-cluttered": { op: "<=", value: 50 },
      "ink_f.mild": { op: ">=", value: 0.98 },
      "paper_spread.mild": { op: "<=", value: 3 },
    } },
  },
  takes: {
    tasks: ["takes", "takes-camera"], reference: "scripts/bench/image-metrics.mjs",
    // takes scores the panel's marker rule and cut on seeded Thumb_Up scores. Measured take F1:
    // 1.00 clean, 0.73 with missed frames and one stray frame (each stray frame splits a take).
    // takes-camera runs the recognizer on drawn frames: a hand shaded on the recognizer's own
    // landmark layout (image-tasks.mjs hand), which it finds where flat drawings failed.
    // Measured 2026-12-19 (5 runs at ad6d0c5, σ 0): in front of a wall every thumbs-up frame
    // and take found (boundary error 0.14 s); with fists between takes and more tilt 78% of
    // thumbs-up frames found, no fist marked, every take found (boundary 0.21 s).
    thresholds: { takes: {
      "take_f1.clear": { op: ">=", value: 1 },
      "take_f1.noisy": { op: ">=", value: 0.7 },
    }, "takes-camera": {
      "frame_recall.drawn-hand": { op: ">=", value: 0.95 },
      "take_f1.drawn-hand": { op: ">=", value: 0.95 },
      "frame_recall.fists-tilted": { op: ">=", value: 0.7 },
      "frame_precision.fists-tilted": { op: ">=", value: 0.95 },
    } },
  },
  // Document, OCR and data tools (scripts/bench/tasks/docs.mjs, and tasks/youtube.mjs in Node).
  // Each gate sits just under the shipped tool's measured value, given in the comment.
  "searchable-pdf": {
    tasks: ["searchable-pdf"], reference: DOCS,
    // Measured: clean CER 0, 97% of word boxes hit (mean IoU 0.77); small and skewed CER 1.1%,
    // 92% of word boxes hit. Page count right in both.
    thresholds: { "searchable-pdf": {
      "cer.clean": { op: "<=", value: 0.01 },
      "word_box_hit.clean": { op: ">=", value: 0.95 },
      "page_count_ok.clean": { op: ">=", value: 1 },
      "cer.small-skewed": { op: "<=", value: 0.02 },
      "word_box_hit.small-skewed": { op: ">=", value: 0.9 },
      "page_count_ok.small-skewed": { op: ">=", value: 1 },
    } },
  },
  "support-ticket": {
    tasks: ["support-ticket"], reference: DOCS,
    // Measured field F1: light 0.89 (3 of 4 buttons in their step, the error in Observed);
    // small and alternating dark 0.18 (no button read: white on blue at 13 px; 1 of 2 errors,
    // and 3 settings lines the error rule picks up). Every planted email and phone masked, each
    // with its own [redacted] in its screen's step (2026-12-19, 5 runs at ad6d0c5, σ 0).
    thresholds: { "support-ticket": {
      "field_f1.light": { op: ">=", value: 0.85 },
      "mask_recall.light": { op: ">=", value: 1 },
      "field_f1.mixed-small": { op: ">=", value: 0.15 },
      "error_recall.mixed-small": { op: ">=", value: 0.5 },
      "mask_recall.mixed-small": { op: ">=", value: 1 },
    } },
  },
  "compare-estimates": {
    tasks: ["compare-estimates"], reference: DOCS,
    // Measured 2026-12-19 over the list the panel suggests from the OCR'd bids (5 runs at
    // ad6d0c5, σ 0): clean left-out F1 1.00, suggested items F1 0.86 (precision 0.75: the
    // estimate number and phone line come up as items); reworded and small left-out F1 0.75
    // (every left-out item found, precision 0.60: items written in other words show Unclear),
    // items F1 0.88.
    thresholds: { "compare-estimates": {
      "left_out_f1.clean": { op: ">=", value: 0.95 },
      "item_f1.clean": { op: ">=", value: 0.84 },
      "left_out_f1.reworded-small": { op: ">=", value: 0.74 },
      "left_out_recall.reworded-small": { op: ">=", value: 1 },
      "item_f1.reworded-small": { op: ">=", value: 0.86 },
    } },
  },
  handwriting: {
    tasks: ["handwriting"], reference: DOCS,
    // Measured on the neat lines: CER 12%, WER 33% ("Meetwren at noon.", "Bakeferftory minutes").
    // Smaller slanted lines on ruled paper: CER 64%, WER 93%. Blue ink on cream paper: CER 355%,
    // unrelated text. Those two tiers have no gate yet: they are where a better reader or
    // preprocessing would show.
    thresholds: { handwriting: {
      "cer.neat": { op: "<=", value: 0.15 },
      "wer.neat": { op: "<=", value: 0.4 },
    } },
  },
  "fill-forms": {
    tasks: ["fill-forms"], reference: DOCS,
    // Deterministic (no model). Measured: same names, every field right and every shared answer
    // on one card; renamed, 18 of 19 fields right ("Name" for an emergency contact gets the
    // applicant's name), 27% of fields that need the same answer share a card. Values read
    // back exactly and locked fields unchanged in both.
    thresholds: { "fill-forms": {
      "field_match.same-names": { op: ">=", value: 1 },
      "reuse_recall.same-names": { op: ">=", value: 1 },
      "field_match.renamed": { op: ">=", value: 0.94 },
      "reuse_recall.renamed": { op: ">=", value: 0.27 },
      "values_exact.renamed": { op: ">=", value: 1 },
      "untouched.same-names": { op: ">=", value: 1 },
      "untouched.renamed": { op: ">=", value: 1 },
    } },
  },
  charts: {
    tasks: ["charts"], reference: DOCS,
    // Measured box F1 at IoU 0.5: one column 1.00 (mean IoU 0.81; padding lowers it); three
    // columns with small figures and note boxes 0.74 (precision 0.77, recall 0.71, IoU 0.55).
    thresholds: { charts: {
      "box_f1.one-column": { op: ">=", value: 0.95 },
      "box_f1.three-column-small": { op: ">=", value: 0.7 },
      "box_recall.three-column-small": { op: ">=", value: 0.65 },
    } },
  },
  redact: {
    tasks: ["redact"], reference: DOCS,
    // Measured: labeled details all hidden (4 of 4 spans), 64% of masked words sensitive (the
    // labels share the line), nothing legible in the export. Small and mixed: 5 of 10 spans
    // hidden; a name in a sentence and a phone and card number split across lines stay legible
    // in the export (4 spans).
    thresholds: { redact: {
      "span_recall.labeled": { op: ">=", value: 1 },
      "legible_spans.labeled": { op: "<=", value: 0 },
      "export_clean.labeled": { op: ">=", value: 1 },
      "span_recall.small-mixed": { op: ">=", value: 0.5 },
      "legible_spans.small-mixed": { op: "<=", value: 4 },
    } },
  },
  youtube: {
    tasks: ["youtube"], reference: "scripts/bench/tasks/youtube.mjs",
    // Deterministic (no model): the same input always gives the same numbers. A cue counts as
    // found only with its words and a start within 0.5 s (quality-docs.mjs cueScores). Measured
    // 2026-12-19: every easy track exact in all five formats; hard json3 exact on the web and CLI
    // parsers; hard SRT 67% exact (entities and italics kept), WER 0.10; hard copied transcript
    // 83% (chapter titles joined to cues), WER 0.09. Hard VTT: 0 cues found at the right time
    // (92% by words alone, every one a 10 ms rolling copy a mean 2.2 s late; word timing tags
    // kept as text), 48 extra cues, WER 7.19. Its cue_match has no gate: at 0 a gate could only
    // be ">= 0". Its WER and extra cues are held where they are.
    thresholds: { youtube: {
      "cue_exact.easy-json3-web": { op: ">=", value: 1 },
      "cue_exact.easy-json3-cli": { op: ">=", value: 1 },
      "cue_exact.easy-vtt": { op: ">=", value: 1 },
      "cue_exact.easy-srt": { op: ">=", value: 1 },
      "cue_exact.easy-transcript": { op: ">=", value: 1 },
      "cue_exact.hard-json3-web": { op: ">=", value: 1 },
      "cue_exact.hard-json3-cli": { op: ">=", value: 1 },
      "transcript_wer.hard-vtt": { op: "<=", value: 7.2 },
      "extra_cues.hard-vtt": { op: "<=", value: 48 },
      "cue_match.hard-srt": { op: ">=", value: 0.6 },
      "cue_match.hard-transcript": { op: ">=", value: 0.8 },
      "transcript_wer.hard-srt": { op: "<=", value: 0.12 },
      "transcript_wer.hard-transcript": { op: "<=", value: 0.1 },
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
  // Extract Text through the panel's Tesseract set-up. Measured CER: the fixed invoice 1.2%
  // pooled; a seeded notice 0.4%; small, turned, softened and grainy type 7.4%; two columns
  // 40% (lines read across both columns).
  extract: { tasks: ["ocr"], reference: "scripts/bench/references-legacy.mjs", thresholds: { ocr: {
    cer: { op: "<=", value: 0.05 },
    "cer.notice": { op: "<=", value: 0.02 },
    "cer.small-skewed": { op: "<=", value: 0.1 },
    "cer.two-column": { op: "<=", value: 0.45 },
  } } },
};

// Tools with only pass/fail sample checks so far. Shrink this list; never grow it: a new tool
// gets a TOOL_METRICS entry from `npm run new-tool` instead.
export const PENDING = [
];

// The adapter in scripts/bench/run.mjs that matches what each task's tool ships.
export const SHIPPED = {
  voice: "kokoro", transcribe: "moonshine", ocr: "best-int", cutout: "ormbg", cleanup: "rnnoise",
  caption: "whisper-words", spreadsheet: "best-int", "missing-receipts": "best-int", "blur-faces": "blazeface",
  "translate-subtitles": "opus-mt", "transcribe-hard": "moonshine", "cutout-hard": "ormbg",
  upscale: "realesrgan", trace: "teed", "speaker-turns": "pyannote", "clean-contacts": "rules", "find-screenshot": "bge-micro",
  "depth-pop": "depth-anything-v2-small", "split-song": "htdemucs-fp16",
  compare: "minilm", "client-check": "ettin", "private-copy": "ettin", "fit-thread": "granite", cluster: "bge-micro",
  feedback: "bge-micro", "find-source": "bge-micro",
  erase: "migan", dumpling: "face-landmarker", "product-photos": "ormbg-square", attention: "unisal", grab: "edgetam",
  whiteboard: "mlsd", takes: "take-rules", "takes-camera": "gesture",
  "searchable-pdf": "tesseract-pdf", "support-ticket": "tesseract-ticket", "compare-estimates": "tesseract-bids",
  handwriting: "trocr", "fill-forms": "pdf-lib", charts: "doclayout", redact: "tesseract-redact", youtube: "parsers",
  clip: "whisper-words", "clip-proof": "whisper-words", bleep: "whisper-words", "edit-audio": "whisper-words",
  "find-sound": "yamnet", audiobook: "kokoro", "listening-queue": "kokoro",
};

// The tool a task's scores belong to.
export function toolOf(task) {
  for (const [tool, entry] of Object.entries(TOOL_METRICS)) if (entry.tasks?.includes(task)) return tool;
  return null;
}
