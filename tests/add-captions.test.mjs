import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "../src/tools/edit-video/analyze.js";
import { readWordTimes, phrases, cueAt } from "../src/tools/edit-video/caption-paint.js";
import { finishCaption } from "../src/tools/edit-video/caption-text.js";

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

test("an automatically timed last word does not linger a second into a quiet tail", () => {
  const pcm = new Float32Array(16000 * 3).fill(0.0005);
  pcm.fill(-0.12, 16000, 16000 * 1.6);
  const words = [{ text: "the", start: 0.7, end: 1 }, { text: "lighthouse.", start: 1, end: 2.6 }];
  const timed = finishCaption(words, pcm);
  assert.equal(timed[0], words[0]);
  assert.equal(timed[1].start, 1);
  const cues = phrases(timed);
  assert.equal(cueAt(cues, 1.7).word.text, "lighthouse.");
  assert.equal(cueAt(cues, 1.85), null);
  assert.equal(words[1].end, 2.6);
  assert.equal(readWordTimes(words, 3)[1].end, 2.6, "a supplied time stays exact");
});

test("a held note, soft ending, short pause or uncertain sound keeps the model timing", () => {
  const words = [{ text: "home", start: 0, end: 2 }];
  for (const [peak, seconds, tail] of [[0.3, 2, 0], [0.3, 1, 0.002], [0.2, 1.55, 0], [0.005, 1, 0], [0, 0, 0]]) {
    const pcm = new Float32Array(32000).fill(tail).fill(peak, 0, seconds * 16000);
    assert.equal(finishCaption(words, pcm), words);
  }
  assert.deepEqual(finishCaption([], new Float32Array(0)), []);
});

test("a short gap inside a phrase keeps the line steady without extending a single word", () => {
  const cues = phrases([{ text: "Hello", start: 0, end: 0.2 }, { text: "there.", start: 0.5, end: 0.8 },
    { text: "Welcome", start: 1.2, end: 1.6 }]);
  assert.equal(cueAt(cues, 0.4, "mark")?.lines, cues[1].lines);
  assert.equal(cueAt(cues, 0.4, "solo"), null);
  assert.equal(cueAt(cues, 1, "mark"), null);
  assert.equal(cueAt(cues, 2, "mark"), null);
});
