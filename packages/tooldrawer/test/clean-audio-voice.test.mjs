import { test } from "node:test";
import assert from "node:assert/strict";
import { Rnnoise } from "@shiguredo/rnnoise-wasm";
import { denoiseSamples48k } from "../src/tools/clean-audio.mjs";
import { keepVoice, VOICE_MIX } from "../src/shared/voice-mix.js";

const RATE = 48000, FRAME = 480, DELAY = 960;

// A sung vowel with a syllable rhythm between 0.5 s and 1.5 s over faint hiss:
// enough of a voice for RNNoise to flag it, with quiet hiss on both sides.
function vowel() {
  const x = new Float32Array(RATE * 2);
  let seed = 7;
  const hiss = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE, f0 = 140 + 30 * Math.sin(2 * Math.PI * 3 * t);
    const phase = 140 * t - (30 / (6 * Math.PI)) * Math.cos(6 * Math.PI * t);
    let v = 0;
    for (let h = 1; h < 30; h++) {
      const f = h * f0;
      v += (Math.exp(-((f - 700) ** 2) / 2e5) + 0.6 * Math.exp(-((f - 1200) ** 2) / 3e5)
        + 0.3 * Math.exp(-((f - 2500) ** 2) / 5e5)) * Math.sin(2 * Math.PI * h * phase);
    }
    x[i] = (t > 0.5 && t < 1.5 ? 0.15 * v * Math.max(0, Math.sin(5 * Math.PI * t)) ** 0.5 : 0) + 0.01 * hiss();
  }
  return x;
}

// The plain RNNoise pass with the pinned two-frame delay, and its voice flag per output frame.
async function plain(input) {
  globalThis.WorkerGlobalScope ??= class {};
  const model = await Rnnoise.load();
  const state = model.createDenoiseState(), frame = new Float32Array(FRAME);
  const out = new Float32Array(input.length), voice = new Float32Array(Math.ceil(input.length / FRAME));
  for (let i = 0; i < input.length + DELAY; i += FRAME) {
    for (let j = 0; j < FRAME; j++) frame[j] = (input[i + j] ?? 0) * 32768;
    const heard = state.processFrame(frame);
    if (i >= DELAY) {
      for (let j = 0; j < FRAME && i - DELAY + j < out.length; j++) out[i - DELAY + j] = frame[j] / 32768;
      voice[(i - DELAY) / FRAME] = heard;
    }
  }
  state.destroy();
  return { out, voice };
}

test("clean-audio keeps a tenth of the filtered original under a voice, exactly as the website does", async () => {
  const input = vowel();
  const cli = await denoiseSamples48k(input);
  const { out, voice } = await plain(input);
  assert.ok(voice.filter(p => p > 0.5).length >= 20, "the vowel should read as a voice");
  const expected = keepVoice(out.slice(), input, voice, FRAME);
  assert.equal(cli.length, input.length);
  let worst = 0, mixed = 0;
  for (let i = 0; i < cli.length; i++) {
    worst = Math.max(worst, Math.abs(cli[i] - expected[i]));
    mixed = Math.max(mixed, Math.abs(cli[i] - out[i]));
  }
  assert.ok(worst < 1e-6, `CLI differs from the shared mix by ${worst}`);
  // The mix is audible under the vowel, and never more than VOICE_MIX of the filtered signal's peak...
  const decay = Math.exp(-2 * Math.PI * 350 / RATE);
  let high = 0, peak = 0;
  for (let i = 0; i < input.length; i++) {
    high = decay * (high + input[i] - (input[i - 1] ?? 0));
    peak = Math.max(peak, Math.abs(high));
  }
  assert.ok(mixed > 0.01 && mixed <= VOICE_MIX * peak + 1e-6, `mix under the voice: ${mixed} (peak ${peak})`);
  // ...and the hiss before the vowel stays exactly as RNNoise cleaned it.
  for (let i = 0; i < RATE * 0.3; i++) assert.equal(cli[i], out[i], `sample ${i} before the voice`);
});
