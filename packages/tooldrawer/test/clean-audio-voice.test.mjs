import { fileURLToPath } from "node:url";
import { decodeAudioToMono } from "../src/core/audio.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Rnnoise } from "@shiguredo/rnnoise-wasm";
import { denoiseSamples48k } from "../src/tools/clean-audio.mjs";
import { keepVoice, VOICE_MIX } from "../src/shared/voice-mix.js";

const RATE = 48000, FRAME = 480, DELAY = 960;

// Keep the recording's quiet background on both sides of a second of speech.
async function recordedVoice() {
  const path = fileURLToPath(new URL("../../../public/examples/jfk.wav", import.meta.url));
  const { samples } = await decodeAudioToMono(path, RATE);
  const quiet = samples.slice(0, RATE / 4);
  const input = new Float32Array(2 * RATE);
  input.set(quiet);
  input.set(quiet, RATE / 4);
  input.set(samples.subarray(0.25 * RATE, 1.25 * RATE), RATE / 2);
  input.set(quiet, 1.5 * RATE);
  input.set(quiet, 1.75 * RATE);
  return input;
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
  const input = await recordedVoice();
  const cli = await denoiseSamples48k(input);
  const { out, voice } = await plain(input);
  assert.ok(voice.filter(p => p > 0.5).length >= 20, "the recording should read as a voice");
  const expected = keepVoice(out.slice(), input, voice, FRAME);
  assert.equal(cli.length, input.length);
  let worst = 0, mixed = 0;
  for (let i = 0; i < cli.length; i++) {
    worst = Math.max(worst, Math.abs(cli[i] - expected[i]));
    mixed = Math.max(mixed, Math.abs(cli[i] - out[i]));
  }
  assert.ok(worst < 1e-6, `CLI differs from the shared mix by ${worst}`);
  // The mix is audible under the recording, and never more than VOICE_MIX of the filtered signal's peak...
  const decay = Math.exp(-2 * Math.PI * 350 / RATE);
  let high = 0, peak = 0;
  for (let i = 0; i < input.length; i++) {
    high = decay * (high + input[i] - (input[i - 1] ?? 0));
    peak = Math.max(peak, Math.abs(high));
  }
  assert.ok(mixed > 0.01 && mixed <= VOICE_MIX * peak + 1e-6, `mix under the voice: ${mixed} (peak ${peak})`);
  // ...and the background before speech stays exactly as RNNoise cleaned it.
  for (let i = 0; i < RATE * 0.3; i++) assert.equal(cli[i], out[i], `sample ${i} before the voice`);
});
