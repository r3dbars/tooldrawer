import assert from "node:assert/strict";
import test from "node:test";
import { normalizeDepth } from "../src/tools/depth-pop.js";
import { encodeStereoWav, mixStems } from "../src/tools/split-song.js";

test("normalizeDepth maps finite depth values to [0..255] with percentile clipping", () => {
  const vals = new Float32Array(100);
  for (let i = 0; i < 100; i++) vals[i] = i;
  vals[0] = -1000;
  vals[99] = 1000;
  const { bytes, spread } = normalizeDepth(vals);
  assert.equal(bytes.length, 100);
  assert.ok(spread > 80 && spread < 105, `unexpected spread ${spread}`);
  assert.equal(bytes[0], 0);
  assert.equal(bytes[99], 255);
  assert.ok(bytes[50] > 110 && bytes[50] < 145);
});

test("normalizeDepth handles flat or empty depth maps cleanly", () => {
  assert.deepEqual(normalizeDepth(new Float32Array(0)).spread, 0);
  const flat = normalizeDepth(new Float32Array([5, 5, 5, 5]));
  assert.equal(flat.spread, 0);
  assert.deepEqual([...flat.bytes], [0, 0, 0, 0]);
});

test("mixStems sums active tracks and soft-limits peaks under 1.0", () => {
  const stems = {
    vocals: { left: new Float32Array([0.8, -0.2]), right: new Float32Array([0.6, 0.1]) },
    drums: { left: new Float32Array([0.8, 0.4]), right: new Float32Array([0.6, -0.3]) },
  };
  const mixed = mixStems(stems, ["vocals", "drums"]);
  assert.ok(mixed);
  assert.ok(mixed.left[0] <= 0.991 && mixed.left[0] >= 0.98);
  assert.equal(mixStems(stems, []), null);
});

test("encodeStereoWav produces a valid 16-bit 44.1 kHz stereo WAV header and PCM data", async () => {
  const left = new Float32Array([0, 0.5, -0.5, 1]);
  const right = new Float32Array([0, -0.25, 0.25, -1]);
  const blob = encodeStereoWav(left, right, 44100);
  const buf = Buffer.from(await blob.arrayBuffer());
  assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(buf.subarray(8, 12).toString("ascii"), "WAVE");
  assert.equal(buf.readUInt16LE(22), 2);
  assert.equal(buf.readUInt32LE(24), 44100);
  assert.equal(buf.readUInt16LE(34), 16);
  assert.equal(buf.readUInt32LE(40), 4 * 2 * 2);
  assert.equal(buf.readInt16LE(44 + 4), Math.round(0.5 * 32767));
  assert.equal(buf.readInt16LE(44 + 6), Math.round(-0.25 * 32768));
});
