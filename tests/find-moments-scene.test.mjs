// "Exact" clips: which scanned pictures belong to a scene, and where the cut beside it is.
import assert from "node:assert/strict";
import test from "node:test";
import { rankHighlightMoments, rankQueryMoments } from "../src/tools/find-moments/core.js";
import { beforeCut, cutBetween, exactMoments, restTimes, sharpen } from "../src/tools/find-moments/scene.js";

// One letter a second: the scene each scanned picture shows.
const scan = letters => [...letters].map((letter, i) => {
  const embedding = new Float32Array(26);
  embedding[letter.charCodeAt(0) - 97] = 1;
  return { t: i + 0.5, embedding };
});
const find = (frames, letter) => rankQueryMoments(frames, scan(letter)[0].embedding, { padSec: 0, durationSec: frames.length, fps: 1 });
const span = m => [m.start, m.end];

test("a found scene runs from cut to cut, and to the ends of the video", () => {
  const frames = scan("aaaaabbbbbccccc");
  for (const [letter, wanted] of [["a", [0, 5]], ["b", [5, 10]], ["c", [10, 15]]])
    assert.deepEqual(span(exactMoments(frames, find(frames, letter), 15, false)[0]), wanted);
});

test("a single matching picture keeps one second", () => {
  const frames = scan("aaabaaa");
  assert.deepEqual(span(exactMoments(frames, find(frames, "b"), 7, false)[0]), [3, 4]);
});

test("a best moment takes in its whole shot, but not all of a long one", () => {
  const frames = scan("aaaaaaaabbbbbbaaaaaaaaaa");
  const best = { rank: 1, start: 9.5, end: 10, peakSec: 9.5, frameIndex: 9 };
  assert.deepEqual(span(exactMoments(frames, [best], 24, true)[0]), [8, 14]);
  const interview = scan("a".repeat(100)), at = t => ({ rank: 1, start: t, end: t + 0.5, peakSec: t, frameIndex: t - 0.5 });
  assert.deepEqual(span(exactMoments(interview, [at(50.5)], 100, true)[0]), [40.5, 60.5]);
  // Two in one shot meet halfway.
  assert.deepEqual(exactMoments(interview, [at(50.5), at(58.5)], 100, true).map(span), [[40.5, 54.5], [54.5, 68.5]]);
  assert.deepEqual(exactMoments(interview, [at(50.5), at(80.5)], 100, true).map(span), [[40.5, 60.5], [70.5, 90.5]]);
  // One in the next shot takes nothing from this one, however near it is.
  assert.deepEqual(exactMoments(frames, [at(4.5), at(8.5)], 24, true).map(span), [[0, 8], [8, 14]]);
  const ranked = rankHighlightMoments(frames, { padSec: 0, durationSec: 24 });
  for (const m of exactMoments(frames, ranked, 24, true)) assert.ok(m.start <= m.peakSec && m.peakSec < m.end);
});

const grey = level => Uint8ClampedArray.from([level, level, level, 255]);
const cutAt = (before, after, levels = [10, 200]) => ({ before: { t: before, pixels: grey(levels[0]) }, after: { t: after, pixels: grey(levels[1]) } });

test("both ends move onto the cut once, on the scene's side of it", async () => {
  const frames = scan("aaaaabbbbbccccc"), [moment] = exactMoments(frames, find(frames, "b"), 15, false), asked = [];
  const findCut = async (...range) => { asked.push(range); return range[2] ? cutAt(4.7, 4.8048) : cutAt(9.9, 10.2102); };
  await Promise.all([sharpen(moment, findCut), sharpen(moment, findCut)]);
  assert.deepEqual(asked, [[4.5, 5.5, true], [9.5, 10.5, false]]);
  assert.deepEqual(span(moment), [4.81, 10.21]);
  // After playing, the player rests just before the cut, or before the last picture if that shows the next scene.
  assert.deepEqual(restTimes(moment).map(t => +t.toFixed(3)), [10.18, 9.899, 9.8, 9.4, moment.peakSec]);
  assert.equal(beforeCut(moment, grey(30)), true);
  assert.equal(beforeCut(moment, grey(180)), false);
  const [still] = exactMoments(frames, find(frames, "b"), 15, false);
  await sharpen(still, async (_from, _to, sceneLast) => sceneLast ? cutAt(4.7, 4.8) : cutAt(4.8, 10, [90, 95]));
  assert.deepEqual(restTimes(still).map(t => +t.toFixed(3)), [9.97, still.peakSec], "never before the clip starts");
  assert.equal(beforeCut(still, grey(95)), true, "in a fade either side will do");
  // No decoder: the ends stay in the middle, and nothing fails.
  const [kept] = exactMoments(frames, find(frames, "b"), 15, false);
  await sharpen(kept, async () => { throw new Error("no decoder"); });
  assert.deepEqual(span(kept), [5, 10]);
  assert.equal(sharpen({ start: 1, end: 2 }, findCut), undefined, "a clip with extra seconds stays as it is");
});

const pictures = greys => greys.map((grey, i) => ({ t: i / 10, pixels: Uint8ClampedArray.from([grey, grey, grey, 255]) }));

const times = cut => cut && [cut.before.t, cut.after.t];

test("the cut is the first picture after the change nearest to the scene", () => {
  assert.deepEqual(times(cutBetween(pictures([10, 11, 10, 200, 201, 200]), true)), [0.2, 0.3]);
  assert.deepEqual(times(cutBetween(pictures([10, 11, 10, 200, 201, 200]), false)), [0.2, 0.3]);
  // A flash of another scene in between belongs to neither.
  assert.deepEqual(times(cutBetween(pictures([10, 10, 120, 121, 240, 240]), true)), [0.3, 0.4]);
  assert.deepEqual(times(cutBetween(pictures([10, 10, 120, 121, 240, 240]), false)), [0.1, 0.2]);
  // A fade changes sides in its middle. A still picture has no cut at all.
  assert.deepEqual(times(cutBetween(pictures([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]), true)), [0.4, 0.5]);
  assert.deepEqual(times(cutBetween(pictures([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]), false)), [0.4, 0.5]);
  assert.equal(cutBetween(pictures([50, 51, 50, 52]), true), null);
  assert.equal(cutBetween(pictures([50]), true), null);
});
