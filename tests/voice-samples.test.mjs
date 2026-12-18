import test from "node:test";
import assert from "node:assert/strict";
import { recordedSpeech } from "../src/tools/voice-samples.js";

test("WebKit MP3 padding and gapless audio yield identical preview samples", async t => {
  const previous = globalThis.OfflineAudioContext;
  t.after(() => {
    if (previous) globalThis.OfflineAudioContext = previous;
    else delete globalThis.OfflineAudioContext;
  });
  t.mock.method(globalThis, "fetch", async url => url.endsWith(".json")
    ? Response.json({"af_heart-radio":[69000,86400]}) : new Response("stub"));
  const original = Float32Array.from({length:155400}, (_,i) => Math.sin(i/13)*.5);
  let pcm = original;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() { return {getChannelData:()=>pcm}; }
  };
  const listen = () => recordedSpeech("af_heart", "radio", 2, new AbortController());
  const reference = await listen();
  assert.equal(reference.length, 2);
  pcm = new Float32Array(156672);
  pcm.set(original,576);
  assert.deepEqual(await listen(),reference);
  pcm = original.subarray(0,140000);
  assert.equal(await listen(),undefined);
});
