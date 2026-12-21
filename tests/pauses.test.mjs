import test from "node:test";
import assert from "node:assert/strict";
import { shortenPauses } from "../src/tools/pauses.js";

const rate = 16000;
const samples = ms => Math.round(rate * ms / 1000);

// Each [duration in ms, optional frequency in Hz] is a tone or silence.
function recording(...segments) {
  const pcm = new Float32Array(segments.reduce((n, [ms]) => n + samples(ms), 0));
  let offset = 0;
  for (const [ms, hz] of segments) {
    const length = samples(ms);
    if (hz) {
      for (let i = 0; i < length; i++) {
        pcm[offset + i] = 0.3 * Math.sin(2 * Math.PI * hz * i / rate);
      }
    }
    offset += length;
  }
  return pcm;
}

function check(pcm, cuts, removedMs, options) {
  const original = pcm.slice();
  const result = shortenPauses(pcm, rate, options);
  assert.deepEqual(pcm, original);
  assert.ok(result.audio instanceof Float32Array);
  assert.equal(result.cuts, cuts);
  const removed = pcm.length - result.audio.length;
  assert.ok(Math.abs(removed - samples(removedMs)) <= samples(80 * cuts),
    `expected about ${removedMs} ms removed, got ${removed * 1000 / rate} ms`);
  assert.ok(Math.abs(result.removedSeconds - removed / rate) <= 0.001);
  if (!cuts) assert.deepEqual(result.audio, original);
  return result.audio;
}

test("a long internal pause retains about 450 ms and both surrounding tones", () => {
  const pcm = recording([500, 180], [1600], [500, 260]);
  const audio = check(pcm, 1, 1150);
  // Compare away from the join to allow for fades and window boundaries.
  assert.deepEqual(audio.slice(samples(50), samples(450)), pcm.slice(samples(50), samples(450)));
  assert.ok(audio.subarray(samples(500), samples(950)).every(x => x === 0));
  assert.notEqual(audio[samples(950)], 0);
  assert.deepEqual(audio.slice(-samples(450), -samples(50)), pcm.slice(-samples(450), -samples(50)));
});

test("a short gap stays intact by default", () => {
  check(recording([500, 180], [650], [500, 260]), 0, 0);
});

test("custom thresholds shorten two gaps and count their combined duration", () => {
  const pcm = recording([500, 180], [700], [500, 260], [1300], [500, 220]);
  check(pcm, 2, 1600, { minMs: 500, keepMs: 200 });
});

test("leading and trailing silence stay intact", () => {
  check(recording([1400], [500, 180], [1500]), 0, 0);
});

test("pure silence has no internal pauses", () => {
  check(recording([3000]), 0, 0);
});

test("300 ms of soft speech 3.7 dB above room tone survives between two shortened pauses", () => {
  const pcm = recording([500, 180], [1200], [300], [1200], [500, 260]);
  // Orthogonal tones give the mixed signal the requested RMS increase.
  const background = 0.0006;
  const voice = background * Math.sqrt(10 ** (3.7 / 10) - 1);
  for (let i = samples(500); i < samples(3200); i++) {
    pcm[i] = background * Math.sin(2 * Math.PI * 100 * i / rate);
    if (i >= samples(1700) && i < samples(2000)) {
      pcm[i] += voice * Math.sin(2 * Math.PI * 300 * i / rate);
    }
  }
  const audio = check(pcm, 2, 1500);
  assert.ok(Math.abs(audio.length - samples(2200)) <= 1);
  assert.deepEqual(audio.slice(samples(950), samples(1250)), pcm.slice(samples(1700), samples(2000)));
});

test("a 100 ms or 150 ms digital mute does not collapse the room-tone floor", () => {
  for (const muteMs of [100, 150]) {
    const pcm = recording([muteMs], [500, 180], [1600], [500, 260]);
    const pauseStart = samples(muteMs + 500);
    const pauseEnd = samples(muteMs + 2100);
    for (let i = pauseStart; i < pauseEnd; i++) {
      pcm[i] = 0.0008 * Math.sin(2 * Math.PI * 100 * i / rate);
    }
    check(pcm, 1, 1150);
  }
});

test("a mid-pause digital mute does not stop surrounding room-tone pauses from shortening", () => {
  const pcm = recording([500, 180], [1600], [500, 260]);
  const pauseStart = samples(500);
  const pauseEnd = samples(2100);
  const muteStart = samples(1000);
  const muteEnd = samples(1150);
  for (let i = pauseStart; i < pauseEnd; i++) {
    if (i >= muteStart && i < muteEnd) continue;
    pcm[i] = 0.0008 * Math.sin(2 * Math.PI * 100 * i / rate);
  }
  check(pcm, 1, 1150);
});

test("short tones separated by pure digital silence still shorten cleanly", () => {
  const pcm = recording([60, 220], [1200], [60, 260]);
  check(pcm, 1, 750);
});
