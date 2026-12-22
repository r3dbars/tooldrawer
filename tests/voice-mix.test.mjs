import { test } from "node:test";
import assert from "node:assert/strict";
import { keepVoice, voiceLevels, voiceMix } from "../src/tools/voice-mix.js";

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

// The mix as one loop, before it could pause, kept here as the reference.
function reference(cleaned, original, voice, frame, state = {}) {
  const levels = voiceLevels(voice, state.level);
  state.level = levels.at(-1);
  let { last = 0, energy = 0, pairs = 0 } = state;
  for (let i = 0; i < cleaned.length; i++) {
    const residual = original[i] - cleaned[i];
    if (!Number.isFinite(residual)) { last = 0; continue; }
    energy += residual * residual;
    pairs += residual * last;
    last = residual;
  }
  const amount = energy ? Math.max(0, Math.min(1, (pairs / energy - 0.5) / 0.3)) : 0;
  const blend = 1 - Math.exp(-2 * Math.PI * 350 / 48000);
  let { previous = 0, low = 0 } = state;
  for (let k = 0; k < levels.length; k++) {
    const start = k * frame, end = Math.min(start + frame, cleaned.length);
    let power = 0;
    for (let i = start; i < end; i++) power += cleaned[i] * cleaned[i];
    const next = end > start && Math.sqrt(power / (end - start)) >= 0.002 ? levels[k] : 0;
    for (let i = start; i < end; i++) {
      const sample = Number.isFinite(original[i]) ? original[i] : 0;
      low += blend * (sample - low);
      const level = previous + ((next - previous) * (i - start + 1)) / frame;
      if (level) cleaned[i] += VOICE_MIX * level * (sample - amount * low);
    }
    previous = next;
  }
  Object.assign(state, { previous, low, last, energy, pairs });
  return cleaned;
}

// Hum, speech over hum, digital silence, hiss and bad samples, ending part way through a frame.
function mixedRecording(frames = 700) {
  const size = 480, length = frames * size + 173;
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5;
  const original = new Float32Array(length), cleaned = new Float32Array(length);
  const voice = new Float32Array(Math.ceil(length / size));
  for (let i = 0; i < length; i++) {
    const part = Math.floor((5 * i) / length), hum = 0.2 * Math.sin(2 * Math.PI * 60 * i / 48000);
    const speech = 0.3 * Math.sin(i / 17) * Math.sin(i / 4000);
    if (part === 0) original[i] = hum;
    else if (part === 1) [original[i], cleaned[i]] = [hum + speech, speech * 0.9];
    else if (part === 3) [original[i], cleaned[i]] = [speech + random() * 0.2, speech * 0.8 + random() * 0.01];
    else if (part === 4) [original[i], cleaned[i]] = [hum + speech * 0.2, speech * 0.15];
  }
  for (let k = 0; k < voice.length; k++) voice[k] = Math.abs(Math.sin(k / 23));
  original[size * 200 + 5] = NaN;
  original[size * 300] = Infinity;
  original[length - 1] = -Infinity;
  return { size, original, cleaned, voice };
}
// The page's way: each pass over the frames, a few at a time.
const inSteps = frames => (cleaned, original, voice, size, state) => {
  const mix = voiceMix(cleaned, original, voice, size, state);
  for (const pass of [mix.measure, mix.add])
    for (let k = 0; k < voice.length; k += frames) pass(k, Math.min(k + frames, voice.length));
};
const bits = samples => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);

test("the mix in steps matches the mix in one go, sample for sample", () => {
  const { size, original, cleaned, voice } = mixedRecording();
  const wantedState = {}, wanted = reference(cleaned.slice(), original, voice, size, wantedState);
  assert.notDeepEqual(bits(wanted), bits(cleaned), "the recording must exercise the mix");
  assert.ok(wantedState.pairs / wantedState.energy > 0.5, "the hum filter must be on");
  const wholeState = {}, whole = keepVoice(cleaned.slice(), original, voice, size, wholeState);
  assert.ok(bits(whole).equals(bits(wanted)));
  assert.deepEqual(wholeState, wantedState);
  for (const frames of [1, 7, 100, voice.length - 1, voice.length, voice.length + 5, Infinity]) {
    const state = {}, out = cleaned.slice();
    inSteps(frames)(out, original, voice, size, state);
    assert.ok(bits(out).equals(bits(wanted)), `${frames} frames a step changed the samples`);
    assert.deepEqual(state, wantedState);
  }
});

test("the mix in steps carries its state from one block of a long recording to the next", () => {
  const { size, original, cleaned, voice } = mixedRecording();
  // long-clean.js mixes whole-frame blocks and ends on a short one.
  const blocks = mix => {
    const out = cleaned.slice(), state = {};
    for (let k = 0; k < voice.length; k += 200) {
      const at = [k * size, (k + 200) * size];
      mix(out.subarray(...at), original.subarray(...at), voice.subarray(k, k + 200), size, state);
    }
    mix(new Float32Array(), new Float32Array(), new Float32Array(), size, state);
    return { out, state };
  };
  const wanted = blocks(reference);
  const runs = { keepVoice, 1: inSteps(1), 33: inSteps(33), 100: inSteps(100) };
  for (const [name, mix] of Object.entries(runs)) {
    const got = blocks(mix);
    assert.ok(bits(got.out).equals(bits(wanted.out)), name + " changed the samples");
    assert.deepEqual(got.state, wanted.state, name);
  }
});
