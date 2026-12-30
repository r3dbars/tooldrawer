import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { captionWords } from "../src/core/caption-cache.mjs";
import { subtitleWords } from "../src/core/subtitle-input.mjs";
import { readWordTimes } from "../src/shared/caption-paint.js";
import { encodeWav } from "../src/shared/encode-wav.js";
import { transcribe } from "../src/tools/transcribe.mjs";

const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status !== 0 && "needs ffmpeg on PATH";

async function clockFolder(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-transcribe-clock-"));
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function timedVtt(t, words, samples = 16000, segments = words) {
  const dir = await clockFolder(t);
  const inputPath = join(dir, "clip.wav"), outputPath = join(dir, "clip.vtt");
  const wav = encodeWav([new Int16Array(samples)], 16000);
  await writeFile(inputPath, Buffer.from(await wav.arrayBuffer()));
  await captionWords(new Float32Array(samples), samples / 16000, async () => ({ words }), new AbortController().signal);
  const result = await transcribe({ inputPath, outputPath, wordTimestamps: true, offline: true });
  assert.equal(result.analysisCached, true);
  assert.deepEqual(result.words, words);
  assert.deepEqual(result.segments, segments);
  assert.deepEqual(subtitleWords(result.srt), subtitleWords(result.vtt));
  assert.equal(await readFile(outputPath, "utf8"), result.vtt);
  return result;
}

test("Add Captions can read submillisecond cues at both ends of a saved WebVTT track", async t => {
  const result = await timedVtt(t, [
    { text: "Go!", start: 0, end: 0.00025 },
    { text: "Wait.", start: 0.00025, end: 0.5004999999999998 },
    { text: "Now?", start: 0.5005, end: 0.50125 },
    { text: "Yes.", start: 0.8, end: 0.99975 },
    { text: "Done.", start: 0.99975, end: 1 },
  ]);
  assert.equal(result.durationSec, 1);
  assert.match(result.vtt, /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:00\.001\n/);
  assert.deepEqual(subtitleWords(result.vtt), [
    { text: "Go!", start: 0, end: 0.001 },
    { text: "Wait.", start: 0.001, end: 0.5 },
    { text: "Now?", start: 0.501, end: 0.502 },
    { text: "Yes.", start: 0.8, end: 0.999 },
    { text: "Done.", start: 0.999, end: 1 },
  ]);
});

test("the final word of a grouped cue starts before the unrounded video end", async t => {
  // Both an already positive tick and a collapsed cue can put the last word at EOF.
  for (const first of [18039, 18040]) {
    const words = ["Try", "the", "last", "one!"].map((text, i) => ({
      text, start: (first + i) / 16000, end: i === 3 ? 18044 / 16000 : (first + i + 1) / 16000,
    }));
    const result = await timedVtt(t, words, 18044, [
      { text: "Try the last one!", start: first / 16000, end: 1.12775 },
    ]);
    assert.equal(result.durationSec, 1.128);
    const reopened = readWordTimes(subtitleWords(result.vtt), 18044 / 16000);
    assert.deepEqual(reopened.map(w => w.text), words.map(w => w.text));
  }
});

test("a collapsed final cue keeps the onset of an earlier overlapping phrase", async t => {
  const result = await timedVtt(t, [
    { text: "Hello.", start: 0, end: 0.9 },
    { text: "Wait!", start: 0.35, end: 0.65 },
    { text: "Done.", start: 0.99975, end: 1 },
  ], 16000, [
    { text: "Hello.", start: 0, end: 0.35 },
    { text: "Wait!", start: 0.35, end: 0.65 },
    { text: "Done.", start: 0.99975, end: 1 },
  ]);
  assert.deepEqual(subtitleWords(result.vtt)[1], { text: "Wait!", start: 0.35, end: 0.65 });
});

test("a final overlap uses the only available WebVTT tick", async t => {
  const result = await timedVtt(t, [
    { text: "Go!", start: 13 / 16000, end: 15 / 16000 },
    { text: "Stop.", start: 14 / 16000, end: 16 / 16000 },
  ], 16, [{ text: "Go! Stop.", start: 13 / 16000, end: 0.002 }]);
  const words = readWordTimes(subtitleWords(result.vtt), 16 / 16000);
  assert.deepEqual(words.map(w => w.text), ["Go!", "Stop."]);
  assert.equal(words.at(-1).end, 0.001);
});

test("two cues in a one-millisecond track share the available time without losing words", async t => {
  const result = await timedVtt(t, [
    { text: "Go!", start: 0, end: 0.000125 },
    { text: "Stop.", start: 0.000125, end: 0.000375 },
  ], 7);
  const parsed = subtitleWords(result.vtt);
  assert.throws(() => readWordTimes(parsed, 7 / 16000));
  assert.deepEqual(readWordTimes(parsed, 7 / 16000, true), [
    { text: "Go!", start: 0, end: 3.5 / 16000 },
    { text: "Stop.", start: 3.5 / 16000, end: 7 / 16000 },
  ]);
  assert.throws(() => readWordTimes(parsed, 0, true));
  assert.throws(() => readWordTimes([{ ...parsed[0], end: 0 }, parsed[1]], 7 / 16000, true));
  assert.equal(result.durationSec, 0.001);
  assert.deepEqual(subtitleWords(result.vtt), [
    { text: "Go!", start: 0, end: 0.0005 },
    { text: "Stop.", start: 0.0005, end: 0.001 },
  ]);
  assert.equal(result.vtt, "WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.001\nGo! Stop.\n");
});

test("MP4 and M4V transcripts keep the half second before the audio track starts", { skip: noFfmpeg }, async t => {
  const dir = await clockFolder(t);
  // Lossless silence makes the expected PCM exact, including the gap at the start.
  const mp4 = join(dir, "late.mp4"), m4v = join(dir, "late.M4V");
  execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-f", "lavfi", "-i", "color=s=32x32:r=4:d=2",
    "-itsoffset", "0.5", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=1.5",
    "-c:v", "mpeg4", "-c:a", "alac", mp4]);
  await copyFile(mp4, m4v);

  // Seed only the two-second movie clock. Decoding just the track misses this entry.
  const words = [{ text: "Marker.", start: 0.75, end: 1.75 }];
  await captionWords(new Float32Array(2 * 16000), 2, async () => ({ words }), new AbortController().signal);
  for (const inputPath of [mp4, m4v]) {
    const plain = await transcribe({ inputPath, offline: true });
    assert.equal(plain.durationSec, 2, inputPath);
    assert.deepEqual(plain.segments, []);

    const outputPath = inputPath + ".json";
    const timed = await transcribe({ inputPath, outputPath, wordTimestamps: true, offline: true });
    assert.equal(timed.analysisCached, true);
    const saved = JSON.parse(await readFile(outputPath, "utf8"));
    assert.equal(saved.durationSec, 2);
    assert.deepEqual(saved.words, words);
  }
});

test("scripted subtitles survive re-import when the entire WAV fits inside one tick", async t => {
  const dir = await clockFolder(t);
  const inputPath = join(dir, "short.wav");
  await writeFile(inputPath, Buffer.from(await encodeWav([new Int16Array(7).fill(2400)], 16000).arrayBuffer()));
  for (const ext of ["vtt", "srt"]) {
    const outputPath = join(dir, "short." + ext);
    await transcribe({ inputPath, outputPath, captionScript: "Hi.", offline: true });
    const words = subtitleWords(await readFile(outputPath, "utf8"));
    assert.deepEqual(readWordTimes(words, 7 / 16000, true), [{ text: "Hi.", start: 0, end: 7 / 16000 }]);
  }
});
