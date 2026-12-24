// Default add-captions and reframe-video runs use Chrome so saved output matches
// the website and chat panels. FFmpeg remains available on explicit opt-in, for
// native-only caption preflight/preview options, and as fallback when Chrome
// cannot launch.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { nativeSupport } from "../src/core/native-support.mjs";
import { videoSource, writeExternalAnalysis } from "../src/core/reframe-analysis-cache.mjs";
import { addCaptions } from "../src/tools/edit-video.mjs";
import { reframeVideo } from "../src/tools/reframe-video.mjs";

const run = promisify(execFile);
const WORDS = [{ text: "Good", start: 0.05, end: 0.45 }, { text: "morning!", start: 0.45, end: 0.9 }];

async function withEnv(t, overrides) {
  const saved = {};
  for (const key of Object.keys(overrides)) saved[key] = process.env[key];
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function makeClip(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-engine-select-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "clip.mp4");
  const wordsPath = join(dir, "words.json");
  const analysisPath = join(dir, "analysis.json");
  await run("ffmpeg", [
    "-v", "error",
    "-f", "lavfi", "-i", "color=black:s=640x360:r=24:d=1",
    "-f", "lavfi", "-i", "sine=frequency=330:duration=1",
    "-c:v", "libx264", "-c:a", "aac", inputPath,
  ]);
  await writeFile(wordsPath, JSON.stringify({ version: 1, words: WORDS }));
  const analysis = {
    width: 640, height: 360, fps: 24, duration: 1, shots: [{ id: 0, start: 0, end: 1 }],
    audio: { hop: 0.04, vad: Array(25).fill(0.95) }, speakerChecked: true,
    tracks: [{
      id: "p0", shot: 0, kind: "person", score: 0.95,
      frames: Array.from({ length: 25 }, (_, i) => ({
        t: i / 25,
        faceBox: { x: 200, y: 80, w: 80, h: 90 },
        personBox: { x: 140, y: 50, w: 200, h: 300 },
        asdScore: 0.95,
      })),
    }],
  };
  await writeExternalAnalysis(analysisPath, analysis, await videoSource(inputPath));
  return { dir, inputPath, wordsPath, analysisPath };
}

test("add-captions uses Chrome by default and routes dry-run, previews and explicit ffmpeg to FFmpeg", async t => {
  if (!(await nativeSupport()).captions) return t.skip("Requires FFmpeg, ffprobe, libx264, AAC and canvas");
  const { dir, inputPath, wordsPath } = await makeClip(t);
  const missingChrome = join(dir, "missing-chrome");
  await withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: undefined, TOOLDRAWER_CHROME_PATH: missingChrome });

  // Default run must try Chrome first rather than silently bypassing it to FFmpeg.
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, outputPath: join(dir, "default.mp4"), offline: true }),
    error => error.code === "unsupported" && /configured browser/.test(error.message),
  );

  // Native-only preflight and preview options route directly to FFmpeg even when Chrome is absent.
  const dry = await addCaptions({ inputPath, wordsPath, dryRun: true, offline: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.engine, "ffmpeg");

  const preview = await addCaptions({
    inputPath, wordsPath, previewStart: 0.1, previewDuration: 0.5,
    outputPath: join(dir, "preview.mp4"), offline: true,
  });
  assert.equal(preview.engine, "ffmpeg");

  // Explicit TOOLDRAWER_VIDEO_ENGINE=ffmpeg runs FFmpeg directly without Chrome.
  process.env.TOOLDRAWER_VIDEO_ENGINE = "ffmpeg";
  const native = await addCaptions({ inputPath, wordsPath, outputPath: join(dir, "ffmpeg.mp4"), offline: true });
  assert.equal(native.engine, "ffmpeg");

  // Explicit TOOLDRAWER_VIDEO_ENGINE=chrome refuses FFmpeg-only options clearly.
  process.env.TOOLDRAWER_VIDEO_ENGINE = "chrome";
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, dryRun: true, offline: true }),
    error => error.code === "unsupported" && /FFmpeg and ffprobe/.test(error.message),
  );
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, previewStart: 0.1, previewDuration: 0.5, outputPath: join(dir, "no-preview.mp4"), offline: true }),
    error => error.code === "unsupported" && /FFmpeg and ffprobe/.test(error.message),
  );
});

test("reframe-video uses Chrome by default and uses FFmpeg when explicitly requested", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("Requires FFmpeg, ffprobe, libx264, AAC, canvas and reframe-native");
  const { dir, inputPath, analysisPath } = await makeClip(t);
  const missingChrome = join(dir, "missing-chrome");
  await withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: undefined, TOOLDRAWER_CHROME_PATH: missingChrome });

  // Default run must try Chrome first rather than silently bypassing it to FFmpeg.
  await assert.rejects(
    reframeVideo({ inputPath, analysisIn: analysisPath, outputPath: join(dir, "default.mp4"), offline: true }),
    error => error.code === "unsupported" && /configured browser/.test(error.message),
  );

  // Fit mode also tries Chrome first by default so output matches the browser path.
  await assert.rejects(
    reframeVideo({ inputPath, mode: "fit", outputPath: join(dir, "default-fit.mp4"), offline: true }),
    error => error.code === "unsupported" && /configured browser/.test(error.message),
  );

  // Explicit TOOLDRAWER_VIDEO_ENGINE=ffmpeg runs native FFmpeg without Chrome.
  process.env.TOOLDRAWER_VIDEO_ENGINE = "ffmpeg";
  const native = await reframeVideo({ inputPath, analysisIn: analysisPath, outputPath: join(dir, "ffmpeg.mp4"), offline: true });
  assert.equal(native.engine, "ffmpeg");
  assert.equal(native.layout, "follow");
});
