import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recordedSpeech } from "../src/tools/voice-samples.js";
import { QUICK_VOICES } from "../src/tools/quick-voices.js";
import { voiceParts } from "../src/tools/voice-sentences.js";

test("a loud recorded example keeps the same gain across sentences and fades a hard ending", async t => {
  const previous = globalThis.OfflineAudioContext;
  t.after(() => {
    if (previous) globalThis.OfflineAudioContext = previous;
    else delete globalThis.OfflineAudioContext;
  });
  t.mock.method(globalThis, "fetch", async url => url.endsWith(".mp3")
    ? new Response("stub") : Response.json({ "quick_jasper-story": [600, 600] }));
  const pcm = new Float32Array(1200).fill(.05);
  pcm[10] = .55;
  pcm.fill(-1.1, 650, 656);
  let decoded = pcm;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() { return { getChannelData: () => decoded.slice() }; }
  };
  const listen = async () => {
    const clips = await recordedSpeech("quick_jasper", "story", 2, new AbortController(), 1);
    return clips.map(c => new Int16Array(c.audio.buffer));
  };
  const [first, last] = await listen();
  assert.equal(first.length, 600);
  assert.equal(last.length, 600);
  assert.equal(first[10], 18021); // 0.55, untouched
  assert.ok(last[50] > -29204 && last[50] < -28500, "the overshoot bends in under -1 dB");
  assert.equal(last[0], first[0]);
  assert.equal(last[100], first[0]);
  assert.ok(last[550] > 0 && last[550] < last[400]);
  assert.equal(last.at(-1), 0);
  // WebKit may retain encoder padding on both sides. Fade only the recording.
  decoded = new Float32Array(2880);
  decoded.set(pcm, 576);
  assert.deepEqual(await listen(), [first, last]);
  // A clean recording should retain its original levels, including quiet endings.
  decoded = new Float32Array(1200).fill(.25);
  decoded[1199] = .0005;
  const [a, b] = await listen();
  assert.equal(a[0], 8191);
  assert.equal(b[598], 8191);
  assert.equal(b[599], 16);
  // Some MP3 decoders clamp before returning floating-point samples. Check
  // the peak shape against the same unclamped curve, not just the maximum.
  for (const direction of [1, -1]) {
    decoded = new Float32Array(1200).fill(.1);
    decoded[1199] = 0;
    for (let i = -8; i <= 8; i++) decoded[80 + i] = direction * (1.1 - .01 * i * i);
    const [reference] = await listen();
    decoded = decoded.map(x => Math.min(1, Math.max(-1, x)));
    const [restored] = await listen();
    for (let i = 72; i <= 88; i++) assert.ok(Math.abs(reference[i] - restored[i]) <= 1);
  }
});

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

test("a damaged recording gets at most one new copy and a canceled decode gets none", async t => {
  const previous = [globalThis.caches, globalThis.OfflineAudioContext];
  t.after(() => { [globalThis.caches, globalThis.OfflineAudioContext] = previous; });
  let requests = 0, abort;
  const stored = [];
  globalThis.caches = { open: async () => ({
    match: async url => url.endsWith(".mp3") ? new Response("broken") : Response.json({ "af_heart-radio": [3, 4] }),
    put: async url => stored.push(url),
  }) };
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      abort?.();
      throw new DOMException("Broken", "EncodingError");
    }
  };
  t.mock.method(globalThis, "fetch", async () => { requests++; return new Response("also broken"); });
  const listen = controller => recordedSpeech("af_heart", "radio", 2, controller);
  assert.equal(await listen(new AbortController()), undefined);
  assert.equal(requests, 1);
  const controller = new AbortController();
  abort = () => controller.abort();
  assert.equal(await listen(controller), undefined);
  assert.equal(requests, 1);
  assert.deepEqual(stored, []);
});

test("a partial MP3 or damaged timing file refreshes only the bad cache entry", async t => {
  const previous = [globalThis.caches, globalThis.OfflineAudioContext];
  t.after(() => { [globalThis.caches, globalThis.OfflineAudioContext] = previous; });
  const lengths = [2000, 3000];
  const timings = () => Response.json({ "af_heart-radio": lengths });
  const mp3 = "/examples/speech/v1/af_heart-radio.mp3", timing = "/examples/speech/v1/timing.json";
  const requested = [], stored = [];
  let damaged;
  globalThis.caches = { open: async () => ({
    match: async path => path === mp3
      ? new Response(damaged === "partial" ? "half" : "full")
      : damaged === "partial" ? timings() : new Response(damaged),
    put: async path => stored.push(path),
  }) };
  globalThis.OfflineAudioContext = class {
    async decodeAudioData(bytes) {
      const count = new TextDecoder().decode(bytes) === "full" ? 5000 : 2000;
      return { getChannelData: () => new Float32Array(count).fill(.25) };
    }
  };
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(options.cache, "reload");
    requested.push(path);
    return path === mp3 ? new Response("full") : timings();
  });
  for (damaged of ["partial", "{", "{}", '{"af_heart-radio":[0,5000]}', '{"af_heart-radio":["2000",3000]}']) {
    const clips = await recordedSpeech("af_heart", "radio", 2, new AbortController());
    assert.deepEqual(clips?.map(c => c.audio.byteLength / 2), lengths, damaged);
    const expected = [damaged === "partial" ? mp3 : timing];
    assert.deepEqual(requested.splice(0), expected);
    assert.deepEqual(stored.splice(0), expected);
  }
});

test("valid-looking saved lengths that disagree with a fresh MP3 are checked once", async t => {
  const previous = [globalThis.caches, globalThis.OfflineAudioContext];
  t.after(() => { [globalThis.caches, globalThis.OfflineAudioContext] = previous; });
  const mp3 = "/examples/speech/v1/af_heart-radio.mp3", timing = "/examples/speech/v1/timing.json";
  const requested = [], stored = [];
  const lengths = [2000, 3000], stale = [4000, 5000];
  const manifest = frames => Response.json({ "af_heart-radio": frames });
  let saved, server = lengths;
  globalThis.caches = { open: async () => ({
    match: async path => path === timing ? manifest(stale) : saved ? new Response("audio") : undefined,
    put: async path => stored.push(path),
  }) };
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() { return { getChannelData: () => new Float32Array(5000).fill(.25) }; }
  };
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(options.cache, path === timing || saved ? "reload" : "default");
    requested.push(path);
    return path === mp3 ? new Response("audio") : manifest(server);
  });
  const play = () => recordedSpeech("af_heart", "radio", 2, new AbortController());
  for (saved of [true, false]) {
    const clips = await play();
    assert.deepEqual(clips?.map(c => c.audio.byteLength / 2), lengths);
    assert.deepEqual(requested.splice(0), [mp3, timing]);
    assert.deepEqual(stored.splice(0), [mp3, timing]);
  }
  server = stale;
  assert.equal(await play(), undefined);
  assert.deepEqual(requested, [mp3, timing]);
  assert.deepEqual(stored, []);
});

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
