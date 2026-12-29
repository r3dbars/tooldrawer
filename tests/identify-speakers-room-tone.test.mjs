import assert from "node:assert/strict";
import test from "node:test";
import {
  HIDDEN_DIM,
  HISTORY_SAMPLES,
  HOP,
  N_MELS,
  NUM_SPEAKERS,
  SAMPLE_RATE,
  SUBSAMPLE_FACTOR,
  computeMelChunk,
  createDiarizerState,
  diarizePcm,
  prepareWindow,
  stepChunk,
} from "../src/tools/identify-speakers/core.js";

test("the model hears a very clean recording over a faint room tone, and any other recording as it is", async () => {
  const model = async ({ inputFeatures, frames, ctxLen, totalEnc }) => {
    heard.push(inputFeatures);
    return {
      logits: new Float32Array(totalEnc * SUBSAMPLE_FACTOR * NUM_SPEAKERS).fill(-4),
      chunkEmbeds: new Float32Array((totalEnc - ctxLen) * HIDDEN_DIM),
      silenceEmbeds: new Float32Array(HIDDEN_DIM),
    };
  };
  let heard = [];
  // 40 s, two seconds on and one second off, over whatever the room sounds like.
  const talk = (room) => Float32Array.from({ length: 40 * SAMPLE_RATE }, (_, i) =>
    (i % (3 * SAMPLE_RATE) < 2 * SAMPLE_RATE ? 0.2 * Math.sin(i * 0.2) : 0) + room * Math.sin(i * i * 0.37));
  const listen = async (pcm) => {
    heard = [];
    const before = pcm.slice();
    await diarizePcm(pcm, model);
    assert.deepEqual(pcm, before, "the recording itself never changes");
    return heard;
  };
  const plain = (pcm) => computeMelChunk(prepareWindow(pcm.subarray(0, 3039 * HOP + 200), 0, 3040), 3040);
  // The loudest band in half a second where nobody talks.
  const pauseLevel = (features) => Math.max(...features.subarray(225 * N_MELS, 275 * N_MELS));

  const clean = talk(0);
  const [first, second] = await listen(clean);
  assert.ok(pauseLevel(plain(clean)) < -16, "the pause really is empty");
  assert.ok(pauseLevel(first) > -14, "the model hears a room there");
  assert.deepEqual(await listen(clean), [first, second], "the same tone every time");

  for (const pcm of [talk(0.01), new Float32Array(40 * SAMPLE_RATE)]) {
    assert.deepEqual((await listen(pcm))[0], plain(pcm), "room sound of its own, or silence, stays as it is");
  }

  // The command line reads a long file window by window. It must hear the same thing.
  heard = [];
  const state = createDiarizerState();
  const step = await stepChunk(state, clean.subarray(0, 3039 * HOP + 200), 0, model);
  await stepChunk(state, clean.slice(step.nextOffset - HISTORY_SAMPLES), HISTORY_SAMPLES, model);
  assert.deepEqual(heard, [first, second]);
});
