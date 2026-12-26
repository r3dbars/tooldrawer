import test from "node:test";
import assert from "node:assert/strict";
import { keptFromCuts, keptLength, remapWords, tidyRanges, toEdited, toSource } from "../src/tools/edit-video/cut-ranges.js";
import { keptRanges } from "../src/tools/edit-video/cuts.js";
import { phrases } from "../src/tools/edit-video/caption-paint.js";

test("inverted, overlapping and out-of-bounds ranges become one ordered keep list", () => {
  assert.deepEqual(tidyRanges([[4, 2], [0.5, 1], [0.75, 3]], 5), [[0.5, 4]]);
  assert.deepEqual(tidyRanges([[-2, 1], { start: 8, end: 12 }, [2.5, 2.5], [NaN, 3]], 5), [[0, 1]]);
  assert.deepEqual(tidyRanges([[0, 5]], 5), [[0, 5]], "keeping the whole clip is valid");
  assert.deepEqual(tidyRanges([[0, Infinity]], 5), [[0, 5]]);
  assert.deepEqual(tidyRanges([[0, 5]], 0), []);
  assert.deepEqual(tidyRanges(undefined, 5), []);
});

test("cuts that overlap, sit past the end or cover the clip invert to the remaining video", () => {
  assert.deepEqual(keptFromCuts([{ start: 2, end: 4 }, { start: 1, end: 3 }], 10), [[0, 1], [4, 10]]);
  assert.deepEqual(keptFromCuts([[12, 15], [-4, -1], [6, 6]], 10), [[0, 10]]);
  assert.deepEqual(keptFromCuts([[-1, 2]], 10), [[2, 10]]);
  assert.deepEqual(keptFromCuts([[0, 10]], 10), []);
  assert.deepEqual(keptFromCuts([], 4), [[0, 4]]);
});

test("a cut piece with missing times cannot poison the ranges that follow", () => {
  const pieces = [
    { start: NaN, end: 1, cut: 1 },
    { start: 1, end: 2, cutStart: -2, cutEnd: 2, cut: 1 },
    { start: 2, end: 4 },
  ];
  assert.deepEqual(keptRanges(pieces, 4), [[2, 4]]);
});

test("words that straddle a cut keep the remaining slice and drop empty cues", () => {
  const kept = [[0, 1], [2, 4]];
  const words = [
    { text: "Keep", start: 0.2, end: 0.8 },
    { text: "um", start: 1.1, end: 1.8 },
    { text: "", start: 0.1, end: 0.2 },
    { text: "gone", start: 2.5, end: 2.1 },
    { text: "Hello", start: 0.7, end: 2.3 },
    { text: "there.", start: 2.4, end: 3 },
  ];
  assert.deepEqual(remapWords(words, kept, 4).map(({ text, start, end }) => ({ text, start, end })), [
    { text: "Keep", start: 0.2, end: 0.8 },
    { text: "Hello", start: 0.7, end: 1.3 },
    { text: "there.", start: 1.4, end: 2 },
  ]);
});

test("a stack of cuts cannot drift the last caption off the edited clock", () => {
  const kept = [];
  for (let i = 0; i < 400; i++) kept.push([i * 0.01, i * 0.01 + 0.004]);
  const end = kept.at(-1)[1];
  const remapped = remapWords([{ text: "end", start: end - 0.002, end }], kept);
  const total = stamp(keptLength(kept));
  assert.equal(remapped.length, 1);
  assert.equal(remapped[0].end, stamp(toEdited(kept, end)));
  assert.equal(remapped[0].end, total);
  assert.ok(Math.abs(toSource(kept, remapped[0].end) - end) < 1e-9);
});

test("phrases remap original-clock words and skip inverted leftovers", () => {
  const words = [
    { text: "Keep", start: 0.1, end: 0.4 },
    { text: "um", start: 0.5, end: 0.8 },
    { text: "going.", start: 1.1, end: 1.5 },
    { text: "nope", start: 1.6, end: 1.6 },
  ];
  const cues = phrases(words, { kept: [[0, 0.5], [0.8, 2]], length: 2 });
  assert.deepEqual(cues.map(cue => cue.word.text), ["Keep", "going."]);
  assert.equal(cues[1].word.start, 0.8);
  assert.equal(cues[1].word.end, 1.2);
  assert.equal(phrases([{ text: "x", start: 2, end: 1 }]).length, 0);
});

function stamp(time) {
  return Math.round(time * 1000) / 1000;
}
