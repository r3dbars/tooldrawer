// Which moments of the recording a set of cuts keeps, and how time maps across them.
import test from "node:test";
import { createEdits } from "../src/tools/edit-video/edits.js";
import assert from "node:assert/strict";
import { keptLength, keptRanges, precisePieces, quietest, tidyRanges, toEdited, toSource } from "../src/tools/edit-video/cuts.js";

// Tones where someone is "talking", faint noise everywhere else.
function sound(length, spoken, noise = 0.001) {
  let seed = 1;
  const pcm = new Float32Array(Math.round(length * 16000));
  for (let i = 0; i < pcm.length; i++) {
    seed = seed * 48271 % 2147483647;
    const t = i / 16000, on = spoken.some(([a, b]) => t >= a && t < b);
    pcm[i] = (seed / 2147483647 - 0.5) * noise * 2 + (on ? 0.3 * Math.sin(2 * Math.PI * 900 * t) : 0);
  }
  return pcm;
}
const word = (text, start, end) => ({ text, start, end });
const covers = (pieces, length) => {
  assert.equal(pieces[0].start, 0);
  pieces.slice(1).forEach((piece, i) => assert.equal(piece.start, pieces[i].end, `piece ${i + 1} follows the one before`));
  assert.ok(Math.abs(pieces.at(-1).end - length) < 1e-6);
  assert.ok(pieces.every(piece => piece.end > piece.start));
};

test("pieces cover the whole recording once, in order", () => {
  const spoken = [[0.5, 0.8], [0.9, 1.2], [3, 3.4], [3.5, 3.9]], pcm = sound(5, spoken);
  const events = ["one", "two", "three", "four"].map((text, i) => word(text, ...spoken[i]));
  events.splice(2, 0, { pause: true, text: "", start: 1.33, end: 2.87 });
  const pieces = precisePieces(events, 5, pcm);
  covers(pieces, 5);
  assert.deepEqual(pieces.map(piece => piece.pause ? "-" : piece.text), ["one", "two", "-", "three", "four"]);
});

test("a removed pause leaves the breath on both sides, even in a noisy room", () => {
  for (const noise of [0.001, 0.02]) {
    const events = [word("before", 0.2, 1), { pause: true, text: "", start: 1.13, end: 2.87 }, word("after", 3, 3.8)];
    const pieces = precisePieces(events, 4, sound(4, [[0.2, 1], [3, 3.8]], noise));
    covers(pieces, 4);
    pieces[1].cut = 1;
    assert.deepEqual(keptRanges(pieces, 4), [[0, 1.13], [2.87, 4]]);
  }
});

test("Clean up video keeps the whole start and end", () => {
  const edits = createEdits(precisePieces([
    { text: "Um,", start: 4, end: 4.4, filler: true }, word("hello", 4.6, 5),
    { pause: true, text: "", start: 5.13, end: 6.87 }, word("bye.", 7, 8),
  ], 12), 12);
  edits.cleanUp();
  assert.deepEqual(edits.kept, [[0, 4], [4.4, 5.13], [6.87, 12]]);
});

test("deleting words around a pause leaves no flashes and preserves the introduction", () => {
  for (const margin of [0.13, 0.3]) {
    const pieces = precisePieces([
      word("before", 0.25, 1),
      { pause: true, text: "", start: 1 + margin, end: 3 - margin },
      word("after", 3, 3.8),
    ], 5);
    pieces.forEach(piece => { piece.cut = 1; });
    assert.deepEqual(keptRanges(pieces, 5), [[0, pieces[0].cutStart], [pieces[2].cutEnd, 5]]);
  }
});

const pause = (start, end) => ({ pause: true, text: "", start, end });
const um = (start, end) => ({ ...word("Um,", start, end), filler: true });
// "before", two pieces in the middle, "after" and "keep".
const phrases = () => [
  [pause(1.13, 3.37), um(3.485, 3.9)],
  [um(1.1, 1.45), pause(1.565, 3.87)],
  [pause(1.32, 1.72), word("also", 2.04, 3.9)],
].map(middle => precisePieces([word("before", 0.25, 1), ...middle, word("after", 4, 4.4), word("keep", 5, 5.5)], 6));
const groups = edits => edits.pieces.map(piece => piece.cut || 0);

test("one selection removes the margins around a pause beside an um or a noisy gap", () => {
  for (const pieces of phrases()) {
    const edits = createEdits(pieces, 6);
    edits.cut(0, 3);
    assert.deepEqual(edits.kept, [[0, pieces[0].cutStart], [pieces[3].cutEnd, 6]]);
    edits.undo();
    assert.deepEqual(edits.kept, [[0, 6]]);
    edits.redo();
    assert.equal(edits.kept.length, 2);
  }
});

test("a selection over fillers and pauses already removed leaves nothing of itself behind", () => {
  for (const pieces of phrases()) {
    const edits = createEdits(pieces, 6), fillers = edits.fillers().length;
    edits.removeFillers();
    edits.shortenPauses();
    const cleaned = { kept: edits.kept, groups: groups(edits) };
    // Only what this selection newly removed is counted.
    assert.deepEqual(edits.cut(0, 3), { words: 3 - fillers, pauses: 0 });
    const whole = [[0, pieces[0].cutStart], [pieces[3].cutEnd, 6]], cut = groups(edits);
    assert.deepEqual(edits.kept, whole);
    edits.undo();
    assert.deepEqual({ kept: edits.kept, groups: groups(edits) }, cleaned);
    edits.redo();
    assert.deepEqual({ kept: edits.kept, groups: groups(edits) }, { kept: whole, groups: cut });
    // Deleting it again changes nothing and adds no undo step.
    assert.equal(edits.cut(0, 3), null);
    assert.deepEqual(groups(edits), cut);
    // A click restores the phrase. Undo brings the cut back as it was.
    assert.deepEqual(edits.putBackRun(1), { words: 4 - edits.pauses().length, pauses: 1 });
    assert.deepEqual(edits.kept, [[0, 6]]);
    edits.undo();
    assert.deepEqual(groups(edits), cut);
  }
});

test("cleanup and single words cut on their own keep the length of the beat beside a pause", () => {
  // The 115 ms between the pause and the um go to the word before the pause.
  const [pieces] = phrases(), edits = createEdits(pieces, 6), first = [0, 1.245];
  const kept = () => edits.kept.map(range => range.map(t => +t.toFixed(6)));
  edits.removeFillers();
  edits.shortenPauses();
  assert.deepEqual(kept(), [first, [3.9, 6]]);
  edits.cut(3);
  assert.deepEqual(kept(), [first, [pieces[3].cutEnd, 6]]);
  assert.deepEqual(edits.putBackRun(3), { words: 1, pauses: 0 });
  assert.deepEqual(kept(), [first, [3.9, 6]]);
});

test("a selection over an earlier one never brings its pause margin back", () => {
  // [first selection, second selection], overlapping at either end.
  for (const [one, two] of [[[0, 1], [1, 3]], [[1, 3], [0, 1]], [[1, 2], [2, 3]], [[2, 3], [0, 2]]]) {
    for (const pieces of phrases()) {
      const edits = createEdits(pieces, 6);
      edits.cut(...one);
      const before = { kept: edits.kept, groups: groups(edits) };
      edits.cut(...two);
      const start = pieces[Math.min(one[0], two[0])].cutStart;
      assert.deepEqual(edits.kept, [[0, start], [pieces[3].cutEnd, 6]]);
      edits.undo();
      assert.deepEqual({ kept: edits.kept, groups: groups(edits) }, before);
    }
  }
});

test("a selection over removed cleanup still keeps a long stretch nobody transcribed", () => {
  // Four seconds of laughter between the pause and "anyway".
  const pieces = precisePieces([word("joke", 1, 1.4), um(1.6, 1.9), pause(2, 3), word("anyway", 7, 7.5)], 9);
  const edits = createEdits(pieces, 9);
  edits.removeFillers();
  edits.shortenPauses();
  edits.cut(0, 3);
  assert.deepEqual(edits.kept, [[0, 0.9], [3, 6.9], [pieces[3].cutEnd, 9]]);
});

test("the quietest moment wins only when it is close", () => {
  const level = new Float32Array(100).fill(-20);
  level[50] = -60;
  assert.ok(Math.abs(quietest(level, 0.48, 0.05, 60) - 0.505) < 1e-6);
  assert.ok(Math.abs(quietest(level, 0.3, 0.05, 60) - 0.3) < 0.01);
});

test("cuts keep the opening and the beat between two suggestions", () => {
  const pieces = precisePieces([
    { text: "Uh", start: 5, end: 5.3, filler: true },
    { text: "", start: 5.4, end: 6, pause: true },
    { text: "hello", start: 6.1, end: 6.4 },
    { text: "there", start: 6.6, end: 7 },
  ], 8);
  covers(pieces, 8);
  assert.deepEqual(keptRanges(pieces, 8), [[0, 8]]);
  pieces[0].cut = 1;
  assert.deepEqual(keptRanges(pieces, 8), [[0, 5], [5.3, 8]]);
  // The beat between them moves to the far end of the pause, for one jump and not two.
  pieces[1].cut = 2;
  assert.deepEqual(keptRanges(pieces, 8).map(range => range.map(t => +t.toFixed(6))), [[0, 5], [5.9, 8]]);
  // With the next word deleted as well, only that word's sound lies there. The beat stays.
  pieces[2].cut = 3;
  assert.deepEqual(keptRanges(pieces, 8), [[0, 5], [5.3, 5.4], [6.5, 8]]);
});

test("a leftover shorter than a frame goes with the cuts around it, but a kept word never does", () => {
  const list = [{ start: 0, end: 1, cut: 1 }, { start: 1, end: 2, cutStart: 1.02, cutEnd: 2, cut: 1 }, { start: 2, end: 2.01 }, { start: 2.01, end: 3, cut: 1 }];
  assert.deepEqual(keptRanges(list, 3.02), [[2, 2.01]]);
  assert.deepEqual(keptRanges(list, 4), [[2, 2.01], [3, 4]]);
  list.forEach(piece => { piece.cut = 1; });
  assert.deepEqual(keptRanges(list, 3), []);
});

const without = (pieces, length, ...names) => {
  pieces.forEach(piece => { piece.cut = names.includes(piece.text) ? 1 : 0; });
  return keptRanges(pieces, length).map(range => range.map(t => Math.round(t * 1000) / 1000));
};
test("deleting the only word in a minute of video removes the word, not the minute", () => {
  for (const pcm of [undefined, sound(60, [[12, 12.4]])]) {
    const pieces = precisePieces([word("hello", 12, 12.4)], 60, pcm);
    covers(pieces, 60);
    assert.deepEqual(without(pieces, 60, "hello"), [[0, 11.9], [12.5, 60]]);
  }
});

test("a long stretch nobody transcribed survives the words on both sides", () => {
  // Four seconds of laughter between "joke" and "anyway".
  const pieces = precisePieces([word("joke", 1, 1.4), word("anyway", 5.4, 5.9), word("so", 6, 6.2)], 10);
  covers(pieces, 10);
  assert.deepEqual(without(pieces, 10, "joke"), [[0, 0.9], [1.5, 10]]);
  assert.deepEqual(without(pieces, 10, "anyway"), [[0, 5.3], [5.95, 10]]);
  assert.deepEqual(without(pieces, 10, "joke", "anyway", "so"), [[0, 0.9], [1.5, 5.3], [6.3, 10]]);
});

test("a deleted phrase takes its ordinary breaths along, but not a gap with something in it", () => {
  const phrase = gap => precisePieces([word("you", 1, 1.3), word("know", 1.3 + gap, 1.6 + gap)], 4);
  assert.deepEqual(without(phrase(0.35), 4, "you", "know"), [[0, 0.9], [2.05, 4]]);
  assert.deepEqual(without(phrase(0.6), 4, "you", "know"), [[0, 0.9], [1.4, 1.8], [2.3, 4]]);
  assert.deepEqual(without(phrase(0.35), 4, "you"), [[0, 0.9], [1.4, 4]]);
});

test("every word can be deleted, even when the recognizer's times collide", () => {
  const pieces = precisePieces([word("a", 0, 1), { ...word("um", 0.98, 1.3), filler: true }, word("b", 1.2, 1.25), word("c", 1.3, 2)], 2);
  covers(pieces, 2);
  assert.equal(pieces.length, 4);
  for (const piece of pieces) {
    piece.cut = 1;
    assert.ok(keptLength(keptRanges(pieces, 2)) < 2, piece.text);
    piece.cut = 0;
  }
});

test("with the sound at hand, a cut between words moves off the end of a word", () => {
  // The recognizer ends "so" 40 ms early, so the middle of its gap is still speech.
  const words = [word("so", 0.2, 0.96), word("then", 1.04, 1.6)], pcm = sound(2, [[0.2, 1.01], [1.03, 1.6]]);
  assert.equal(precisePieces(words, 2)[0].end, 1);
  const moved = precisePieces(words, 2, pcm)[0].end;
  assert.ok(moved > 1.01 && moved < 1.03, `cut at ${moved}`);
});

test("ranges for an export are sorted, joined and kept inside the recording", () => {
  assert.deepEqual(tidyRanges([[3, 9], [-1, 1], [0.5, 2], [2.5, 2.5], [NaN, 2]], 5), [[0, 2], [3, 5]]);
  assert.deepEqual(tidyRanges([[0, Infinity]], 5), [[0, 5]]);
  assert.deepEqual(tidyRanges([[6, 7]], 5), []);
});

test("time maps both ways across cuts", () => {
  const kept = [[0, 1], [2, 4], [5, 6]];
  assert.equal(toEdited(kept, 0.5), 0.5);
  assert.equal(toEdited(kept, 1.5), 1);
  assert.equal(toEdited(kept, 3), 2);
  assert.equal(toSource(kept, 2), 3);
  assert.equal(toSource(kept, 3.5), 5.5);
  assert.equal(toSource(kept, 99), 6);
  for (const t of [0.2, 2.4, 3.9, 5.1]) assert.ok(Math.abs(toSource(kept, toEdited(kept, t)) - t) < 1e-9);
});
