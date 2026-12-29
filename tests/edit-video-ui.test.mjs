import test from "node:test";
import assert from "node:assert/strict";
import { createEdits } from "../src/tools/edit-video/edits.js";
import { precisePieces } from "../src/tools/edit-video/cuts.js";
import { paragraphs, pieceAt } from "../src/tools/edit-video/transcript.js";
import { changeLine, foundLine, lengthLine, readSound } from "../src/tools/edit-video.js";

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

const state = edits => ({ cuts: edits.pieces.map(piece => piece.cut || 0), kept: edits.kept });

test("cleaning up matches removing fillers and then shortening pauses, in one undo step", () => {
  // The um touches the pause but for a short beat, which only separate cuts keep.
  // It moves to the far side of the pause, so the picture jumps once.
  const beside = () => precisePieces([
    { text: "before", start: 0.25, end: 1 }, { text: "", pause: true, start: 1.13, end: 3.37 },
    { text: "Um,", filler: true, start: 3.485, end: 3.9 }, { text: "after", start: 4, end: 4.4 },
  ], 6);
  for (const [pieces, length] of [[sample, 10], [beside, 6]]) {
    const one = createEdits(pieces(), length), two = createEdits(pieces(), length), before = state(one);
    two.removeFillers();
    two.shortenPauses();
    const fillers = one.fillers().length;
    assert.deepEqual(one.cleanUp(), { words: fillers, pauses: 1 });
    assert.deepEqual(state(one), state(two));
    const cleaned = state(one);
    assert.equal(one.cleanUp(), null, "a second press changes nothing");
    assert.equal(one.undo(), true);
    assert.deepEqual(state(one), before);
    assert.equal(one.canUndo, false, "one step, not two");
    one.redo();
    assert.deepEqual(state(one), cleaned);
  }
  const edits = createEdits(beside(), 6);
  edits.cleanUp();
  const near = (found, wanted) => assert.deepEqual(found.map(range => range.map(t => +t.toFixed(6))), wanted);
  near(edits.kept, [[0, 1.245], [3.9, 6]]);
  // Putting one of the two back restores exactly its own stretch.
  edits.putBackRun(2);
  near(edits.kept, [[0, 1.13], [3.37, 6]]);
  edits.undo();
  edits.putBackRun(1);
  near(edits.kept, [[0, 3.485], [3.9, 6]]);
});

test("cleaning up keeps earlier edits, counts only what is new and leaves review pauses", () => {
  const edits = createEdits(sample(), 10);
  edits.cut(2);
  edits.cut(6);
  const before = state(edits);
  assert.deepEqual(edits.cleanUp(), { words: 1, pauses: 1 });
  assert.deepEqual(struck(edits), [0, 2, 3, 6]);
  assert.equal(edits.isCut(5), false);
  edits.undo();
  assert.deepEqual(state(edits), before);
  edits.cut(1);
  assert.equal(edits.canRedo, false);
});

test("cleaning up works with only fillers, only pauses or neither", () => {
  for (const [drop, result] of [["pause", { words: 2, pauses: 0 }], ["filler", { words: 0, pauses: 1 }]]) {
    const edits = createEdits(sample().filter(piece => !piece[drop]), 10), before = state(edits);
    assert.deepEqual(edits.cleanUp(), result);
    edits.undo();
    assert.deepEqual(state(edits), before);
    assert.equal(edits.canUndo, false);
  }
  const plain = createEdits(sample().filter(piece => !piece.filler && !piece.pause), 10);
  assert.equal(plain.cleanUp(), null);
  assert.equal(plain.canUndo, false);
  // One half already done by hand still leaves a single step for the other.
  const half = createEdits(sample(), 10);
  half.removeFillers();
  assert.deepEqual(half.cleanUp(), { words: 0, pauses: 1 });
  half.undo();
  assert.deepEqual(struck(half), [0, 6]);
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
  assert.equal(changeLine("Removed", { words: 2, pauses: 0 }, 62, 61, "filler"), "Removed 2 fillers. Now 1:01.0 (was 1:02.0).");
  assert.equal(changeLine("Cleaned up", { words: 2, pauses: 1 }, 11, 8.7, "filler"), "Cleaned up 2 fillers and 1 pause. Now 0:08.7 (was 0:11.0).");
  assert.equal(changeLine("Cut", { words: 1, pauses: 1 }, 10, 8), "Cut 1 word and 1 pause. Now 0:08.0 (was 0:10.0).");
});

test("a cut under a second still shows as a change", () => {
  // Two ums, 0.7 s together. Both lengths are 0:18 in whole seconds.
  assert.equal(changeLine("Removed", { words: 2, pauses: 0 }, 18.925708, 18.238688, "filler"), "Removed 2 fillers. Now 0:18.2 (was 0:18.9).");
  assert.equal(lengthLine(18.238688, 18.925708), "Now 0:18.9 (was 0:18.2).", "undo reads the other way");
  // Never two equal lengths side by side.
  assert.equal(lengthLine(18.96, 18.91), "Now 0:18.9.");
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
