import test from "node:test";
import assert from "node:assert/strict";
import { solidArtwork } from "../src/tools/cutout-flat.js";

const W = 80, H = 60;
// A page of one color. `draw(x, y)` answers a color or nothing, `alpha(x, y)` is what the model said.
function page(draw, alpha, color = [255, 255, 255]) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    px.set(draw(x, y) ?? color, i);
    px[i + 3] = alpha(x, y);
  }
  return px;
}
const at = (px, x, y) => [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
const bar = (x, y) => x >= 20 && x < 50 && y >= 15 && y < 45;
const ink = [0, 0, 0];

test("a faded letter is solid again and a smudge beside it is gone", () => {
  const px = page((x, y) => bar(x, y) ? ink : null, (x, y) => bar(x, y) ? (x < 30 ? 90 : 255) : x === 53 && y > 18 && y < 24 ? 160 : 0);
  assert.equal(solidArtwork(px, W, H), true);
  assert.deepEqual(at(px, 22, 30), [0, 0, 0, 255]);
  assert.equal(at(px, 53, 20)[3], 0);
});

test("a smoothed outline keeps its share as transparency, in the ink's own color", () => {
  const px = page((x, y) => bar(x, y) ? ink : x === 50 && y >= 15 && y < 45 ? [128, 128, 128] : null, (x, y) => bar(x, y) ? 255 : 0);
  assert.equal(solidArtwork(px, W, H), true);
  assert.deepEqual(at(px, 50, 30), [0, 0, 0, 127]);
});

test("page shut in by ink follows the model: the hole of an O, or a white face", () => {
  const inner = (x, y) => x >= 28 && x < 42 && y >= 23 && y < 37;
  const ring = (x, y) => bar(x, y) && !inner(x, y);
  const hole = page((x, y) => ring(x, y) ? ink : x === 35 && y === 30 ? [235, 235, 235] : null, (x, y) => ring(x, y) ? 255 : inner(x, y) ? 30 : 0);
  assert.equal(solidArtwork(hole, W, H), true);
  assert.equal(at(hole, 35, 30)[3], 0, "and the faint noise in it");
  const face = page((x, y) => ring(x, y) ? ink : null, (x, y) => ring(x, y) ? 255 : inner(x, y) ? 220 : 0);
  assert.equal(solidArtwork(face, W, H), true);
  assert.deepEqual(at(face, 35, 30), [255, 255, 255, 255]);
});

test("a stray paper pixel beside the page is cleared, and a drawn dot inside a shape stays", () => {
  // Noise from saving shuts one paper pixel off, 2 px from the outline. The dot sits deep inside.
  const speck = (x, y) => x === 21 && y === 30, dot = (x, y) => x === 35 && y === 30;
  const px = page((x, y) => bar(x, y) && !speck(x, y) && !dot(x, y) ? ink : null, (x, y) => bar(x, y) ? 255 : 0);
  assert.equal(solidArtwork(px, W, H), true);
  assert.equal(at(px, 21, 30)[3], 0);
  assert.deepEqual(at(px, 35, 30), [255, 255, 255, 255]);
});

test("a shape the model left out stays out", () => {
  const second = (x, y) => x >= 60 && x < 70 && y >= 20 && y < 30;
  const px = page((x, y) => bar(x, y) || second(x, y) ? ink : null, (x, y) => bar(x, y) ? 255 : 0);
  assert.equal(solidArtwork(px, W, H), true);
  assert.equal(at(px, 65, 25)[3], 0);
  assert.equal(at(px, 35, 30)[3], 255);
});

test("photos are never touched: an uneven border, a soft shadow, a pale thing on a pale page", () => {
  const cases = {
    border: page((x, y) => bar(x, y) ? ink : [200 + x, 200 + x, 200], (x, y) => bar(x, y) ? 255 : 0),
    shadow: page((x, y) => bar(x, y) ? ink : y >= 45 && y < 57 && x >= 20 && x < 50 ? Array(3).fill(200 + (y - 45) * 4) : null, (x, y) => bar(x, y) ? 255 : 0),
    pale: page((x, y) => x >= 30 && x < 36 && y >= 25 && y < 31 ? ink : bar(x, y) ? [250, 250, 250] : null, (x, y) => bar(x, y) ? 255 : 0),
    kept: page((x, y) => bar(x, y) ? ink : null, () => 255),
  };
  for (const [name, px] of Object.entries(cases)) {
    const before = px.slice();
    assert.equal(solidArtwork(px, W, H), false, name);
    assert.deepEqual(px, before, name);
  }
});
