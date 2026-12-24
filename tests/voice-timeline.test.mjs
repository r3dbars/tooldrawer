import test from "node:test";
import assert from "node:assert/strict";
import { previewBars, previewTimeline, takeBars, timedSegment } from "../src/tools/voice-timeline.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";

const [heart, michael] = ["af_heart", "am_michael"].map(id => KOKORO_VOICES.find(voice => voice.id === id));
const SCRIPT = ["A tiny radio sat on the windowsill.", "Every morning at seven, it played the sound of the sea."];

test("the estimate before Play keeps words in order and pauses at commas and sentence ends", () => {
  const { segs, total } = previewTimeline(SCRIPT, heart);
  assert.equal(total.toFixed(2), "7.34", "the length shown before Play moved, so check it against real speech");
  let end = 0;
  for (const word of segs.flatMap(seg => seg.words)) {
    assert.ok(word.start >= end && word.end > word.start, word.text);
    end = word.end;
  }
  const [first, second] = segs;
  assert.ok(second.start - first.end > 0.4, "no pause between the sentences");
  assert.ok(second.words[4].start - second.words[3].end > 0.1, "no pause after the comma");
  assert.ok(previewTimeline(SCRIPT, michael).total > total, "a slower voice takes longer");
  assert.deepEqual(previewTimeline([], heart), { segs: [], total: 0 });
});

test("the words of a spoken sentence fill its real time, and longer words take longer", () => {
  const spoken = { text: "Below him, the extraordinary sea", start: 2, end: 4.5, byteOffset: 44 };
  const { words, ...rest } = timedSegment(spoken);
  assert.deepEqual(rest, spoken);
  assert.equal(words[0].start, 2);
  assert.ok(Math.abs(words.at(-1).end - 4.5) < 1e-9, "the last word ends with the sentence");
  words.slice(1).forEach((word, i) => assert.equal(word.start, words[i].end, word.text));
  const length = word => word.end - word.start;
  assert.ok(length(words[3]) > 2 * length(words[4]));
});

test("the wave of a finished take follows its loudness and keeps a thin line for silence", () => {
  const peaks = Float32Array.from({ length: 400 }, (_, i) => i < 100 ? 0 : i < 200 ? 0.1 : 0.4);
  const [silent, quiet, ...loud] = takeBars(peaks, 4);
  assert.equal(silent, Math.fround(0.03));
  assert.ok(quiet > 0.3 && quiet < 0.5, `quiet speech drew ${quiet}`);
  assert.deepEqual(loud, [1, 1]);
  assert.equal(takeBars(peaks.subarray(0, 3), 60).length, 60);
  assert.deepEqual([...takeBars(null, 2)], [0, 0]);
});

test("the wave before Play rises on each word, sinks between sentences and never changes on its own", () => {
  const { segs, total } = previewTimeline(SCRIPT, heart);
  const bars = previewBars(segs, total, heart, 200);
  assert.deepEqual(previewBars(segs, total, heart, 200), bars);
  assert.notDeepEqual(previewBars(segs, total, michael, 200), bars);
  const at = seconds => bars[Math.floor(seconds / total * 200)];
  for (const { start, end, text } of segs.flatMap(seg => seg.words)) assert.ok(at(start + (end - start) * 0.43) > 0.2, text);
  assert.ok(at((segs[0].end + segs[1].start) / 2) < 0.05, "the pause between sentences is not flat");
  assert.ok(previewBars([], 0, heart, 60).every(bar => bar < 0.04), "an empty script draws a flat line");
});
