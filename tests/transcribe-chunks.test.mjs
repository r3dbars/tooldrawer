import test from "node:test";
import assert from "node:assert/strict";
import { speechCuts } from "../src/tools/transcribe-chunks.js";

const rate = 16000;
test("transcription keeps short clips whole and avoids tiny tails", () => {
  const cuts = n => speechCuts(new Float32Array(n), rate);
  assert.deepEqual(cuts(25 * rate), [0, 25 * rate]);
  assert.deepEqual(cuts(25 * rate + 1), [0, 23 * rate + 1, 25 * rate + 1]);
  assert.deepEqual(cuts(60 * rate), [0, 25 * rate, 50 * rate, 60 * rate]);
});
test("transcription follows pauses and measures later cuts from the previous boundary", () => {
  const pcm = new Float32Array(54 * rate).fill(.5);
  for (const s of [22, 44]) pcm.fill(0, s * rate - 1280, s * rate + 1280);
  assert.deepEqual(speechCuts(pcm, rate), [0, 22 * rate, 44 * rate, pcm.length]);
});
