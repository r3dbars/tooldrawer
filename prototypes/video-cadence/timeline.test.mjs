// Run offline with node --test prototypes/video-cadence/timeline.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { doubleCadence } from "./timeline.mjs";

test("variable durations, nonzero start, cut and mixed fade retain their exact boundaries", () => {
  const frames = [3, 1, 7, 1, 9, 4, 5].map((duration, i) => ({ pts: [4, 7, 8, 15, 16, 25, 29][i], duration }));
  const plan = doubleCadence({ timescale: 1000, frames, transitions: [
    { kind: "cut", start: 2, end: 2 }, { kind: "fade", start: 4, end: 5 },
  ] });
  assert.equal(plan.timescale, 2000);
  assert.deepEqual(plan.frames.map(f => f.pts), [8, 11, 14, 15, 16, 23, 30, 31, 32, 41, 50, 54, 58, 63]);
  assert.deepEqual(plan.frames.filter(f => f.kind === "midpoint").map(f => [f.from, f.to]), [[0, 1], [2, 3]]);
  assert.deepEqual(plan.frames.filter(f => f.kind === "hold").map(f => f.from), [1, 3, 4, 5, 6]);
  assert.equal(plan.frames.at(-1).pts + plan.frames.at(-1).duration, 68);
});

test("one frame holds through its own end without a future read", () => {
  assert.deepEqual(doubleCadence({ timescale: 24, frames: [{ pts: 0, duration: 1 }] }), {
    timescale: 48, frames: [
      { pts: 0, duration: 1, from: 0, kind: "source" },
      { pts: 1, duration: 1, from: 0, kind: "hold" },
    ],
  });
});

test("fractional rates keep all source boundaries over 54,000 frames", () => {
  const frames = Array.from({ length: 54000 }, (_, i) => ({ pts: i * 1001, duration: 1001 }));
  const plan = doubleCadence({ timescale: 30000, frames });
  assert.equal(plan.frames.length, 108000);
  assert.equal(plan.timescale, 60000);
  for (const [i, f] of plan.frames.entries()) {
    assert.equal(f.pts, i * 1001);
    assert.equal(f.duration, 1001);
    assert.equal(f.from, Math.floor(i / 2));
  }
});

test("reject missing, duplicate, gapped, overlapping and unsafe timing or bad transitions", () => {
  const first = { pts: 0, duration: 2 };
  for (const frames of [[], [first, first], [first, { pts: 1, duration: 1 }], [first, { pts: 3, duration: 1 }],
    ...[undefined, 0, -1, 0.5, NaN, 2 ** 52].map(duration => [{ pts: 0, duration }])])
    assert.throws(() => doubleCadence({ timescale: 30, frames }), RangeError);
  for (const timescale of [0, -1, 0.5, 2 ** 52])
    assert.throws(() => doubleCadence({ timescale, frames: [first] }), RangeError);
  for (const kind of ["cut", "fade"])
    assert.throws(() => doubleCadence({ timescale: 30, frames: [first], transitions: [{ kind, start: 1, end: 1 }] }), RangeError);
});
