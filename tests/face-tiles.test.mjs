import { test } from "node:test";
import assert from "node:assert/strict";
import { tileRects, mergeBoxes, detectTiled } from "../src/tools/face-tiles.js";

test("tiles cover the whole image and stay inside it", () => {
  const rects = tileRects(1200, 800);
  assert.equal(rects.length, 4 + 9);
  for (const r of rects) {
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1200 && r.y + r.h <= 800, JSON.stringify(r));
  }
  // Every pixel column and row is inside some 3x3 tile.
  for (const x of [0, 399, 400, 799, 1199]) assert.ok(rects.some(r => x >= r.x && x < r.x + r.w));
});

test("overlapping boxes merge to the highest score; a box mostly inside another is dropped", () => {
  const box = (x, y, w, h, score) => ({ originX: x, originY: y, width: w, height: h, score });
  const kept = mergeBoxes([box(10, 10, 50, 50, 0.7), box(12, 12, 50, 50, 0.9), box(20, 20, 20, 20, 0.95), box(300, 300, 40, 40, 0.8)]);
  assert.deepEqual(kept.map(b => b.score), [0.95, 0.8]);
});

test("small faces found only in tiles come back in image coordinates", () => {
  const image = { width: 1000, height: 1000 };
  // A fake detector: on the whole image it sees nothing; on a tile containing (700,700) it sees a face.
  const detect = input => input === image ? { detections: [] } : input.hit
    ? { detections: [{ boundingBox: { originX: 10, originY: 20, width: 30, height: 30 }, categories: [{ score: 0.8 }] }] }
    : { detections: [] };
  let made = 0;
  const makeCanvas = (w, h) => {
    made++;
    const c = { width: w, height: h, hit: false, getContext: () => ({ drawImage: (_img, x, y, tw, th) => { c.hit = x <= 700 && 700 < x + tw && y <= 700 && 700 < y + th; } }) };
    return c;
  };
  const boxes = detectTiled(detect, image, { makeCanvas });
  assert.equal(made, 13);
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
