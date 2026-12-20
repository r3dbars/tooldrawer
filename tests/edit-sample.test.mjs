import test from "node:test";
import assert from "node:assert/strict";
import { editSample, join, sampleRate } from "../src/tools/edit-sample.js";

test("the edit sample mixes every channel, not just the left one", async (t) => {
  const length = 3 * sampleRate;
  const left = new Float32Array(length).fill(0.5), right = new Float32Array(length).fill(-0.25);
  const channels = [left, right];
  t.after(() => delete globalThis.OfflineAudioContext);
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { numberOfChannels: 2, length, sampleRate, getChannelData: c => channels[c] };
    }
  };
  const [original, sentence] = await editSample(new ArrayBuffer(8));
  const mixed = Math.round(0.125 * 32767);
  assert.equal(sentence.length, length);
  assert.ok(sentence.every(value => value === mixed), "each sample is the average of both channels");
  assert.ok(original.length > sentence.length);
  assert.equal(original[join], mixed);
});
