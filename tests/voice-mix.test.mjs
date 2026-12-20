import { test } from "node:test";
import assert from "node:assert/strict";
import { keepVoice, voiceLevels } from "../src/tools/voice-mix.js";

// The level measured in docs/model-benchmarks.md#audio-enhancer: -20 dB of the original.
const VOICE_MIX = 0.1;
const FRAME = 4;
const step = n => Math.exp(-2 * Math.PI * 350 * n / 48000);
// Cleaned speech well above the pause level, so only the voice decides the mix.
const SPEECH = 0.01;
const near = (a, b) => Math.abs(a - b) < 1e-6;

test("pauses with no voice stay exactly as RNNoise cleaned them", () => {
  const cleaned = Float32Array.from({ length: 12 }, (_, i) => i / 100);
  const before = cleaned.slice();
  keepVoice(cleaned, new Float32Array(12).fill(0.5), new Float32Array(3), FRAME);
  assert.deepEqual(cleaned, before);
});

test("a voiced frame keeps a tenth of the filtered original, gliding in and fading out", () => {
  const original = new Float32Array(16).fill(1);
  const cleaned = new Float32Array(16).fill(SPEECH);
  // frame 1 is voiced, frames 2 and 3 are not
  keepVoice(cleaned, original, Float32Array.of(0, 0.9, 0.1, 0), FRAME);
  assert.deepEqual([...cleaned.subarray(0, 4)].map(v => +v.toFixed(6)), [SPEECH, SPEECH, SPEECH, SPEECH]);
  // glides from 0 to the full mix across the voiced frame, never a step
  const rise = [...cleaned.subarray(4, 8)];
  for (let i = 1; i < rise.length; i++) assert.ok(rise[i] > rise[i - 1]);
  assert.ok(near(rise[3], SPEECH + VOICE_MIX * step(8)));
  // then fades toward 0.9 and 0.81 of the mix after the voice stops
  assert.ok(near(cleaned[11], SPEECH + VOICE_MIX * 0.9 * step(12)));
  assert.ok(near(cleaned[15], SPEECH + VOICE_MIX * 0.81 * step(16)));
});

test("the mix never changes the length and follows the voice threshold", () => {
  assert.deepEqual([...voiceLevels(Float32Array.of(0.4, 0.6, 0.2))].map(v => +v.toFixed(2)), [0, 1, 0.9]);
  const cleaned = new Float32Array(10).fill(SPEECH);
  assert.equal(keepVoice(cleaned, new Float32Array(10).fill(1), Float32Array.of(1, 1, 1), FRAME).length, 10);
  assert.ok(near(cleaned[9], SPEECH + VOICE_MIX * step(10)));
});

test("a frame RNNoise cleared to near silence stays a pause even while it hears a voice", () => {
  // Frame 0 holds speech, frame 1 is a pause RNNoise silenced (-60 dBFS) while its voice flag is still on.
  const cleaned = Float32Array.of(SPEECH, SPEECH, SPEECH, SPEECH, 0.001, -0.001, 0.001, -0.001);
  keepVoice(cleaned, new Float32Array(8).fill(0.5), Float32Array.of(1, 1), FRAME);
  assert.ok(cleaned[3] > SPEECH);
  // The pause glides back to nothing from the speech frame's level and ends exactly as cleaned.
  assert.ok(near(cleaned[7], -0.001));
});

test("the added voice rejects hum without filtering the cleaned signal", () => {
  const rate = 48000;
  function gain(hz) {
    const input = Float32Array.from({ length: rate }, (_, i) => Math.sin(2 * Math.PI * hz * i / rate));
    const clean = new Float32Array(rate).fill(SPEECH);
    keepVoice(clean, input, new Float32Array(100).fill(1), 480);
    return Math.sqrt(clean.slice(rate / 2).reduce((sum, v) => sum + (v - SPEECH) ** 2, 0) * 4 / rate);
  }
  assert.ok(gain(60) < 0.02);
  assert.ok(gain(2000) > 0.095);
});

test("an invalid input sample cannot poison the filter for the rest of the recording", () => {
  const clean = new Float32Array(12).fill(SPEECH);
  const input = new Float32Array(12).fill(0.25);
  input[1] = NaN;
  input[5] = Infinity;
  keepVoice(clean, input, Float32Array.of(0, 1, 1), FRAME);
  assert.ok(clean.every(Number.isFinite));
  assert.ok(clean[11] > SPEECH);
});

test("uncorrelated residual samples leave the speech mix unchanged", () => {
  const input = Float32Array.from({ length: 960 }, (_, i) => SPEECH + [0.5, 0, -0.5, 0][i % 4]);
  const out = new Float32Array(960).fill(SPEECH);
  keepVoice(out, input, Float32Array.of(1, 1), 480);
  for (let i = 480; i < out.length; i++) assert.ok(near(out[i], SPEECH + VOICE_MIX * input[i]));
});
