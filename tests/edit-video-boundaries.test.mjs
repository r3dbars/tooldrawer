import test from "node:test";
import assert from "node:assert/strict";
import { keptLength, keptRanges, precisePieces, tidyRanges, toEdited, toSource } from "../src/tools/edit-video/cuts.js";
import { pieceAt } from "../src/tools/edit-video/transcript.js";

test("seeking to a join lands on the next kept word, even after several decimal cuts", () => {
  const kept = [[0, 0.1], [0.2, 0.3], [1.5, 2]];
  const join = keptLength(kept.slice(0, 2));
  assert.equal(toSource(kept, toEdited(kept, 1.5)), 1.5);
  for (const time of [0.3, 1, 1.5]) assert.equal(toEdited(kept, time), join);
  assert.equal(toSource(kept, join), 1.5);
  assert.equal(toEdited(kept, 2), keptLength(kept));
});

test("a slider midpoint at a join takes the next range, but a seek just before it stays put", () => {
  // The two sides have the same duration in tenths. The slider scales the
  // whole length, while the player adds the first two ranges separately.
  for (let i = 4; i <= 10; i++) for (let j = 14; j <= 20; j++) for (let k = 24; k <= 30; k++) {
    const kept = [[0, i / 10], [j / 10, k / 10], [4, (40 + i + k - j) / 10]];
    const halfway = keptLength(kept) * 500 / 1000;
    assert.ok(Math.abs(toSource(kept, halfway) - 4) < 1e-12, JSON.stringify(kept));
    assert.ok(toSource(kept, halfway - 1e-12) < k / 10);
    assert.ok(toSource(kept, halfway + 1e-12) > 4);
  }
});

test("separate cuts keep a full 30 ms beat and discard shorter gaps, overlaps and joins", () => {
  const beat = start => keptRanges([
    { pause: true, start: 0, end: 2, cut: 1 },
    { pause: true, start, end: 3, cut: 2 },
  ], 3);
  for (const start of [1.9, 2, 2.029999]) assert.deepEqual(beat(start), []);
  assert.deepEqual(beat(2.03), [[2, 2.03]]);
});

test("the export ranges retain a full millisecond even late in the recording", () => {
  assert.deepEqual(tidyRanges([[1, 1.000999], [1000, 1000.001]], 1001), [[1000, 1000.001]]);
});

test("a quiet frame at the end cannot take the last word out of the transcript", () => {
  const length = 1.024, pcm = new Float32Array(16384).fill(0.25, 0, 16000);
  const words = [{ text: "do", start: 0.75, end: 1 }, { text: "not", start: 1, end: length }];
  const pieces = precisePieces(words, length, pcm);
  assert.deepEqual(pieces.map(piece => piece.text), ["do", "not"]);
  assert.equal(pieceAt(pieces, 1.02), 1);
  assert.equal(pieceAt(pieces, length), -1);
  pieces[0].cut = 1;
  assert.deepEqual(keptRanges(pieces, length).at(-1), [1, length]);
});

test("a frame covering two short words leaves both selectable", () => {
  const pieces = precisePieces([
    { text: "please", start: 0.5, end: 0.994 },
    { text: "do", start: 0.994, end: 0.995 },
    { text: "not", start: 0.995, end: 1 },
  ], 1, new Float32Array(16000));
  assert.deepEqual([0.993, 0.994, 0.995].map(time => pieceAt(pieces, time)), [0, 1, 2]);
});

test("the beat between a filler and a pause joins the kept word past the pause", () => {
  const um = (start, end, cut = 1) => ({ filler: true, start, end, cut }), pause = (start, end, cut = 2) => ({ pause: true, start, end, cut });
  const kept = pieces => keptRanges(pieces, 10).map(range => range.map(t => +t.toFixed(6)));
  // Before and after the pause.
  assert.deepEqual(kept([um(2, 2.4), pause(2.5, 3.5)]), [[0, 2], [3.4, 10]]);
  assert.deepEqual(kept([pause(2, 3), um(3.15, 3.5)]), [[0, 2.15], [3.5, 10]]);
  // A pause on both sides of the um, and the other way round.
  assert.deepEqual(kept([pause(2, 3), um(3.1, 3.4), pause(3.5, 5)]), [[0, 2], [4.8, 10]]);
  assert.deepEqual(kept([um(2, 2.4), pause(2.5, 3.5), um(3.6, 4)]), [[0, 2], [2.9, 3.1], [4, 10]]);
  // A longer beat is a real one. So is any beside a word or two ums.
  assert.deepEqual(kept([um(2, 2.4), pause(2.7, 3.5)]), [[0, 2], [2.4, 2.7], [3.5, 10]]);
  assert.deepEqual(kept([um(2, 2.4), um(2.5, 3)]), [[0, 2], [2.4, 2.5], [3, 10]]);
  // The far side of this pause is another um, whose sound must not come back.
  assert.deepEqual(kept([um(2, 2.4), pause(2.5, 3.5), um(3.5, 4)]), [[0, 2], [2.4, 2.5], [4, 10]]);
  // A word somebody put back in between stays exactly where it is.
  assert.deepEqual(kept([um(2, 2.4), { text: "a", start: 2.4, end: 2.5 }, pause(2.5, 3.5)]), [[0, 2], [2.4, 2.5], [3.5, 10]]);
  // The length never changes, wherever the cuts fall.
  const row = [um(0, 0.4), pause(0.5, 1), um(1.05, 1.5), pause(1.6, 2.1), um(2.2, 2.6), pause(2.7, 4)];
  for (let mask = 1; mask < 64; mask++) {
    const pieces = row.map((piece, i) => ({ ...piece, cut: mask >> i & 1 ? piece.cut : 0 }));
    const ranges = keptRanges(pieces, 10), gone = pieces.reduce((sum, p) => sum + (p.cut ? p.end - p.start : 0), 0);
    assert.ok(Math.abs(keptLength(ranges) - (10 - gone)) < 1e-9, String(mask));
    ranges.forEach(([a, b], i) => assert.ok(b > a && a >= (ranges[i - 1]?.[1] ?? 0), String(mask)));
    for (const p of pieces) if (p.filler && p.cut) assert.ok(ranges.every(([a, b]) => b <= p.start + 1e-9 || a >= p.end - 1e-9), "no um comes back");
  }
});
