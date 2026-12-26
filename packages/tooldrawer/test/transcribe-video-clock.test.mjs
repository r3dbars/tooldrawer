import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { captionWords } from "../src/core/caption-cache.mjs";
import { transcribe } from "../src/tools/transcribe.mjs";

const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status !== 0 && "ffmpeg is not installed";

test("MP4 and M4V transcripts keep the half second before the audio track starts", { skip: noFfmpeg }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-transcribe-clock-"));
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });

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
