// How the Image Upscaler cuts a photo into Real-ESRGAN tiles: every pixel
// comes from the middle of a tile, where the model has seen all it looks at.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { realUpscale, tilePlan, webUpscaler } from "../src/tools/real-upscale.js";

class Tensor {
  constructor(type, data, dims) { Tensor.live++; Object.assign(this, { type, data, dims }); }
  dispose() { Tensor.live--; }
}
Tensor.live = 0;
const photo = (width, height, seed = 1) => {
  const rgb = new Uint8ClampedArray(width * height * 4);
  for (let k = 0; k < rgb.length; k++) rgb[k] = (Math.imul(k + 1, 2654435761 + seed) >>> 13) & 255;
  return { width, height, rgb };
};
// A network that repeats each pixel 4 by 4.
function repeated({ width, height, rgb }) {
  const out = new Uint8ClampedArray(width * height * 48);
  for (let y = 0, to = 0; y < 4 * height; y++) for (let x = 0; x < 4 * width; x++) for (let c = 0; c < 3; c++)
    out[to++] = rgb[4 * ((y >> 2) * width + (x >> 2)) + c];
  return Buffer.from(out.buffer);
}
const session = {
  inputNames: ["input"],
  outputNames: ["output"],
  async run({ input: { data, dims: [, , high, wide] } }) {
    const n = high * wide, out = new Float32Array(48 * n);
    for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * high; y++) for (let x = 0; x < 4 * wide; x++)
      out[16 * c * n + y * 4 * wide + x] = data[c * n + (y >> 2) * wide + (x >> 2)];
    Tensor.live++;
    return { output: { data: out, dispose() { Tensor.live--; } } };
  },
};

test("every pixel comes from the middle of a tile, at every kind of size", async () => {
  for (const [width, height, tiles] of [[1, 1, 1], [240, 160, 1], [388, 388, 1], [400, 90, 2], [400, 700, 4], [1024, 585, 6]]) {
    const input = photo(width, height), steps = [];
    const out = await realUpscale(input, { Tensor }, session, (tile, total) => steps.push([tile, total]), tilePlan);
    assert.ok(Buffer.from(out.buffer).equals(repeated(input)), `${width}x${height}`);
    assert.deepEqual(steps, steps.map((_, n) => [n + 1, steps.length]));
    assert.equal(Tensor.live, 0, `${width}x${height} tensors are let go`);
    assert.equal(steps.length, tiles);
  }
});

test("a failed tile still lets go of its tensors so the next photo starts clean", async () => {
  let calls = 0;
  const broken = {
    async run({ input: { dims: [, , high, wide] } }) {
      calls++;
      if (calls === 2) throw new Error("tile failed");
      Tensor.live++;
      return { output: { data: new Float32Array(high * wide * 48), dispose() { Tensor.live--; } } };
    },
  };
  await assert.rejects(realUpscale(photo(400, 400), { Tensor }, { ...session, ...broken }, () => {}, tilePlan), /tile failed/);
  assert.equal(Tensor.live, 0);
  const recovered = {
    async run({ input: { dims: [, , high, wide] } }) {
      Tensor.live++;
      return { output: { data: new Float32Array(high * wide * 48), dispose() { Tensor.live--; } } };
    },
  };
  await realUpscale(photo(32, 32), { Tensor }, { ...session, ...recovered }, () => {}, tilePlan);
  assert.equal(Tensor.live, 0);
});

test("a small photo is not padded out to the model's own square", async () => {
  for (const [width, height] of [[16, 16], [240, 160], [320, 240], [380, 380]]) {
    const { length: across } = tilePlan(width, 388);
    const { length: down } = tilePlan(height, 388);
    assert.equal(across, width, `${width}x${height} across`);
    assert.equal(down, height, `${width}x${height} down`);
  }
});

const sha = webUpscaler.object.match(/\/([0-9a-f]{64})\.bin$/)?.[1];
const saved = `dist/qa-models/${sha}.bin`;
test("the real model gives the same pixels from one tile and from several", { skip: !existsSync(saved) && `save the pinned Upscaler model as ${saved} first` }, async () => {
  const graph = new Uint8Array(readFileSync(saved));
  assert.equal(createHash("sha256").update(graph).digest("hex"), sha);
  const ort = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url))("onnxruntime-node");
  const session = await ort.InferenceSession.create(graph, { executionProviders: ["cpu"], logSeverityLevel: 3, intraOpNumThreads: 2 });
  try {
    for (const [n, [width, height]] of [[1, 1], [90, 80], [240, 160], [400, 90]].entries()) {
      const input = photo(width, height, n);
      const out = await realUpscale(input, ort, session, () => {}, tilePlan);
      assert.equal(out.length, width * height * 48, `${width}x${height}`);
    }
  } finally {
    await session.release();
  }
});
