import assert from "node:assert/strict";
import test from "node:test";
import { captionRows, retimeWords } from "../src/tools/edit-video/caption-text.js";
import { cueAt, phrases, readWordTimes } from "../src/tools/edit-video/caption-paint.js";

// Each word lasts 0.3 s with 0.02 s before the next, unless a pause is given.
function timed(text, { pauses = {}, from = 10 } = {}) {
  let at = from;
  return text.split(" ").map((word, i) => {
    at += pauses[i] ?? 0;
    const item = { text: word, start: at, end: at + 0.3 };
    at += 0.32;
    return item;
  });
}
const freeze = words => Object.freeze(words.map(Object.freeze));
const said = words => words.map(w => w.text).join(" ");
const lines = words => captionRows(words).map(said);
const clock = w => [w.start, w.end];

function edit(original, text) {
  freeze(original);
  const words = retimeWords(original, text);
  const last = original.at(-1);
  words.forEach((w, i) => {
    assert.ok(w.end > w.start, `${w.text} has time on screen`);
    assert.ok(w.start >= original[0].start && w.end <= last.end, `${w.text} stays in the row`);
    if (i) assert.ok(w.start > words[i - 1].start, `${w.text} follows the word before it`);
  });
  if (words.length) assert.deepEqual(readWordTimes(words, last.end + 1), words);
  return words;
}
// Named words keep the clock they had. Pairs are [new index, old index].
function kept(words, original, pairs) {
  for (const [now, old] of pairs) assert.deepEqual(clock(words[now]), clock(original[old]), words[now].text);
}

test("rows follow sentences and hold the original word objects in order", () => {
  const words = freeze(timed("We launched a red kite. It flew over the lake! Did you see it? Yes."));
  const rows = captionRows(words);
  assert.deepEqual(rows.map(said), ["We launched a red kite.", "It flew over the lake!", "Did you see it?", "Yes."]);
  rows.flat().forEach((word, i) => assert.equal(word, words[i]));
  assert.equal(rows.flat().length, words.length);
  assert.deepEqual(captionRows([]), []);
  assert.deepEqual(lines(timed("Hello")), ["Hello"]);
});

test("titles, initials, quotes and trailing thoughts do not split in the wrong place", () => {
  assert.deepEqual(lines(timed("Dr. Vale met J. Moss at 5 p.m. today.")), ["Dr. Vale met J. Moss at 5 p.m. today."]);
  assert.deepEqual(lines(timed("She said “stop.” Then we left.")), ["She said “stop.”", "Then we left."]);
  assert.deepEqual(lines(timed("I was... going home. So was I. Good.")), ["I was... going home.", "So was I.", "Good."]);
  assert.deepEqual(lines(timed("It costs 3.50 today")), ["It costs 3.50 today"]);
});

test("a big pause starts a row but does not strand one word", () => {
  assert.deepEqual(lines(timed("we went out then came home", { pauses: { 3: 1 } })), ["we went out", "then came home"]);
  assert.deepEqual(lines(timed("So today we begin", { pauses: { 1: 1 } })), ["So today we begin"]);
  assert.deepEqual(lines(timed("we finally went home.", { pauses: { 3: 1 } })), ["we finally went home."]);
  assert.deepEqual(lines(timed("So today we begin", { pauses: { 1: 3 } })), ["So", "today we begin"]);
});

test("long sentences wrap at clauses, without orphans", () => {
  assert.deepEqual(lines(timed("When the rain finally stopped that evening, we carried the lanterns down to the water.")),
    ["When the rain finally stopped that evening,", "we carried the lanterns down to the water."]);
  for (let n = 13; n < 80; n++) {
    const rows = captionRows(timed(Array.from({ length: n }, (_, i) => "word" + i).join(" ")));
    assert.ok(rows.every(row => row.length >= 3 && row.length <= 12), `${n} words: ${rows.map(r => r.length)}`);
    assert.equal(rows.flat().length, n);
  }
});

test("unchanged text and blank text", () => {
  const row = timed("Maya flew a red kite.");
  const same = edit(row, "  Maya flew\na red   kite. ");
  assert.deepEqual(same, row);
  assert.notEqual(same[0], row[0]);
  for (const blank of ["", " \n\t", "\u200b"]) assert.deepEqual(edit(row, blank), []);
  const phrase = [{ text: "New York", start: 1, end: 1.6 }, { text: "-", start: 1.7, end: 1.8 }];
  assert.deepEqual(edit(phrase, "New York -"), phrase);
});

test("spelling, case, punctuation and one-for-one replacements keep every clock", () => {
  const row = timed("their going too see kile tomorow");
  for (const text of ["They're going to see Kyle tomorrow.", "completely different words fill every slot"]) {
    const words = edit(row, text);
    assert.equal(said(words), text);
    kept(words, row, row.map((_, i) => [i, i]));
  }
  const words = retimeWords(freeze([{ text: "helo", start: 1, end: 2, score: 0.5 }]), "Hello");
  assert.deepEqual(words, [{ text: "Hello", start: 1, end: 2, score: 0.5 }]);
});

test("deleting words leaves the others exactly where they were", () => {
  const row = timed("um we we really like it");
  kept(edit(row, "we really like it"), row, [[1, 3], [2, 4], [3, 5]]);
  kept(edit(row, "um we we like it"), row, [[0, 0], [1, 1], [2, 2], [3, 4], [4, 5]]);
  kept(edit(row, "um we we"), row, [[0, 0], [1, 1], [2, 2]]);
  const fixed = timed("um their cat ran");
  kept(edit(fixed, "there cat ran"), fixed, [[0, 1], [1, 2], [2, 3]]);
});

test("split and merged words cover the same time", () => {
  const row = timed("we cannot stop today");
  const split = edit(row, "we can not stop today");
  kept(split, row, [[0, 0], [3, 2], [4, 3]]);
  assert.equal(split[1].start, row[1].start);
  assert.equal(split[1].end, split[2].start);
  assert.equal(split[2].end, row[1].end);

  const parts = timed("the web site is up");
  const merged = edit(parts, "the website is up");
  kept(merged, parts, [[0, 0], [2, 3], [3, 4]]);
  assert.deepEqual(clock(merged[1]), [parts[1].start, parts[2].end]);

  const slang = timed("we are gonna go");
  const going = edit(slang, "we are going to go");
  kept(going, slang, [[0, 0], [1, 1], [4, 3]]);
  assert.deepEqual([going[2].start, going[3].end], clock(slang[2]));

  const city = timed("in new york city now");
  const short = edit(city, "in NYC now");
  assert.deepEqual(clock(short[1]), [city[1].start, city[3].end]);
});

test("an added word uses silence first, then shares one neighbour's time", () => {
  const quiet = timed("we saw kites", { pauses: { 2: 0.4 } });
  const inserted = edit(quiet, "we saw red kites");
  kept(inserted, quiet, [[0, 0], [1, 1], [3, 2]]);
  assert.deepEqual(clock(inserted[2]), [quiet[1].end, quiet[2].start]);

  const tight = timed("we saw kites");
  const shared = edit(tight, "we saw red kites");
  kept(shared, tight, [[0, 0], [3, 2]]);
  assert.equal(shared[1].start, tight[1].start);

  const first = edit(tight, "Today we saw kites");
  kept(first, tight, [[2, 1], [3, 2]]);
  assert.equal(first[0].start, tight[0].start);
  const last = edit(tight, "we saw kites today");
  kept(last, tight, [[0, 0], [1, 1]]);
  assert.equal(last[3].end, tight[2].end);
  assert.ok(last.concat(shared, first).every(w => w.end - w.start > 0.08));
});

test("several edits in one row stay local", () => {
  const row = timed("speech two text demo four Maya");
  const words = edit(row, "Speech to text live demo for Maya!");
  kept(words, row, [[0, 0], [1, 1], [4, 3], [5, 4], [6, 5]]);
});

test("repeated words keep their order and nearby clocks", () => {
  const row = timed("no no no we go go now");
  kept(edit(row, "no no we go go now"), row, [[0, 0], [1, 1], [2, 3], [3, 4], [4, 5], [5, 6]]);
  kept(edit(row, "no no no we go now"), row, [[2, 2], [3, 3], [4, 4], [5, 6]]);
  kept(edit(row, "no no no we go go go now"), row, [[0, 0], [3, 3], [4, 4], [7, 6]]);
});

test("stray punctuation joins a word, symbols stay words", () => {
  const row = timed("rock and roll");
  assert.deepEqual(edit(row, "rock and roll !").map(w => w.text), ["rock", "and", "roll!"]);
  assert.deepEqual(edit(row, "- rock and — roll").map(w => w.text), ["- rock", "and —", "roll"]);
  const symbol = edit(row, "rock & roll");
  assert.equal(symbol[1].text, "&");
  kept(symbol, row, [[0, 0], [1, 1], [2, 2]]);
  assert.deepEqual(edit(row, "...").map(w => w.text), ["..."]);
  assert.equal(said(edit(row, "café 🎉 naïve")), "café 🎉 naïve");
});

test("export cues keep separated punctuation at and beyond the timed word limit", () => {
  const row = timed("we saw it");
  const exact = "a".repeat(127);
  assert.equal(said(edit(row, exact + " !")), exact + "!");
  for (const text of [
    "🪁".repeat(64) + " …",
    "—".repeat(45) + " Go!",
    "... ".repeat(40) + "stop",
    "?!".repeat(120),
    "Cafe\u0301\n見て 👩🏿‍💻 " + "!".repeat(200),
  ]) {
    const cues = phrases(edit(row, text));
    const shown = cues.map(({ word }) => cueAt(cues, word.start, "solo").word.text);
    assert.equal(shown.join("").replace(/\s/g, ""), text.replace(/\s/g, ""));
  }
});

test("two additions around one silence do not both claim it", () => {
  const row = timed("cannot it's", { pauses: { 1: 0.4 } });
  const words = edit(row, "a a can a it's");
  kept(words, row, [[4, 1]]);
  assert.deepEqual([words[0].start, words[3].end], [row[0].start, row[1].start]);
  for (let i = 1; i < 4; i++) assert.equal(words[i].start, words[i - 1].end);
});

test("overlapping recognizer times still give ordered words", () => {
  const row = [{ text: "a", start: 1, end: 1.5 }, { text: "red", start: 1.2, end: 1.9 }, { text: "kite", start: 1.8, end: 2.2 }];
  for (const text of ["a big red kite", "a red red old kite", "the a red kite", "a red kite flew off", "one two three four five"]) edit(row, text);
});

test("random edits keep order, text and bounds", () => {
  let seed = 7;
  const random = n => (seed = (seed * 48271) % 2147483647) % n;
  const pool = ["a", "red", "kite", "can", "not", "cannot", "the", "the", "lake", "Maya", "it's", "over,"];
  const some = n => Array.from({ length: n }, () => pool[random(pool.length)]).join(" ");
  for (let i = 0; i < 20000; i++) {
    const row = timed(some(1 + random(12)), { pauses: { [random(12)]: random(8) / 10, [random(12)]: 0.4 } });
    // Some recognized words run into the next one, or last a blink.
    row.forEach((w, k) => { if (k + 1 < row.length) w.end += [0, 0, 0.1, -0.27][random(4)]; });
    const text = some(1 + random(16));
    assert.equal(said(edit(row, text)), text);
  }
});

test("a large paste stays quick, complete and in range", () => {
  const row = timed("we saw a red kite over the lake");
  const long = Array.from({ length: 50000 }, (_, i) => "word" + i % 97).join(" ");
  const began = performance.now();
  const replaced = retimeWords(row, long);
  const appended = retimeWords(row, said(row) + " " + long);
  const big = retimeWords(timed(long), long.replaceAll("word5", "other"));
  const giant = edit(row, "🪁".repeat(20000));
  assert.ok(performance.now() - began < 3000);
  assert.deepEqual([replaced.length, appended.length, big.length], [50000, 50008, 50000]);
  for (const words of [replaced, appended]) {
    assert.ok(words.every((w, i) => w.end > w.start && (!i || w.start > words[i - 1].start)));
    assert.deepEqual([words[0].start, words.at(-1).end], [row[0].start, row.at(-1).end]);
  }
  assert.equal(giant.map(w => w.text).join(""), "🪁".repeat(20000));
  assert.ok(giant.every(w => w.text.length <= 128));
});
