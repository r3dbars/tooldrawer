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

// What the model does at a strong edge: ink darker than the photo's and a pale rim beside it.
const PAGE = [200, 190, 180], INK = [60, 70, 80];
function drawn({ alpha = () => 255, input = (x, y) => word(x, y) ? INK : PAGE } = {}) {
  const rgb = new Uint8ClampedArray(W * H * 4), out = new Uint8ClampedArray(W * H * 48);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) { rgb.set(input(x, y), i); rgb[i + 3] = alpha(x, y); }
  for (let y = 0, k = 0; y < 4 * H; y++) for (let x = 0; x < 4 * W; x++, k += 3) {
    const u = x >> 2, v = y >> 2, rim = u >= 23 && u < 37 && v >= 17 && v < 23;
    out.set(word(u, v) ? [0, 0, 0] : rim ? PAGE.map(c => c + 45) : PAGE, k);
  }
  return { input: { width: W, height: H, rgb }, out };
}

test("ink too dark and pale halos go back to the photo's colors, with a sharp edge", () => {
  const { input, out } = drawn();
  keepColor(input, out);
  for (const [x, y] of [[120, 80], [100, 74], [140, 86]]) at(out, x, y).forEach((c, i) => assert.ok(Math.abs(c - INK[i]) <= 9, `ink ${c}`));
  for (const [x, y] of [[94, 80], [120, 70], [146, 80], [120, 89]]) at(out, x, y).forEach((c, i) => assert.ok(c <= PAGE[i] + 8, `halo ${c}`));
  assert.ok(at(out, 95, 80)[0] - at(out, 96, 80)[0] > 100, "the edge is still one pixel wide");
});

test("grain the model cleaned off stays off away from strong edges", () => {
  const grain = (x, y) => PAGE.map(c => c + ((x + y) % 2 ? 12 : -12));
  const { input } = drawn({ input: grain }), out = new Uint8ClampedArray(W * H * 48);
  for (let k = 0; k < out.length; k += 3) out.set(PAGE, k);
  keepColor(input, out);
  let most = 0;
  for (let k = 0; k < out.length; k++) most = Math.max(most, Math.abs(out[k] - PAGE[k % 3]));
  assert.ok(most <= 3, `${most} levels of grain came back`);
});

test("hidden color under clear pixels does not reach the picture beside it", () => {
  const clear = (x, y) => (x < 24 ? 0 : 255), one = drawn({ alpha: clear }), two = drawn({ alpha: clear });
  for (let i = 0; i < two.input.rgb.length; i += 4) if (!two.input.rgb[i + 3]) two.input.rgb.set([255, 0, 255], i);
  keepColor(one.input, one.out);
  keepColor(two.input, two.out);
  for (let y = 0; y < 4 * H; y += 3) for (let x = 96; x < 4 * W; x += 3) assert.deepEqual(at(two.out, x, y), at(one.out, x, y));
});

test("a stroke drawn a little to one side gains a darker edge, not a gray smudge on the paper", () => {
  // The photo has solid ink in one column and a quarter in the next. The model drew only the first.
  const part = (x, y) => (x === 30 && y >= 10 && y < 30 ? INK : x === 31 && y >= 10 && y < 30 ? PAGE.map((c, i) => c + (INK[i] - c) / 4) : PAGE);
  const { input } = drawn({ input: part }), out = new Uint8ClampedArray(W * H * 48);
  for (let y = 0, k = 0; y < 4 * H; y++) for (let x = 0; x < 4 * W; x++, k += 3) out.set(x >> 2 === 30 && y >= 40 && y < 120 ? INK : PAGE, k);
  keepColor(input, out);
  const dark = x => PAGE[0] - at(out, x, 80)[0];
  // Spread evenly over the paper, this was 26 at the edge and 38 beside it.
  assert.ok(dark(124) > 40, `the edge is ${dark(124)} levels darker`);
  for (const x of [126, 127, 128, 130]) assert.ok(dark(x) <= 20, `paper at ${x} is ${dark(x)} levels darker`);
  assert.ok(dark(122) > 110, "the stroke keeps its ink");
});
