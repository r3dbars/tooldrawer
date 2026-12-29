// Default add-captions and reframe-video runs use Chrome so saved output matches
// the website and chat panels. FFmpeg remains available on explicit opt-in, for
// native-only caption preflight/preview options, and as fallback when Chrome
// cannot launch or cannot encode H.264/AAC MP4.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { linkSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { captionFileKey, writeCachedCaptionWords } from "../src/core/caption-cache.mjs";
import { nativeSupport } from "../src/core/native-support.mjs";
import { receiptFor } from "../src/core/receipt.mjs";
import { videoSource, writeExternalAnalysis } from "../src/core/reframe-analysis-cache.mjs";
import { checkVideoSupport } from "../src/core/video-support.mjs";
import { addCaptions, editVideo } from "../src/tools/edit-video.mjs";
import { checkAndProbeVideo } from "../src/tools/find-moments-media.mjs";
import { reframeVideo } from "../src/tools/reframe-video.mjs";

const run = promisify(execFile);
const WORDS = [{ text: "Good", start: 0.05, end: 0.45 }, { text: "morning!", start: 0.45, end: 0.9 }];
const BASE = "http://127.0.0.1:4100/secret/";

function withEnv(t, overrides) {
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

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-engine-select-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("fit mode rechecks the overrides file before publishing a video", async t => {
  const { ffmpeg, ffprobe, h264 } = await nativeSupport();
  if (!ffmpeg || !ffprobe || !h264) return t.skip("needs FFmpeg with H.264 and ffprobe");
  const dir = await scratch(t);
  const inputPath = join(dir, "short.mp4");
  const outputPath = join(dir, "portrait.mp4");
  const overridesPath = join(dir, "layout.json");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=48x32:r=1:d=1", "-c:v", "libx264", inputPath]);
  await writeFile(overridesPath, "[]");
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" });
  await assert.rejects(reframeVideo({
    inputPath, outputPath, overridesPath, mode: "fit", offline: true, overwrite: true,
    onProgress({ stage }) {
      if (stage === "start") linkSync(overridesPath, outputPath);
    },
  }), { code: "invalid_input", message: /output path is the input file/ });
  assert.equal(await readFile(outputPath, "utf8"), "[]");
});

test("damaged videos get a private input correction before native processing", async t => {
  const { ffmpeg, ffprobe, speakerTracking } = await nativeSupport();
  if (!ffmpeg || !ffprobe || !speakerTracking) return t.skip("needs FFmpeg, ffprobe and the built video runtime");
  const dir = await scratch(t);
  const inputPath = join(dir, "private-name 旅.mp4");
  await writeFile(inputPath, "private-content");
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" });
  for (const run of [editVideo, addCaptions, reframeVideo, () => checkAndProbeVideo(inputPath)]) {
    await assert.rejects(run({ inputPath, offline: true, useAnalysisCache: false }), (error) => {
      assert.equal(error.code, "invalid_input");
      assert.equal(error.exitCode, 2);
      assert.match(error.hint, /MP4/);
      assert.doesNotMatch(JSON.stringify([error.message, error.hint, error.details]), /private-name|private-content|Command failed/);
      return true;
    });
  }
});

test("album art is not a video track for captions, edits, framing or search", async t => {
  const { ffmpeg, ffprobe, speakerTracking } = await nativeSupport();
  if (!ffmpeg || !ffprobe || !speakerTracking) return t.skip("needs FFmpeg, ffprobe and the built video runtime");
  const dir = await scratch(t);
  const inputPath = join(dir, "album 旅.m4a");
  await run("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-t", "1", "-i", "anullsrc=r=24000:cl=mono",
    "-f", "lavfi", "-i", "color=red:s=48x32:r=1:d=1",
    "-c:a", "aac", "-c:v", "png", "-threads:v", "1", "-frames:v", "1", "-disposition:v", "attached_pic", inputPath,
  ]);
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries",
    "stream_disposition=attached_pic", "-of", "json", inputPath]);
  assert.equal(JSON.parse(stdout).streams[0].disposition.attached_pic, 1);
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "ffmpeg", TOOLDRAWER_CACHE_DIR: dir, QA_MODEL_DIR: dir });
  const options = { inputPath, offline: true, useAnalysisCache: false };
  for (const check of [
    () => addCaptions({ ...options, dryRun: true }),
    () => editVideo({ ...options, analyzeOnly: true }),
    () => reframeVideo({ ...options, analyzeOnly: true }),
    () => reframeVideo({ ...options, mode: "fit" }),
    () => checkAndProbeVideo(inputPath),
  ]) {
    await assert.rejects(check, { code: "invalid_input", message: /video (stream|track)/i, exitCode: 2 });
  }
});

test("silent video only suggests supplying timed words for captions", async t => {
  const { ffmpeg, ffprobe, h264 } = await nativeSupport();
  if (!ffmpeg || !ffprobe || !h264) return t.skip("needs FFmpeg with H.264 and ffprobe");
  const dir = await scratch(t);
  const inputPath = join(dir, "silent.mp4");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=48x32:r=2:d=1", "-c:v", "libx264", inputPath]);
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" });
  await assert.rejects(editVideo({ inputPath, offline: true }), { code: "invalid_input", message: "This video has no audio track.", hint: "Choose a video with speech." });
  for (const dryRun of [true, false]) {
    await assert.rejects(addCaptions({ inputPath, offline: true, dryRun }), { code: "invalid_input", message: "This video has no audio track.", hint: /supply timed words/ });
  }
});

test("fit mode rechecks the overrides file before publishing a video", async t => {
  const { ffmpeg, ffprobe, h264 } = await nativeSupport();
  if (!ffmpeg || !ffprobe || !h264) return t.skip("needs FFmpeg with H.264 and ffprobe");
  const dir = await scratch(t);
  const inputPath = join(dir, "short.mp4");
  const outputPath = join(dir, "portrait.mp4");
  const overridesPath = join(dir, "layout.json");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=48x32:r=1:d=1", "-c:v", "libx264", inputPath]);
  await writeFile(overridesPath, "[]");
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" });
  await assert.rejects(reframeVideo({
    inputPath, outputPath, overridesPath, mode: "fit", offline: true, overwrite: true,
    onProgress({ stage }) {
      if (stage === "start") linkSync(overridesPath, outputPath);
    },
  }), { code: "invalid_input", message: /output path is the input file/ });
  assert.equal(await readFile(outputPath, "utf8"), "[]");
});

async function makeClip(t) {
  const dir = await scratch(t);
  const inputPath = join(dir, "clip.mp4");
  const wordsPath = join(dir, "words.json");
  const analysisPath = join(dir, "analysis.json");
  await run("ffmpeg", [
    "-v", "error",
    "-f", "lavfi", "-i", "color=black:s=640x360:r=24:d=1",
    "-f", "lavfi", "-t", "1", "-i", "anullsrc=r=48000:cl=mono",
    "-c:v", "libx264", "-c:a", "aac", "-shortest", inputPath,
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

async function makeSplitPortraitClip(dir) {
  const splitPath = join(dir, "split-portrait.mp4");
  // Portrait 180x320 with bright top/bottom panels (gray ~120) and a dark 6px center divider.
  await run("ffmpeg", [
    "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x787878:s=180x320:r=24:d=1,drawbox=x=0:y=157:w=180:h=6:color=0x0a0a0a:t=fill",
    "-f", "lavfi", "-t", "1", "-i", "anullsrc=r=48000:cl=mono",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", splitPath,
  ]);
  return splitPath;
}

function unlaunchableChrome() {
  return {
    allowFallback: true,
    chromium: {
      launchPersistentContext: async () => {
        throw new Error("browserType.launchPersistentContext: Chromium distribution 'chrome' is not found");
      },
    },
  };
}

function unsupportedMp4Chrome(serverKey) {
  const seen = { closed: 0, serverClosed: 0, evaluated: 0 };
  const page = {
    on() {},
    exposeFunction: async () => {},
    goto: async () => {},
    locator: () => ({ setInputFiles: async () => {} }),
    evaluate: async () => {
      seen.evaluated++;
      return {
        failure: {
          message: "This browser cannot save an MP4 video. Use Google Chrome on a Mac or Windows computer.",
          code: "not_supported",
          plain: true,
        },
      };
    },
  };
  const context = {
    on() {},
    route: async () => {},
    pages: () => [page],
    close: async () => { seen.closed++; },
  };
  return {
    seen,
    parts: {
      allowFallback: true,
      chromium: { launchPersistentContext: async () => context },
      [serverKey]: async () => ({
        url: BASE,
        close: async () => { seen.serverClosed++; },
        error: () => null,
      }),
    },
  };
}

test("default add-captions and reframe-video try Chrome first and honor explicit chrome overrides", async t => {
  const dir = await scratch(t);
  const inputPath = join(dir, "stub.mp4");
  const wordsPath = join(dir, "words.json");
  await writeFile(inputPath, "not-probed-before-chrome");
  await writeFile(wordsPath, JSON.stringify({ version: 1, words: WORDS }));
  const missingChrome = join(dir, "missing-chrome");
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: undefined, TOOLDRAWER_CHROME_PATH: missingChrome });

  // Default runs must try Chrome first rather than silently bypassing it to FFmpeg.
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, outputPath: join(dir, "default-cc.mp4"), offline: true }),
    error => error.code === "unsupported" && /configured browser/.test(error.message),
  );
  await assert.rejects(
    reframeVideo({ inputPath, outputPath: join(dir, "default-reframe.mp4"), offline: true }),
    error => error.code === "unsupported" && /configured browser/.test(error.message),
  );
  await assert.rejects(
    reframeVideo({ inputPath, mode: "fit", outputPath: join(dir, "default-fit.mp4"), offline: true }),
    error => error.code === "unsupported" && /configured browser/.test(error.message),
  );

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

test("add-captions falls back to FFmpeg on Chrome launch or MP4-encode failure and routes native options", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const { dir, inputPath, wordsPath } = await makeClip(t);
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: undefined, TOOLDRAWER_CHROME_PATH: undefined });

  // Chrome cannot launch (without TOOLDRAWER_CHROME_PATH) -> falls back to FFmpeg.
  const onLaunchFailure = await addCaptions(
    { inputPath, wordsPath, outputPath: join(dir, "fallback-launch.mp4"), offline: true },
    unlaunchableChrome(),
  );
  assert.equal(onLaunchFailure.engine, "ffmpeg");
  assert.equal((await readFile(onLaunchFailure.path)).toString("ascii", 4, 8), "ftyp");

  // Chrome launches but cannot encode H.264/AAC MP4 (Linux Chrome) -> closes Chrome and falls back to FFmpeg.
  const noMp4 = unsupportedMp4Chrome("startVideoServer");
  const onNotSupported = await addCaptions(
    { inputPath, wordsPath, outputPath: join(dir, "fallback-not-supported.mp4"), offline: true },
    noMp4.parts,
  );
  assert.equal(onNotSupported.engine, "ffmpeg");
  assert.equal(noMp4.seen.evaluated, 1);
  assert.deepEqual([noMp4.seen.closed, noMp4.seen.serverClosed], [1, 1]);
  assert.equal((await readFile(onNotSupported.path)).toString("ascii", 4, 8), "ftyp");

  // Explicit TOOLDRAWER_VIDEO_ENGINE=chrome or TOOLDRAWER_CHROME_PATH disables fallback on not_supported.
  process.env.TOOLDRAWER_VIDEO_ENGINE = "chrome";
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, outputPath: join(dir, "no-fallback-engine.mp4"), offline: true }, unsupportedMp4Chrome("startVideoServer").parts),
    error => error.code === "unsupported" && /cannot save an MP4/.test(error.message),
  );
  delete process.env.TOOLDRAWER_VIDEO_ENGINE;
  process.env.TOOLDRAWER_CHROME_PATH = join(dir, "custom-chrome");
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, outputPath: join(dir, "no-fallback-path.mp4"), offline: true }, unsupportedMp4Chrome("startVideoServer").parts),
    error => error.code === "unsupported" && /cannot save an MP4/.test(error.message),
  );
  delete process.env.TOOLDRAWER_CHROME_PATH;

  // Native-only preflight and preview options route directly to FFmpeg.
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
});

test("reframe-video falls back to FFmpeg on Chrome launch or MP4-encode failure and respects explicit engine", async t => {
  const support = await nativeSupport();
  if (!support.ffprobe || !support.h264 || !support.aac) return t.skip("needs FFmpeg with libx264/AAC and ffprobe");
  const { dir, inputPath, analysisPath } = await makeClip(t);
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: undefined, TOOLDRAWER_CHROME_PATH: undefined });

  // Fit mode falls back to FFmpeg on both launch failure and post-launch not_supported.
  const fitLaunch = await reframeVideo(
    { inputPath, mode: "fit", outputPath: join(dir, "fit-fallback-launch.mp4"), offline: true },
    unlaunchableChrome(),
  );
  assert.equal(fitLaunch.layout, "fit");
  assert.equal((await readFile(fitLaunch.path)).toString("ascii", 4, 8), "ftyp");

  const fitNoMp4 = unsupportedMp4Chrome("startReframeServer");
  const fitNotSupported = await reframeVideo(
    { inputPath, mode: "fit", outputPath: join(dir, "fit-fallback-not-supported.mp4"), offline: true },
    fitNoMp4.parts,
  );
  assert.equal(fitNotSupported.layout, "fit");
  assert.equal(fitNoMp4.seen.evaluated, 1);
  assert.deepEqual([fitNoMp4.seen.closed, fitNoMp4.seen.serverClosed], [1, 1]);

  // Explicit TOOLDRAWER_VIDEO_ENGINE=chrome or TOOLDRAWER_CHROME_PATH disables fallback on not_supported.
  process.env.TOOLDRAWER_VIDEO_ENGINE = "chrome";
  await assert.rejects(
    reframeVideo({ inputPath, mode: "fit", outputPath: join(dir, "fit-no-fallback.mp4"), offline: true }, unsupportedMp4Chrome("startReframeServer").parts),
    error => error.code === "unsupported" && /cannot save an MP4/.test(error.message),
  );
  delete process.env.TOOLDRAWER_VIDEO_ENGINE;
  process.env.TOOLDRAWER_CHROME_PATH = join(dir, "custom-chrome");
  await assert.rejects(
    reframeVideo({ inputPath, mode: "fit", outputPath: join(dir, "fit-no-fallback-path.mp4"), offline: true }, unsupportedMp4Chrome("startReframeServer").parts),
    error => error.code === "unsupported" && /cannot save an MP4/.test(error.message),
  );
  delete process.env.TOOLDRAWER_CHROME_PATH;

  if (!support.speakerTracking) return;

  // Auto mode with analysisIn falls back on launch failure and post-launch not_supported.
  const autoLaunch = await reframeVideo(
    { inputPath, analysisIn: analysisPath, outputPath: join(dir, "auto-fallback-launch.mp4"), offline: true },
    unlaunchableChrome(),
  );
  assert.equal(autoLaunch.engine, "ffmpeg");
  assert.equal(autoLaunch.layout, "follow");

  const autoNoMp4 = unsupportedMp4Chrome("startReframeServer");
  const autoNotSupported = await reframeVideo(
    { inputPath, analysisIn: analysisPath, outputPath: join(dir, "auto-fallback-not-supported.mp4"), offline: true },
    autoNoMp4.parts,
  );
  assert.equal(autoNotSupported.engine, "ffmpeg");
  assert.equal(autoNotSupported.layout, "follow");
  assert.deepEqual([autoNoMp4.seen.closed, autoNoMp4.seen.serverClosed], [1, 1]);

  // Explicit TOOLDRAWER_VIDEO_ENGINE=ffmpeg runs native FFmpeg directly.
  process.env.TOOLDRAWER_VIDEO_ENGINE = "ffmpeg";
  const native = await reframeVideo({ inputPath, analysisIn: analysisPath, outputPath: join(dir, "ffmpeg.mp4"), offline: true });
  assert.equal(native.engine, "ffmpeg");
  assert.equal(native.layout, "follow");
});

test("default Chrome burns supplied captions into video-only MP4 without adding sound", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const dir = await scratch(t);
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "chrome", TOOLDRAWER_CHROME_PATH: undefined, TOOLDRAWER_CACHE_DIR: dir });
  const browser = await checkVideoSupport({ tool: "edit-video" });
  if (browser.chrome !== "ready") return t.skip(`needs Chrome with H.264/AAC encoding (got ${browser.chrome})`);
  delete process.env.TOOLDRAWER_VIDEO_ENGINE;

  const inputPath = join(dir, "video-only.mp4"), wordsPath = join(dir, "words.json");
  const example = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  await run("ffmpeg", ["-v", "error", "-i", example, "-map", "0:v", "-c", "copy", inputPath]);
  await writeFile(wordsPath, JSON.stringify([{ text: "Good", start: 1, end: 1.5 }, { text: "morning!", start: 1.5, end: 2 }]));
  const options = { inputPath, offline: true, cache: false };
  const dry = await addCaptions({ ...options, wordsPath, dryRun: true });
  assert.equal(dry.dryRun, true);
  const result = await addCaptions({ ...options, wordsPath, outputPath: join(dir, "captioned.mp4") });
  assert.equal(result.engine, "chrome");
  assert.equal(result.wordCount, 2);
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", result.path]);
  const { streams } = JSON.parse(stdout);
  assert.deepEqual(streams.map(s => s.codec_type), ["video"]);
  assert.ok(Math.abs(Number(streams[0].duration) - 4.75) < 0.05);

  async function frame(path, time) {
    const { stdout } = await run("ffmpeg", ["-v", "error", "-ss", String(time), "-i", path,
      "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"], { encoding: "buffer" });
    assert.equal(stdout.length, 800 * 450);
    return stdout;
  }
  for (const time of [0.5, 1.25, 1.75, 2.5]) {
    const source = await frame(inputPath, time), saved = await frame(result.path, time);
    const changed = saved.reduce((n, value, i) => n + (Math.abs(value - source[i]) > 80), 0);
    assert.ok(time > 1 && time < 2 ? changed > 200 : changed < 100, `${changed} pixels changed at ${time}s`);
  }
  await assert.rejects(addCaptions({ ...options, outputPath: join(dir, "missing.mp4") }),
    error => error.code === "invalid_input" && error.errCode === "empty_input" && /no sound/.test(error.message));
});

test("default Chrome add-captions keeps receipt fields, split auto-placement, word cache and pre-launch validation", async t => {
  const support = await nativeSupport();
  if (!support.ffprobe || !support.h264 || !support.aac) return t.skip("needs FFmpeg with libx264/AAC and ffprobe to build the clip");
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "chrome", TOOLDRAWER_CHROME_PATH: undefined });
  const browser = await checkVideoSupport({ tool: "edit-video" });
  if (browser.chrome !== "ready") return t.skip(`needs Chrome with H.264/AAC encoding (got ${browser.chrome})`);

  const { dir, inputPath, wordsPath } = await makeClip(t);
  const splitPath = await makeSplitPortraitClip(dir);
  const cacheDir = join(dir, "cache");
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: undefined, TOOLDRAWER_CHROME_PATH: undefined, TOOLDRAWER_CACHE_DIR: cacheDir });

  // 1. Pre-launch validation rejects out-of-range wordsPath before Chrome is launched.
  const badWordsPath = join(dir, "bad-words.json");
  await writeFile(badWordsPath, JSON.stringify([{ text: "Late", start: 0.05, end: 50 }]));
  process.env.TOOLDRAWER_CHROME_PATH = join(dir, "missing-chrome");
  await assert.rejects(
    addCaptions({ inputPath, wordsPath: badWordsPath, outputPath: join(dir, "bad.mp4"), offline: true }),
    error => error.code === "invalid_input" && /ordered timed words/.test(error.message),
  );
  delete process.env.TOOLDRAWER_CHROME_PATH;

  // 2. Default Chrome path renders captions with full receipt fields and auto-detects split-screen divider.
  const splitOut = join(dir, "split-chrome.mp4");
  const captioned = await addCaptions({ inputPath: splitPath, wordsPath, outputPath: splitOut, offline: true });
  assert.equal(captioned.engine, "chrome");
  assert.equal(captioned.width, 180);
  assert.equal(captioned.height, 320);
  assert.equal(captioned.analysisCached, false);
  assert.equal(captioned.wordCount, 2);
  const receipt = receiptFor("add-captions", captioned);
  assert.equal(receipt.engine, "chrome");
  assert.equal(receipt.width, 180);
  assert.equal(receipt.height, 320);
  assert.equal(receipt.analysisCached, false);
  assert.equal((await readFile(splitOut)).toString("ascii", 4, 8), "ftyp");

  // Captions must be centered on the split divider (rows 135..185), not over the bottom speaker (rows 205..319).
  const { stdout: frame } = await run("ffmpeg", [
    "-v", "error", "-ss", "0.2", "-i", splitOut,
    "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-",
  ], { encoding: "buffer" });
  assert.ok(frame.subarray(135 * 180, 185 * 180).some(v => v > 180), "expected caption pixels near the split seam");
  assert.ok(frame.subarray(205 * 180).every(v => v < 160), "expected bottom panel to stay clear of captions");

  // 3. Word-timing cache is reused on default Chrome path when cache=true and bypassed when cache=false.
  const key = await captionFileKey(splitPath);
  await writeCachedCaptionWords(key, WORDS);
  const cachedRun = await addCaptions({ inputPath: splitPath, outputPath: join(dir, "cached-chrome.mp4"), offline: true });
  assert.equal(cachedRun.engine, "chrome");
  assert.equal(cachedRun.analysisCached, true);
  assert.equal(cachedRun.wordCount, 2);
  assert.equal(cachedRun.width, 180);
  assert.equal(cachedRun.height, 320);

  // Keep the offline test isolated from models left by browser QA.
  withEnv(t, { QA_MODEL_DIR: join(dir, "empty-qa-models") });
  // With cache: false (--no-cache) and offline: true (no speech models in cacheDir), cache must be ignored.
  await assert.rejects(
    addCaptions({ inputPath: splitPath, cache: false, outputPath: join(dir, "nocache-chrome.mp4"), offline: true }),
    error => error.code === "network_error",
  );
});

test("default Chrome reframe-video succeeds end-to-end", async t => {
  const support = await nativeSupport();
  if (!support.ffprobe || !support.h264 || !support.aac) return t.skip("needs FFmpeg with libx264/AAC and ffprobe to build the clip");
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: "chrome", TOOLDRAWER_CHROME_PATH: undefined });
  const browser = await checkVideoSupport({ tool: "reframe-video" });
  if (browser.chrome !== "ready") return t.skip(`needs Chrome with H.264/AAC encoding (got ${browser.chrome})`);

  const { dir, inputPath, analysisPath } = await makeClip(t);
  withEnv(t, { TOOLDRAWER_VIDEO_ENGINE: undefined, TOOLDRAWER_CHROME_PATH: undefined });

  const out = join(dir, "reframe-chrome.mp4");
  const result = await reframeVideo({ inputPath, analysisIn: analysisPath, outputPath: out, offline: true });
  assert.equal(result.layout, "follow");
  assert.equal(result.width, 720);
  assert.equal(result.height, 1280);
  assert.equal(result.analysisCached, true);
  assert.equal((await readFile(out)).toString("ascii", 4, 8), "ftyp");
});
