import test from "node:test";
import assert from "node:assert/strict";
import { sampleFrames, sampleTrack, trimPadding } from "../src/tools/edit-video/sample.js";

test("decoder length limits and MP3 frame alignment preserve the first real sample", () => {
  const length = 576 * 8;
  for (const extra of [-1201, 1729]) {
    assert.throws(() => trimPadding(new Float32Array(length + extra), length), { code: "size_mismatch" });
  }
  for (const extra of [-1200, 0, 576, 1151, 1152, 1153, 1728]) {
    const pcm = new Float32Array(length + extra);
    pcm[576] = 0.5;
    const offset = extra === 1152 || extra === 1728 ? 576 : 0;
    assert.deepEqual(trimPadding(pcm, length), pcm.subarray(offset), String(extra));
  }
});

test("the shortest accepted silent draft keeps the full sample timeline", () => {
  const { pcm, marks, sampleRate } = sampleTrack(trimPadding(new Float32Array(308400 - 1200)));
  assert.ok(pcm.every(value => value === 0));
  assert.equal(pcm.length, Math.round((marks.at(-1).end + 0.4) * sampleRate));
  assert.equal(sampleRate, 24000);
  checkFrames(pcm.length, false);
});

function checkFrames(samples, captions) {
  let end = 0;
  for (const [time, duration] of sampleFrames(samples, captions)) {
    assert.equal(Math.round(time * 24000), end);
    const count = Math.round(duration * 24000);
    assert.equal(count, Math.min(captions ? 24000 : 1000, samples - end));
    assert.ok(count > 0);
    end += count;
  }
  assert.equal(end, samples);
}

test("sample video covers exactly the PCM through the last partial frame", () => {
  let seed = 28;
  for (const captions of [false, true]) {
    const step = captions ? 24000 : 1000;
    for (const samples of [0, 1, step - 1, step, step + 1, 109800]) checkFrames(samples, captions);
    for (let i = 0; i < 16; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      checkFrames(seed % 308400, captions);
    }
  }
});
