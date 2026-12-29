import test from "node:test";
import assert from "node:assert/strict";
import { keepColor } from "../src/tools/real-upscale.js";

const W = 60, H = 40, PAPER = [244, 238, 226];
// Paper with a dark word in the middle, and an enlargement that brightens the
// paper by 5 except near the word, as the model does.
const word = (x, y) => x >= 24 && x < 36 && y >= 18 && y < 22;
function menu(alpha = 255) {
  const rgb = new Uint8ClampedArray(W * H * 4), out = new Uint8ClampedArray(W * H * 48);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) { rgb.set(word(x, y) ? [20, 20, 30] : PAPER, i); rgb[i + 3] = alpha; }
  for (let y = 0, k = 0; y < 4 * H; y++) for (let x = 0; x < 4 * W; x++, k += 3) {
    const u = x >> 2, v = y >> 2, near = u > 14 && u < 46 && v > 9 && v < 31;
    out.set(word(u, v) ? [20, 20, 30] : PAPER.map(c => c + (near ? 0 : 5)), k);
  }
  return { input: { width: W, height: H, rgb }, out };
}
const at = (out, x, y) => [...out.subarray((y * 4 * W + x) * 3, (y * 4 * W + x) * 3 + 3)];

test("paper goes back to its own color everywhere, and the word stays sharp", () => {
  const { input, out } = menu();
  assert.equal(keepColor(input, out), out);
  for (const [x, y] of [[2, 2], [120, 8], [90, 80], [230, 150]]) assert.deepEqual(at(out, x, y), PAPER);
  assert.ok(at(out, 120, 80)[0] <= 21);
  assert.ok(at(out, 95, 80)[0] - at(out, 96, 80)[0] > 220, "the edge is still one pixel wide");
});

test("detail that averages out is kept", () => {
  const { input, out } = menu();
  for (let k = 0; k < out.length; k += 3) if ((k / 3) % 2 && !word((k / 3 % (4 * W)) >> 2, Math.floor(k / 3 / (4 * W)) >> 2)) for (let c = 0; c < 3; c++) out[k + c] -= 10;
  const step = at(out, 8, 8)[0] - at(out, 9, 8)[0];
  keepColor(input, out);
  assert.equal(at(out, 8, 8)[0] - at(out, 9, 8)[0], step);
});

test("a fully clear picture and a single pixel do not break it", () => {
  const { input, out } = menu(0), before = out.slice();
  keepColor(input, out);
  assert.deepEqual(out, before);
  const one = new Uint8ClampedArray(48).fill(90);
  keepColor({ width: 1, height: 1, rgb: Uint8ClampedArray.of(100, 100, 100, 255) }, one);
  assert.deepEqual([...one], Array(48).fill(100));
});
