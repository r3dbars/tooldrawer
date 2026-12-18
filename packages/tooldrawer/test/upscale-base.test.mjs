// upscale's interpolated base: no models, no network. The model's tiles put
// output pixel 3x+1 at the center of input pixel x, so the base must too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enlargeBase } from "../src/tools/upscale.mjs";

function image(width, height, paint) {
  const rgb = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rgb.set(paint(x, y), (y * width + x) * 4);
  return { rgb, width, height };
}

describe("upscale base", () => {
  it("centers each enlarged pixel on its source pixel", async () => {
    const source = image(30, 20, (x, y) => (x === 15 && y === 9 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const base = await enlargeBase(source);
    let sx = 0, sy = 0, sum = 0;
    for (let y = 0; y < 60; y++)
      for (let x = 0; x < 90; x++) {
        const v = base[(y * 90 + x) * 4];
        sx += v * x;
        sy += v * y;
        sum += v;
      }
    assert.ok(Math.abs(sx / sum - 46) < 0.05, `x centroid ${sx / sum}, expected 46`);
    assert.ok(Math.abs(sy / sum - 28) < 0.05, `y centroid ${sy / sum}, expected 28`);
  });

  it("uses a cubic kernel like the browser's smooth enlargement, not a linear ramp", async () => {
    // A bright dot on gray. A cubic kernel undershoots just past the dot,
    // while a linear one stays flat gray beyond 3 output pixels.
    const base = await enlargeBase(image(15, 15, (x, y) => (x === 7 && y === 7 ? [255, 255, 255, 255] : [128, 128, 128, 255])));
    const row = Array.from({ length: 45 }, (_, x) => base[(22 * 45 + x) * 4]);
    assert.equal(row[22], 255);
    assert.ok(row[18] < 124 && row[26] < 124, `no undershoot beside the dot: ${row.slice(16, 29)}`);
    assert.equal(row[18], row[26], "the dot spreads evenly to both sides");
  });

  it("keeps a flat border and the color of translucent edges", async () => {
    const flat = await enlargeBase(image(7, 5, () => [200, 120, 40, 255]));
    assert.equal(flat.length, 21 * 15 * 4);
    for (let i = 0; i < flat.length; i += 4) assert.deepEqual([...flat.subarray(i, i + 4)], [200, 120, 40, 255]);
    // Hidden pixels carry zero color, as readImage leaves them.
    const half = await enlargeBase(image(10, 4, x => (x < 5 ? [255, 255, 255, 255] : [0, 0, 0, 0])));
    for (let x = 0; x < 30; x++) {
      const [r, , , a] = half.subarray((6 * 30 + x) * 4, (6 * 30 + x) * 4 + 4);
      if (a > 16) assert.ok(r > 250, `edge pixel ${x} darkened to ${r} at alpha ${a}`);
    }
  });
});
