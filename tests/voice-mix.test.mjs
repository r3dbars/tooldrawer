import { test } from "node:test";
import assert from "node:assert/strict";
import { keepVoice, voiceLevels } from "../src/tools/voice-mix.js";

// The level measured in docs/model-benchmarks.md#audio-enhancer: -20 dB of the original.
const VOICE_MIX = 0.1;

const FRAME = 4;

test("pauses with no voice stay exactly as RNNoise cleaned them", () => {
  const cleaned = Float32Array.from({ length: 12 }, (_, i) => i / 100);
  const before = cleaned.slice();
  keepVoice(cleaned, new Float32Array(12).fill(0.5), new Float32Array(3), FRAME);
  assert.deepEqual(cleaned, before);
});

test("a voiced frame keeps a tenth of the original, gliding in and fading out", () => {
  const original = new Float32Array(16).fill(1);
  const cleaned = new Float32Array(16);
  // frame 1 is voiced, frames 2 and 3 are not
  keepVoice(cleaned, original, Float32Array.of(0, 0.9, 0.1, 0), FRAME);
  assert.deepEqual([...cleaned.subarray(0, 4)], [0, 0, 0, 0]);
  // glides from 0 to the full mix across the voiced frame, never a step
  const rise = [...cleaned.subarray(4, 8)];
  for (let i = 1; i < rise.length; i++) assert.ok(rise[i] > rise[i - 1]);
  assert.ok(Math.abs(rise[3] - VOICE_MIX) < 1e-6);
  // then fades toward 0.9 and 0.81 of the mix after the voice stops
  assert.ok(Math.abs(cleaned[11] - VOICE_MIX * 0.9) < 1e-6);
  assert.ok(Math.abs(cleaned[15] - VOICE_MIX * 0.81) < 1e-6);
});

test("the mix never changes the length and follows the voice threshold", () => {
  assert.deepEqual([...voiceLevels(Float32Array.of(0.4, 0.6, 0.2))].map(v => +v.toFixed(2)), [0, 1, 0.9]);
  const cleaned = new Float32Array(10);
  assert.equal(keepVoice(cleaned, new Float32Array(10).fill(1), Float32Array.of(1, 1, 1), FRAME).length, 10);
  assert.ok(Math.abs(cleaned[9] - VOICE_MIX) < 1e-6);
});
