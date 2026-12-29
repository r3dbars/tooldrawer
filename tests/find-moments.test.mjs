import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUDIO_RMS_RATE,
  CLIP_BOS_ID,
  CLIP_EOS_ID,
  CLIP_MAX_LEN,
  CLIP_MEAN,
  CLIP_STD,
  DEFAULT_TOP,
  adaptiveFps,
  audioRmsHalfWindow,
  audioRmsSampleWindows,
  averageEmbeddings,
  clampFps,
  compareMomentRank,
  cosineSim,
  createClipTokenizer,
  defaultHighlightMinGap,
  formatChapters,
  formatMomentsCsv,
  formatTimestamp,
  l2Normalize,
  MIN_MOMENT_SEC,
  padMomentWindow,
  queryPrompts,
  rankHighlightMoments,
  rankQueryMoments,
  rgbToClipTensor,
  sampleTimestamps,
} from "../src/tools/find-moments/core.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function makeMiniTokenizer() {
  return {
    model: {
      vocab: {
        "<|startoftext|>": 49406,
        "<|endoftext|>": 49407,
        "r": 10,
        "e": 11,
        "d</w>": 12,
        "re": 13,
        "red</w>": 14,
        "s": 20,
        "h": 21,
        "o": 22,
        "e</w>": 23,
        "sh": 24,
        "sho": 25,
        "shoe</w>": 26,
        "a</w>": 30,
        "'s</w>": 31,
        "1</w>": 32,
      },
      merges: [
        "r e",
        "re d</w>",
        "s h",
        "sh o",
        "sho e</w>",
      ],
    },
  };
}

test("CLIP BPE tokenizer encodes BOS/EOS, merges, masks, and pads to 77 tokens", () => {
  const tok = createClipTokenizer(makeMiniTokenizer());
  const out = tok.encode("  RED   Shoe 1  ");

  assert.equal(out.length, CLIP_MAX_LEN);
  assert.equal(out.inputIds instanceof BigInt64Array, true);
  assert.equal(out.attentionMask instanceof BigInt64Array, true);
  assert.equal(out.inputIds.length, 77);
  assert.equal(out.attentionMask.length, 77);

  // BOS, "red</w>", "shoe</w>", "1</w>", EOS
  assert.deepEqual(Array.from(out.inputIds.slice(0, 6)), [49406n, 14n, 26n, 32n, 49407n, 49407n]);
  assert.deepEqual(Array.from(out.attentionMask.slice(0, 6)), [1n, 1n, 1n, 1n, 1n, 0n]);
  assert.equal(out.inputIds[0], BigInt(CLIP_BOS_ID));
  assert.equal(out.inputIds[4], BigInt(CLIP_EOS_ID));
  assert.equal(out.attentionMask[76], 0n);
});

test("CLIP BPE tokenizer truncates long prompts cleanly at maxLen with trailing EOS", () => {
  const tok = createClipTokenizer(makeMiniTokenizer(), { maxLen: 6 });
  const out = tok.encode("a a a a a a a a a a");

  assert.equal(out.inputIds.length, 6);
  assert.equal(out.inputIds[0], 49406n);
  assert.equal(out.inputIds[5], 49407n);
  assert.deepEqual(Array.from(out.attentionMask), [1n, 1n, 1n, 1n, 1n, 1n]);
});

test("rgbToClipTensor normalizes RGB and RGBA into planar NCHW float32", () => {
  const rgb = new Uint8Array([
    255, 0, 128,
    0, 255, 64,
  ]);
  const rgba = new Uint8Array([
    255, 0, 128, 255,
    0, 255, 64, 128,
  ]);
  const tRgb = rgbToClipTensor(rgb, 2, 1);
  const tRgba = rgbToClipTensor(rgba, 2, 1);

  assert.equal(tRgb.length, 6);
  assert.deepEqual(Array.from(tRgb), Array.from(tRgba));

  const eps = 1e-5;
  assert.ok(Math.abs(tRgb[0] - (1.0 - CLIP_MEAN[0]) / CLIP_STD[0]) < eps);
  assert.ok(Math.abs(tRgb[1] - (0.0 - CLIP_MEAN[0]) / CLIP_STD[0]) < eps);
  assert.ok(Math.abs(tRgb[2] - (0.0 - CLIP_MEAN[1]) / CLIP_STD[1]) < eps);
  assert.ok(Math.abs(tRgb[3] - (1.0 - CLIP_MEAN[1]) / CLIP_STD[1]) < eps);
  assert.ok(Math.abs(tRgb[4] - (128 / 255 - CLIP_MEAN[2]) / CLIP_STD[2]) < eps);
  assert.ok(Math.abs(tRgb[5] - (64 / 255 - CLIP_MEAN[2]) / CLIP_STD[2]) < eps);
});

test("l2Normalize, cosineSim, averageEmbeddings, and queryPrompts", () => {
  const a = l2Normalize([3, 4, 0]);
  assert.ok(Math.abs(a[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(a[1] - 0.8) < 1e-6);
  assert.ok(Math.abs(cosineSim(a, a) - 1) < 1e-6);
  assert.ok(Math.abs(cosineSim(a, [0, 0, 1])) < 1e-6);

  const avg = averageEmbeddings([l2Normalize([1, 0]), l2Normalize([0, 1])]);
  assert.ok(Math.abs(avg[0] - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(avg[1] - Math.SQRT1_2) < 1e-6);

  assert.deepEqual(queryPrompts("  red sneaker "), ["red sneaker", "a video frame showing red sneaker"]);
});

test("adaptiveFps and clampFps follow duration tiers", () => {
  assert.equal(adaptiveFps(60), 1.0);
  assert.equal(adaptiveFps(300), 1.0);
  assert.equal(adaptiveFps(600), 0.5);
  assert.equal(adaptiveFps(1200), 0.5);
  assert.equal(adaptiveFps(2400), 0.25);
  assert.equal(clampFps(0.01), 0.1);
  assert.equal(clampFps(5), 2.0);
});

test("rankQueryMoments merges adjacent hits <= 3s, pads, and ranks by peak score", () => {
  const q = l2Normalize([1, 0, 0, 0]);
  const frames = [
    { t: 1, embedding: l2Normalize([0, 1, 0, 0]) },
    { t: 10, embedding: l2Normalize([0.22, 0.975, 0, 0]) }, // hit cluster A
    { t: 12, embedding: l2Normalize([0.32, 0.947, 0, 0]) }, // peak of cluster A (gap 2s <= 3s)
    { t: 14, embedding: l2Normalize([0.22, 0.975, 0, 0]) }, // merged into A (gap 2s <= 3s)
    { t: 30, embedding: l2Normalize([0.27, 0.963, 0, 0]) }, // cluster B (gap 16s > 3s)
    { t: 45, embedding: l2Normalize([0.10, 0.995, 0, 0]) }, // below minScore 0.16
  ];

  const moments = rankQueryMoments(frames, q, { top: 5, padSec: 2, minScore: 0.16, durationSec: 60 });
  assert.equal(moments.length, 2);
  assert.equal(moments[0].rank, 1);
  assert.equal(moments[0].start, 8);
  assert.equal(moments[0].end, 16);
  assert.equal(moments[0].peakSec, 12);
  assert.equal(moments[0].confidence, "high");
  assert.equal(moments[0].reason, "Strong match");

  assert.equal(moments[1].rank, 2);
  assert.equal(moments[1].start, 28);
  assert.equal(moments[1].end, 32);
  assert.equal(moments[1].confidence, "medium");
});

test("rankQueryMoments tightens around true peaks when background frames all exceed raw minScore", () => {
  const q = l2Normalize([1, 0, 0, 0]);
  // 40 frames where every frame has a baseline similarity ~0.20 (e.g. red studio wall),
  // with two real close-up peaks at t=10 (0.34) and t=30 (0.31).
  const frames = [];
  for (let t = 0; t < 40; t++) {
    const sim = t === 10 ? 0.34 : t === 30 ? 0.31 : 0.20;
    frames.push({ t, embedding: l2Normalize([sim, Math.sqrt(1 - sim * sim), 0, 0]) });
  }
  const moments = rankQueryMoments(frames, q, { top: 5, padSec: 2, minScore: 0.16, durationSec: 40 });
  assert.equal(moments.length, 2);
  assert.equal(moments[0].peakSec, 10);
  assert.equal(moments[0].end - moments[0].start, 4);
  assert.equal(moments[1].peakSec, 30);
  assert.equal(moments[1].end - moments[1].start, 4);
});

test("rankHighlightMoments surfaces visual reveals & energy peaks while suppressing silent/flat outro", () => {
  // 100-second video sampled at 1 fps.
  const base = l2Normalize([1, 0, 0, 0]);
  const reveal = l2Normalize([0, 1, 0, 0]);
  const outro = l2Normalize([0, 0, 1, 0]);

  const frames = [];
  for (let t = 0; t < 100; t++) {
    let emb = base;
    let audioRms = 0.08;
    // Flat silent intro (t=0..3) and flat silent YouTube outro slate (t=96..99)
    if (t <= 3 || t >= 96) {
      emb = outro;
      audioRms = 0.002;
    } else if (t === 28) {
      // Visual reveal (product close-up)
      emb = reveal;
      audioRms = 0.09;
    } else if (t === 62) {
      // High audio energy peak (applause/laugh)
      emb = l2Normalize([0.92, 0.1, 0.35, 0]);
      audioRms = 0.45;
    }
    frames.push({ t, embedding: emb, audioRms });
  }

  const highlights = rankHighlightMoments(frames, { top: 4, padSec: 2, durationSec: 100 });
  assert.ok(highlights.length >= 2);

  // Neither silent/flat intro (<=3s) nor silent/flat outro (>=96s) should be picked.
  assert.ok(
    highlights.every((m) => m.peakSec > 3 && m.peakSec < 96),
    `Expected silent/flat intro & outro gated, got peaks: ${highlights.map((m) => m.peakSec)}`,
  );

  // Also verify visual-only (no audio) flat outro slate is suppressed.
  const noAudioFrames = frames.map(({ t, embedding }) => ({ t, embedding, audioRms: null }));
  const visOnly = rankHighlightMoments(noAudioFrames, { top: 3, padSec: 2, durationSec: 100 });
  assert.ok(
    visOnly.every((m) => m.peakSec < 96),
    `Expected visual-only flat outro gated, got peaks: ${visOnly.map((m) => m.peakSec)}`,
  );

  // Both t=28 and t=62 should appear in top results.
  const peaks = highlights.map((m) => m.peakSec);
  assert.ok(peaks.includes(28), `Expected visual reveal at 28s in ${peaks}`);
  assert.ok(peaks.includes(62), `Expected high energy at 62s in ${peaks}`);

  const energyMoment = highlights.find((m) => m.peakSec === 62);
  assert.equal(energyMoment.reason, "High energy");

  // Diversity NMS: every pair >= Math.max(8, 100 * 0.05) = 8s apart.
  for (let i = 0; i < highlights.length; i++) {
    for (let j = i + 1; j < highlights.length; j++) {
      assert.ok(Math.abs(highlights[i].peakSec - highlights[j].peakSec) >= 8);
    }
  }
});

test("rankHighlightMoments does not promote near-static visual jitter into confident reveals and lets audio energy lead", () => {
  // 42-second static talking-head clip (mimicking a fixed Zoom grid) where visual
  // embeddings only vary by tiny quantized-runtime jitter (cosine distance ~0.01-0.02,
  // SD < 0.01) while audio has distinct speech energy peaks at t=6.5, 16.5, 28.5.
  const makeStaticFrames = (jitterPeakIdx, withAudio) => {
    const frames = [];
    for (let i = 0; i < 42; i++) {
      const t = i + 0.5;
      // Keep every frame within ~0.015 cosine distance of [1, 0, 0, 0]
      const eps = i === jitterPeakIdx ? 0.22 : (i % 3 === 0 ? 0.14 : 0.10);
      const emb = l2Normalize([1, eps, (i % 5) * 0.02, 0]);
      let audioRms = null;
      if (withAudio) {
        audioRms = 0.03;
        if (i === 6) audioRms = 0.075;
        else if (i === 16) audioRms = 0.065;
        else if (i === 28) audioRms = 0.058;
      }
      frames.push({ t, embedding: emb, audioRms });
    }
    return frames;
  };

  // Silent near-static video: tiny visual jitter must NEVER produce high/medium confidence visual reveals.
  const silentHighlights = rankHighlightMoments(makeStaticFrames(38, false), { durationSec: 42 });
  assert.ok(silentHighlights.length >= 1);
  assert.ok(
    silentHighlights.every((m) => m.confidence === "low" && m.score < 0.7),
    `Expected near-static silent clip to stay low confidence, got: ${JSON.stringify(silentHighlights)}`,
  );

  // Near-static video with real speech audio: changing which frame gets a tiny visual jitter
  // spike (frame 26 vs frame 38, like CLI vs Web INT8 drift) must NOT flip audio-driven highlights.
  const audioA = rankHighlightMoments(makeStaticFrames(26, true), { durationSec: 42 });
  const audioB = rankHighlightMoments(makeStaticFrames(38, true), { durationSec: 42 });
  assert.deepEqual(audioA.slice(0, 3).map((m) => m.peakSec), [6.5, 16.5, 28.5]);
  assert.deepEqual(audioB.slice(0, 3).map((m) => m.peakSec), [6.5, 16.5, 28.5]);
  assert.ok(audioA.slice(0, 3).every((m) => m.reason === "High energy"));
  assert.ok(audioB.slice(0, 3).every((m) => m.reason === "High energy"));
  assert.equal(audioA[0].confidence, "high");
  assert.equal(audioB[0].confidence, "high");
});

test("formatChapters, formatTimestamp, and formatMomentsCsv", () => {
  assert.equal(formatTimestamp(12), "0:12");
  assert.equal(formatTimestamp(75), "1:15");
  assert.equal(formatTimestamp(3725), "1:02:05");

  const moments = [
    { rank: 1, start: 47, end: 52, peakSec: 49, score: 0.312, confidence: "high", reason: "Visual reveal" },
    { rank: 2, start: 12, end: 18, peakSec: 15, score: 0.245, confidence: "medium", reason: "High energy" },
  ];
  assert.equal(formatChapters(moments), "0:12 Moment 2\n0:47 Moment 1");

  const csv = formatMomentsCsv(moments);
  const lines = csv.trim().split("\n");
  assert.equal(lines[0], "rank,start,end,peak_sec,score,confidence,reason");
  assert.equal(lines[1], "1,47,52,49,0.312,high,Visual reveal");
  assert.equal(lines[2], "2,12,18,15,0.245,medium,High energy");
});

test("CLIP BPE tokenizer caps huge inputs at 500 chars and breaks early at maxLen - 1", () => {
  const tok = createClipTokenizer(makeMiniTokenizer(), { maxLen: 6 });
  const huge = "red shoe ".repeat(20000);
  const t0 = performance.now();
  const out = tok.encode(huge);
  const elapsed = performance.now() - t0;

  assert.equal(out.inputIds.length, 6);
  assert.equal(out.inputIds[0], 49406n);
  assert.equal(out.inputIds[5], 49407n);
  assert.ok(elapsed < 100, `Expected fast early-exit tokenization, took ${elapsed.toFixed(1)} ms`);
});

test("rankQueryMoments scales mergeGapSec with fps, merges overlapping post-pad clips, calibrates confidence, and attaches query", () => {
  const q = l2Normalize([1, 0, 0, 0]);
  // Slow-sampled VOD at 0.25 fps (4s step -> mergeGap = Math.max(3, 10) = 10s).
  // Hits at t=10 and t=18 (8s apart <= 10s) merge into one scene.
  // Touching post-pad hits at t=40 and t=54 with pad=7 -> [33,47] and [47,61] merge into [33,61].
  // Weak unrelated frame at t=90 (score 0.18) is dropped by relative drop floor (0.31 - 0.11 = 0.20).
  const frames = [
    { t: 10, embedding: l2Normalize([0.28, Math.sqrt(1 - 0.28 ** 2), 0, 0]) },
    { t: 18, embedding: l2Normalize([0.31, Math.sqrt(1 - 0.31 ** 2), 0, 0]) },
    { t: 40, embedding: l2Normalize([0.21, Math.sqrt(1 - 0.21 ** 2), 0, 0]) },
    { t: 54, embedding: l2Normalize([0.22, Math.sqrt(1 - 0.22 ** 2), 0, 0]) },
    { t: 90, embedding: l2Normalize([0.18, Math.sqrt(1 - 0.18 ** 2), 0, 0]) },
  ];

  const moments = rankQueryMoments(frames, q, {
    top: 5,
    padSec: 7,
    minScore: 0.16,
    durationSec: 120,
    fps: 0.25,
    query: "red basketball shoe",
  });

  assert.equal(moments.length, 2);
  assert.equal(moments[0].start, 3);
  assert.equal(moments[0].end, 25);
  assert.equal(moments[0].peakSec, 18);
  assert.equal(moments[0].confidence, "high");
  assert.equal(moments[0].query, "red basketball shoe");

  assert.equal(moments[1].start, 33);
  assert.equal(moments[1].end, 61);
  assert.equal(moments[1].confidence, "low");
  assert.equal(moments[1].query, "red basketball shoe");

  // Chapters use the query, and the first matching picture instead of the 7 seconds before it.
  assert.equal(
    formatChapters(moments),
    "0:10 red basketball shoe\n0:40 red basketball shoe",
  );

  // Score 0.19 without a high peak is labeled "low" ("Possible match"), not "medium" ("Good match").
  const lowOnly = rankQueryMoments(
    [{ t: 5, embedding: l2Normalize([0.19, Math.sqrt(1 - 0.19 ** 2), 0, 0]) }],
    q,
    { minScore: 0.16, durationSec: 20 },
  );
  assert.equal(lowOnly.length, 1);
  assert.equal(lowOnly[0].confidence, "low");
  assert.equal(lowOnly[0].reason, "Possible match");
});

test("createMomentsWorker disposes per-call input/output tensors without disposing reused dummy tensors", async () => {
  const { createMomentsWorker } = await import("../src/tools/find-moments/worker.js");
  const created = [];
  class MockTensor {
    constructor(type, data, dims) {
      this.type = type;
      this.data = data;
      this.dims = dims;
      this.disposed = false;
      created.push(this);
    }
    dispose() {
      this.disposed = true;
    }
  }
  const mockOrt = {
    Tensor: MockTensor,
    InferenceSession: {
      async create() {
        return {
          inputNames: ["pixel_values", "input_ids", "attention_mask"],
          async run(feeds, outputs) {
            if (outputs.includes("image_embeds")) {
              const batch = feeds.pixel_values.dims[0];
              return { image_embeds: new MockTensor("float32", new Float32Array(batch * 4).fill(0.5), [batch, 4]) };
            }
            const batch = feeds.input_ids.dims[0];
            return { text_embeds: new MockTensor("float32", new Float32Array(batch * 4).fill(0.5), [batch, 4]) };
          },
        };
      },
    },
  };
  const miniTokBytes = new TextEncoder().encode(JSON.stringify(makeMiniTokenizer()));
  const handle = createMomentsWorker({
    runtime: async () => mockOrt,
    fetchAsset: async (file) => (file.endsWith("tokenizer.json") ? miniTokBytes : new Uint8Array([1, 2, 3])),
    post: () => {},
  });

  await handle({ type: "init", base: "https://example.com/edit-video-runtime/" });
  const dummyTensors = created.slice();
  assert.equal(dummyTensors.length, 3);

  await handle({ type: "encodeFrames", frames: new Float32Array(3 * 224 * 224), count: 1 });
  await handle({ type: "encodeText", queries: ["red shoe"] });
  await handle({ type: "encodeImage", pixels: new Float32Array(3 * 224 * 224) });

  // All 3 dummy tensors remain alive.
  assert.ok(dummyTensors.every((t) => !t.disposed), "Dummy tensors must stay alive across calls");
  // Every per-call input/output tensor was disposed.
  const perCallTensors = created.slice(3);
  assert.ok(perCallTensors.length >= 6);
  assert.ok(perCallTensors.every((t) => t.disposed), "All per-call tensors must be disposed");
});

test("DEFAULT_TOP, defaultHighlightMinGap, sampleTimestamps, and audioRmsSampleWindows stay aligned across runtimes", () => {
  assert.equal(DEFAULT_TOP, 5);
  assert.equal(AUDIO_RMS_RATE, 16000);

  // Short videos (<24s) tighten min gap so 3-scene clips return multiple highlights; >=24s keeps 8s / 5%.
  assert.equal(defaultHighlightMinGap(9), 2.5);
  assert.equal(defaultHighlightMinGap(12), 3);
  assert.equal(defaultHighlightMinGap(20), 5);
  assert.equal(defaultHighlightMinGap(24), 8);
  assert.equal(defaultHighlightMinGap(100), 8);
  assert.equal(defaultHighlightMinGap(300), 15);

  // 9s 3-scene clip returns 3 highlights by default, while explicit top and minGapSec overrides still work.
  const sA = l2Normalize([1, 0, 0, 0]);
  const sB = l2Normalize([0, 1, 0, 0]);
  const sC = l2Normalize([0, 0, 1, 0]);
  const shortFrames = [
    { t: 0.5, embedding: sA, audioRms: 0.052 },
    { t: 1.5, embedding: sA, audioRms: 0.036 },
    { t: 2.5, embedding: sA, audioRms: 0.050 },
    { t: 3.5, embedding: sB, audioRms: 0.035 },
    { t: 4.5, embedding: sB, audioRms: 0.075 },
    { t: 5.5, embedding: sB, audioRms: 0.023 },
    { t: 6.5, embedding: sC, audioRms: 0.057 },
    { t: 7.5, embedding: sC, audioRms: 0.041 },
    { t: 8.5, embedding: sC, audioRms: 0.014 },
  ];
  const shortDefault = rankHighlightMoments(shortFrames, { durationSec: 9 });
  assert.equal(shortDefault.length, 3);
  assert.deepEqual(shortDefault.map((m) => m.peakSec).sort((a, b) => a - b), [0.5, 3.5, 6.5]);

  const explicitGap = rankHighlightMoments(shortFrames, { durationSec: 9, minGapSec: 8 });
  assert.equal(explicitGap.length, 1);

  const explicitTop = rankHighlightMoments(shortFrames, { durationSec: 9, top: 2 });
  assert.equal(explicitTop.length, 2);

  // Canonical frame-sampling timestamps match across full videos, fractional durations, short clips, and sub-windows.
  assert.deepEqual(sampleTimestamps(9, 1), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5]);
  assert.deepEqual(sampleTimestamps(9, 0.5), [1, 3, 5, 7]);
  assert.deepEqual(sampleTimestamps(9.52, 1), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5]);
  assert.deepEqual(sampleTimestamps(9.56, 1), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5]);
  assert.deepEqual(sampleTimestamps(0.4, 1), [0.2]);
  assert.deepEqual(sampleTimestamps(60, 0.5, { startSec: 10, endSec: 20 }), [11, 13, 15, 17, 19]);

  // Audio RMS sample windows share the exact same half-window, offset, and bounds.
  assert.equal(audioRmsHalfWindow(1), 0.5);
  assert.equal(audioRmsHalfWindow(0.5), 0.25);
  assert.equal(audioRmsHalfWindow(0.2), 0.25);
  assert.deepEqual(
    audioRmsSampleWindows([0.5, 1.5], 1, 16000, { maxSamples: 24000 }),
    [[0, 16000], [16000, 24000]],
  );
  assert.deepEqual(
    audioRmsSampleWindows([10.5, 11.5], 1, 16000, { offsetSec: 10 }),
    [[0, 16000], [16000, 32000]],
  );
});

test("sampleTimestamps keeps the fallback inside the half-open window after rounding", () => {
  const sample = (startSec, endSec) => sampleTimestamps(3700, 1, { startSec, endSec });
  assert.deepEqual(sample(3600.001, 3600.005), [3600.003]);
  assert.deepEqual(sample(3600.006, 3600.01), [3600.008]);
  assert.deepEqual(sample(3600, 3600.004), [3600]); // The start is inclusive.
  assert.deepEqual(sample(3600.008, 3600.014), [3600.01]);
  assert.deepEqual(sampleTimestamps(3600.01, 1, { startSec: 3600.006, endSec: 3700 }), [3600.008]);

  // Adjacent floats have no representable interior midpoint.
  const start = 1 + Number.EPSILON;
  assert.deepEqual(sample(start, start + Number.EPSILON), [start]);
});

function assertFiniteMoments(moments, durationSec) {
  assert.ok(Array.isArray(moments));
  for (const m of moments) {
    assert.equal(Number.isFinite(m.start), true, "start must be finite");
    assert.equal(Number.isFinite(m.end), true, "end must be finite");
    assert.equal(Number.isFinite(m.peakSec), true, "peakSec must be finite");
    assert.equal(Number.isFinite(m.score), true, "score must be finite");
    assert.equal(Number.isNaN(m.score), false);
    assert.ok(m.start >= 0, `start ${m.start} >= 0`);
    assert.ok(m.end <= durationSec + 1e-12, `end ${m.end} <= duration ${durationSec}`);
    assert.ok(m.end >= m.start, `end ${m.end} >= start ${m.start}`);
    assert.ok(m.peakSec >= m.start - 1e-12 && m.peakSec <= m.end + 1e-12, "peak inside clip");
    const dur = m.end - m.start;
    if (m.end < durationSec - 1e-9 && durationSec + 1e-12 >= MIN_MOMENT_SEC) {
      assert.ok(dur + 1e-9 >= MIN_MOMENT_SEC, `clip ${dur}s respects min duration when EOF has room`);
    }
  }
}

test("cosineSim and l2Normalize stay finite for zero, NaN, and infinite vectors", () => {
  assert.equal(cosineSim([Infinity, 1], [1, 0]), 0);
  assert.equal(cosineSim([NaN, 1], [1, 0]), 0);
  assert.equal(cosineSim([], [1]), 0);
  assert.deepEqual(Array.from(l2Normalize([Infinity, 1])), [0, 0]);
  assert.deepEqual(Array.from(l2Normalize([NaN, 1])), [0, 0]);
  assert.deepEqual(Array.from(l2Normalize([0, 0])), [0, 0]);
  assert.deepEqual(
    Array.from(averageEmbeddings([new Float32Array([NaN, 1]), l2Normalize([1, 0])])),
    [1, 0],
  );
});

test("a search without padding keeps the last matching picture inside a multi-frame clip", () => {
  const frames = [
    { t: 6.5, embedding: [0.98, 0.2] },
    { t: 7.5, embedding: [0.99, 0.1] },
    { t: 8.5, embedding: [1, 0] },
  ];
  for (const padSec of [0, 0.001]) {
    const [hit] = rankQueryMoments(frames, [1, 0], { padSec, durationSec: 9.07 });
    assert.equal(hit.start, 6.5);
    assert.equal(hit.peakSec, 8.5);
    assert.ok(hit.end > hit.peakSec, "the saved interval excludes its end");
    assert.equal(hit.end, 9);
  }
  assert.deepEqual(padMomentWindow(6.5, 8.5, 0, 8.61), { start: 6.5, end: 8.61 });
  assert.deepEqual(padMomentWindow(6.5, 8.5, 0.25, 9.07), { start: 6.25, end: 8.75 });
});

test("padMomentWindow clamps to the file, respects min duration, and never rounds past EOF", () => {
  assert.equal(MIN_MOMENT_SEC, 0.5);
  assert.deepEqual(padMomentWindow(9.9, 9.9, 2, 10.006), { start: 7.9, end: 10.006 });
  assert.ok(padMomentWindow(9.9, 9.9, 2, 10.006).end <= 10.006);
  assert.deepEqual(padMomentWindow(0.1, 0.1, 2, 0.2), { start: 0, end: 0.2 });
  assert.deepEqual(padMomentWindow(0, 0, 2, 10), { start: 0, end: 2 });
  assert.deepEqual(padMomentWindow(0, 0, 0, 10), { start: 0, end: 0.5 });
  assert.deepEqual(padMomentWindow(9.9, 9.9, 0, 10), { start: 9.9, end: 10 });
  assert.deepEqual(padMomentWindow(0.63, 0.63, 0, 3.1), { start: 0.63, end: 1.13 });
  assert.deepEqual(padMomentWindow(-4, 1, 2, 8), { start: 0, end: 3 });
  assert.deepEqual(padMomentWindow(6, 2, 1, 10), padMomentWindow(2, 6, 1, 10));
  assert.deepEqual(padMomentWindow(5, 5, 1e9, 10), { start: 0, end: 10 });
  assert.deepEqual(padMomentWindow(5, 5, NaN, 10), { start: 3, end: 7 });
  assert.deepEqual(padMomentWindow(1, 2, 1, 0), { start: 0, end: 0 });
  assert.deepEqual(padMomentWindow(1, 2, 1, Infinity), { start: 0, end: 0 });
  assert.deepEqual(padMomentWindow(NaN, NaN, 2, 10), { start: 0, end: 2 });
});

test("compareMomentRank is a deterministic total order", () => {
  const a = { score: 0.4, peakSec: 12, start: 10, frameIndex: 3, query: "b" };
  const b = { score: 0.4, peakSec: 12, start: 10, frameIndex: 4, query: "a" };
  const c = { score: 0.5, peakSec: 99, start: 90, frameIndex: 0, query: "z" };
  assert.ok(compareMomentRank(c, a) < 0);
  assert.ok(compareMomentRank(a, b) < 0);
  assert.equal(compareMomentRank(a, b), -compareMomentRank(b, a));
  assert.equal(compareMomentRank(a, a), 0);
  const nan = { score: NaN, peakSec: 0, start: 0, frameIndex: 0 };
  assert.ok(compareMomentRank(a, nan) < 0);
});

test("rankHighlightMoments handles silent, constant-volume, short, and invalid inputs without NaN", () => {
  const q = l2Normalize([1, 0, 0, 0]);
  assert.deepEqual(rankHighlightMoments([]), []);
  assert.deepEqual(rankHighlightMoments([{ t: 1, embedding: new Float32Array(4) }]), []);
  assert.deepEqual(rankHighlightMoments([{ t: 1, embedding: new Float32Array([NaN, 0, 0, 1]) }]), []);
  assert.deepEqual(rankHighlightMoments([{ t: 1, embedding: new Float32Array([Infinity, 0, 0, 0]) }]), []);

  const tiny = rankHighlightMoments(
    [{ t: 0.1, embedding: q, audioRms: null }],
    { durationSec: 0.2, padSec: 2 },
  );
  assert.equal(tiny.length, 1);
  assertFiniteMoments(tiny, 0.2);
  assert.equal(tiny[0].start, 0);
  assert.equal(tiny[0].end, 0.2);
  assert.equal(tiny[0].confidence, "low");

  const silent = [];
  for (let i = 0; i < 12; i++) {
    silent.push({ t: i + 0.5, embedding: q, audioRms: 0 });
  }
  const silentHits = rankHighlightMoments(silent, { durationSec: 12, padSec: 2 });
  assert.ok(silentHits.length >= 1);
  assertFiniteMoments(silentHits, 12);
  assert.ok(silentHits.every((m) => m.confidence === "low" && m.score < 0.7));

  const constant = [];
  for (let i = 0; i < 40; i++) {
    constant.push({
      t: i + 0.5,
      embedding: q,
      audioRms: 0.1 + (i === 22 ? 1e-7 : 0),
    });
  }
  const constantHits = rankHighlightMoments(constant, { durationSec: 40, top: 5, padSec: 2 });
  assertFiniteMoments(constantHits, 40);
  assert.ok(
    constantHits.every((m) => m.confidence === "low" && m.reason !== "High energy" && m.score < 0.7),
    `constant-volume jitter must not become high-energy, got ${JSON.stringify(constantHits)}`,
  );

  const eof = rankHighlightMoments(
    [{ t: 9.9, embedding: l2Normalize([0, 1, 0, 0]), audioRms: 0.2 }],
    { durationSec: 10.006, padSec: 2 },
  );
  assertFiniteMoments(eof, 10.006);
  assert.ok(eof[0].end <= 10.006);

  const negative = rankHighlightMoments(
    [
      { t: -2, embedding: l2Normalize([0, 1, 0, 0]) },
      { t: 1, embedding: q },
    ],
    { durationSec: 5, padSec: 2 },
  );
  assertFiniteMoments(negative, 5);
  assert.ok(negative.every((m) => m.peakSec >= 0));
});

test("rankHighlightMoments NMS keeps the top peak and is stable for unsorted frames and ties", () => {
  const base = l2Normalize([1, 0, 0, 0]);
  const reveal = l2Normalize([0, 1, 0, 0]);
  const later = l2Normalize([0, 0, 1, 0]);
  const frames = [];
  for (let t = 0; t < 40; t++) {
    let emb = base;
    if (t >= 10 && t <= 12) emb = reveal;
    else if (t === 30) emb = later;
    frames.push({ t, embedding: emb, audioRms: 0.05 });
  }
  // A 3s reveal plateau plus a later scene: NMS keeps one peak from the
  // plateau (the highest-ranked) and still returns the later distinct scene.
  const hits = rankHighlightMoments(frames, { durationSec: 40, top: 4, padSec: 2, minGapSec: 8 });
  assertFiniteMoments(hits, 40);
  const peaks = hits.map((m) => m.peakSec);
  assert.equal(hits[0].rank, 1);
  const plateau = peaks.filter((p) => p >= 9 && p <= 13);
  assert.equal(plateau.length, 1, `one peak from the reveal plateau, got ${peaks}`);
  assert.ok(peaks.includes(30), `later scene kept, got ${peaks}`);
  assert.ok(hits[0].score >= hits[hits.length - 1].score);

  const strip = (ms) => ms.map(({ frameIndex: _i, ...rest }) => rest);
  const sorted = rankHighlightMoments(frames, { durationSec: 40, minGapSec: 8 });
  const shuffled = rankHighlightMoments([...frames].reverse(), { durationSec: 40, minGapSec: 8 });
  assert.deepEqual(strip(shuffled), strip(sorted));

  const tied = [];
  for (let i = 0; i < 16; i++) tied.push({ t: i + 0.5, embedding: base, audioRms: 0.04 });
  const a = rankHighlightMoments(tied, { durationSec: 16, top: 3 });
  const b = rankHighlightMoments(tied.slice().reverse(), { durationSec: 16, top: 3 });
  assert.deepEqual(a.map((m) => m.peakSec), b.map((m) => m.peakSec));
  for (let i = 1; i < a.length; i++) {
    assert.ok(a[i - 1].score > a[i].score || a[i - 1].peakSec <= a[i].peakSec);
  }
  for (let n = 0; n < 5; n++) {
    assert.deepEqual(rankHighlightMoments(tied, { durationSec: 16, top: 3 }), a);
  }
});

test("rankQueryMoments returns a clean empty result for unusable inputs and clamps padded clips", () => {
  const q = l2Normalize([1, 0, 0, 0]);
  assert.deepEqual(rankQueryMoments([], q), []);
  assert.deepEqual(rankQueryMoments([{ t: 1, embedding: q }], new Float32Array(4)), []);
  assert.deepEqual(rankQueryMoments([{ t: 1, embedding: q }], new Float32Array([NaN, 0, 0, 1])), []);
  assert.deepEqual(
    rankQueryMoments([{ t: 1, embedding: new Float32Array([NaN, 1, 0, 0]) }], q, { minScore: 0 }),
    [],
  );

  const eof = rankQueryMoments(
    [{ t: 9.99, embedding: l2Normalize([0.3, Math.sqrt(1 - 0.09), 0, 0]) }],
    q,
    { durationSec: 10.006, padSec: 2, minScore: 0.16 },
  );
  assert.equal(eof.length, 1);
  assertFiniteMoments(eof, 10.006);

  const negative = rankQueryMoments(
    [
      { t: -3, embedding: l2Normalize([0.4, Math.sqrt(1 - 0.16), 0, 0]) },
      { t: 1, embedding: l2Normalize([0.2, Math.sqrt(1 - 0.04), 0, 0]) },
    ],
    q,
    { durationSec: 6, padSec: 2, minScore: 0.16 },
  );
  assertFiniteMoments(negative, 6);
  assert.ok(negative.every((m) => m.peakSec >= 0 && m.start >= 0));
});

test("rankQueryMoments merges overlapping and near-adjacent pads without dropping the top peak", () => {
  const q = l2Normalize([1, 0, 0, 0]);
  const sim = (s) => l2Normalize([s, Math.sqrt(1 - s * s), 0, 0]);
  // Overlapping post-pad windows: higher score at t=10 must remain rank 1 after merge.
  const overlap = rankQueryMoments(
    [
      { t: 10, embedding: sim(0.24) },
      { t: 13, embedding: sim(0.22) },
    ],
    q,
    { durationSec: 40, padSec: 5, minScore: 0.16, mergeGapSec: 0 },
  );
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].peakSec, 10);
  assert.equal(overlap[0].score, 0.24);
  assert.equal(overlap[0].start, 5);
  assert.equal(overlap[0].end, 18);
  assertFiniteMoments(overlap, 40);

  const laterWins = rankQueryMoments(
    [
      { t: 10, embedding: sim(0.22) },
      { t: 13, embedding: sim(0.24) },
    ],
    q,
    { durationSec: 40, padSec: 5, minScore: 0.16, mergeGapSec: 0 },
  );
  assert.equal(laterWins.length, 1);
  assert.equal(laterWins[0].peakSec, 13);
  assert.equal(laterWins[0].score, 0.24);
  assert.equal(laterWins[0].start, 5);
  assert.equal(laterWins[0].end, 18);

  // 0.04s gap after padding is near-adjacent and must merge; 0.2s stays split.
  const near = rankQueryMoments(
    [
      { t: 10, embedding: sim(0.28) },
      { t: 14.04, embedding: sim(0.22) },
    ],
    q,
    { durationSec: 40, padSec: 2, minScore: 0.16, mergeGapSec: 0 },
  );
  assert.equal(near.length, 1);
  assert.equal(near[0].peakSec, 10);
  assert.equal(near[0].start, 8);
  assert.equal(near[0].end, 16.04);

  const split = rankQueryMoments(
    [
      { t: 10, embedding: sim(0.28) },
      { t: 14.3, embedding: sim(0.22) },
    ],
    q,
    { durationSec: 40, padSec: 2, minScore: 0.16, mergeGapSec: 0 },
  );
  assert.equal(split.length, 2);
  assert.equal(split[0].peakSec, 10);
  assert.equal(split[1].peakSec, 14.3);
  assert.ok(split[0].end < split[1].start);
  const strip = (ms) => ms.map(({ frameIndex: _i, ...rest }) => rest);
  assert.deepEqual(
    strip(rankQueryMoments(
      [
        { t: 14.3, embedding: sim(0.22) },
        { t: 10, embedding: sim(0.28) },
      ],
      q,
      { durationSec: 40, padSec: 2, minScore: 0.16, mergeGapSec: 0 },
    )),
    strip(split),
  );
});

test("tryDecodeAudioRms stays finite when a window is empty or a sample is non-finite", async (t) => {
  const { tryDecodeAudioRms } = await import("../src/tools/find-moments/scan.js");
  const before = {
    OfflineAudioContext: globalThis.OfflineAudioContext,
    AudioContext: globalThis.AudioContext,
  };
  t.after(() => {
    if (before.OfflineAudioContext === undefined) delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext = before.OfflineAudioContext;
    if (before.AudioContext === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = before.AudioContext;
  });
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return {
        sampleRate: 16000,
        numberOfChannels: 1,
        length: 16000,
        getChannelData() {
          const data = new Float32Array(16000);
          data[100] = NaN;
          data[200] = Infinity;
          data[8000] = 0.5;
          return data;
        },
      };
    }
    async close() {}
  };
  const file = { size: 10, async arrayBuffer() { return new ArrayBuffer(8); } };
  const rms = await tryDecodeAudioRms(file, [0.5], 1);
  assert.equal(rms.length, 1);
  assert.equal(Number.isFinite(rms[0]), true);
  assert.ok(rms[0] >= 0);
  assert.deepEqual(await tryDecodeAudioRms(file, [], 1), []);
});

test("core.js is byte-for-byte synced with packages/tooldrawer and no default exports exist", () => {
  const browserCore = readFileSync(path.join(REPO_ROOT, "src/tools/find-moments/core.js"));
  const cliCore = readFileSync(path.join(REPO_ROOT, "packages/tooldrawer/src/shared/find-moments/core.js"));
  assert.equal(browserCore.equals(cliCore), true);

  const browserFiles = [
    "src/tools/find-moments/core.js",
    "src/tools/find-moments/assets.js",
    "src/tools/find-moments/worker.js",
    "src/tools/find-moments/sample.js",
    "src/tools/find-moments.js",
  ];
  for (const rel of browserFiles) {
    const src = readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.equal(/\bexport\s+default\b/.test(src), false, `${rel} must not contain a default export`);
  }
});

test("a stalled or rejected seek never passes the previous picture to the video search", async t => {
  const { seekVideo } = await import("../src/tools/find-moments/scan.js");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = { duration: 8, currentTime: 1, readyState: 4 };
  const pending = assert.rejects(seekVideo(stalled, 5), { code: "decode_failed" });
  t.mock.timers.tick(6000);
  await pending;
  assert.equal(stalled.onseeked, null);
  assert.equal(stalled.onerror, null);
  await assert.rejects(seekVideo({
    duration: 8,
    get currentTime() { return 1; },
    set currentTime(_) { throw new Error("seek refused"); },
  }, 5), { code: "decode_failed" });
});

test("the video clock starts with the first picture even when Chrome reveals the end on a later seek", async () => {
  const { loadVideoMetadata, seekVideo } = await import("../src/tools/find-moments/scan.js");
  const video = {
    videoWidth: 640, videoHeight: 360,
    load() {
      this.first = this.src === "late" ? 1.5 : 0;
      this.duration = 5;
      this.time = 0;
      this.readyState = 1;
      this.onloadedmetadata();
    },
    get currentTime() { return this.time; },
    set currentTime(t) {
      this.time = Math.max(this.first, Math.min(t, this.duration));
      if (this.time >= 4.9) this.duration = this.first + 5;
      this.readyState = 4;
      queueMicrotask(() => this.onseeked());
    },
  };
  const late = await loadVideoMetadata(video, "late");
  assert.equal(late.start, 1.5);
  assert.equal(late.duration, 5);
  await seekVideo(video, 0.5);
  assert.equal(video.currentTime, 2);
  await seekVideo(video, 4.5);
  assert.equal(video.currentTime, 6);
  assert.equal((await loadVideoMetadata(video, "normal")).start, 0);
  await seekVideo(video, 0.5);
  assert.equal(video.currentTime, 0.5);
});

test("a seek into the last frame stays there even on a two-frame 60 fps clip", async () => {
  const { seekVideo } = await import("../src/tools/find-moments/scan.js");
  const video = {
    duration: 2 / 60,
    readyState: 4,
    get currentTime() { return this.time ?? 0; },
    set currentTime(t) {
      this.time = t;
      queueMicrotask(() => this.onseeked());
    },
  };
  const [sample] = sampleTimestamps(video.duration, 1);
  assert.equal(sample, 0.02);
  await seekVideo(video, sample);
  assert.equal(video.currentTime, sample);
  await seekVideo(video, video.duration);
  assert.ok(video.currentTime >= 1 / 60 && video.currentTime < video.duration);
});

test("shared scan keeps frame centers, full-frame high-quality pixels and the partial final TinyCLIP batch", async (t) => {
  const { scanFrames } = await import("../src/tools/find-moments/scan.js");
  const times = sampleTimestamps(9, 1);
  const drawn = [];
  const context = {
    drawImage(video, ...rect) {
      assert.equal(this.imageSmoothingQuality, "high");
      assert.deepEqual(rect, [0, 0, 224, 224]);
      drawn.push(video.currentTime);
    },
    getImageData() {
      const data = new Uint8ClampedArray(224 * 224 * 4);
      data[0] = drawn.length;
      return { data };
    },
  };
  const prior = globalThis.document;
  t.after(() => {
    if (prior === undefined) delete globalThis.document;
    else globalThis.document = prior;
  });
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  const video = {
    duration: 9,
    get currentTime() { return this.time ?? 0; },
    set currentTime(time) { this.time = time; queueMicrotask(() => this.onseeked()); },
  };
  const batches = [];
  const frames = await scanFrames(null, video, times, 1, {
    encode(pixels, count) {
      batches.push(count);
      const stride = 3 * 224 * 224;
      assert.equal(pixels.length, stride * count);
      return { dim: 1, embeddings: Float32Array.from({ length: count }, (_, i) => pixels[i * stride]) };
    },
  });
  assert.deepEqual(drawn, times);
  assert.deepEqual(batches, [8, 1]);
  assert.deepEqual(frames.map(f => f.t), times);
  for (const [i, frame] of frames.entries()) {
    assert.equal(frame.embedding[0], Math.fround(((i + 1) / 255 - CLIP_MEAN[0]) / CLIP_STD[0]));
    assert.equal(frame.audioRms, null);
  }
});

test("only the first batch of pixels can be prepared before the model is ready", async t => {
  const { scanFrames } = await import("../src/tools/find-moments/scan.js");
  const before = { document: globalThis.document, OfflineAudioContext: globalThis.OfflineAudioContext };
  t.after(() => Object.assign(globalThis, before));
  const log = [];
  const context = {
    drawImage() { log.push("draw"); },
    getImageData() { return { data: new Uint8ClampedArray(224 * 224 * 4) }; },
  };
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() { throw Error("silent"); }
  };
  const file = { async arrayBuffer() { log.push("audio"); return new ArrayBuffer(0); } };
  const video = {
    duration: 9,
    get currentTime() { return this.time ?? 0; },
    set currentTime(time) { this.time = time; queueMicrotask(() => this.onseeked()); },
  };
  for (const outcome of ["cancel", "failure", "success"]) {
    log.length = 0;
    const gate = Promise.withResolvers();
    const job = new AbortController();
    const scan = scanFrames(file, video, sampleTimestamps(9, 1), 1, {
      signal: job.signal, ready: gate.promise,
      encode(pixels, count) {
        log.push(count);
        return { dim: 1, embeddings: new Float32Array(count) };
      },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(log, Array(8).fill("draw"));
    if (outcome === "cancel") job.abort();
    if (outcome === "failure") gate.reject(Error("session failed"));
    else gate.resolve();
    if (outcome === "success") {
      assert.equal((await scan).length, 9);
      assert.deepEqual(log.slice(8), ["audio", 8, "draw", 1]);
    } else {
      await assert.rejects(scan, outcome === "cancel" ? { name: "AbortError" } : /session failed/);
      assert.equal(log.length, 8);
    }
  }
});
