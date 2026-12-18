import { test } from "node:test";
import assert from "node:assert/strict";
import { tileRects, mergeBoxes, detectTiled } from "../src/tools/face-tiles.js";

test("tiles cover the whole image and stay inside it, including width % 12 === 6", () => {
  for (const [w, h, grids] of [[1200, 800, [2, 3]], [1002, 1002, [3]], [510, 318, [3]], [306, 774, [2, 3]]]) {
    const rects = tileRects(w, h, grids);
    assert.equal(rects.length, grids.reduce((s, k) => s + k * k, 0));
    for (const r of rects) {
      assert.ok(r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.x + r.w <= w && r.y + r.h <= h, JSON.stringify({ w, h, r }));
    }
    for (const x of [0, Math.floor(w / 3), Math.floor((2 * w) / 3), w - 1]) assert.ok(rects.some(r => x >= r.x && x < r.x + r.w));
    for (const y of [0, Math.floor(h / 3), Math.floor((2 * h) / 3), h - 1]) assert.ok(rects.some(r => y >= r.y && y < r.y + r.h));
  }
});

test("overlapping boxes merge to the highest score; a box mostly inside another is dropped; zero-area boxes never produce NaN", () => {
  const box = (x, y, w, h, score) => ({ originX: x, originY: y, width: w, height: h, score });
  const kept = mergeBoxes([box(10, 10, 50, 50, 0.7), box(12, 12, 50, 50, 0.9), box(20, 20, 20, 20, 0.95), box(300, 300, 40, 40, 0.8)]);
  assert.deepEqual(kept.map(b => b.score), [0.95, 0.8]);
  // Zero-area boxes must not divide 0/0 or break merging of valid boxes.
  const withZero = mergeBoxes([box(0, 0, 0, 0, 0.99), box(0, 0, 0, 10, 0.9), box(10, 10, 50, 50, 0.8)]);
  assert.equal(withZero.length, 3);
});

test("small faces found only in tiles come back in image coordinates, reusing and releasing one canvas", () => {
  const image = { width: 1000, height: 1000 };
  // A fake detector: on the whole image it sees nothing; on a tile containing (700,700) it sees a face.
  let detectCalls = 0;
  const detect = input => {
    detectCalls++;
    return input === image ? { detections: [] } : input.hit
      ? { detections: [{ boundingBox: { originX: 10, originY: 20, width: 30, height: 30 }, categories: [{ score: 0.8 }] }] }
      : { detections: [] };
  };
  let made = 0, cleared = 0, lastCanvas = null;
  const makeCanvas = (w, h) => {
    made++;
    const c = {
      width: w, height: h, hit: false,
      getContext: () => ({
        clearRect: () => { cleared++; },
        drawImage: (_img, x, y, tw, th) => { c.hit = x <= 700 && 700 < x + tw && y <= 700 && 700 < y + th; },
      }),
    };
    lastCanvas = c;
    return c;
  };
  const boxes = detectTiled(detect, image, { makeCanvas });
  assert.equal(made, 1, "reuses one canvas across identical-size tiles");
  assert.equal(detectCalls, 10, "whole image plus 9 tiles");
  assert.equal(cleared, 9, "clears canvas before each tile draw");
  assert.equal(lastCanvas.width, 0, "releases canvas backing store after detection");
  assert.equal(lastCanvas.height, 0, "releases canvas backing store after detection");
  assert.ok(boxes.length >= 1);
  // Each box sits inside a tile that holds (700, 700), shifted back by that tile's offset.
  for (const b of boxes) assert.ok(b.originX >= 300 && b.originY >= 300 && b.originX < 700 && b.originY < 700, JSON.stringify(b));
});

test("a weak tile detection is ignored, and small images are not tiled", () => {
  const image = { width: 1000, height: 1000 };
  const weak = input => input === image ? { detections: [] }
    : { detections: [{ boundingBox: { originX: 1, originY: 1, width: 5, height: 5 }, categories: [{ score: 0.5 }] }] };
  const makeCanvas = (w, h) => ({ width: w, height: h, getContext: () => ({ drawImage() {} }) });
  assert.deepEqual(detectTiled(weak, image, { makeCanvas }), []);
  let calls = 0;
  detectTiled(() => (calls++, { detections: [] }), { width: 200, height: 150 }, { makeCanvas });
  assert.equal(calls, 1);
});
