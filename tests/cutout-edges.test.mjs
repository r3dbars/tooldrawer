import test from "node:test";
import assert from "node:assert/strict";
import { cleanEdges } from "../src/tools/cutout-edges.js";
import { finishScript } from "../src/tools/last-steps.js";

// Dark hair on a bright wall: solid to x = 40, then a soft band to x = 50 where
// strands (every third column) and wall take turns, then wall.
const W = 100, H = 60, HAIR = [30, 24, 20], WALL = [235, 232, 225];
function portrait(alphaAt = x => x < 40 ? 255 : x < 50 ? 128 : 0) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    px.set(x < 40 || (x < 50 && x % 3 === 0) ? HAIR : WALL, i);
    px[i + 3] = alphaAt(x);
  }
  return px;
}
const at = (px, x, y = 30) => [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
const onDark = ([r, , , a]) => (r * a + 34 * (255 - a)) / 255;

test("half-clear hair loses the bright wall behind it", () => {
  const before = portrait(), px = portrait();
  cleanEdges(px, W, H);
  // Laid on #222, wall seen between strands was a pale rim. It is gone.
  assert.ok(onDark(at(before, 43)) > 120);
  assert.ok(Math.abs(onDark(at(px, 43)) - 34) < 12, String(onDark(at(px, 43))));
  // A strand keeps its place and its dark color.
  const [r, , , a] = at(px, 42);
  assert.ok(r <= 40 && a >= 118, `${r} ${a}`);
});

test("solid and clear pixels stay exactly as they were, and nothing gets more solid", () => {
  const before = portrait(), px = portrait();
  cleanEdges(px, W, H);
  for (let i = 0; i < px.length; i += 4) {
    assert.ok(px[i + 3] <= before[i + 3]);
    if (before[i + 3] === 0 || before[i + 3] === 255) assert.deepEqual(px.subarray(i, i + 4), before.subarray(i, i + 4));
  }
});

test("a half-clear subject with no solid part beside it, such as glass, is left alone", () => {
  const glass = portrait(x => x > 20 && x < 80 ? 120 : 0), before = glass.slice();
  cleanEdges(glass, W, H);
  assert.deepEqual(glass, before);
  const whole = portrait(() => 255), same = whole.slice();
  cleanEdges(whole, W, H);
  assert.deepEqual(whole, same);
});

test("a guess is not worth it: pale subjects, dark or patchy backdrops stay as they were", () => {
  const paint = color => {
    const px = portrait();
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) { const c = color(x, y); if (c) px.set(c, i); }
    return px;
  };
  for (const [name, color] of [
    ["pale subject", x => x < 40 ? [170, 165, 160] : null],
    ["dark backdrop", x => x >= 50 ? [90, 88, 85] : null],
    ["patchy backdrop", (x, y) => x >= 50 && y % 8 < 4 ? [150, 148, 140] : null],
    ["two-tone subject", (x, y) => x < 40 && y % 8 < 4 ? [200, 90, 60] : null],
  ]) {
    const px = paint(color), before = px.slice();
    cleanEdges(px, W, H);
    assert.deepEqual(px, before, name);
  }
});

test("a pale part the model was fairly sure of, such as a claw, is not cleared", () => {
  const px = portrait(x => x < 40 ? 255 : x < 50 ? 215 : 0), before = px.slice();
  cleanEdges(px, W, H);
  assert.deepEqual(at(px, 43), at(before, 43));
});

test("the last steps stand alone in a worker and clamp colors in a plain byte array", () => {
  const finish = (0, eval)(finishScript()), px = new Uint8Array(portrait()), clamped = portrait();
  finish(px, W, H);
  cleanEdges(clamped, W, H);
  assert.deepEqual([...px], [...clamped]);
});
