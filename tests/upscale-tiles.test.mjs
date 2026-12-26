// How the Image Upscaler cuts a photo into tiles: every pixel comes from the middle of a tile,
// where the model has seen all it looks at, and no tile is larger than the photo needs.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { upscaleTiles } from "../src/tools/upscale-tiles.js";
import { resizeUpscaler, UPSCALE_MODEL } from "../src/tools/compact-worker.js";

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
// Repeats each pixel 3 by 3, and spoils every output the model could not have worked out
// properly: those within 5 px of the tile's edge.
const session = {
  runs: 0,
  async run({ input: { data, dims: [, , high, wide] } }) {
    session.runs++;
    const out = new Float32Array(high * wide * 9);
    for (let j = 0; j < high * 3; j++) for (let i = 0; i < wide * 3; i++) {
      const y = Math.floor(j / 3), x = Math.floor(i / 3);
      out[j * wide * 3 + i] = y < 5 || x < 5 || y >= high - 5 || x >= wide - 5 ? NaN : data[y * wide + x];
    }
    Tensor.live++;
    return { output: { data: out, dispose() { Tensor.live--; } } };
  },
};
const luma = ({ rgb }, k) => Math.fround((0.299 * rgb[k] + 0.587 * rgb[k + 1] + 0.114 * rgb[k + 2]) / 255) * 255;

test("every pixel comes from the middle of a tile, at every kind of size", async () => {
  for (const [width, height] of [[1, 1], [2, 300], [213, 214], [215, 216], [240, 160], [428, 429], [640, 480], [1024, 585], [774, 775]]) {
    const input = photo(width, height), sizes = [], steps = [];
    const cut = await upscaleTiles(input, { Tensor }, (w, h) => (sizes.push([w, h]), session), (tile, total) => steps.push([tile, total]));
    const square = await upscaleTiles(input, { Tensor }, session, () => {});
    const expected = new Uint8ClampedArray(width * height * 9);
    for (let j = 0; j < height * 3; j++) for (let i = 0; i < width * 3; i++)
      expected[j * width * 3 + i] = luma(input, 4 * (Math.floor(j / 3) * width + Math.floor(i / 3)));
    assert.ok(Buffer.from(cut.buffer).equals(Buffer.from(expected.buffer)), `${width}x${height} cut to size`);
    assert.ok(Buffer.from(square.buffer).equals(Buffer.from(expected.buffer)), `${width}x${height} in 224 squares`);
    // One size of tile per photo, so one session. Progress counts each tile once.
    assert.equal(sizes.length, 1);
    assert.deepEqual(steps, steps.map((_, n) => [n + 1, steps.length]));
    assert.equal(Tensor.live, 0, `${width}x${height} tensors are let go`);
  }
});

test("a failed tile still lets go of its tensors so the next photo starts clean", async () => {
  let calls = 0;
  const broken = {
    async run({ input: { dims: [, , high, wide] } }) {
      calls++;
      if (calls === 2) throw new Error("tile failed");
      Tensor.live++;
      return { output: { data: new Float32Array(high * wide * 9), dispose() { Tensor.live--; } } };
    },
  };
  await assert.rejects(upscaleTiles(photo(400, 400), { Tensor }, () => broken, () => {}));
  assert.equal(Tensor.live, 0);
  const recovered = {
    async run({ input: { dims: [, , high, wide] } }) {
      Tensor.live++;
      return { output: { data: new Float32Array(high * wide * 9), dispose() { Tensor.live--; } } };
    },
  };
  await upscaleTiles(photo(32, 32), { Tensor }, recovered, () => {});
  assert.equal(Tensor.live, 0);
});

test("a small photo is not padded out to the model's own square", async () => {
  const area = async (width, height) => {
    let tiles = 0, size;
    await upscaleTiles(photo(width, height), { Tensor }, (w, h) => (size = w * h, session), () => tiles++);
    return tiles * size;
  };
  for (const [width, height] of [[16, 16], [240, 160], [320, 240], [680, 440]])
    assert.ok(await area(width, height) < (width + 40) * (height + 40), `${width}x${height}`);
});

test("resizing the model changes its eight size fields and nothing else", () => {
  const graph = new Uint8Array(UPSCALE_MODEL.bytes).fill(7), before = graph.slice();
  const sized = resizeUpscaler(graph, 90, 200);
  assert.deepEqual(graph, before, "the verified copy stays as it was");
  const varint = at => (sized[at] & 127) | (sized[at + 1] << 7), int = at => new DataView(sized.buffer).getUint32(at, true);
  assert.deepEqual([239757, 239762, 240067, 240072].map(varint), [200, 90, 600, 270]);
  assert.deepEqual([682, 690, 817, 825].map(int), [200, 90, 600, 270]);
  assert.ok([239757, 239762, 240067, 240072].every(at => sized[at] & 128 && !(sized[at + 1] & 128)), "two bytes each, whatever the size");
  assert.ok(sized.filter((b, i) => b !== graph[i]).length <= 24);
});

// With the pinned file saved here, compare against how the shipped version tiled it: 224 squares
// with an 8 px halo. Raw model output has to match, not only rounded pixels.
const sha = Buffer.from(UPSCALE_MODEL.integrity.slice(7), "base64").toString("hex"), saved = `dist/qa-models/${sha}.bin`;
test("the real model gives the same pixels from tiles cut to the photo", { skip: !existsSync(saved) && `save the pinned Upscaler model as ${saved} first` }, async () => {
  const graph = new Uint8Array(readFileSync(saved));
  assert.equal(createHash("sha256").update(graph).digest("hex"), sha);
  const ort = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url))("onnxruntime-node");
  const create = bytes => ort.InferenceSession.create(bytes, { executionProviders: ["cpu"], logSeverityLevel: 3, intraOpNumThreads: 2 });
  const square = await create(graph);
  async function reference({ width, height, rgb }) {
    const halo = 8, step = 208, tile = new Float32Array(224 * 224), result = new Uint8ClampedArray(width * height * 9);
    for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
      for (let j = 0; j < 224; j++) for (let i = 0; i < 224; i++) {
        const k = 4 * (Math.min(height - 1, Math.max(0, y + j - halo)) * width + Math.min(width - 1, Math.max(0, x + i - halo)));
        tile[j * 224 + i] = (0.299 * rgb[k] + 0.587 * rgb[k + 1] + 0.114 * rgb[k + 2]) / 255;
      }
      const { data } = (await square.run({ input: new ort.Tensor("float32", tile, [1, 1, 224, 224]) })).output;
      for (let j = 0; j < 3 * Math.min(step, height - y); j++) for (let i = 0; i < 3 * Math.min(step, width - x); i++)
        result[(3 * y + j) * width * 3 + x * 3 + i] = data[(j + halo * 3) * 672 + halo * 3 + i] * 255;
    }
    return result;
  }
  for (const [n, [width, height]] of [[1, 1], [37, 90], [208, 215], [240, 160], [330, 220]].entries()) {
    const input = photo(width, height, n), expected = Buffer.from((await reference(input)).buffer);
    const cut = await upscaleTiles(input, ort, (w, h) => create(resizeUpscaler(graph, w, h)), () => {});
    assert.ok(Buffer.from(cut.buffer).equals(expected), `${width}x${height} cut to size`);
    assert.ok(Buffer.from((await upscaleTiles(input, ort, square, () => {})).buffer).equals(expected), `${width}x${height} in 224 squares`);
  }
});
