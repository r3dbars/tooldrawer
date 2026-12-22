import test from "node:test";
import assert from "node:assert/strict";
import { createEdits } from "../src/tools/edit-video/edits.js";
import { paragraphs, pieceAt } from "../src/tools/edit-video/transcript.js";
import { changeLine, foundLine, readSound } from "../src/tools/edit-video.js";

// "Um, the picnic is on Sunday." with a long pause, a pause to review and a second "um".
const sample = () => [
  { text: "Um,", filler: true, start: 0, end: 1 },
  { text: "the", start: 1, end: 2 },
  { text: "picnic", start: 2, end: 3 },
  { text: "", pause: true, start: 3, end: 5 },
  { text: "is", start: 5, end: 6 },
  { text: "", pause: true, manual: true, start: 6, end: 8 },
  { text: "um", filler: true, start: 8, end: 9 },
  { text: "Sunday.", start: 9, end: 10 },
];
const struck = edits => edits.pieces.flatMap((piece, i) => piece.cut ? [i] : []);

test("removing fillers cuts every filler and nothing else", () => {
  const edits = createEdits(sample(), 10);
  assert.deepEqual(edits.removeFillers(), { words: 2, pauses: 0 });
  assert.deepEqual(struck(edits), [0, 6]);
  assert.deepEqual(edits.kept, [[1, 8], [9, 10]]);
  assert.equal(edits.now, 8);
  assert.equal(edits.removeFillers(), null, "a second press changes nothing");
});

test("shortening pauses leaves one marked for review, which can still be cut by hand", () => {
  const edits = createEdits(sample(), 10);
  assert.deepEqual(edits.shortenPauses(), { words: 0, pauses: 1 });
  assert.deepEqual(struck(edits), [3]);
  assert.deepEqual(edits.cut(5), { words: 0, pauses: 1 });
  assert.deepEqual(struck(edits), [3, 5]);
});

test("undo and redo step through whole actions, and a new cut clears redo", () => {
  const edits = createEdits(sample(), 10);
  assert.equal(edits.undo(), false);
  edits.removeFillers();
  edits.shortenPauses();
  assert.equal(edits.now, 6);
  edits.undo();
  assert.deepEqual(struck(edits), [0, 6]);
  assert.equal(edits.now, 8);
  edits.redo();
  assert.equal(edits.now, 6);
  edits.undo();
  edits.undo();
  assert.equal(edits.changed, false);
  assert.deepEqual(edits.kept, [[0, 10]]);
  edits.cut(2);
  assert.equal(edits.canRedo, false);
});

test("putting back a run restores what was cut together, not its neighbour", () => {
  const edits = createEdits(sample(), 10);
  edits.cut(1, 2);
  edits.cut(3);
  edits.putBackRun(2);
  assert.deepEqual(struck(edits), [3]);
  edits.undo();
  assert.deepEqual(struck(edits), [1, 2, 3]);
});

test("cutting over an existing cut keeps the earlier cut on undo", () => {
  const edits = createEdits(sample(), 10);
  edits.cut(2);
  assert.deepEqual(edits.cut(1, 4), { words: 2, pauses: 1 });
  assert.equal(edits.isCut(1, 4), true);
  edits.undo();
  assert.deepEqual(struck(edits), [2]);
});

test("a video with no words left cannot be saved", () => {
  const edits = createEdits(sample(), 10);
  edits.cut(0, 4);
  assert.equal(edits.empty, false);
  edits.cut(6, 7);
  assert.ok(edits.now > 0, "the pause to review is still there");
  assert.equal(edits.empty, true);
  edits.undo();
  assert.equal(edits.empty, false);
});

test("a paragraph starts after a sentence and a long gap", () => {
  const pieces = [
    { text: "Hello.", start: 0, end: 1 }, { text: "", pause: true, start: 1, end: 3 },
    { text: "Next", start: 3, end: 4 }, { text: "", pause: true, start: 4, end: 7 }, { text: "one.", start: 7, end: 8 },
  ];
  assert.deepEqual(paragraphs(pieces), [[0, 1], [2, 3, 4]]);
  assert.deepEqual(paragraphs([]), []);
  const long = Array.from({ length: 200 }, (_, i) => ({ text: i % 10 === 9 ? "end." : "word", start: i, end: i + 1 }));
  assert.deepEqual(paragraphs(long).map(list => list.length), [100, 100]);
});

test("the spoken word is found by time, and none before the first", () => {
  const pieces = sample();
  pieces[0].spokenAt = 0.4;
  assert.deepEqual([0.1, 0.5, 2, 9.9, 10].map(time => pieceAt(pieces, time)), [-1, 0, 2, 7, -1]);
});

test("status lines count in plain words", () => {
  assert.equal(foundLine(1, 3), "Found 1 filler and 3 long pauses.");
  assert.equal(foundLine(0, 1), "Found 1 long pause.");
  assert.equal(foundLine(0, 0), "No fillers or long pauses found.");
  assert.equal(changeLine("Removed", { words: 2, pauses: 0 }, 61, "filler"), "Removed 2 fillers. Your video is now 1:01.");
  assert.equal(changeLine("Cut", { words: 1, pauses: 1 }, 8), "Cut 1 word and 1 pause. Your video is now 0:08.");
});

function source(blocks, length) {
  const state = { closed: 0 };
  return { state, media: {
    openVideo: async () => ({ input: { dispose: () => state.closed++ }, audio: {}, length }),
    async *speech() { yield* blocks; },
  } };
}
const context = signal => ({ signal, status() { signal.throwIfAborted(); } });

test("sound is joined in order, even when it outlasts the stated length", async () => {
  const { media, state } = source([new Float32Array(12000).fill(1), new Float32Array(16000).fill(2)], 0.5);
  const { pcm, length } = await readSound(media, {}, context(new AbortController().signal));
  assert.equal(pcm.length, 28000);
  assert.deepEqual([pcm[0], pcm[11999], pcm[12000], pcm[27999], length], [1, 1, 2, 2, 0.5]);
  assert.equal(state.closed, 1);
});

test("a long or cancelled video stops and closes the file", async () => {
  const long = source([], 1801);
  await assert.rejects(readSound(long.media, {}, context(new AbortController().signal)), { code: "too_large" });
  assert.equal(long.state.closed, 1);
  const stop = new AbortController(), half = source([new Float32Array(10), new Float32Array(10)], 1);
  stop.abort();
  await assert.rejects(readSound(half.media, {}, context(stop.signal)), { name: "AbortError" });
  assert.equal(half.state.closed, 1);
});
