import test from "node:test";
import assert from "node:assert/strict";
import { speechCuts, cutsInSteps, sameSamples, speechSpan, firstCut } from "../src/tools/transcribe-chunks.js";
import { helperCount } from "../src/tools/engine.js";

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

// Steady noise from a fixed seed, so a run always sees the same samples.
const hiss = (seconds, level) => {
  let seed = 7;
  return Float32Array.from({ length: seconds * rate }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, (seed / 0x3fffffff - 1) * level));
};
test("a second try keeps the sound that stands out from the room, with a little space around it", () => {
  const pcm = hiss(10, .005);
  for (let i = 3 * rate; i < 7 * rate; i++) pcm[i] += .3 * Math.sin(i / 10);
  assert.deepEqual(speechSpan(pcm, rate), [2.7 * rate, 7.3 * rate]);
  // Nothing to leave out, nothing that stands out, or silence: no second try.
  assert.equal(speechSpan(pcm.slice(3 * rate, 7 * rate), rate), null);
  assert.equal(speechSpan(hiss(10, .005), rate), null);
  assert.equal(speechSpan(new Float32Array(10 * rate), rate), null);
  assert.equal(speechSpan(new Float32Array(0), rate), null);
});

test("isolated clicks cannot prevent a second try on speech after a quiet lead-in", () => {
  for (const background of [0, .002]) {
    const pcm = hiss(8, background);
    // The opening click straddles two 20 ms frames. A tap at the other
    // edge would leave the whole recording in the retry window.
    pcm.fill(.04, .015 * rate, .025 * rate);
    pcm.fill(.04, pcm.length - .01 * rate);
    pcm.fill(.2, 2 * rate, 6 * rate);
    // Keep the soft beginning and ending close to the main sound.
    pcm.fill(.02, 1.86 * rate, 1.88 * rate);
    pcm.fill(.02, 6.14 * rate, 6.16 * rate);
    assert.deepEqual(speechSpan(pcm, rate), [1.7 * rate, 6.3 * rate]);
    // A chunk may already end shortly after the last word.
    const clipped = pcm.slice(0, 6.2 * rate);
    assert.deepEqual(speechSpan(clipped, rate), [1.7 * rate, clipped.length]);
  }
  const taps = new Float32Array(2 * rate);
  taps.fill(.04, .015 * rate, .025 * rate);
  taps.fill(.04, 1.975 * rate, 1.985 * rate);
  assert.equal(speechSpan(taps, rate), null);
});

test("the retry keeps a brief answer before a long pause and the only sound in a short clip", () => {
  const pcm = new Float32Array(6 * rate);
  pcm.fill(.1, .8 * rate, .9 * rate);
  pcm.fill(.2, 4 * rate, 5 * rate);
  assert.deepEqual(speechSpan(pcm, rate), [.5 * rate, 5.3 * rate]);

  const brief = new Float32Array(2 * rate);
  brief.fill(.1, rate, 1.02 * rate);
  assert.deepEqual(speechSpan(brief, rate), [.7 * rate, 1.32 * rate]);
});

test("a click never narrows an existing retry or cuts a quiet first speaker out of a new one", () => {
  const pcm = new Float32Array(8 * rate);
  pcm.fill(.04, 0, .01 * rate);
  pcm.fill(.0008, rate, 2 * rate);
  pcm.fill(.2, 4 * rate, 6 * rate);
  // The old retry can already remove trailing silence. Keep all its words.
  assert.deepEqual(speechSpan(pcm, rate), [0, 6.3 * rate]);
  // With a click at each end there was no retry. Keep the much softer
  // voice even though it falls below the usual threshold for the room.
  pcm.fill(.04, pcm.length - .01 * rate);
  assert.deepEqual(speechSpan(pcm, rate), [.7 * rate, 6.3 * rate]);
});

// Two seconds of faint music with a click at each edge, then a voice: what taking
// the music out of a recording can leave behind.
test("a stricter try finds a voice behind faint music with a click at each edge", () => {
  const pcm = Float32Array.from({ length: 7 * rate }, (_, i) => .0002 * (.6 + .4 * Math.sin(i / 1273)) * (Math.sin(i / 11.6) + Math.sin(i / 7.7)));
  pcm.fill(.01, 0, .04 * rate);
  pcm.fill(.003, pcm.length - .02 * rate);
  pcm.fill(.2, 2.3 * rate, 6 * rate);
  assert.equal(speechSpan(pcm, rate), null, "the usual try has nothing to leave out");
  assert.deepEqual(speechSpan(pcm, rate, .6), [2 * rate, 6.3 * rate]);
  // Still nothing to try when no sound stands out.
  for (const part of [.6, .85]) {
    assert.equal(speechSpan(hiss(10, .005), rate, part), null);
    assert.equal(speechSpan(new Float32Array(10 * rate), rate, part), null);
    assert.equal(speechSpan(new Float32Array(0), rate, part), null);
  }
});

test("a long opening chunk previews up to its quietest point between 4 and 8 seconds", () => {
  const pcm = new Float32Array(30 * rate).fill(.5);
  pcm.fill(0, 6.5 * rate - 2400, 6.5 * rate + 2400);
  assert.equal(firstCut(pcm, rate, 25 * rate), 6.5 * rate);
  // Without a pause the preview takes the full 8 seconds.
  assert.equal(firstCut(new Float32Array(30 * rate).fill(.5), rate, 25 * rate), 8 * rate);
  // Short openings and empty clips have no preview.
  assert.equal(firstCut(pcm, rate, 12 * rate - 1), 0);
  assert.equal(firstCut(new Float32Array(0), rate, undefined), 0);
});

test("helper workers only run on desktop-class devices and leave a core free", () => {
  const desk = { userAgent: "Mozilla/5.0 (Macintosh)", maxTouchPoints: 0, hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal(helperCount(5, desk), 2);
  assert.equal(helperCount(1, desk), 1);
  assert.equal(helperCount(0, desk), 0);
  assert.equal(helperCount(5, { ...desk, hardwareConcurrency: 4 }), 1);
  assert.equal(helperCount(5, { ...desk, hardwareConcurrency: 2 }), 0);
  assert.equal(helperCount(5, { ...desk, hardwareConcurrency: undefined }), 0);
  assert.equal(helperCount(5, { ...desk, deviceMemory: undefined }), 2);
  assert.equal(helperCount(5, { ...desk, deviceMemory: 4 }), 0);
  assert.equal(helperCount(5, { ...desk, maxTouchPoints: 5 }), 0);
  assert.equal(helperCount(5, { ...desk, userAgent: "Mozilla/5.0 (Linux; Android 14)" }), 0);
});

test("reading a recording window by window gives the cuts of the whole recording", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [length, seconds] of [[70, 25], [51.4, 25], [27, 25], [26.9, 25], [23, 5], [8, 5], [3, 5]]) {
    const pcm = Float32Array.from({ length: length * rate }, (_, i) => Math.sin(i / 9) * Math.abs(Math.sin(i / 7000)) * random());
    const whole = speechCuts(pcm, rate, seconds), window = (seconds + 2) * rate, streamed = [0];
    for (let at = 0; at < pcm.length; at = streamed.at(-1)) streamed.push(at + speechCuts(pcm.slice(at, at + window), rate, seconds)[1]);
    assert.deepEqual(streamed, whole, `${length} seconds in chunks of ${seconds}`);
    assert.ok(whole.every((cut, i) => !i || cut - whole[i - 1] <= seconds * rate));
  }
});

test("cuts found in steps are the cuts of the whole recording, and an opening's cuts are final", async () => {
  let seed = 11, pauses = 0;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pause = async () => { pauses++; };
  for (const seconds of [0, .01, 25, 26.9, 27, 51.4, 130]) {
    const pcm = Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => Math.sin(i / 9) * Math.abs(Math.sin(i / 7000)) * random());
    const whole = speechCuts(pcm, rate);
    assert.deepEqual(await cutsInSteps(pcm, rate, pause), whole, seconds + " seconds");
    for (const share of [.1, .5, .9]) {
      const opening = pcm.subarray(0, Math.round(pcm.length * share)), cuts = await cutsInSteps(opening, rate, pause, true);
      assert.deepEqual(cuts, whole.slice(0, cuts.length), `${share} of ${seconds} seconds`);
      // Only the last 27 seconds, whose cut could still move, are left out.
      assert.ok(opening.length - cuts.at(-1) < 27 * rate);
    }
  }
  assert.equal(pauses, 0);
  assert.equal((await cutsInSteps(new Float32Array(3600 * rate), rate, pause)).length, 145);
  assert.equal(pauses, 4);
});

test("an opening is reused only when every sample up to its last cut is the same", async () => {
  const whole = Float32Array.from({ length: 100 }, (_, i) => Math.sin(i)), opening = whole.slice(0, 50);
  opening[49] = 1;
  assert.equal(await sameSamples(opening, whole, 49), true);
  assert.equal(await sameSamples(opening, whole, 50), false);
  assert.equal(await sameSamples(opening, whole, 60), false);
  assert.equal(await sameSamples(undefined, whole, 0), true);
  let pauses = 0;
  const long = new Float32Array(2 ** 24);
  assert.equal(await sameSamples(long, long, long.length, async () => { pauses++; }), true);
  assert.equal(pauses, 2);
});
