import test from "node:test";
import assert from "node:assert/strict";
import { sampleTrack, samplePieces } from "../src/tools/edit-video/sample.js";
import { precisePieces } from "../src/tools/edit-video/cuts.js";
import { createEdits } from "../src/tools/edit-video/edits.js";

test("sample cleanup removes exactly the inserted ums and 1.88 seconds of silence, with one join for each", () => {
  const { marks, pcm, sampleRate } = sampleTrack(new Float32Array(308400));
  const length = pcm.length / sampleRate, events = samplePieces(marks);
  assert.equal(events.filter(p => !p.pause).map(p => p.text).join(" "),
    "Quick update before Friday. The launch is still on track, um, but I need two more days for testing. Um, can we move the review to Tuesday?");
  for (const [i, piece] of events.entries()) {
    assert.ok(piece.start >= (events[i - 1]?.end ?? 0) && piece.end > piece.start && piece.end <= length);
  }
  const edits = createEdits(precisePieces(events, length), length);
  assert.deepEqual(edits.cleanUp(), { words: 2, pauses: 1 });
  const [, , first, days, second] = marks;
  // The beat before the second um moves to the front of the pause, against "days".
  const near = ranges => ranges.map(range => range.map(t => +t.toFixed(6)));
  assert.deepEqual(near(edits.kept), near([[0, first.start], [first.end, days.end + 0.12], [second.end, length]]));
});
