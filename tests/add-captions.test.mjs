import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "../src/tools/edit-video/analyze.js";
import { readWordTimes, phrases, cueAt } from "../src/tools/edit-video/caption-paint.js";

const list = [
  { text: "A", start: 0.1, end: 0.3 },
  { text: "red", start: 0.32, end: 0.6 },
  { text: "kite.", start: 0.58, end: 1 },
  { text: "Look!", start: 2, end: 2.4 },
];

test("word timing handoff accepts seconds on the finished video and rejects stale or incomplete timing", () => {
  assert.deepEqual(readWordTimes({ words: list }, 3), list);
  assert.deepEqual(readWordTimes(list, 3), list);
  for (const bad of [[], null, list.toReversed(), [{ text: "missing time" }], [{ ...list[0], start: -1 }],
    [{ ...list[0], end: NaN }], [{ ...list[0], text: " " }], [{ ...list[0], end: 4 }]]) {
    assert.throws(() => readWordTimes(bad, 3), { code: "unsupported_format" });
  }
});

test("the latest word wins across an overlap, and captions disappear during pauses", () => {
  const cues = phrases(list);
  assert.equal(cueAt(cues, 0), null);
  assert.equal(cueAt(cues, 0.32).word.text, "red");
  assert.equal(cueAt(cues, 0.58).word.text, "kite.");
  assert.equal(cueAt(cues, 1.25), null);
  assert.equal(cueAt(cues, 2.12).word.text, "Look!");
  assert.equal(cueAt(cues, 2.99), null);
  assert.equal(cues[1].lines, cues[2].lines);
  assert.notEqual(cues[2].lines, cues[3].lines);
});

test("caption analysis observes cancellation before allocating the video worker", async () => {
  await assert.rejects(analyze(new Float32Array(1), () => {}, AbortSignal.abort(), { wordsOnly: true }), { name: "AbortError" });
});
