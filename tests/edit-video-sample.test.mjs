import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sampleTrack, sampleVideo, stretch, trimPadding } from "../src/tools/edit-video/sample.js";
import { reframeSampleVideo } from "../src/tools/reframe-video/sample.js";
import { examples } from "../src/tools/examples.js";

const RATE = 24000, LENGTH = 308400;
// Stands in for the recording: a quiet hum, so every copied line is audible.
const recording = (length = LENGTH) => Float32Array.from({ length }, (_, i) => 0.2 * Math.sin(i * 2 * Math.PI * 220 / RATE));
const peak = (pcm, from, to) => pcm.subarray(Math.round(from * RATE), Math.round(to * RATE)).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test("the sample has two hesitations and one long silent pause", () => {
  const { pcm, sampleRate, marks } = sampleTrack(recording());
  assert.equal(sampleRate, RATE);
  assert.ok(pcm.length / RATE > 8 && pcm.length / RATE < 15, "short enough to finish quickly");
  assert.deepEqual(marks.map((m) => m.name), ["opening", "launch", "um", "days", "um", "question"]);
  const pauses = [];
  marks.forEach((mark, i) => {
    assert.ok(peak(pcm, mark.start, mark.end) > 0.1, mark.name + " is audible");
    // Past 0.95 s the editor no longer trusts a sound to be a hesitation.
    if (mark.name === "um") assert.ok(mark.end - mark.start > 0.3 && mark.end - mark.start < 0.95);
    const next = marks[i + 1];
    if (!next) return;
    assert.equal(peak(pcm, mark.end + 0.001, next.start - 0.001), 0, "silence after " + mark.name);
    if (next.start - mark.end > 1) pauses.push(mark.name);
  });
  assert.deepEqual(pauses, ["days"]);
});

test("the recording still has the length the sample was cut from", () => {
  const timing = JSON.parse(readFileSync(new URL("../public/examples/speech/v1/timing.json", import.meta.url)));
  assert.equal(timing["af_heart-draft"].reduce((a, b) => a + b, 0), LENGTH);
});

test("stretching keeps the pitch and the level", () => {
  const crossings = (pcm) => pcm.reduce((n, v, i) => n + (i && pcm[i - 1] < 0 && v >= 0 ? 1 : 0), 0) / pcm.length * RATE;
  const long = stretch(recording(3350), 11000);
  assert.equal(long.length, 11000);
  assert.ok(Math.abs(crossings(long) - 220) < 8, "pitch " + crossings(long));
  assert.ok(peak(long, 0.05, 0.4) > 0.15 && peak(long, 0, 0.45) < 0.25);
});

test("decoder padding is trimmed and a different recording is refused", () => {
  assert.equal(trimPadding(recording()).length, LENGTH);
  const padded = recording(Math.ceil((LENGTH + 1152) / 576) * 576);
  padded[576] = 0.5;
  assert.equal(trimPadding(padded)[0], 0.5);
  assert.throws(() => trimPadding(recording(1000)), { code: "size_mismatch" });
});

test("all three video samples have speech when the player takes its copy of the samples", async (t) => {
  const draft = readFileSync("public/examples/speech/v1/af_heart-draft.mp3");
  const podcast = readFileSync("public/examples/podcast.mp3");
  t.mock.method(globalThis, "fetch", async url => new Response(url.endsWith("podcast.mp3")
    ? podcast : url.endsWith("af_heart-draft.mp3") ? draft : recording(359400)));
  const original = globalThis.OfflineAudioContext;
  t.after(() => {
    if (original) globalThis.OfflineAudioContext = original;
    else delete globalThis.OfflineAudioContext;
  });
  const seen = [], stop = new Error("stop before encoding");
  globalThis.OfflineAudioContext = class {
    decodeAudioData(bytes) {
      const pcm = bytes.byteLength === podcast.length ? recording(109800)
        : bytes.byteLength === draft.length ? recording() : new Float32Array(bytes);
      return { getChannelData: () => pcm };
    }
    createBuffer(_, frames) {
      const pcm = new Float32Array(frames);
      return { pcm, copyToChannel: samples => pcm.set(samples) };
    }
    createBufferSource() {
      let input;
      return {
        set buffer(value) { input = value; seen.push(value.pcm.some(sample => Math.abs(sample) > 0.1)); },
        get buffer() { return input; },
        connect() {}, start() {},
      };
    }
    startRendering() { throw stop; }
  };
  const ctx = { signal: new AbortController().signal };
  for (const run of [() => sampleVideo(ctx), () => sampleVideo(ctx, true), () => reframeSampleVideo(ctx)]) {
    await assert.rejects(run(), error => error === stop);
  }
  assert.deepEqual(seen, [true, true, true]);
});

test("a missing or cancelled sample fails cleanly and asks only for site files", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url);
    return new Response("", { status: 404 });
  });
  await assert.rejects(examples("edit-video", { signal: new AbortController().signal, status() {} }),
    { message: "Sample unavailable. Choose a file instead.", status: 404 });
  assert.deepEqual(asked, ["/examples/speech/v1/af_heart-draft.mp3", "/examples/podcast.webp"]);

  t.mock.method(globalThis, "fetch", async (url, { signal }) => { signal.throwIfAborted(); });
  await assert.rejects(sampleVideo({ signal: AbortSignal.abort(), status() {} }), { name: "AbortError" });
});

for (const [id, path] of [["add-captions", "podcast.mp3"], ["edit-video", "speech/v1/af_heart-draft.mp3"]]) {
  test(`${id} rejects changed speech before applying prepared timings`, async t => {
    const bytes = readFileSync("public/examples/" + path);
    bytes[bytes.length - 1] ^= 1;
    t.mock.method(globalThis, "fetch", async () => new Response(bytes));
    await assert.rejects(examples(id, { signal: new AbortController().signal }), { code: "hash_mismatch" });
  });
}
