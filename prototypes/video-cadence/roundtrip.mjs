// node prototypes/video-cadence/roundtrip.mjs <new-output-directory>
// Tiny synthetic CPU proof. Requires ffmpeg with libx264rgb and ALAC, and ffprobe.
// The two pixel operations are fixture baselines, not learned models.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { findTransitions } from "../../src/tools/reframe-video/shots.js";
import { doubleCadence } from "./timeline.mjs";

const width = 48, height = 24, stride = width * 3, bytes = stride * height;
const audioRate = 48000;

function picture(t) {
  const second = t >= 5;
  const pixels = Buffer.alloc(bytes, second ? 190 : 30);
  const x = second ? 36 - 4 * (t - 5) : 4 + 4 * t;
  for (let y = 6; y < 18; y++)
    pixels.fill(Buffer.from(second ? [20, 60, 80] : [220, 160, 60]), y * stride + x * 3, y * stride + (x + 6) * 3);
  return pixels;
}

// A single translating block on a flat background. Estimate displacement from
// the two leading edges. Keep fractional and multi-object motion out of this test.
function midpoint(a, b) {
  const edge = frame => frame.findIndex(v => v !== frame[0]) % stride;
  const shift = (edge(b) - edge(a)) / 2;
  const out = Buffer.alloc(bytes, a[0]);
  for (let row = 0; row < bytes; row += stride)
    a.copy(out, row + Math.max(0, shift), row + Math.max(0, -shift), row + stride + Math.min(0, -shift));
  return out;
}

function medianRow(frame) {
  const cleaned = Buffer.from(frame);
  for (let y = 0; y < height; y++) {
    for (let i = y * stride + 3; i < (y + 1) * stride - 3; i++) {
      const a = frame[i - 3], b = frame[i], c = frame[i + 3];
      cleaned[i] = Math.max(Math.min(a, c), Math.min(Math.max(a, c), b));
    }
  }
  return cleaned;
}

const ffmpeg = (args, input) => execFileSync("ffmpeg",
  ["-v", "error", "-nostdin", "-n", "-filter_threads", "1", "-threads", "1", ...args], { input });

function encode(file, { timescale, frames }, pixels, audio) {
  // Explicit PTS for every sample. Raw input rate supplies only the last duration.
  const pts = frames.map(f => f.pts);
  const expression = pts.reduceRight((tail, tick, i) => `if(eq(N,${i}),${tick},${tail})`, "0");
  ffmpeg(["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", `${width}x${height}`,
    "-framerate", `${timescale}/${frames.at(-1).duration}`, "-i", "pipe:0", ...audio,
    "-map", "0:v", "-map", "1:a", "-vf", `settb=1/${timescale},setpts='${expression}'`,
    "-fps_mode", "passthrough", "-enc_time_base", `1:${timescale}`, "-video_track_timescale", String(timescale),
    "-c:v", "libx264rgb", "-crf", "0", "-preset", "ultrafast", "-threads", "1", file], Buffer.concat(pixels));
}

function reopen(file, plan, expected, pcm) {
  const { streams, packets } = JSON.parse(execFileSync("ffprobe",
    ["-v", "error", "-show_entries", "stream=index,time_base,start_pts,duration_ts:packet=stream_index,pts,duration",
      "-of", "json", file]));
  const [video, audio] = streams;
  const last = plan.frames.at(-1);
  assert.equal(video.time_base, `1/${plan.timescale}`);
  assert.equal(video.duration_ts, last.pts + last.duration);
  const frames = packets.filter(p => p.stream_index === video.index).map(({ pts, duration }) => ({ pts, duration }));
  assert.deepEqual(frames, plan.frames.map(({ pts, duration }) => ({ pts, duration })));
  assert.equal(audio.time_base, `1/${audioRate}`);
  assert.equal(audio.start_pts, 0);
  assert.equal(audio.duration_ts * plan.timescale, video.duration_ts * audioRate);
  let samples = 0;
  for (const packet of packets.filter(p => p.stream_index === audio.index)) {
    assert.equal(packet.pts, samples);
    samples += packet.duration;
  }
  assert.equal(samples, pcm.length / 2);
  assert.ok(ffmpeg(["-i", file, "-map", "0:a", "-f", "s16le", "-"]).equals(pcm), "changed audio");
  const rgb = ffmpeg(["-i", file, "-map", "0:v", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]);
  assert.equal(rgb.length, expected.length * bytes);
  const pixels = expected.map((want, i) => {
    const actual = rgb.subarray(i * bytes, (i + 1) * bytes);
    assert.ok(actual.equals(want), `changed RGB frame ${i}`);
    return actual;
  });
  return { frames, pixels, timescale: plan.timescale };
}

function prove(dir) {
  mkdirSync(dir);
  const timing = { timescale: 30000, frames: [] };
  let pts = 0;
  for (const duration of [1001, 1001, 1501, 501, 1001, 1001, 1001, 1001, 1001, 1001]) {
    timing.frames.push({ pts, duration });
    pts += duration;
  }
  const clean = timing.frames.map((_, i) => picture(i));
  const noisy = clean.map((p, i) => {
    const copy = Buffer.from(p);
    const offset = (2 * i + 1) * stride + 3 * (i + 1);
    copy.fill(255, offset, offset + 3);
    return copy;
  });
  const pcm = Buffer.alloc(2 * pts * audioRate / timing.timescale);
  for (const sample of [0, 8008, pcm.length / 2 - 1]) pcm.writeInt16LE(20000, sample * 2);
  const sound = join(dir, "ticks.s16le");
  writeFileSync(sound, pcm);
  const source = join(dir, "source.mp4"), restored = join(dir, "restored.mp4"), smooth = join(dir, "smooth.mp4");
  encode(source, timing, noisy, ["-f", "s16le", "-ar", String(audioRate), "-ac", "1", "-i", sound, "-c:a", "alac"]);
  const input = reopen(source, timing, noisy, pcm);
  encode(restored, input, input.pixels.map(medianRow), ["-i", source, "-c:a", "copy"]);
  const result = reopen(restored, timing, clean, pcm);

  // Feed known synthetic scores to the existing shot logic. No detector inference.
  const transitions = findTransitions(clean.flatMap((_, i) => i === 5 ? [0, 1, 0] : [1, 0, 0]));
  const plan = doubleCadence({ ...result, transitions });
  const pixels = plan.frames.map(({ from, to }) => to === undefined ? result.pixels[from] : midpoint(result.pixels[from], result.pixels[to]));
  encode(smooth, plan, pixels, ["-i", restored, "-c:a", "copy"]);
  // Independent reference: the original scene at half steps, holding across
  // the edit and tail. A missing, duplicated or blended midpoint must fail.
  const reference = clean.flatMap((frame, i) => [frame, i === 4 || i === 9 ? frame : picture(i + 0.5)]);
  const output = reopen(smooth, plan, reference, pcm);
  for (const [i, frame] of input.frames.entries()) {
    const a = output.frames[2 * i], b = output.frames[2 * i + 1];
    assert.equal(a.pts, frame.pts * 2);
    assert.equal(b.pts, a.pts + frame.duration);
    assert.equal(a.duration + b.duration, 2 * frame.duration);
  }
  console.log(JSON.stringify({ source: timing, output: plan, audioSamples: pcm.length / 2, audioRate }, null, 2));
}

const usage = "Usage: node prototypes/video-cadence/roundtrip.mjs <new-output-directory>";
if (process.argv[2] === "--help") console.log(usage);
else if (process.argv.length !== 3 || !process.argv[2] || process.argv[2].startsWith("-")) {
  console.error(usage);
  process.exitCode = 2;
} else prove(resolve(process.argv[2]));
