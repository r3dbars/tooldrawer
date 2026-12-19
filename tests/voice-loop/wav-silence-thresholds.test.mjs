import test from "node:test";
import assert from "node:assert/strict";
import { encodeWav } from "../../src/tools/encode-wav.js";
import { packVoice } from "../../src/tools/voice-pcm.js";
import { inspectWav } from "../../scripts/voice-wav.mjs";

// inspectWav at the edges of its silence and clipping thresholds. Synthetic audio only.
const RATE = 24000, WIN = 240; // WIN is the 10 ms analysis window at 24 kHz
const LOUD = 16000;

// Window-aligned mono int16 from [windows, peak] segments, as a 200 Hz square wave of that exact peak.
function pcm16(segments) {
  const pcm = new Int16Array(segments.reduce((n, [w]) => n + w * WIN, 0));
  let at = 0;
  for (const [windows, peak] of segments) {
    for (let i = 0; i < windows * WIN; i++, at++) pcm[at] = Math.floor(at / 60) % 2 ? -peak : peak;
  }
  return pcm;
}

// Same bytes the Voice download produces from int16 PCM.
const exported = async pcm => Buffer.from(await encodeWav([new Uint8Array(pcm.buffer)], RATE).arrayBuffer());
const inspect = async (pcm, options) => inspectWav(await exported(pcm), undefined, options);

// Float model output through the tool's own packer, then the WAV encoder.
async function fromModel(float) {
  const { audio, sampling_rate } = packVoice(float, RATE);
  return inspectWav(Buffer.from(await encodeWav([audio], sampling_rate).arrayBuffer()));
}

// Two short phrases with 10 ms fades, a pause and a quiet tail: a plausible spoken take.
function phrases() {
  const plan = [[0.2, 0], [1.2, 0.6], [0.3, 0], [0.8, 0.45], [0.3, 0]];
  const float = new Float32Array(plan.reduce((n, [s]) => n + Math.round(s * RATE), 0));
  const fade = RATE / 100;
  let at = 0;
  for (const [seconds, amp] of plan) {
    const n = Math.round(seconds * RATE);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / fade, (n - 1 - i) / fade);
      const t = i / RATE;
      float[at + i] = amp * env * (0.7 * Math.sin(2 * Math.PI * 180 * t) + 0.3 * Math.sin(2 * Math.PI * 360 * t));
    }
    at += n;
  }
  return float;
}

test("control: a non-silent synthetic take from the Voice packer passes every check", async () => {
  const report = await fromModel(phrases());
  assert.equal(report.ok, true, report.failed.join());
  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.checks, { header: true, tool_format: true, audible: true, lead: true, gaps: true,
    clipping: true, tail: true, clean_end: true });
  assert.deepEqual(report.format, { codec: "pcm_s16le", channels: 1, sample_rate: RATE, frames: 2.8 * RATE, duration_s: 2.8 });
  assert.ok(report.levels.peak_dbfs > -6 && report.levels.peak_dbfs < -3, String(report.levels.peak_dbfs));
  assert.ok(report.levels.silent_fraction > 0.25 && report.levels.silent_fraction < 0.35, String(report.levels.silent_fraction));
  assert.ok(Math.abs(report.silence.lead_s - 0.2) <= 0.02, String(report.silence.lead_s));
  assert.ok(Math.abs(report.silence.longest_gap_s - 0.3) <= 0.02, String(report.silence.longest_gap_s));
  assert.ok(Math.abs(report.tail.tail_s - 0.3) <= 0.02, String(report.tail.tail_s));
  assert.deepEqual(report.clipping, { full_scale_samples: 0, clipped_runs: 0, longest_run: 0 });
  assert.equal(report.tail.end_peak_dbfs, null);
});

test("audible needs a peak of at least 0.01 full scale: 328 passes, 327 and zeros are silent", async () => {
  const at328 = await inspect(pcm16([[100, 328]]));
  assert.equal(at328.levels.peak_dbfs, -39.99);
  assert.equal(at328.ok, true, at328.failed.join());

  const at327 = await inspect(pcm16([[100, 327]]));
  assert.equal(at327.levels.peak_dbfs, -40.02);
  assert.deepEqual(at327.failed, ["audible", "lead", "gaps", "tail"]);

  const zeros = await inspect(new Int16Array(RATE));
  assert.equal(zeros.levels.peak_dbfs, null);
  assert.equal(zeros.levels.silent_fraction, 1);
  assert.equal(zeros.silence.lead_s, 1);
  assert.deepEqual(zeros.failed, ["audible", "lead", "gaps", "tail"]);
  assert.equal(zeros.checks.clean_end, true, "digital silence is not a cut-off ending");
});

test("the -50 dBFS silence floor: a window peaking at 103 is silence, 104 is sound", async () => {
  const quiet = await inspect(pcm16([[150, 103], [50, LOUD], [10, 0]]));
  assert.equal(quiet.silence.lead_s, 1.5);
  assert.equal(quiet.levels.silent_fraction, 0.7619);
  assert.deepEqual(quiet.failed, ["lead"]);

  const sound = await inspect(pcm16([[150, 104], [50, LOUD], [10, 0]]));
  assert.equal(sound.silence.lead_s, 0);
  assert.equal(sound.levels.silent_fraction, 0.0476);
  assert.equal(sound.ok, true, sound.failed.join());
});

test("lead, gap and tail pass at exactly their limit and fail one window past it", async () => {
  const cases = [
    ["lead", "silence", "lead_s", 1, n => [[n, 0], [50, LOUD], [10, 0]], 100],
    ["gaps", "silence", "longest_gap_s", 3, n => [[10, LOUD], [n, 0], [10, LOUD], [10, 0]], 300],
    ["tail", "tail", "tail_s", 2, n => [[50, LOUD], [n, 0]], 200],
  ];
  for (const [check, group, field, limit, build, windows] of cases) {
    const at = await inspect(pcm16(build(windows)));
    assert.equal(at[group][field], limit, check + " at limit");
    assert.equal(at.ok, true, check + " at limit: " + at.failed.join());

    const past = await inspect(pcm16(build(windows + 1)));
    assert.equal(past[group][field], limit + 0.01, check + " past limit");
    assert.deepEqual(past.failed, [check]);
  }
  const relaxed = await inspect(pcm16([[101, 0], [50, LOUD], [10, 0]]), { max_lead_s: 1.01 });
  assert.equal(relaxed.ok, true, "the limit is an option");
});

test("clipping starts at three consecutive int16 extremes", async () => {
  const withRun = (value, length) => {
    const pcm = pcm16([[50, LOUD], [10, 0]]);
    pcm.fill(value, 1000, 1000 + length);
    return inspect(pcm);
  };
  const two = await withRun(32767, 2);
  assert.deepEqual(two.clipping, { full_scale_samples: 2, clipped_runs: 0, longest_run: 2 });
  assert.equal(two.ok, true, two.failed.join());

  const three = await withRun(32767, 3);
  assert.deepEqual(three.clipping, { full_scale_samples: 3, clipped_runs: 1, longest_run: 3 });
  assert.deepEqual(three.failed, ["clipping"]);

  const low = await withRun(-32768, 3);
  assert.deepEqual(low.clipping, { full_scale_samples: 3, clipped_runs: 1, longest_run: 3 });
  assert.deepEqual(low.failed, ["clipping"]);

  const nearly = await withRun(32766, 20);
  assert.deepEqual(nearly.clipping, { full_scale_samples: 0, clipped_runs: 0, longest_run: 0 });
  assert.equal(nearly.ok, true, nearly.failed.join());
});

// The Voice packer clamps to [-1, 1] and scales by 0x7fff, so its negative extreme is -32767, not -32768.
// A take overdriven on either side should be reported as clipped.
test("overdriven model output is reported as clipped on both polarities", async () => {
  const overdriven = level => {
    const float = new Float32Array(0.6 * RATE);
    for (let i = 0; i < 0.5 * RATE; i++) float[i] = 0.5 * Math.sin(2 * Math.PI * 220 * i / RATE);
    float.fill(level, 3000, 3005);
    return fromModel(float);
  };
  const high = await overdriven(1.5);
  assert.deepEqual(high.clipping, { full_scale_samples: 5, clipped_runs: 1, longest_run: 5 });
  assert.deepEqual(high.failed, ["clipping"]);

  const low = await overdriven(-1.5);
  assert.deepEqual(low.clipping, { full_scale_samples: 5, clipped_runs: 1, longest_run: 5 }, "negative clamp at -32767");
  assert.deepEqual(low.failed, ["clipping"]);
});

test("clean end looks only at the last 10 ms: 1036 passes, 1037 is cut off", async () => {
  const at1036 = await inspect(pcm16([[50, LOUD], [1, 1036]]));
  assert.equal(at1036.tail.end_peak_dbfs, -30);
  assert.equal(at1036.ok, true, at1036.failed.join());

  const at1037 = await inspect(pcm16([[50, LOUD], [1, 1037]]));
  assert.equal(at1037.tail.end_peak_dbfs, -29.99);
  assert.deepEqual(at1037.failed, ["clean_end"]);

  const stopped = await inspect(pcm16([[50, LOUD], [1, 0]]));
  assert.equal(stopped.tail.end_peak_dbfs, null);
  assert.equal(stopped.ok, true, "loud audio one window before the end is a clean ending");
});
