import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { renderHeart, verifiedAsset } from "../scripts/bench/voice-pair.mjs";

class Tensor {
  constructor(type, data, dims) {
    Object.assign(this, { type, data, dims });
  }
}

const ids = [0, 24, 4, 0];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

test("all three CPU graphs get identical ids and speed, and only their own voice inputs", async () => {
  const style = new Float32Array(510 * 256);
  style[2 * 256] = 0.75;
  for (const engine of ["kokoro", "paradee", "mesm"]) {
    let disposed = false;
    const session = {
      async run({ input_ids, speed, ...voice }, outputs) {
        assert.deepEqual(outputs, ["waveform"]);
        assert.deepEqual(input_ids, new Tensor("int64", BigInt64Array.of(0n, 24n, 4n, 0n), [1, 4]));
        assert.deepEqual(speed, new Tensor("float32", Float32Array.of(1), [1]));
        if (engine === "kokoro") {
          assert.deepEqual(voice, { style: new Tensor("float32", style.slice(512, 768), [1, 256]) });
        } else if (engine === "paradee") {
          assert.deepEqual(voice, { voice: new Tensor("int64", BigInt64Array.of(0n), [1]) });
        } else assert.deepEqual(voice, {});
        return { waveform: { data: Float32Array.of(0, 0.5, -1.2, 0), dims: [1, 4], dispose() { disposed = true; } } };
      },
    };
    const { wav, metrics } = await renderHeart({ Tensor }, session, engine, ids, style);
    assert.equal(disposed, true);
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 24000);
    assert.equal(wav.readUInt32LE(40), 8);
    assert.equal(wav.readInt16LE(46), 16383);
    assert.equal(wav.readInt16LE(48), -32767);
    assert.equal(metrics.clipped, 0.25);
    assert.equal(metrics.seconds, 4 / 24000);
    assert.equal(metrics.wavSha256, sha256(wav));
    assert.ok(Number.isFinite(metrics.realTimeFactor));
  }
});

test("reject invalid inputs before calling the graph", async () => {
  for (const bad of [[0, 0], [0, 178, 0], [2, 3, 0], [0, 4, 5], [0, ...Array(511).fill(5), 0]]) {
    await assert.rejects(renderHeart({}, null, "mesm", bad), /padded/);
  }
  await assert.rejects(renderHeart({ Tensor }, null, "kokoro", ids), /style/);
  await assert.rejects(renderHeart({ Tensor }, null, "other", ids), /Unknown/);
});

test("release invalid output even for a signal that becomes silence only after PCM packing", async () => {
  for (const [values, dims, error] of [
    [[0], [1, 1], /silent/], [[NaN], [1, 1], /Invalid/], [[0.5, 0], [2, 1], /mono/],
    [[0.00002], [1, 1], /Silent after WAV/],
  ]) {
    let disposed = false;
    const waveform = { data: Float32Array.from(values), dims, dispose() { disposed = true; } };
    await assert.rejects(renderHeart({ Tensor }, { run: async () => ({ waveform }) }, "mesm", ids), error);
    assert.equal(disposed, true);
  }
});

test("check local asset bytes against an independent digest", async () => {
  const file = new URL(import.meta.url);
  const bytes = await readFile(file);
  assert.deepEqual(await verifiedAsset(file, sha256(bytes)), bytes);
  await assert.rejects(verifiedAsset(file, sha256(bytes.subarray(1))), /SHA-256/);
});
