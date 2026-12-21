// Image Upscaler tiling (src/tools/upscale-tiles.js), with stand-in models
// instead of the real network. The stand-in sees exactly 34 pixels around each
// pixel, the real model's receptive radius, so any tile that loses context or
// lands in the wrong place changes the output.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enhanceTiles } from "../src/tools/upscale-tiles.js";

const ort = { Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } } };

// Each output pixel is the mean of the input window of radius 34 (zero outside
// the tile, as a convolution pads), plus a fixed pattern inside each 4x4 block.
function windowModel(radius = 34, pattern = (i, j) => 0.01 * i - 0.02 * j) {
  const calls = [];
  return {
    calls,
    async run({ input }) {
      const [, , h, w] = input.dims, data = input.data;
      calls.push([h, w]);
      const out = new Float32Array(3 * 16 * h * w);
      for (let c = 0; c < 3; c++) {
        // Summed-area table for this channel.
        const sum = new Float64Array((h + 1) * (w + 1));
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++)
            sum[(y + 1) * (w + 1) + x + 1] = data[c * h * w + y * w + x] + sum[y * (w + 1) + x + 1] + sum[(y + 1) * (w + 1) + x] - sum[y * (w + 1) + x];
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const y0 = Math.max(0, y - radius), y1 = Math.min(h, y + radius + 1), x0 = Math.max(0, x - radius), x1 = Math.min(w, x + radius + 1);
            const mean = (sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]) / (2 * radius + 1) ** 2;
            for (let i = 0; i < 4; i++)
              for (let j = 0; j < 4; j++) out[c * 16 * h * w + (4 * y + i) * 4 * w + 4 * x + j] = 4 * mean + pattern(i, j);
          }
      }
      return { output: { data: out } };
    },
  };
}

function noise(width, height, seed = 7, alpha = () => 255) {
  const rgb = new Uint8ClampedArray(width * height * 4);
  let s = seed;
  for (let i = 0; i < rgb.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    rgb[i] = (i & 3) === 3 ? alpha(((i >> 2) % width), Math.floor((i >> 2) / width)) : s >>> 24;
  }
  return { width, height, rgb };
}

const run = (image, model, tile) => enhanceTiles(image, ort, model, () => {}, tile);

describe("upscale tiles", () => {
  it("returns 3x RGB and gives the same pixels in tiles as in one pass", async () => {
    const image = noise(157, 113);
    const whole = await run(image, windowModel(), 4096);
    assert.equal(whole.length, 157 * 3 * 113 * 3 * 3);
    for (const tile of [16, 37, 64, 100]) {
      const model = windowModel();
      const tiled = await run(image, model, tile);
      assert.ok(model.calls.length >= 4, `tile ${tile} ran ${model.calls.length} tiles`);
      let worst = 0;
      for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs(whole[i] - tiled[i]));
      assert.equal(worst, 0, `tile ${tile}: largest difference ${worst}`);
    }
  });

  it("keeps every tile the same size so the GPU compiles one shape", async () => {
    const model = windowModel();
    await run(noise(300, 210), model, 64);
    // 300 splits into five cores of 60 and 210 into four of 53, plus 34 on each side.
    assert.deepEqual([...new Set(model.calls.map(String))], [String([53 + 68, 60 + 68])]);
    assert.equal(model.calls.length, 20);
    const small = windowModel();
    await run(noise(50, 40), small, 256);
    assert.deepEqual(small.calls, [[40, 50]]);
    // The largest input (1,024 x 585) at the default size: four tiles, 1.4 times its pixels.
    const big = { calls: [], async run({ input }) { this.calls.push(input.dims.slice(2)); return { output: { data: new Float32Array(48 * input.dims[2] * input.dims[3]) } }; } };
    await enhanceTiles({ width: 1024, height: 585, rgb: new Uint8ClampedArray(1024 * 585 * 4).fill(255) }, ort, big, () => {});
    assert.deepEqual(big.calls, [[361, 580], [361, 580], [361, 580], [361, 580]]);
  });

  it("moves the same pixels with the input: no seam follows the tile grid", async () => {
    // Shift the input by 23 pixels so tile edges land on different content.
    const image = noise(200, 150, 3), shifted = { width: 177, height: 150, rgb: new Uint8ClampedArray(177 * 150 * 4) };
    for (let y = 0; y < 150; y++) shifted.rgb.set(image.rgb.subarray((y * 200 + 23) * 4, (y * 200 + 200) * 4), y * 177 * 4);
    const a = await run(image, windowModel(), 48), b = await run(shifted, windowModel(), 48);
    let worst = 0;
    // Compare away from the images' own left and right borders.
    for (let y = 0; y < 450; y++)
      for (let x = 3 * (23 + 35); x < 3 * (200 - 35); x++)
        for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(a[(y * 600 + x) * 3 + c] - b[(y * 531 + x - 69) * 3 + c]));
    assert.equal(worst, 0);
  });

  it("averages each 4x4 model block into 3x3 output pixels, clamped first", async () => {
    // Flat gray input: the window mean is constant away from the edges.
    const flat = { width: 80, height: 80, rgb: new Uint8ClampedArray(80 * 80 * 4).fill(51) };
    const values = [[0.1, 0.5, 0.9, 1.6], [0.2, 0.2, 0.2, 0.2], [0, 0.4, 0.8, 1.2], [-0.3, 0, 0.3, 0.6]];
    const model = {
      async run({ input }) {
        const [, , h, w] = input.dims, out = new Float32Array(3 * 16 * h * w);
        for (let c = 0; c < 3; c++)
          for (let y = 0; y < 4 * h; y++)
            for (let x = 0; x < 4 * w; x++) out[c * 16 * h * w + y * 4 * w + x] = values[y & 3][x & 3];
        return { output: { data: out } };
      },
    };
    const result = await run(flat, model, 256);
    const weight = [[0.75, 0.25, 0, 0], [0, 0.5, 0.5, 0], [0, 0, 0.25, 0.75]];
    const clamp = v => Math.min(1, Math.max(0, v));
    for (let a = 0; a < 3; a++)
      for (let b = 0; b < 3; b++) {
        let v = 0;
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) v += weight[a][i] * weight[b][j] * clamp(values[i][j]);
        const at = ((3 * 40 + a) * 240 + 3 * 40 + b) * 3;
        assert.equal(result[at], Math.round(255 * v), `pixel ${a},${b}`);
        assert.equal(result[at + 2], result[at]);
      }
  });

  it("puts the 3x pixel grid on the input's pixel corners", async () => {
    // One bright pixel: its enlarged centroid sits at 3x + 1, as a canvas resize puts it.
    const dot = { width: 21, height: 17, rgb: new Uint8ClampedArray(21 * 17 * 4) };
    for (let i = 3; i < dot.rgb.length; i += 4) dot.rgb[i] = 255;
    dot.rgb.set([255, 255, 255, 255], (8 * 21 + 10) * 4);
    const pass = { async run({ input }) {
      const [, , h, w] = input.dims, out = new Float32Array(3 * 16 * h * w);
      for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * h; y++) for (let x = 0; x < 4 * w; x++)
        out[c * 16 * h * w + y * 4 * w + x] = input.data[c * h * w + (y >> 2) * w + (x >> 2)];
      return { output: { data: out } };
    } };
    const result = await run(dot, pass, 256);
    let sx = 0, sy = 0, sum = 0;
    for (let y = 0; y < 51; y++) for (let x = 0; x < 63; x++) {
      const v = result[(y * 63 + x) * 3];
      sx += v * x; sy += v * y; sum += v;
    }
    assert.equal(sx / sum, 31);
    assert.equal(sy / sum, 25);
  });

  it("gives hidden pixels the color of their visible neighbors", async () => {
    // Left half opaque orange, right half fully transparent with zero color,
    // as a canvas returns it. The model must not see black beside the edge.
    const width = 60, height = 20, rgb = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) if (i % width < 30) rgb.set([230, 120, 30, 255], 4 * i);
    let seen;
    const spy = { async run({ input }) {
      seen = input;
      return windowModel(0, () => 0).run({ input });
    } };
    await run({ width, height, rgb }, spy, 256);
    const n = width * height;
    for (const x of [30, 31, 45, 59]) {
      assert.ok(Math.abs(seen.data[10 * width + x] - 230 / 255) < 1e-6, `red at ${x}`);
      assert.ok(Math.abs(seen.data[n + 10 * width + x] - 120 / 255) < 1e-6, `green at ${x}`);
    }
  });

  it("reports progress once per tile, in order", async () => {
    const seen = [];
    await enhanceTiles(noise(130, 70), ort, windowModel(), (tile, total) => seen.push([tile, total]), 64);
    assert.deepEqual(seen, [[1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 6]]);
  });
});
