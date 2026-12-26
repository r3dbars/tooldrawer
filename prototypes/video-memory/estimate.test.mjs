import assert from "node:assert/strict";
import test from "node:test";
import { estimateVideo } from "./estimate.mjs";

const clip = {
  width: 32, height: 16, frames: 9,
  textBytes: 5000, denoiserBytes: 4000, decoderBytes: 600, coldBytes: 10000,
};
const grid = { spatialStride: 16, temporalStride: 4, heads: 2, headDim: 8, ffWidth: 32, queryRows: 4 };

test("tiny CPU buffers match first-frame geometry, partial last tile and staged reuse", () => {
  const result = estimateVideo({ ...clip, grid });
  const { tokens, scratch, denseScoreBytes } = result.attention;
  assert.equal(tokens, 2 * 1 * 3);
  const hidden = new Float32Array(6 * 2 * 8);
  const scores = new Float32Array(4 * 6 * 2);
  assert.equal(scratch, 5 * hidden.byteLength + scores.byteLength);
  assert.equal(denseScoreBytes, new Float32Array(6 * 6 * 2).byteLength);
  const frame = new Uint8ClampedArray(32 * 16 * 4);
  assert.equal(result.rgbaClip, 9 * frame.byteLength);
  assert.equal(result.stages.decode, 600 + frame.byteLength);
  assert.equal(result.stagedBytes, 4000 + scratch);
  assert.equal(result.status, "unverified");
});

test("MLP can dominate despite tiling, and an oversized tile is capped", () => {
  const { attention } = estimateVideo({ ...clip, frames: 1,
    grid: { ...grid, ffWidth: 128, elementBytes: 2 } });
  assert.equal(attention.rows, 2);
  assert.equal(attention.buffers.scoreTile, attention.denseScoreBytes);
  assert.equal(attention.scratch, 2 * (16 + 128) * 2);
});

test("shortening the clip cannot rescue an oversized stage, even with a tiny transfer", () => {
  const model = { ...clip, textBytes: 2 ** 32, denoiserBytes: 2 ** 32 + 1 };
  for (const frames of [1, 81]) {
    const result = estimateVideo({ ...model, frames });
    assert.equal(result.attention, null);
    assert.deepEqual(result.wasm32BlockedStages, ["text", "denoise"]);
    assert.equal(result.overDownloadBudget, false);
    assert.equal(result.status, "no-go");
  }
});

test("download and WebGPU limits are independent of whole-stage CPU memory", () => {
  const model = { ...clip, embeddingBytes: 4096, coldBytes: 900 * 2 ** 20 };
  const fit = estimateVideo(model, { maxBufferSize: 4096 });
  assert.equal(fit.status, "unverified");
  assert.deepEqual(fit.split, []);
  for (const limits of [{ maxBufferSize: 4095 }, { maxStorageBufferBindingSize: 4095 }]) {
    assert.deepEqual(estimateVideo(model, limits).split, ["embedding"]);
  }
  const over = estimateVideo({ ...model, coldBytes: model.coldBytes + 1 });
  assert.deepEqual(over.wasm32BlockedStages, []);
  assert.equal(over.status, "no-go");
});

test("realistic resolution forces splitting even when the score tile fits", () => {
  const result = estimateVideo({ ...clip, width: 832, height: 480, frames: 81,
    grid: { ...grid, heads: 12, headDim: 128, ffWidth: 6144, queryRows: 64 } });
  assert.equal(result.attention.tokens, 32760);
  assert.equal(result.attention.denseScoreBytes, 51514444800);
  assert.equal(result.buffers.scoreTile, 100638720);
  assert.deepEqual(result.split, ["hidden", "feedForward"]);
});

test("rejects incomplete, misaligned and unsafe inputs", () => {
  for (const change of [{ width: 31 }, { frames: 8 }, { frames: 0 }, { coldBytes: NaN },
    { decoderBytes: undefined }, { grid: {} }, { grid: { ...grid, elementBytes: 1 } },
    { grid: { ...grid, queryRows: -1 } }, { width: 2 ** 30, height: 2 ** 25 },
    { width: 2 ** 18, height: 2 ** 18 }]) {
    assert.throws(() => estimateVideo({ ...clip, grid, ...change }), RangeError);
  }
  assert.throws(() => estimateVideo(clip, { maxBufferSize: Infinity }), RangeError);
});
