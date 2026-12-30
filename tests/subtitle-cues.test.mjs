import test from "node:test";
import assert from "node:assert/strict";
import { subtitles } from "../src/tools/formats.js";
import { captionLines, MAX_CUE_CHARS, MAX_CUE_SECONDS, MAX_LINE, subtitleCues, timedSubtitleCues } from "../src/tools/subtitle-cues.js";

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

test("a pause after a clock time starts the next sentence on its own cue", () => {
  const parts = ["We met at 8:05 p.m.", "Then we left."];
  const { pcm, text, starts } = spoken([[parts[0], 0.4], [parts[1], 0.3]]);
  const cues = subtitleCues(text, pcm, RATE);
  assert.deepEqual(cues.map(c => c.text), parts);
  assert.ok(Math.abs(cues[1].start - starts[1]) < 0.05);
});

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

// The recognizer often leaves out the full stop, so a silence has to be enough.
test("words after a long silence wait for it, with or without a full stop", () => {
  const phrases = ["The first train leaves at nine", "passengers should bring a warm coat", "lunch is served in the middle carriage"];
  for (const stop of ["", ",", "."]) for (const silence of [1.1, 2, 4, 9]) for (const hiss of [0, 0.004]) {
    const { pcm, text, starts } = spoken(phrases.map((p, i) => [p + stop, i < 2 ? silence : 0.3]), hiss);
    const cues = subtitleCues(text, pcm, RATE);
    readable(cues, text, pcm.length / RATE);
    assert.deepEqual(cues.map(c => c.text), phrases.map(p => p + stop), `${silence} s after "${stop}"`);
    cues.forEach((c, i) => {
      assert.ok(Math.abs(c.start - starts[i]) < 0.05, `${c.start} for ${starts[i]}`);
      if (i < 2) assert.ok(c.end < starts[i + 1] - silence + 0.5, "a cue leaves soon after its last word");
    });
  }
});

test("an ordinary pause inside a sentence stays in one cue", () => {
  for (const silence of [0.2, 0.5, 0.9]) {
    const { pcm, text } = spoken([["Bring a warm coat,", silence], ["a hat", silence], ["and your ticket.", 0.3]]);
    assert.deepEqual(subtitleCues(text, pcm, RATE).map(c => c.text), [text], `${silence} s`);
  }
});

test("a faint startup click in a cleaned recording does not start the first subtitle", () => {
  const { pcm, text, starts } = spoken([
    ["", 0.612], ["The lighthouse opens at noon.", 0.79], ["Please bring a blue umbrella.", 0.5],
  ]);
  pcm.fill(0.003, 0, RATE / 100);
  const cues = subtitleCues(text.trim(), pcm, RATE);
  readable(cues, text.trim(), pcm.length / RATE);
  assert.equal(cues.length, 2);
  cues.forEach((c, i) => assert.ok(Math.abs(c.start - starts[i + 1]) < 0.02, `${c.start} for ${starts[i + 1]}`));
});

test("two brief taps separated by silence are still two taps", () => {
  const { pcm, text } = spoken([["", 0.75], ["Bring the blue umbrella.", 0.5]]);
  // The second tap touches four analysis frames but lasts only 30 ms.
  const ms = RATE / 1000;
  pcm.fill(0.06, 43 * ms, 53 * ms);
  pcm.fill(0.06, 127 * ms, 157 * ms);
  const cues = subtitleCues(text.trim(), pcm, RATE);
  readable(cues, text.trim(), pcm.length / RATE);
  assert.equal(cues[0].start, 0.75);
});

test("short leading silence is not a gap inside a word", () => {
  for (const lead of [0, 0.02, 0.09, 0.12, 0.3]) {
    const { pcm, text } = spoken([["", lead], ["Bring your coat.", 0.5]]);
    const cues = subtitleCues(text.trim(), pcm, RATE);
    readable(cues, text.trim(), pcm.length / RATE);
    assert.equal(cues[0].start, lead);
  }
});

test("a brief reply in a long recording and a short lead-in to steady sound keep their starts", () => {
  // Both common level percentiles land on the same side of the transition.
  for (const [lead, duration, tail] of [[6, 0.14, 16], [0.52, 6, 0]]) {
    const pcm = new Float32Array(Math.round((lead + duration + tail) * RATE)).fill(0.0002);
    pcm.fill(0.025, 0, RATE / 100);
    pcm.fill(0.2, Math.round(lead * RATE), Math.round((lead + duration) * RATE));
    const text = duration < 1 ? "Yes." : "Please wait for the light.";
    const cues = subtitleCues(text, pcm, RATE);
    readable(cues, text, pcm.length / RATE);
    assert.equal(cues[0].start, lead);
  }
});

test("a click in a long pause cannot pull the next phrase forward", () => {
  for (const stop of ["", "."]) {
    const first = "Open the library early" + stop, second = "please bring us lunch";
    const { pcm, text, starts } = spoken([[first, 1.4], [second, 0.5]]);
    const click = Math.round((starts[1] - 0.7) * RATE);
    pcm.fill(0.12, click, click + RATE / 50);
    const cues = subtitleCues(text, pcm, RATE);
    readable(cues, text, pcm.length / RATE);
    assert.deepEqual(cues.map(c => c.text), [first, second]);
    assert.ok(Math.abs(cues[1].start - starts[1]) < 0.02);
    assert.ok(cues[0].end < click / RATE);
  }
});

test("a pause of exactly one second starts a cue, even at a fractional timestamp", () => {
  // 2.32 - 1.32 falls just below one second on a floating-point clock.
  // A few milliseconds of leading silence put both edges inside a frame.
  for (const lead of [0, 0.003, 0.009]) for (const silence of [0.999, 1, 1.001]) {
    const { pcm, text, starts } = spoken([["", lead], ["Open the library early", silence], ["please bring us lunch", 0.3]]);
    const cues = subtitleCues(text.trim(), pcm, RATE);
    readable(cues, text.trim(), pcm.length / RATE);
    assert.equal(cues.length, silence < 1 ? 1 : 2, `${silence} s after ${lead} s lead`);
    if (silence >= 1) assert.ok(Math.abs(cues[1].start - starts[2]) < 0.001);
  }
});

test("short replies can stay on screen during the pause that follows them", () => {
  const { pcm, text, starts } = spoken([["Please bring a warm coat.", 0.7], ["No.", 0.85], ["No.", 0.9]]);
  const cues = subtitleCues(text, pcm, RATE);
  readable(cues, text, pcm.length / RATE);
  assert.deepEqual(cues.map(c => c.text), ["Please bring a warm coat.", "No.", "No."]);
  cues.forEach((c, i) => {
    assert.ok(Math.abs(c.start - starts[i]) < 0.01);
    assert.ok(c.end - c.start >= 1 - 1e-9);
  });

  const short = spoken([["Please bring a warm coat.", 0.2], ["No.", 0.1]]);
  assert.deepEqual(subtitleCues(short.text, short.pcm, RATE).map(c => c.text), [short.text]);
});

test("a short pause can locate a full stop when the speaker changes pace", () => {
  // Equal text lengths, but the second sentence takes much longer to say.
  const text = "The door will open. Wait for your turn.";
  for (const pause of [0.08, 0.1, 0.15]) {
    const pcm = new Float32Array(5 * RATE);
    pcm.fill(0.2, 0, 1.4 * RATE);
    const start = 1.4 + pause;
    pcm.fill(0.2, Math.round(start * RATE), Math.round((start + 2.2) * RATE));
    const cues = subtitleCues(text, pcm, RATE);
    readable(cues, text, pcm.length / RATE);
    assert.equal(cues.length, 2);
    assert.ok(Math.abs(cues[1].start - start) < 0.01);
  }
});

test("a hesitation in the faster sentence does not pull its first words across a long gap", () => {
  const pcm = new Float32Array(7 * RATE);
  pcm.fill(0.2, 0.2 * RATE, 2.7 * RATE);
  pcm.fill(0.2, 4.7 * RATE, 5.35 * RATE);
  pcm.fill(0.2, 5.55 * RATE, 6 * RATE);
  const text = "The next train arrives at six. The lights were on all night.";
  const cues = subtitleCues(text, pcm, RATE);
  readable(cues, text, pcm.length / RATE);
  assert.deepEqual(cues.map(c => c.text), ["The next train arrives at six.", "The lights were on all night."]);
  assert.equal(cues[1].start, 4.7);
});

test("keep a soft first consonant, a brief answer and the only sound in a tiny clip", () => {
  const { pcm, text, starts } = spoken([["", 0.6], ["No.", 1.5], ["No. Please try again.", 0.3]]);
  // A quiet attack separated from its vowel by just 80 ms belongs with the word.
  pcm.fill(0.005, Math.round(0.5 * RATE), Math.round(0.52 * RATE));
  const cues = subtitleCues(text.trim(), pcm, RATE);
  readable(cues, text.trim(), pcm.length / RATE);
  assert.deepEqual(cues.map(c => c.text), ["No.", "No. Please try again."]);
  assert.equal(cues[0].start, 0.5);
  assert.ok(Math.abs(cues[1].start - starts[2]) < 0.01);

  const tiny = new Float32Array(RATE / 2);
  tiny.fill(0.1, RATE / 4, RATE / 4 + RATE / 50);
  assert.deepEqual(subtitleCues("Oh.", tiny, RATE), [{ start: 0.25, end: 0.5, text: "Oh." }]);

  // With only the last sample audible, rounding the onset up would leave
  // no time for the supplied word in the saved subtitle.
  const tail = new Float32Array(RATE / 10);
  tail[tail.length - 1] = 0.2;
  const final = subtitleCues("Oh.", tail, RATE);
  readable(final, "Oh.", tail.length / RATE);
  assert.ok(final[0].end - final[0].start >= 0.001 - 1e-9);
});

test("a long silence never falls inside a word", () => {
  // Said slowly before the silence and fast after it, so that by length alone
  // the long word would run across the silence and hold the cue together.
  const text = "we need better telecommunications now";
  for (const silence of [2, 4]) {
    const { pcm, starts } = spoken([["we need better, slowly", silence], ["telecomms now", 0.3]]);
    const cues = subtitleCues(text, pcm, RATE);
    readable(cues, text, pcm.length / RATE);
    assert.deepEqual(cues.map(c => c.text), ["we need better", "telecommunications now"]);
    assert.ok(cues[0].end < starts[1] - silence + 0.5 && Math.abs(cues[1].start - starts[1]) < 0.05, JSON.stringify(cues));
  }
});

test("silence before, after and around single words keeps every word in order", () => {
  const { pcm, text, starts } = spoken([["", 2], ["Yes", 2], ["maybe", 1.5], ["the boat is here", 3]]);
  const cues = subtitleCues(text.trim(), pcm, RATE);
  readable(cues, text.trim(), pcm.length / RATE);
  assert.deepEqual(cues.map(c => c.text), ["Yes", "maybe", "the boat is here"]);
  cues.forEach((c, i) => assert.ok(Math.abs(c.start - starts[i + 1]) < 0.05, `${c.start} for ${starts[i + 1]}`));
});

test("saved SRT and WebVTT show each phrase with its sound", () => {
  const { pcm, text, starts } = spoken([["passengers should bring a warm coat", 2], ["lunch is served in the middle carriage", 0.3]]);
  const cues = subtitleCues(text, pcm, RATE).map(c => ({ ...c, text: captionLines(c.text) }));
  for (const vtt of [false, true]) {
    const file = subtitles(cues, vtt);
    assert.equal(file.startsWith("WEBVTT\n\n"), vtt);
    const times = [...file.matchAll(/^(\d+):(\d+):(\d+)[.,](\d+) --> (\d+):(\d+):(\d+)[.,](\d+)$/gm)]
      .map(m => [1, 5].map(i => m[i] * 3600 + m[i + 1] * 60 + +m[i + 2] + m[i + 3] / 1000));
    assert.equal(times.length, 2);
    times.forEach(([start], i) => assert.ok(Math.abs(start - starts[i]) < 0.05, `${start} for ${starts[i]}`));
    assert.ok(times[0][0] < times[0][1] && times[0][1] <= times[1][0] && times[1][0] < times[1][1]);
    assert.equal(file.replace(/^WEBVTT\n|^\d+\n.* --> .*$/gm, "").split(/\s+/).filter(Boolean).join(" "), text);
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

test("word timing keeps a brief final word with its sentence on two lines", () => {
  const text = "The first boat carries fresh fruit and bread.";
  const words = text.split(" ").map((word, i) => Object.freeze({ text: word, start: i * .4, end: i * .4 + .38 }));
  const cues = timedSubtitleCues(words);
  assert.deepEqual(cues, [{ text, start: words[0].start, end: words.at(-1).end }]);
  readable(cues, text, words.at(-1).end);
  const wrapped = captionLines(text);
  assert.equal(wrapped.split("\n").length, 2);
  for (const vtt of [false, true]) {
    const saved = subtitles(cues.map(c => ({ ...c, text: wrapped })), vtt);
    assert.equal(saved.split("-->").length, 2);
    assert.ok(saved.includes(wrapped));
  }
});

test("word timing keeps sentence breaks, pauses and subtitle limits", () => {
  const line = (text, start, end) => ({ text, start, end });
  const pair = (first, second, gap = 0) => [line(first, 0, 2), line(second, 2 + gap, 2.3 + gap)];
  for (const words of [
    pair("Ready?", "Yes."),
    pair("That was easy.”", "Next."),
    pair("Wait…", "Now!"),
    pair("Wait", "here.", 1.1),
    pair("A".repeat(40), "B".repeat(44)),
    [line("A".repeat(40), 0, 2), line("now.", 2, 3.5)],
  ]) assert.deepEqual(timedSubtitleCues(words), words);
  assert.deepEqual(timedSubtitleCues([]), []);
});

test("word timing keeps the pause before a short final word", () => {
  const text = "The last boat leaves the harbor before";
  const words = text.split(" ").map((word, i) => ({ text: word, start: i / 2, end: (i + 1) / 2 }));
  const last = { text: "noon.", start: 3.76, end: 3.99 };
  assert.deepEqual(timedSubtitleCues([...words, last]), [{ text, start: 0, end: 3.5 }, last]);
  const together = timedSubtitleCues([...words, { ...last, start: 3.6, end: 3.83 }]);
  assert.deepEqual(together, [{ text: text + " noon.", start: 0, end: 3.83 }]);
});

test("blank lines in an edit cannot end a subtitle cue early", () => {
  for (const vtt of [false, true]) {
    const text = "שלום\r\n \t\r\n👩🏽‍💻\n\nCafe\u0301 & tea";
    const file = subtitles([{ start: 1, end: 2, text }, { start: 2, end: 3, text: "Next" }], vtt);
    const body = vtt ? "Cafe\u0301 &amp; tea" : "Cafe\u0301 & tea";
    assert.ok(file.includes("\nשלום\n👩🏽‍💻\n" + body + "\n\n2\n"));
  }
});
