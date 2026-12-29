import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeWav, wavHeader } from "../src/tools/encode-wav.js";
import { inspectEffect } from "../scripts/bench/sound-effects.mjs";
import { tone } from "../src/ui/tones.js";

const rate = 16000, frames = 1600;
const repeat = { seconds: 0.1, loop: true };
const wave = i => Math.round(12000 * Math.sin(i * 2 * Math.PI / 80));

async function wav(left, right, count = frames) {
  const channels = right ? 2 : 1;
  const pcm = new Int16Array(count * channels);
  for (let i = 0; i < count; i++) {
    pcm[i * channels] = left(i);
    if (right) pcm[i * channels + 1] = right(i);
  }
  return Buffer.from(await encodeWav([pcm], rate, channels).arrayBuffer());
}

test("duration counts frames, tolerates exactly the requested margin and reports signed drift", async () => {
  const bytes = await wav(wave, wave);
  const result = inspectEffect(bytes, { seconds: 0.09 });
  assert.equal(result.ok, true);
  assert.equal(result.frames, frames);
  assert.equal(result.deltaFrames, 160);
  assert.equal(result.duration, 0.1);
  const short = inspectEffect(bytes, { seconds: 0.1100625 });
  assert.equal(short.deltaFrames, -161);
  assert.deepEqual(short.failed, ["duration"]);
  assert.deepEqual(inspectEffect(bytes, { seconds: 0.1000625, toleranceMs: 0 }).failed, ["duration"]);
  assert.throws(() => inspectEffect(bytes, { seconds: NaN }), RangeError);
});

test("isolated peaks pass while a burst on just the right channel fails", async () => {
  const bytes = await wav(i => i === 45 ? 32767 : wave(i), i => i >= 45 && i <= 47 ? -32768 : wave(i));
  const result = inspectEffect(bytes, { seconds: 0.1 });
  assert.deepEqual(result.failed, ["clipping"]);
  assert.deepEqual(result.channels.map(m => [m.railSamples, m.longestRun, m.clipping]), [[1, 1, false], [3, 3, true]]);
  const symmetric = await wav(i => i < 3 ? -32767 : wave(i));
  assert.deepEqual(inspectEffect(symmetric, { seconds: 0.1 }).failed, ["clipping"]);
});

test("only a repeated clip joins a saturated tail to a saturated start", async () => {
  const bytes = await wav(i => i < 2 || i === frames - 1 ? 32767 : wave(i));
  assert.equal(inspectEffect(bytes, { seconds: 0.1 }).ok, true);
  const report = inspectEffect(bytes, repeat);
  assert.equal(report.channels[0].longestRun, 3);
  assert.ok(report.failed.includes("clipping"));
});

test("loop checks respect the local waveform and never average away opposite stereo jumps", async () => {
  const clean = inspectEffect(await wav(wave), repeat);
  assert.equal(clean.ok, true);
  assert.ok(clean.channels[0].seam.jump > 0.02);
  const ramp = i => 10 * i - 8000;
  const bytes = await wav(ramp, i => -ramp(i));
  assert.equal(inspectEffect(bytes, { seconds: 0.1 }).ok, true);
  const broken = inspectEffect(bytes, repeat);
  assert.deepEqual(broken.failed, ["loop"]);
  assert.ok(broken.channels.every(({ seam }) => seam.jump > seam.jumpLimit));
});

test("matched endpoints can hide a sharp corner or a change of volume", async () => {
  const corner = await wav(i => Math.min(10000, 400 * i, 400 * (frames - 1 - i)));
  const { seam } = inspectEffect(corner, repeat).channels[0];
  assert.equal(seam.jump, 0);
  assert.ok(seam.kink > seam.kinkLimit && !seam.ok);
  const level = await wav(i => i < frames / 2 ? wave(i) : wave(i) / 8);
  const report = inspectEffect(level, repeat);
  assert.ok(report.channels[0].seam.levelDb > 17);
  assert.deepEqual(report.failed, ["loop"]);
});

test("24-bit rails and finite float overs are measured before any normalization", () => {
  for (const bits of [24, 32]) {
    const width = bits / 8;
    const bytes = Buffer.concat([Buffer.from(wavHeader(frames * width, rate)), Buffer.alloc(frames * width)]);
    bytes.writeUInt16LE(bits === 32 ? 3 : 1, 20);
    bytes.writeUInt32LE(rate * width, 28);
    bytes.writeUInt16LE(width, 32);
    bytes.writeUInt16LE(bits, 34);
    if (bits === 32) bytes.writeFloatLE(1.25, 44);
    else for (let i = 0; i < 3; i++) bytes.writeIntLE(8388607, 44 + i * width, width);
    const report = inspectEffect(bytes, { seconds: 0.1 });
    assert.deepEqual(report.failed, ["clipping"]);
    assert.equal(report.channels[0].overs, bits === 32 ? 1 : 0);
    if (bits === 32) {
      bytes.writeFloatLE(NaN, 44);
      assert.deepEqual(inspectEffect(bytes, repeat).failed, ["nonfinite"]);
    }
  }
});

test("rejects silence, DC, incomplete or empty files and unmeasurably short loops", async () => {
  for (const value of [0, 1000]) assert.deepEqual(inspectEffect(await wav(() => value), repeat).failed, ["silent_or_dc"]);
  const bytes = await wav(wave);
  assert.ok(inspectEffect(bytes.subarray(0, -2), repeat).failed.includes("data_truncated"));
  assert.deepEqual(inspectEffect(Buffer.from(wavHeader(0, rate)), repeat).failed, ["empty"]);
  const tiny = inspectEffect(await wav(wave, null, 4), { seconds: 4 / rate, loop: true });
  assert.deepEqual(tiny.failed, ["loop"]);
});

test("offline CLI reopens a synthetic switch click, continues after errors and keeps paths private", async t => {
  const dir = mkdtempSync(join(tmpdir(), "sfx-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "switch.wav");
  writeFileSync(path, await wav(i => Math.round(15000 * Math.exp(-i / 60) * (i % 2 ? 1 : -1))));
  const script = fileURLToPath(new URL("../scripts/bench/sound-effects.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  assert.equal(run("--wav", path, "--seconds", "0.1").status, 0);
  assert.equal(run("--wav", path, "--seconds", "0.1", "--loop").status, 1);
  assert.equal(run("--seconds", "0", "--wav", path).status, 2);
  const batch = run("--seconds", "0.1", "--wav", join(dir, "missing.wav"), "--wav", path);
  assert.equal(batch.status, 2);
  assert.ok(!batch.stdout.includes(dir) && !batch.stderr.includes(dir));
  assert.deepEqual(batch.stdout.trim().split("\n").map(line => JSON.parse(line).failed), [["unreadable"], []]);
});

test("a finished result is a long, clear payoff and everyday sounds stay short and quiet", async () => {
  const ctx = { sampleRate: 48000, createBuffer(_, length) {
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  } };
  const levels = {};
  // Approved peak in dBFS and length in seconds.
  for (const [kind, [peak, seconds]] of Object.entries({
    press: [-18.2, .2], release: [-27.6, .1], tap: [-32.7, .07], select: [-34, .08],
    open: [-33.7, .14], close: [-33.2, .14], success: [-14.2, .62],
  })) {
    let sum = 0;
    for (let i = 0; i < 20; i++) {
      const data = tone(ctx, kind).getChannelData(0);
      const wav = Buffer.from(await encodeWav([Int16Array.from(data, v => Math.round(v * 32767))], 48000, 1).arrayBuffer());
      const report = inspectEffect(wav, { seconds, toleranceMs: 1 });
      assert.deepEqual(report.failed, [], kind);
      assert.ok(data.every(Number.isFinite), kind);
      assert.ok(Math.abs(data.at(-1)) < 1e-4, kind + " ends in a click");
      sum += 20 * Math.log10(data.reduce((max, v) => Math.max(max, Math.abs(v)), 0));
    }
    levels[kind] = sum / 20;
    assert.ok(Math.abs(levels[kind] - peak) < 1.5, `${kind} peaks at ${levels[kind].toFixed(1)} dBFS, not ${peak}`);
  }
  assert.ok(levels.success > levels.press + 2);
  for (const kind of ["tap", "select", "open", "close"]) assert.ok(levels[kind] < levels.press - 10, kind);
});
