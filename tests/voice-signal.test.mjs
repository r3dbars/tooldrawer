import test from "node:test";
import assert from "node:assert/strict";
import { packVoice } from "../src/tools/voice-pcm.js";
import { encodeWav } from "../src/tools/encode-wav.js";

const pack = pcm => packVoice(pcm, 24000);
const ints = audio => Array.from(new Int16Array(audio.buffer, audio.byteOffset, audio.byteLength / 2));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
async function readWav(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const tag = at => String.fromCharCode(...bytes.subarray(at, at + 4));
  return {
    bytes, tag, riff: view.getUint32(4, true), format: view.getUint16(20, true),
    channels: view.getUint16(22, true), rate: view.getUint32(24, true), byteRate: view.getUint32(28, true),
    align: view.getUint16(32, true), bits: view.getUint16(34, true), size: view.getUint32(40, true),
  };
}

test("silent and nonfinite speech is rejected, quiet speech is kept", () => {
  const bad = [
    new Float32Array(0), new Float32Array(480), Float32Array.of(-0, 0),
    Float32Array.of(NaN, 0.5), Float32Array.of(0.5, NaN, 0.5),
    Float32Array.of(0.5, Infinity), Float32Array.of(-Infinity, 0.5), [0.5, undefined],
  ];
  for (const pcm of bad) assert.throws(() => pack(pcm), { message: "Invalid voice output" });
  const quiet = pack(new Float32Array(96).fill(2e-5));
  assert.deepEqual(ints(quiet.audio), Array(96).fill(0));
  assert.equal(quiet.peaks.length, 1);
  assert.ok(quiet.peaks[0] > 0);
});

test("out-of-range samples clip symmetrically and the waveform uses clipped values", () => {
  const { audio, peaks } = pack(Float32Array.of(1.5, -1.5, 3e38, -3e38, 1, -1, 0.5, -0.5));
  assert.deepEqual(ints(audio), [32767, -32767, 32767, -32767, 32767, -32767, 16383, -16383]);
  close(peaks[0], Math.sqrt(6.5 / 8));
  assert.ok(peaks[0] <= 1);
});

test("a voice's fixed level moves every sample alike, and only its peaks bend, to -1 dB at most", () => {
  const ramp = Float32Array.from({ length: 2001 }, (_, i) => (i - 1000) / 500);
  for (const gain of [0.7, 1, 2]) {
    const out = ints(packVoice(ramp, 24000, gain).audio);
    ramp.forEach((v, i) => {
      if (Math.abs(v * gain) <= 0.7) assert.ok(Math.abs(out[i] - v * gain * 32767) <= 1, `${v} at ${gain}`);
      if (i) assert.ok(out[i] >= out[i - 1], "a louder sample never comes out quieter");
    });
    assert.ok(Math.max(...out.map(Math.abs)) <= 32767 * 10 ** (-1 / 20));
  }
  assert.deepEqual(ints(packVoice(Float32Array.of(3e38, -3e38), 24000, 2).audio), [29162, -29162]);
});

test("a short tail gets its own waveform bin averaged over its own samples", () => {
  for (const [length, bins] of [[1, 1], [95, 1], [96, 1], [97, 2], [100, 2], [192, 2], [193, 3]]) {
    const pcm = Float32Array.from({ length }, (_, i) => i < 96 ? 0.5 : 0.75);
    const { audio, peaks } = pack(pcm);
    assert.equal(audio.byteLength, length * 2);
    assert.equal(peaks.length, bins);
    close(peaks[0], 0.5);
    if (length > 96) close(peaks[bins - 1], 0.75);
  }
});

test("a repeated segment packs identically into fresh buffers the worker can transfer", () => {
  const model = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 7) * 0.6);
  const segment = model.subarray(100, 292);
  const once = pack(segment);
  const again = pack(segment);
  assert.deepEqual(again, once);
  assert.notEqual(again.audio.buffer, once.audio.buffer);
  const twice = new Float32Array(segment.length * 2);
  twice.set(segment);
  twice.set(segment, segment.length);
  const joined = pack(twice);
  assert.deepEqual(ints(joined.audio), [...ints(once.audio), ...ints(once.audio)]);
  assert.deepEqual(Array.from(joined.peaks), [...once.peaks, ...once.peaks]);
  for (const out of [once.audio, once.peaks]) {
    assert.notEqual(out.buffer, model.buffer);
    assert.equal(out.byteOffset, 0);
    assert.equal(out.buffer.byteLength, out.byteLength);
  }
  structuredClone(once, { transfer: [once.audio.buffer, once.peaks.buffer] });
  assert.equal(model.byteLength, 4000);
  assert.equal(segment[0], model[100]);
});

test("packed sentences, gaps and repeated views encode into a consistent PCM WAV", async () => {
  const empty = await readWav(encodeWav([], 24000));
  assert.equal(empty.bytes.length, 44);
  assert.equal(empty.riff, 36);
  assert.equal(empty.size, 0);

  const first = pack(Float32Array.from({ length: 97 }, (_, i) => Math.sin(i / 3) * 1.2)).audio;
  const second = pack(Float32Array.from({ length: 50 }, (_, i) => Math.cos(i / 4) * 0.3)).audio;
  const gap = new Uint8Array(Math.round(24000 * 0.18) * 2);
  // The voice tool hands encodeWav views into larger output buffers.
  const host = new Uint8Array(second.byteLength + 6).fill(0xff);
  host.set(second, 4);
  const view = host.subarray(4, 4 + second.byteLength);
  const chunks = [first, gap, view, first];
  const blob = encodeWav(chunks, 24000);
  const wav = await readWav(blob);
  const data = chunks.reduce((n, c) => n + c.byteLength, 0);
  assert.equal(blob.type, "audio/wav");
  assert.deepEqual([wav.tag(0), wav.tag(8), wav.tag(12), wav.tag(36)], ["RIFF", "WAVE", "fmt ", "data"]);
  assert.deepEqual(
    [wav.riff, wav.format, wav.channels, wav.rate, wav.byteRate, wav.align, wav.bits, wav.size],
    [36 + data, 1, 1, 24000, 48000, 2, 16, data],
  );
  assert.equal(wav.bytes.length, 44 + data);
  assert.deepEqual(wav.bytes.subarray(44), Uint8Array.from(chunks.flatMap(c => Array.from(c))));
  assert.equal(new Int16Array(wav.bytes.buffer, 44, 1)[0], ints(first)[0]);
  assert.equal(wav.size % 2, 0);
});
