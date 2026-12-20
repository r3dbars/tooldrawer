import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { errors, maskScores, audioStats, noisy, snr, cleanupScores } from "../scripts/bench/metrics.mjs";

test("benchmark inventory covers each current tool and shared model", () => {
  const tools = Object.fromEntries(TOOL_REGISTRY.map(t => [t.id, t.model]));
  assert.deepEqual(tools, {
    "split-song": "HTDemucs v4",
    "depth-pop": "Depth Anything V2",
    youtube: "Public captions",
    "find-source": "BGE Micro",
    "private-copy": "Ettin",
    "clip-proof": "Whisper Tiny",
    "missing-receipts": "Tesseract",
    "blur-faces": "Face Detector",
    "support-ticket": "Tesseract",
    "compare-estimates": "Tesseract",
    "speaker-turns": "Pyannote",
    "product-photos": "OR-MBG",
    "searchable-pdf": "Tesseract",
    "bleep": "Whisper Tiny",
    "clean-contacts": "CSV",
    "feedback": "BGE Micro",
    "translate-subtitles": "Marian",
    "edit-audio": "Whisper Tiny",
    "fill-forms": "PDF-lib",
    "find-screenshot": "BGE Micro",
    "handwriting": "TrOCR",
    "listening-queue": "Kokoro 82M",
    "find-sound": "YAMNet",
    attention: "UniSal",
    charts: "PP-DocLayout-S",
    grab: "EdgeTAM",
    whiteboard: "M-LSD Tiny",
    takes: "Gesture Recognizer",
    upscale: "Real-ESRGAN", cluster: "BGE Micro",
    trace: "TEED", erase: "MI-GAN", compare: "MiniLM",
    "client-check": "Ettin", "fit-thread": "Granite", dumpling: "Face Landmarker",
    voice: "Kokoro 82M", audiobook: "Kokoro 82M",
    transcribe: "Moonshine Tiny", caption: "Whisper Tiny", clip: "Whisper Tiny",
    redact: "Tesseract", extract: "Tesseract", spreadsheet: "Tesseract",
    cutout: "OR-MBG", "clean-audio": "RNNoise",
  });
});

test("benchmark needs explicit opt-in and rejects unknown tasks", () => {
  const args = ["scripts/bench/run.mjs"];
  assert.match(execFileSync(process.execPath, args, { encoding: "utf8" }), /--run/);
  assert.throws(() => execFileSync(process.execPath, [...args, "--run", "anything"]));
});

test("WER normalizes words, counts insertions, substitutions and omissions", () => {
  assert.deepEqual(errors("A red kite!", "a RED kite"), { edits: 0, count: 3, rate: 0 });
  assert.equal(errors("twelve cups and three plates", "12 cups and 3 plates").edits, 0);
  assert.equal(errors("a red kite", "one kite").edits, 2);
  assert.equal(errors("a", "a b c").rate, 2);
  assert.equal(errors("a red kite", "").rate, 1);
  assert.throws(() => errors("", "hello"));
});

test("OCR ignores layout whitespace but preserves case, currency and punctuation", () => {
  assert.equal(errors("Pen   $1.50", "Pen\n$1.50", "char").edits, 0);
  assert.equal(errors("Pen $1.50", "pen 150", "char").edits, 3);
});

test("foreground threshold, soft edges and invalid shapes", () => {
  assert.deepEqual(maskScores([0, 255], [0, 255]), { iou: 1, alphaMAE: 0 });
  assert.equal(maskScores([127, 128, 255], [128, 128, 0]).iou, 1 / 3);
  assert.equal(maskScores([255, 255], [0, 255]).alphaMAE, 0.5);
  assert.throws(() => maskScores([1], []));
  assert.throws(() => maskScores([0], [0]));
});

test("deterministic noise matches target SNR, silence and corrupted PCM fail", () => {
  const clean = Float32Array.from({ length: 960 }, (_, i) => Math.sin(i) * 0.2);
  const mix = noisy(clean, 10);
  assert.deepEqual(mix, noisy(clean, 10));
  assert.ok(Math.abs(snr(clean, mix) - 10) < 1e-5);
  assert.equal(audioStats(clean, 48000).seconds, 0.02);
  assert.equal(audioStats([0, -1, 1, 0], 2).clipped, 0.5);
  for (const bad of [[], [0], [NaN], [Infinity]]) assert.throws(() => audioStats(bad, 10));
  assert.throws(() => snr(clean, []));
});

test("cleanup distinguishes a one-frame delay from actual distortion", () => {
  const clean = Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i / 7) * 0.1);
  const mix = noisy(clean, 10);
  const delayed = new Float32Array(clean.length);
  delayed.set(clean.subarray(0, -480), 480);
  const score = cleanupScores(clean, mix, delayed);
  assert.equal(score.lagSamples, 480);
  assert.ok(score.gainDb < 0 && score.alignedGainDb > 100);
  assert.equal(cleanupScores(clean, mix, mix).alignedGainDb, 0);
});
