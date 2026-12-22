import test from "node:test";
import assert from "node:assert/strict";
import { captionLines, MAX_CUE_CHARS, MAX_CUE_SECONDS, MAX_LINE, subtitleCues } from "../src/tools/subtitle-cues.js";

const RATE = 16000;
// Speech as [text, seconds of silence after it]. Each character sounds for 60 ms.
// Returns the audio and when each part starts.
function spoken(parts, hiss = 0) {
  const pcm = [], starts = [];
  let seed = 7;
  for (const [text, pause] of parts) {
    starts.push(pcm.length / RATE);
    for (let i = 0; i < Math.round(text.length * 0.06 * RATE); i++) pcm.push(0.3 * Math.sin(i / 9));
    for (let i = 0; i < pause * RATE; i++) pcm.push(0);
  }
  return { starts, text: parts.map(p => p[0]).join(" "),
    pcm: Float32Array.from(pcm, v => v + hiss * ((seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1)) };
}
const readable = (cues, text, seconds) => {
  assert.equal(cues.map(c => c.text).join(" "), text, "every word, once, in order");
  cues.forEach((c, i) => {
    assert.ok(c.text.length <= MAX_CUE_CHARS, c.text);
    assert.ok(captionLines(c.text).split("\n").every(l => l.length <= MAX_LINE), captionLines(c.text));
    assert.ok(c.end - c.start <= MAX_CUE_SECONDS + 1e-9 && c.end > c.start, `${c.start} to ${c.end}`);
    assert.ok(c.end <= (cues[i + 1]?.start ?? seconds) + 1e-9, "cues never overlap");
  });
};

test("each sentence is its own cue and starts when it is spoken", () => {
  for (const hiss of [0, 0.004]) {
    const { pcm, text, starts } = spoken([
      ["The ferry leaves the harbor at nine every morning.", 0.6],
      ["Bring a warm coat, because the wind is cold.", 0.4],
      ["Dr. Lee waits by the gate with the tickets.", 0.8],
      ["We come back before the tide turns.", 0.3],
    ], hiss);
    const cues = subtitleCues(text, pcm, RATE);
    readable(cues, text, pcm.length / RATE);
    assert.equal(cues.length, 4);
    cues.forEach((c, i) => assert.ok(Math.abs(c.start - starts[i]) < 0.05, `${c.start} for ${starts[i]}`));
  }
});

test("a long sentence divides into readable cues, at a comma when one is near", () => {
  const { pcm, text } = spoken([
    ["The first boat carries the mail and the bread for the whole island,", 0.3],
    ["the second one carries the children on their way to the school across the water.", 0.5],
  ]);
  const cues = subtitleCues(text, pcm, RATE);
  readable(cues, text, pcm.length / RATE);
  assert.match(cues[0].text, /island,$/);
});

test("a cue that cannot sit on two lines divides again", () => {
  // 83 characters, but the most even break still leaves a line of 43.
  const { pcm, text } = spoken([["The harbor office handles all international telecommunications for the ferry boats.", 0.3]]);
  assert.ok(text.length <= MAX_CUE_CHARS && captionLines(text).split("\n").some(l => l.length > MAX_LINE));
  const cues = subtitleCues(text, pcm, RATE);
  readable(cues, text, pcm.length / RATE);
  assert.equal(cues.length, 2);
});

test("speech without punctuation or pauses still becomes readable cues", () => {
  const { pcm, text } = spoken([[Array(60).fill("harbor light").join(" "), 0]]);
  const cues = subtitleCues(text, pcm, RATE);
  readable(cues, text, pcm.length / RATE);
  assert.ok(cues.length >= 9);
});

test("a short answer joins its neighbor, and nothing to say gives no cues", () => {
  const { pcm, text } = spoken([["Yes.", 0.2], ["The boat is already here.", 0.2]]);
  assert.deepEqual(subtitleCues(text, pcm, RATE).map(c => c.text), [text]);
  assert.deepEqual(subtitleCues("", pcm, RATE), []);
  assert.deepEqual(subtitleCues("Hello.", new Float32Array(0), RATE), []);
});

test("a long cue shows on two even lines", () => {
  assert.equal(captionLines("The boat is here."), "The boat is here.");
  const lines = captionLines("Every evening she writes down the wind, the tide and the names.").split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines.every(l => l.length <= MAX_LINE));
});
