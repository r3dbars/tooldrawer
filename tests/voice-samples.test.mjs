import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recordedSpeech } from "../src/tools/voice-samples.js";
import { QUICK_VOICES } from "../src/tools/quick-voices.js";
import { voiceParts } from "../src/tools/voice-sentences.js";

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

const SPEECH = new URL("../public/examples/speech/", import.meta.url);
const lengthsIn = folder => JSON.parse(readFileSync(new URL(folder + "/timing.json", SPEECH), "utf8"));

// The page's own example scripts, split the way it splits them.
function exampleParts() {
  const source = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  const samples = Function("return " + /const SAMPLES = (\[[\s\S]*?\n\])\.map/.exec(source)[1])();
  const scripts = [["radio", /DEFAULT_TEXT = "([^"]*)"/.exec(source)[1]], ...samples.map(([id, , , text]) => [id, text])];
  return scripts.map(([id, text]) => [id, voiceParts(text)]);
}

// Sample counts from an MP3's Info header: every decoded sample, and the ones left after gapless trimming.
function mp3Samples(file) {
  const at = file.indexOf("Info");
  assert.ok(at > 0 && at < 200, "the file has a gapless header");
  const decoded = file.readUInt32BE(at + 8) * 576, edges = file.readUIntBE(at + 141, 3);
  return { decoded, exact: decoded - (edges >> 12) - (edges & 0xfff) };
}

test("Rosie and Bruno load the new recordings, and every other voice keeps its address", async t => {
  const asked = [], stored = new Map([["/examples/speech/v1/timing.json?quick=1", "old"], ["/examples/speech/v1/quick_rosie-radio.mp3", "old"]]);
  const previous = [globalThis.caches, globalThis.OfflineAudioContext];
  t.after(() => {
    for (const [i, name] of ["caches", "OfflineAudioContext"].entries())
      if (previous[i] === undefined) delete globalThis[name];
      else globalThis[name] = previous[i];
  });
  globalThis.caches = { open: async () => ({ match: async url => { asked.push(url); return stored.has(url) ? Response.json({}) : undefined; }, put: async () => {} }) };
  globalThis.OfflineAudioContext = class { async decodeAudioData() { return { getChannelData: () => new Float32Array(200).fill(.5) }; } };
  t.mock.method(globalThis, "fetch", async url => url.includes("timing.json")
    ? Response.json(Object.fromEntries(["quick_rosie", "quick_bruno"].map(v => [v + "-radio", [100, 100]]))) : new Response("stub"));
  const load = voice => recordedSpeech(voice, "radio", 2, new AbortController());
  // A browser that saved the clipped take must not play it again.
  for (const voice of ["quick_rosie", "quick_bruno"]) {
    asked.length = 0;
    assert.equal((await load(voice))?.length, 2, voice);
    assert.deepEqual(asked, ["/examples/speech/v2/timing.json", `/examples/speech/v2/${voice}-radio.mp3`]);
  }
  for (const [voice, timing] of [["quick_luna", "timing.json?quick=1"], ["quick_jasper", "timing.json?quick=1"], ["af_heart", "timing.json"]]) {
    asked.length = 0;
    await load(voice);
    assert.deepEqual(asked, ["/examples/speech/v1/" + timing, `/examples/speech/v1/${voice}-radio.mp3`]);
  }
});

test("each new Rosie and Bruno recording matches its script and keeps the end that was cut", () => {
  const before = lengthsIn("v1"), after = lengthsIn("v2"), scripts = exampleParts();
  assert.deepEqual(Object.keys(after).sort(), ["quick_bruno", "quick_rosie"].flatMap(v => scripts.map(([id]) => v + "-" + id)).sort());
  for (const [clip, lengths] of Object.entries(after)) {
    const parts = scripts.find(([id]) => clip.endsWith("-" + id))[1];
    assert.equal(lengths.length, parts.length, clip);
    // The old recordings lost 10,000 samples from every sentence. The new ones lose only the closing 120.
    assert.deepEqual(lengths, before[clip].map(n => n + 9880), clip);
    const { decoded, exact } = mp3Samples(readFileSync(new URL(`v2/${clip}.mp3`, SPEECH)));
    const total = lengths.reduce((a, b) => a + b, 0);
    // The encoder can leave up to 23 silent samples (1 ms).
    assert.ok(exact >= total && exact - total < 24, clip + " is as long as its timing says");
    // WebKit keeps the encoder padding. The loader accepts one to two frames beyond the lead.
    assert.ok(decoded - total >= 1152 && decoded - total <= 1728, clip + " padding");
  }
});

test("Rosie and Bruno introduce themselves without losing the last word", () => {
  const names = new URL("../public/examples/voices/names/", import.meta.url);
  const clip = slug => mp3Samples(readFileSync(new URL(slug + "-name.mp3", names))).exact;
  assert.deepEqual(QUICK_VOICES.map(v => v.sample), [undefined, undefined, "rosie-2", "bruno-2"]);
  for (const name of ["rosie", "bruno"]) {
    const longer = clip(name + "-2") - clip(name);
    assert.ok(Math.abs(longer - 9880) < 24, name + " " + longer);
  }
});
