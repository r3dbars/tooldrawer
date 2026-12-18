import { test } from "node:test";
import assert from "node:assert/strict";
import { alignTokenTimes, trimPauses } from "../src/tools/inference.js";

// A stand-in for the library's token time extraction: one row per decoder
// input, the row times below, and the prefix rows cropped as the library does.
function fakeModel(rows) {
  return {
    _extract_token_timestamps(outputs, heads, frames, precision, prefix) {
      const length = rows.length + 1;
      const jumps = rows.slice(prefix);
      const data = new Float32Array([...new Array(prefix).fill(0), ...jumps, jumps.at(-1)]);
      assert.equal(data.length, length);
      return { dims: [1, length], data };
    },
  };
}

test("each token takes the time of the row that predicts it, not the next one", () => {
  // Sequence: start, timestamp, three words, end. Row k is read at token k.
  const rows = [0, 0.3, 0.6, 0.9, 1.2];
  const before = fakeModel(rows);
  assert.deepEqual([...before._extract_token_timestamps({}, [], 0, 0.02, 1).data].map(v => +v.toFixed(2)), [0, 0.3, 0.6, 0.9, 1.2, 1.2]);
  const model = fakeModel(rows);
  alignTokenTimes(model);
  alignTokenTimes(model);
  const times = [...model._extract_token_timestamps({}, [], 0, 0.02, 1).data].map(v => +v.toFixed(2));
  assert.deepEqual(times, [0, 0, 0.3, 0.6, 0.9, 1.2]);
  // Without a prefix there is no dropped row to restore.
  assert.deepEqual([...model._extract_token_timestamps({}, [], 0, 0.02, 0).data].map(v => +v.toFixed(2)), [0, 0.3, 0.6, 0.9, 1.2, 1.2]);
});

test("the alignment is self-contained when serialized into the speech worker", () => {
  const standalone = new Function("return " + alignTokenTimes.toString())();
  const model = fakeModel([0, 0.5, 1]);
  standalone(model);
  assert.deepEqual([...model._extract_token_timestamps({}, [], 0, 0.02, 1).data], [0, 0, 0.5, 1]);
});

function speech(rate, spans, seconds) {
  const pcm = new Float32Array(rate * seconds);
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.0005 * Math.sin(i * 0.37);
  for (const [a, b] of spans)
    for (let i = Math.round(a * rate); i < Math.round(b * rate); i++) pcm[i] = 0.3 * Math.sin((2 * Math.PI * 180 * i) / rate);
  return pcm;
}

test("a word stretched over a pause keeps only its own sound", () => {
  const rate = 16000;
  const pcm = speech(rate, [[3.3, 4.7], [5.5, 6.2]], 8);
  const words = trimPauses([
    { text: "Pack", start: 0, end: 3.54 },
    { text: "tonight.", start: 4.3, end: 4.7 },
    { text: "We", start: 4.7, end: 5.8 },
    { text: "go.", start: 5.8, end: 7.5 },
  ], pcm, rate);
  assert.deepEqual(words.map(w => [w.text, +w.start.toFixed(2), +w.end.toFixed(2)]), [
    ["Pack", 3.25, 3.54],
    ["tonight.", 4.3, 4.7],
    ["We", 5.45, 5.8],
    ["go.", 5.8, 6.25],
  ]);
});

test("a word with no voiced frame, or a recording without pauses, keeps its times", () => {
  const rate = 16000;
  const pcm = speech(rate, [[1, 2]], 4);
  assert.deepEqual(trimPauses([{ text: "hm", start: 2.5, end: 3.5 }], pcm, rate), [{ text: "hm", start: 2.5, end: 3.5 }]);
  const steady = speech(rate, [[0, 4]], 4);
  assert.deepEqual(trimPauses([{ text: "a", start: 0, end: 4 }], steady, rate), [{ text: "a", start: 0, end: 4 }]);
  assert.deepEqual(trimPauses([], pcm, rate), []);
});
