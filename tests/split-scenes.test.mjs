import test from "node:test";
import assert from "node:assert/strict";
import { clampScenes, splitScenes } from "../src/tools/edit-video/split-scenes.js";

function divider(count, frames) {
  const clip = Buffer.alloc(512 * count, 90);
  for (const n of frames) clip.fill(13, n * 512 + 128, n * 512 + 384);
  return clip;
}

test("a divider past the clip is dropped, and a short clip can still be one scene", () => {
  assert.deepEqual(splitScenes(divider(15, [3, 4, 5, 6]), 1.5), [{ layout: "split", start: 0.3, end: 0.7 }]);
  assert.deepEqual(splitScenes(divider(15, [3, 4, 5, 6]), 0.2), []);
  const whole = divider(8, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(splitScenes(whole, 0.25), [{ layout: "split", start: 0, end: 0.25 }]);
  assert.deepEqual(splitScenes(whole, 0), []);
  assert.deepEqual(splitScenes(new Uint8Array(0), 2), []);
});

test("supplied scenes clamp, swap inverted clocks and stop overlapping", () => {
  assert.deepEqual(clampScenes([
    { layout: "split", start: 1.2, end: 0.4 },
    { layout: "follow", start: 8, end: 9 },
  ], 1), [
    { layout: "split", start: 0.4, end: 1 },
  ]);
  assert.deepEqual(clampScenes([
    { layout: "split", start: 0.1, end: 0.4 },
    { layout: "split", start: 0.3, end: 0.8 },
    { layout: "follow", start: 0.7, end: 1.5 },
  ], 1), [
    { layout: "split", start: 0.1, end: 0.4 },
    { layout: "split", start: 0.4, end: 0.8 },
    { layout: "follow", start: 0.8, end: 1 },
  ]);
  assert.deepEqual(clampScenes([{ layout: "split", start: 0, end: 1 }], 0), []);
});
