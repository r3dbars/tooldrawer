import test from "node:test";
import assert from "node:assert/strict";
import { SpeechQueue } from "../src/tools/voice-stream.mjs";

const RATE = 24000, speeds = [1, 1.25, 1.5, .8];
// Under 4 × 480 samples (80 ms) used to bypass the tempo change.
const lengths = [1, 2, 3, 4, 5, 37, 240, 1000, 1919, 1920, 4801];

const tone = (n, period) => Float32Array.from({ length: n }, (_, i) => {
  const t = 2 * Math.PI * i / period;
  return .5 * Math.sin(t) + .25 * Math.sin(2 * t + 1) + .12 * Math.sin(3 * t + 2);
});
const pcm = samples => Int16Array.from(samples, x => Math.round(x * 32767));
const heard = samples => Float32Array.from(pcm(samples), x => x / 32768);

function phrases(...signals) {
  let start = 0;
  return signals.map(samples => {
    const part = { bytes: new Uint8Array(pcm(samples).buffer), start, end: start + samples.length / RATE };
    start = part.end;
    return part;
  });
}

// Records what the queue schedules. Like browsers, it refuses an empty AudioBuffer.
function play(parts, rate, offset = 0) {
  const q = new SpeechQueue(() => {}), sources = [];
  q.ctx = {
    currentTime: 0,
    createBuffer(channels, length, sampleRate) {
      if (length < 1) throw new DOMException("empty buffer", "NotSupportedError");
      const data = new Float32Array(length);
      return { data, duration: length / sampleRate, copyToChannel: source => data.set(source) };
    },
    createBufferSource: () => ({
      connect() {},
      start(when, skip) {
        sources.push({ when, skip, data: this.buffer.data, end: when + (this.buffer.duration - skip) });
      },
    }),
  };
  q.offset = offset;
  q.start(parts, rate);
  return { q, sources };
}

test("phrases of every length play for their stretched duration at every speed", () => {
  for (const rate of speeds) {
    const parts = phrases(...lengths.map(n => tone(n, 137))), { q, sources } = play(parts, rate);
    assert.equal(sources.length, parts.length);
    sources.forEach((source, k) => {
      const label = `${lengths[k]} samples at ${rate}×`;
      assert.equal(source.data.length, Math.round(lengths[k] / rate), label);
      if (k) assert.equal(source.when, sources[k - 1].end, label);
      // The highlighted word must reach the end of each phrase with its audio.
      q.ctx.currentTime = source.end;
      assert.ok(Math.abs(q.time - parts[k].end) <= (k + 1) / RATE, label);
    });
  }
});

test("resuming inside a short phrase skips the matching share of its stretched audio", () => {
  for (const rate of speeds) {
    const parts = phrases(tone(1000, 137), tone(1000, 137));
    const { q, sources: [first, next] } = play(parts, rate, .9 * parts[0].end);
    const duration = first.data.length / RATE;
    assert.ok(Math.abs(first.skip - .9 * duration) <= 1 / RATE, `${rate}×`);
    assert.ok(first.end > first.when, `${rate}×`);
    q.ctx.currentTime = next.when;
    assert.ok(Math.abs(q.time - parts[1].start) <= 1 / RATE, `${rate}×`);
  }
});

test("an empty phrase schedules nothing and keeps the clock", () => {
  for (const rate of speeds) {
    const parts = phrases(tone(600, 137), new Float32Array(), tone(600, 137));
    const { q, sources } = play(parts, rate);
    assert.equal(sources.length, 2);
    assert.equal(sources[1].when, sources[0].end);
    q.ctx.currentTime = (sources[0].when + sources[1].end) / 2;
    assert.ok(Math.abs(q.time - parts[2].end / 2) <= 2 / RATE, `${rate}×`);
  }
});

const periodError = (x, period) => {
  let error = 0, total = 0;
  for (let k = period; k < x.length; k++) { error += (x[k] - x[k - period]) ** 2; total += x[k] ** 2; }
  return error / total;
};
const largestStep = x => x.reduce((most, v, k) => k ? Math.max(most, Math.abs(v - x[k - 1])) : most, 0);
// Level over whole periods, so a partial cycle at either end does not count.
const level = (x, period) => {
  const whole = x.subarray(0, x.length - x.length % period);
  return Math.sqrt(whole.reduce((sum, v) => sum + v * v, 0) / whole.length);
};

test("stretched short phrases keep their pitch, level and opening without clicks", () => {
  for (const rate of speeds.slice(1)) for (const n of [300, 700, 1200, 1919]) {
    const label = `${n} samples at ${rate}×`, input = heard(tone(n, 137));
    const [{ data }] = play(phrases(tone(n, 137)), rate).sources;
    assert.ok(periodError(data, 137) < .01, label);
    assert.ok(largestStep(data) <= largestStep(input) * 1.02, label);
    assert.ok(Math.abs(level(data, 137) / level(input, 137) - 1) < .02, label);
    // The first 3 ms play untouched, so a phrase starts exactly where it should.
    assert.deepEqual(data.subarray(0, 72), input.subarray(0, 72), label);
  }
});

test("stretched short phrases keep their ending", () => {
  for (const rate of speeds.slice(1)) for (const n of [1200, 1919, 4801]) {
    // A low voice that rises over the last 40 percent of the phrase.
    const input = tone(n, 137), cut = Math.round(n * .6);
    input.set(tone(n - cut, 60), cut);
    const [{ data }] = play(phrases(input), rate).sources;
    const ending = data.subarray(-Math.round(data.length * .15));
    assert.ok(periodError(ending, 60) < .01, `${n} samples at ${rate}×`);
  }
});
