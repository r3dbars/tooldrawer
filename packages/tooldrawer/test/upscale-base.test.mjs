// upscale's interpolated base: no models, no network. The model's tiles put
// output pixel 4x+1.5 at the center of input pixel x, so the base must too.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import { enlargeBase, upscale } from "../src/tools/upscale.mjs";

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
    for (let y = 0; y < 80; y++)
      for (let x = 0; x < 120; x++) {
        const v = base[(y * 120 + x) * 4];
        sx += v * x;
        sy += v * y;
        sum += v;
      }
    assert.ok(Math.abs(sx / sum - 61.5) < 0.05, `x centroid ${sx / sum}, expected 61.5`);
    assert.ok(Math.abs(sy / sum - 37.5) < 0.05, `y centroid ${sy / sum}, expected 37.5`);
  });

  it("uses a cubic kernel like the browser's smooth enlargement, not a linear ramp", async () => {
    // A bright dot on gray. A cubic kernel undershoots just past the dot,
    // while a linear one stays flat gray beyond 4 output pixels.
    const base = await enlargeBase(image(15, 15, (x, y) => (x === 7 && y === 7 ? [255, 255, 255, 255] : [128, 128, 128, 255])));
    const row = Array.from({ length: 60 }, (_, x) => base[(29 * 60 + x) * 4]);
    assert.ok(row[29] > 240 && row[30] > 240, `peak ${row[29]}, ${row[30]}`);
    assert.ok(row[25] < 124 && row[34] < 124, `no undershoot beside the dot: ${row.slice(23, 37)}`);
    assert.equal(row[25], row[34], "the dot spreads evenly to both sides");
  });

  it("keeps a flat border and the color of translucent edges", async () => {
    const flat = await enlargeBase(image(7, 5, () => [200, 120, 40, 255]));
    assert.equal(flat.length, 28 * 20 * 4);
    for (let i = 0; i < flat.length; i += 4) assert.deepEqual([...flat.subarray(i, i + 4)], [200, 120, 40, 255]);
    // Hidden pixels carry zero color, as readImage leaves them.
    const half = await enlargeBase(image(10, 4, x => (x < 5 ? [255, 255, 255, 255] : [0, 0, 0, 0])));
    for (let x = 0; x < 40; x++) {
      const [r, , , a] = half.subarray((8 * 40 + x) * 4, (8 * 40 + x) * 4 + 4);
      if (a > 16) assert.ok(r > 250, `edge pixel ${x} darkened to ${r} at alpha ${a}`);
    }
  });

  it("leaves no RGB behind fully clear pixels in the enlarged PNG", async () => {
    const source = image(8, 8, (x, y) => x >= 2 && x < 6 && y >= 2 && y < 6 ? [240, 120, 30, 255] : [0, 0, 0, 0]);
    const base = await enlargeBase(source);
    const png = await sharp(base, { raw: { width: 32, height: 32, channels: 4 } }).png().toBuffer();
    const rgba = await sharp(png).raw().toBuffer();
    for (let i = 0; i < rgba.length; i += 4) {
      if (!rgba[i + 3]) assert.equal(rgba.readUInt32LE(i), 0);
    }
  });

  it("packs every enlarged row without a gap or a padded tail", async () => {
    // Repeating a one-pixel column should give the same RGBA pattern on
    // each row, even when the row size is very different from the padding.
    const width = 257, height = 11, rowBytes = 4 * width * 4;
    const paint = (_, y) => [20 * y, 240 - 10 * y, 37, 24 * y];
    const column = await enlargeBase(image(1, height, paint));
    const wide = await enlargeBase(image(width, height, paint));
    assert.equal(column.length, 4 * height * 16);
    assert.equal(wide.length, 4 * height * rowBytes);
    for (let y = 0; y < 4 * height; y++) {
      const expected = Buffer.alloc(rowBytes, column.subarray(y * 16, (y + 1) * 16));
      assert.deepEqual(wide.subarray(y * rowBytes, (y + 1) * rowBytes), expected, `row ${y}`);
    }
  });
});

it("a width past 4× names the picture's own width and the widest it can go", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "td-width-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "dot.png");
  await sharp({ create: { width: 20, height: 10, channels: 3, background: "#c33" } }).png().toFile(inputPath);
  await assert.rejects(upscale({ inputPath, width: 81, offline: true }), {
    code: "invalid_input", message: "This picture is 20 px wide, so 80 px is the widest it can go.",
    hint: "Use a width of 80 or less, or leave it out for the full 4×.",
  });
  await assert.rejects(upscale({ inputPath, width: 0, offline: true }), { message: "Width must be an integer from 1 to 80." });
});
