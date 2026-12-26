import assert from "node:assert/strict";
import test from "node:test";
import {
  BACKCHANNEL_MIN_SEC,
  NUM_SPEAKERS,
  OVERLAP_MIN_SEC,
  extractTurns,
} from "../src/tools/identify-speakers/core.js";

function fillSlot(probs, slot, startSec, endSec, value = 0.92) {
  const start = Math.round(startSec * 100);
  const end = Math.round(endSec * 100);
  for (let t = start; t < end; t++) probs[t * NUM_SPEAKERS + slot] = value;
}

test("extractTurns numbers speakers by first appearance, keeps overlapping backchannels, and handles silence and short solo clips", () => {
  assert.equal(BACKCHANNEL_MIN_SEC, 0.08);
  assert.equal(OVERLAP_MIN_SEC, 0.25);

  const laterFirst = new Float32Array(800 * NUM_SPEAKERS);
  fillSlot(laterFirst, 4, 2.0, 4.0);
  fillSlot(laterFirst, 1, 0.5, 1.5);
  const ordered = extractTurns(laterFirst, { durationSec: 8 });
  assert.deepEqual(
    ordered.speakers.map((s) => s.id),
    ["speaker_1", "speaker_2"],
  );
  assert.deepEqual(
    ordered.speakers.map((s) => s.label),
    ["Speaker 1", "Speaker 2"],
  );
  assert.equal(ordered.turns[0].speakerId, "speaker_1");
  assert.equal(ordered.turns[0].start, 0.5);
  assert.equal(ordered.turns[1].speakerId, "speaker_2");
  assert.equal(ordered.turns[1].start, 2.0);

  const overlapping = new Float32Array(400 * NUM_SPEAKERS);
  fillSlot(overlapping, 0, 0.0, 2.0);
  fillSlot(overlapping, 2, 0.5, 0.6);
  const withBackchannel = extractTurns(overlapping, { durationSec: 4, minOnSec: 0.25, minOffSec: 0.25 });
  assert.equal(withBackchannel.speakerCount, 2);
  const shortTurn = withBackchannel.turns.find((t) => t.end - t.start <= 0.15);
  assert.ok(shortTurn, "overlapping 0.10s backchannel must be kept");
  assert.equal(shortTurn.start, 0.5);
  assert.equal(shortTurn.end, 0.6);
  assert.equal(shortTurn.speakerId, "speaker_2");
  assert.equal(shortTurn.overlap, false, "0.10s overlap stays below OVERLAP_MIN_SEC");

  const isolated = new Float32Array(400 * NUM_SPEAKERS);
  fillSlot(isolated, 0, 0.0, 2.0);
  fillSlot(isolated, 3, 3.0, 3.1);
  const noBlip = extractTurns(isolated, { durationSec: 4, minOnSec: 0.25 });
  assert.equal(noBlip.speakerCount, 1);
  assert.equal(
    noBlip.turns.some((t) => t.start >= 2.9),
    false,
    "isolated 0.10s blip without overlap must still be dropped",
  );

  const silent = extractTurns(new Float32Array(100 * NUM_SPEAKERS), { durationSec: 1 });
  assert.equal(silent.speakerCount, 0);
  assert.deepEqual(silent.turns, []);
  assert.deepEqual(silent.speakers, []);

  const empty = extractTurns(new Float32Array(0), { durationSec: 0 });
  assert.equal(empty.speakerCount, 0);
  assert.equal(empty.turns.length, 0);

  const shortSolo = new Float32Array(80 * NUM_SPEAKERS);
  fillSlot(shortSolo, 6, 0.1, 0.25);
  const recovered = extractTurns(shortSolo, { durationSec: 0.8, minOnSec: 0.25 });
  assert.equal(recovered.speakerCount, 1);
  assert.equal(recovered.speakers[0].id, "speaker_1");
  assert.equal(recovered.speakers[0].label, "Speaker 1");
  assert.equal(recovered.turns[0].start, 0.1);
  assert.equal(recovered.turns[0].end, 0.25);

  const loneLateSlot = new Float32Array(500 * NUM_SPEAKERS);
  fillSlot(loneLateSlot, 7, 1.0, 3.5);
  const single = extractTurns(loneLateSlot, { durationSec: 5 });
  assert.equal(single.speakerCount, 1);
  assert.equal(single.speakers[0].id, "speaker_1");
  assert.equal(single.speakers[0].label, "Speaker 1");
  assert.equal(single.turns.every((t) => t.speakerId === "speaker_1"), true);
});
