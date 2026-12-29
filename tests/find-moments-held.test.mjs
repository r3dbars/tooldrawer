// Slides and other pictures that stay on screen for long. The browser tests make a real one.
import assert from "node:assert/strict";
import test from "node:test";
import { scanFrames } from "../src/tools/find-moments/scan.js";

test("a picture Chrome skips is read from the file, and the player gets a time where it can show it", async t => {
  const before = { document: globalThis.document, VideoFrame: globalThis.VideoFrame };
  t.after(() => { for (const [name, was] of Object.entries(before)) if (was) globalThis[name] = was; else delete globalThis[name]; });
  // Slides at 0, 3.3 and 6.3 s. The player leaves each one early, and cannot stay on the third at all.
  const slides = [0, 3.3, 6.3], skips = [0.2, 3.5, 6.3, 20], drawn = [], read = [], closed = [];
  const shown = time => [0, 3.3, 6.3, 9][skips.findIndex(end => time < end)];
  const context = {
    drawImage(from) { drawn.push(shown(from.currentTime)); },
    getImageData: () => ({ data: new Uint8ClampedArray(224 * 224 * 4) }),
  };
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  globalThis.VideoFrame = class {
    constructor(video) { this.timestamp = shown(video.currentTime) * 1e6; }
    close() { closed.push(this); }
  };
  const video = {
    duration: 9.3,
    get currentTime() { return this.time ?? 0; },
    set currentTime(time) { this.time = time; queueMicrotask(() => this.onseeked()); },
  };
  const scan = extra => scanFrames(null, video, [0.1, 1, 2, 3.4, 5, 7, 8, 9.1], 1, {
    encode: (_, count) => ({ dim: 1, embeddings: new Float32Array(count) }), ...extra,
  });
  const thumbs = [];
  const frames = await scan({
    thumbnail: draw => { draw(context, 224, 224); thumbs.push(drawn.pop()); },
    async pictureAt(time) { read.push(time); const slide = slides.findLast(s => s <= time); return { sample: { draw(g, ...rect) { assert.equal(g, context); assert.deepEqual(rect, [0, 0, 224, 224]); drawn.push(slide); }, close() { closed.push(slide); } }, from: slide }; },
  });
  assert.deepEqual(drawn, [0, 0, 0, 3.3, 3.3, 6.3, 6.3, 9]);
  assert.deepEqual(read, [1, 2, 5, 7, 8]);
  assert.deepEqual(thumbs, drawn);
  assert.deepEqual(closed.filter(Number.isFinite), [0, 0, 3.3, 6.3, 6.3]);
  assert.deepEqual(frames.map(f => f.at && Number(f.at.toFixed(6))), [undefined, 0.001, 0.001, undefined, 3.301, 6.299, 6.299, undefined]);
  assert.ok(closed.length >= 8);

  // A file that cannot be read again leaves what the player shows.
  drawn.length = 0;
  const plain = await scan({ pictureAt: async () => null });
  assert.deepEqual(drawn, [0, 3.3, 3.3, 3.3, 6.3, 9, 9, 9]);
  assert.ok(plain.every(f => !("at" in f)));
});
