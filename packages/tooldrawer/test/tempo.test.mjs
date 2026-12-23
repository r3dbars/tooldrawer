// Speed up the normal take while preserving pitch and brief consonants.
import assert from "node:assert/strict";
import { test } from "node:test";
import { faster } from "../src/core/tempo.mjs";
import { speakToBuffer } from "../src/tools/speak.mjs";

const RATE = 24000, SPEEDS = [1.1, 1.25, 1.4, 1.5, 1.75, 2];
const peak = (pcm) => pcm.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
// A steady voice-like tone: a pitch and two overtones.
const tone = (hz, seconds) => Float32Array.from({ length: RATE * seconds }, (_, i) =>
  [0.3, 0.15, 0.1].reduce((sum, level, n) => sum + level * Math.sin((2 * Math.PI * hz * (n + 1) * i) / RATE), 0));

test("normal and slower speech pass through untouched", () => {
  const pcm = tone(120, 1);
  for (const speed of [0.5, 0.75, 1]) assert.equal(faster(pcm, RATE, speed), pcm);
});

test("the length follows the speed and the pitch stays", () => {
  for (const hz of [85, 120, 220]) {
    const pcm = tone(hz, 3);
    for (const speed of SPEEDS) {
      const out = faster(pcm, RATE, speed);
      assert.equal(out.length, Math.round(pcm.length / speed));
      let cycles = 0, jump = 0, was = 0;
      for (let i = 1; i < pcm.length; i++) was = Math.max(was, Math.abs(pcm[i] - pcm[i - 1]));
      for (let i = 1; i < out.length; i++) {
        if (out[i - 1] < 0 && out[i] >= 0) cycles++;
        jump = Math.max(jump, Math.abs(out[i] - out[i - 1]));
      }
      const heard = cycles / (out.length / RATE);
      assert.ok(Math.abs(heard / hz - 1) < 0.02, `${hz} Hz at ${speed}x came out at ${heard.toFixed(1)} Hz`);
      // No clicks where the pieces join.
      assert.ok(jump < was * 1.05, `${hz} Hz at ${speed}x jumps ${(jump / was).toFixed(2)} times as far`);
    }
  }
});

test("brief bursts stay audible without doubling their energy up to 1.5x", () => {
  // 8 ms bursts, about the length of a "t" or "p", spread over every position in a step.
  const pcm = new Float32Array(RATE * 33), size = RATE * 0.008, starts = [];
  let seed = 1;
  for (let n = 0; n < 300; n++) {
    const start = Math.round((0.05 + n * 0.1073) * RATE);
    starts.push(start);
    for (let i = 0; i < size; i++) pcm[start + i] = (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  }
  // Below a tenth of its power, 10 dB down, a consonant would be gone. Above 1.6, it was said twice.
  const power = (samples) => samples.reduce((sum, v) => sum + v * v, 0);
  for (const speed of [1.1, 1.25, 1.4, 1.5]) {
    const out = faster(pcm, RATE, speed);
    for (const start of starts) {
      const at = Math.round(start / speed);
      const kept = power(out.subarray(Math.max(0, at - 600), at + 720)) / power(pcm.subarray(start, start + size));
      assert.ok(kept > 0.1 && kept < 1.6, `a burst kept ${kept.toFixed(2)} of its power at ${speed}x`);
    }
  }
});

test("the sound never gets louder, and silence, very short and full-scale input are safe", () => {
  let seed = 7;
  const loud = Float32Array.from({ length: RATE }, () => ((seed = (seed * 16807) % 2147483647) % 2 ? 0.98 : -0.98));
  for (const speed of SPEEDS) {
    assert.ok(peak(faster(loud, RATE, speed)) <= Math.fround(0.98) + 1e-6);
    assert.equal(peak(faster(new Float32Array(RATE), RATE, speed)), 0);
    for (const length of [0, 1, 100, 480, 481, 700, 961]) {
      const out = faster(loud.subarray(0, length), RATE, speed);
      assert.equal(out.length, Math.round(length / speed));
      assert.ok(out.every(Number.isFinite), `${length} samples at ${speed}x`);
    }
  }
});

test("fast speech is the normal take made shorter, whatever was voiced before it", async () => {
  const text = "Stack nine fresh apples. Shut the back gate.";
  const samples = (wav) => new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
  const fast = await speakToBuffer({ text, speed: 1.5 });
  const normal = await speakToBuffer({ text });
  assert.equal(fast.speed, 1.5);
  assert.notEqual(fast.sha256, normal.sha256);
  // Two sentences are shortened one at a time, so each may round by a sample.
  assert.ok(Math.abs(samples(fast.wav).length - samples(normal.wav).length / 1.5) <= 2);
  assert.ok(peak(samples(fast.wav)) <= peak(samples(normal.wav)) + 1);
  assert.equal((await speakToBuffer({ text, speed: 1.5 })).sha256, fast.sha256);
  assert.equal((await speakToBuffer({ text })).sha256, normal.sha256);
});
