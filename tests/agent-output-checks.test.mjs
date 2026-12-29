// node --test tests/agent-output-checks.test.mjs after npm run build:ui
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  audio, captionPixels, checkFrame, checkFrameTimes, checkTiming, compareAudio, ffmpeg, fingerprint,
  linkedFile, readCues, subtitles, tile, transparency, video,
} from "../scripts/agent-output-checks/consume.mjs";
import { movie, review, sidecars } from "../scripts/agent-output-checks/fixtures.mjs";

const speech = new Int16Array(7 * 16000);
for (const [a, b] of [[1.3, 3], [4, 5.1]]) {
  for (let i = a * 16000; i < b * 16000; i++) speech[i] = 2000 * Math.sin(i / 4);
}

test("both sentences must survive decoding at their original sample offsets", () => {
  assert.deepEqual(compareAudio(speech, speech.slice()), [1, 1]);
  assert.throws(() => compareAudio(speech, speech.slice(1)), /length/);
  assert.throws(() => compareAudio(speech, speech.slice().fill(0, 56000)), /Speech/);
  assert.throws(() => compareAudio(speech, speech.slice().copyWithin(1600, 0)), /Speech/);
});

test("captions must agree with the audio even if the SRT and picture drift together", () => {
  const cues = [{ start: 1.3, end: 3 }, { start: 4, end: 5.1 }];
  const transitions = [1.3, 3.16, 4, 5.26];
  checkTiming(cues, speech, transitions);
  assert.throws(() => checkTiming(cues, speech, transitions.slice(0, 2)), /intervals/);
  assert.throws(() => checkTiming(cues, speech, [1.3, 3.16, 4, 6]), /pixels/);
  assert.throws(() => checkTiming(cues.map(c => ({ start: c.start + 0.5, end: c.end + 0.5 })),
    speech, transitions.map(t => t + 0.5)), /speech/);
});

const skip = ["ffmpeg", "ffprobe"].some(cmd => spawnSync(cmd, ["-version"]).status !== 0)
  ? "requires ffmpeg and ffprobe" : false;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "consumer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a real subtitle reader recovers timed text and rejects substituted words", { skip }, t => {
  const path = join(scratch(t), "story.srt");
  const text = "1\n00:00:01,300 --> 00:00:03,000\nA red kite flew across the sky.\n\n" +
    "2\n00:00:04,000 --> 00:00:05,100\nI could hear the ocean.\n";
  writeFileSync(path, text);
  assert.deepEqual(subtitles(path), [{ start: 1.3, end: 3 }, { start: 4, end: 5.1 }]);
  // A tolerant reader can mask a change in the encoding of a saved result.
  writeFileSync(path, Buffer.from("\uFEFF" + text, "utf16le"));
  assert.equal(readCues(path).length, 2);
  assert.throws(() => subtitles(path), /UTF-8/);
  writeFileSync(path, text.replace("ocean", "wind"));
  assert.throws(() => subtitles(path), /words/);
});

test("same-size PNGs with missing transparency or detail fail", { skip }, t => {
  const dir = scratch(t), raw = join(dir, "tile.rgba");
  const rgba = Buffer.alloc(49 * 4, 255);
  for (let i = 0; i < 49; i++) {
    const x = i % 7, y = Math.floor(i / 7);
    if (Math.min(x, y, 6 - x, 6 - y) === 0) rgba[i * 4 + 3] = 0;
  }
  function decode(name) {
    const path = join(dir, name);
    writeFileSync(raw, rgba);
    ffmpeg("-f", "rawvideo", "-pix_fmt", "rgba", "-s", "7x7", "-i", raw, "-frames:v", "1", path);
    return tile(path, 1);
  }
  assert.throws(() => decode("blank.png"), /detail/);
  rgba[3] = 255;
  assert.throws(() => decode("opaque.png"), /opacity/);
});

test("a WAV that decodes but loses the second sentence fails", { skip }, t => {
  const dir = scratch(t), path = join(dir, "clean.wav"), raw = join(dir, "audio.raw");
  writeFileSync(raw, Buffer.from(speech.slice().fill(0, 56000).buffer));
  ffmpeg("-f", "s16le", "-ar", "16000", "-ac", "1", "-i", raw, "-ar", "48000", path);
  const samples = audio(path);
  assert.equal(samples.length, speech.length);
  assert.throws(() => compareAudio(speech, samples), /Speech/);
});

test("the same-length replacement of a saved file changes its fingerprint", t => {
  const path = join(scratch(t), "review.srt");
  writeFileSync(path, "Tea");
  const first = fingerprint(path);
  assert.deepEqual(fingerprint(path, first), first);
  assert.throws(() => fingerprint(path, { ...first, bytes: 4 }), /length/);
  writeFileSync(path, "Sea");
  assert.throws(() => fingerprint(path, first), /digest/);
  writeFileSync(path, "");
  assert.throws(() => fingerprint(path), /Empty file/);
});

test("the resource link must open the same file as the text and structured receipts", t => {
  const name = "résumé #1.srt", path = join(scratch(t), name);
  writeFileSync(path, "Café");
  const structuredContent = { path, ...fingerprint(path) };
  const link = { type: "resource_link", name, size: structuredContent.bytes, mimeType: "application/x-subrip",
    uri: pathToFileURL(path).href };
  const reply = { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }, link] };
  assert.deepEqual(fingerprint(linkedFile(reply, path)), fingerprint(path));
  link.mimeType = "text/vtt";
  assert.throws(() => linkedFile(reply, path), /media type/);
  link.mimeType = "application/x-subrip";
  link.uri = pathToFileURL(path + ".old").href;
  assert.throws(() => linkedFile(reply, path), /different file/);
});

test("external subtitle decoding preserves accents, escapes and clocks across byte orders", { skip }, t => {
  const dir = scratch(t);
  for (const path of sidecars(name => join(dir, name))) assert.deepEqual(readCues(path), [review]);
  const mislabeled = join(dir, "wrong.vtt");
  writeFileSync(mislabeled, readFileSync(join(dir, "plain.srt")));
  assert.throws(() => readCues(mislabeled), /webvtt/);
});

test("the caption comparison detects an interrupted overlay and wrong timing", { skip }, t => {
  const dir = scratch(t);
  function clip(name, when) {
    const path = join(dir, name);
    ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180:r=24:d=2",
      "-vf", "drawbox=w=12:h=8:color=white:t=fill:enable='" + when + "'", "-c:v", "ffv1", path);
    return path;
  }
  const movie = clip("continuous.mkv", "between(n,12,45)");
  assert.match(captionPixels(movie, review), /^[0-9a-f]{64}$/);
  assert.throws(() => captionPixels(movie, { ...review, start: 1 }), /interval/);
  const gap = clip("interrupted.mkv", "between(n,12,45)*not(eq(n,24))");
  assert.throws(() => captionPixels(gap, review), /interrupted/);
});

test("compositing detects a filled window, flattened panel or color substitution", { skip }, t => {
  const dir = scratch(t), raw = join(dir, "sheet.rgba");
  const pixels = Buffer.alloc(32 * 24 * 4);
  const patch = (x, y, rgba) => pixels.set(rgba, (32 * y + x) * 4);
  for (let y = 4; y < 20; y++) {
    for (let x = 4; x < 16; x++) {
      if (y < 9 || y >= 16 || x < 8 || x >= 13) patch(x, y, [32, 96, 208, 255]);
    }
    for (let x = 16; x < 28; x++) patch(x, y, [232, 112, 32, 96]);
  }
  function decode(name) {
    const path = join(dir, name);
    writeFileSync(raw, pixels);
    ffmpeg("-f", "rawvideo", "-pix_fmt", "rgba", "-s", "32x24", "-i", raw, "-frames:v", "1", path);
    return transparency(path, 1);
  }
  const result = decode("clear.png");
  assert.equal(result.orange.opacity, 96);
  assert.notDeepEqual(result.orange.black, result.orange.white);
  patch(10, 12, [255, 255, 255, 255]);
  assert.throws(() => decode("filled.png"), /hole/);
  patch(10, 12, [0, 0, 0, 0]);
  patch(22, 12, [232, 112, 32, 255]);
  assert.throws(() => decode("flat.png"), /opacity/);
  patch(22, 12, [32, 112, 232, 96]);
  assert.throws(() => decode("swapped.png"), /composite/);
  patch(22, 12, [232, 112, 32, 96]);
  patch(27, 19, [0, 0, 0, 0]);
  assert.throws(() => decode("missing-corner.png"), /shape/);
});

test("valid 44.1 kHz stereo resamples in time while wrong rates and inconsistent headers fail", { skip }, t => {
  const dir = scratch(t), path = join(dir, "input.wav"), raw = join(dir, "audio.raw");
  writeFileSync(raw, Buffer.from(speech.buffer));
  ffmpeg("-f", "s16le", "-ar", "16000", "-ac", "1", "-i", raw, "-ar", "44100", "-ac", "2", path);
  const samples = audio(path, 44100, 2, 7);
  assert.ok(compareAudio(speech, samples).every(r => r > 0.99));
  assert.throws(() => audio(path, 48000, 2), /rate/);
  assert.throws(() => audio(path, 44100, 2, 6), /duration/);
  const bytes = readFileSync(path);
  const partial = Buffer.from(bytes.subarray(0, -4));
  partial.writeUInt32LE(partial.length - 8, 4);
  writeFileSync(path, partial);
  assert.throws(() => audio(path, 44100, 2), /data size/);
  bytes.writeUInt32LE(48000 * 4, 28);
  writeFileSync(path, bytes);
  assert.throws(() => audio(path, 44100, 2), /byte rate/);
});

test("an upright frame must retain direction, all four corners and the middle transition", () => {
  const frame = Buffer.alloc(180 * 320);
  const corners = [1810, 1969, 55630, 55789];
  const paint = values => values.forEach((v, i) => { frame[corners[i]] = v; });
  paint([48, 112, 176, 240]);
  checkFrame(frame, 83);
  assert.throws(() => checkFrame(frame, 84), /timeline/);
  frame[1890] = 255;
  checkFrame(frame, 84);
  for (const wrong of [[240, 176, 112, 48], [112, 48, 240, 176], [176, 48, 240, 112], [48, 112, 176, 0]]) {
    paint(wrong);
    assert.throws(() => checkFrame(frame, 84), /orientation/);
  }
});

test("a delayed frame fails even at the same total duration and average frame rate", () => {
  const frames = Array.from({ length: 168 }, (_, n) => ({ best_effort_timestamp_time: (n / 24).toFixed(6) }));
  checkFrameTimes(frames);
  frames[84].best_effort_timestamp_time = "3.530000";
  assert.throws(() => checkFrameTimes(frames), /presentation/);
});

test("a rotated MP4 plays upright and dropping its display matrix changes the picture", { skip }, t => {
  const encoders = ffmpeg("-encoders").toString();
  if (!ffmpeg("-h", "full").includes("-display_rotation") || !/\blibx264\b/.test(encoders) || !/\baac\b/.test(encoders)) {
    return t.skip("requires FFmpeg with display rotation, libx264 and AAC");
  }
  const dir = scratch(t), file = name => join(dir, name);
  writeFileSync(file("signal.raw"), Buffer.from(speech.buffer));
  ffmpeg("-f", "s16le", "-ar", "16000", "-ac", "1", "-i", file("signal.raw"), file("source.wav"));
  // A half-turn leaves width and height unchanged. The untagged video must
  // fail on its actual corners even though its sound and clocks are intact.
  const upright = movie(file, file("source.wav"), 180);
  assert.equal(video(upright, speech, null, { rotation: 180 }).frames, 168);
  assert.throws(() => video(file("stored-180.mp4"), speech, null), /orientation/);
});
