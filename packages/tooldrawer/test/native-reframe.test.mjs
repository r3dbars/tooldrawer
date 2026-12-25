import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { nativeSupport } from "../src/core/native-support.mjs";
import { computeAnalysisKey, encodeCacheEnvelope, videoSource, writeExternalAnalysis } from "../src/core/reframe-analysis-cache.mjs";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));

test("native reframe switches from left to right in the saved video with Chrome disabled", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("Requires FFmpeg, ffprobe and canvas");
  if (!existsSync(new URL("../src/video-runtime/reframe-native.js", import.meta.url))) return t.skip("Build the CLI video runtime first");
  const dir = await mkdtemp(join(tmpdir(), "native-reframe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "two speakers.mp4"), data = join(dir, "analysis.json"), output = join(dir, "follow.mp4");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "color=red:s=640x360:r=5:d=8,drawbox=x=320:y=0:w=320:h=360:color=blue:t=fill", "-c:v", "libx264", input]);
  const analysis = {
    width: 640, height: 360, fps: 5, duration: 8, shots: [{ id: 0, start: 0, end: 8 }],
    audio: { hop: 0.04, vad: Array(200).fill(0.95) }, speakerChecked: true,
    tracks: [160, 480].map((x, side) => ({
      id: "p" + side, shot: 0, kind: "person", score: 0.95,
      frames: Array.from({ length: 200 }, (_, i) => ({
        t: i / 25, faceBox: { x: x - 30, y: 80, w: 60, h: 75 },
        personBox: { x: x - 90, y: 60, w: 180, h: 300 },
        asdScore: Number(i >= 100) === side ? 0.95 : 0.03,
      })),
    })),
  };
  await writeExternalAnalysis(data, analysis, await videoSource(input));
  const render = async (path, ...flags) => {
    const { stdout, stderr } = await run(process.execPath, [bin, "reframe-video", input, "--offline", ...flags,
      "--json", "--full", "-o", path], { env: { ...process.env, TOOLDRAWER_CACHE_DIR: dir,
        TOOLDRAWER_VIDEO_ENGINE: "ffmpeg", TOOLDRAWER_CHROME_PATH: "/missing" } });
    assert.doesNotMatch(stderr, /Mediabunny was loaded twice/i);
    return JSON.parse(stdout);
  };
  const result = await render(output, "--analysis-in", data);
  assert.equal(result.engine, "ffmpeg");
  assert.equal(result.speakerCuts, 1);
  const meta = await computeAnalysisKey(input), folder = join(dir, "reframe-analysis");
  await mkdir(folder);
  await writeFile(join(folder, meta.key + ".json.gz"), encodeCacheEnvelope(analysis, meta));
  const cached = await render(join(dir, "cached.mp4"));
  assert.equal(cached.analysisCached, true);
  assert.equal(cached.sha256, result.sha256);
  const pixel = async (t, path = output) => (await run("ffmpeg", ["-v", "error", "-ss", String(t), "-i", path,
    "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { encoding: "buffer" })).stdout;
  assert.ok((await pixel(1))[0] > 200);
  assert.ok((await pixel(7))[2] > 200);

  await t.test("speech before the first picture preserves audio, frame times and the speaker switch", async () => {
    // Reuse the interview with an offset between frame ticks. The camera
    // must still switch four seconds after the audio starts.
    const speech = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
    const delayed = join(dir, "delayed.mp4"), saved = join(dir, "delayed-follow.mp4");
    await run("ffmpeg", ["-v", "error", "-itsoffset", "0.917", "-i", input, "-i", speech,
      "-map", "0:v", "-map", "1:a", "-c", "copy", delayed]);
    const probe = async path => JSON.parse((await run("ffprobe", ["-v", "error", "-show_entries",
      "stream=start_time,nb_frames:format=duration", "-of", "json", path])).stdout);
    const original = await probe(delayed);
    const duration = Number(original.format.duration);
    assert.ok(Number(original.streams[0].start_time) > 0.9);
    await writeExternalAnalysis(data, { ...analysis, duration, shots: [{ id: 0, start: 0, end: duration }] },
      await videoSource(delayed), { overwrite: true });
    await run(process.execPath, [bin, "reframe-video", delayed, "--offline", "--analysis-in", data,
      "--json", "-o", saved], { env: { ...process.env, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" } });
    const resultVideo = await probe(saved);
    assert.equal(resultVideo.streams[1].start_time, original.streams[1].start_time);
    assert.equal(resultVideo.streams[0].nb_frames, original.streams[0].nb_frames);
    assert.ok(Math.abs(Number(resultVideo.streams[0].start_time) - Number(original.streams[0].start_time)) < 0.001);
    assert.ok(Math.abs(Number(resultVideo.format.duration) - duration) < 0.001);
    const pcm = async path => (await run("ffmpeg", ["-v", "error", "-i", path, "-vn", "-ac", "1",
      "-ar", "16000", "-f", "f32le", "-"], { encoding: "buffer" })).stdout;
    assert.ok((await pcm(saved)).equals(await pcm(delayed)));
    assert.ok((await pixel(3.6, saved))[0] > 200);
    assert.ok((await pixel(4.4, saved))[2] > 200);
  });
});

test("saved framing must include speech before the first picture, even without ffprobe", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("Requires FFmpeg, ffprobe and the CLI video runtime");
  const dir = await mkdtemp(join(tmpdir(), "reframe-reuse-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clip = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  const input = join(dir, "late.mp4"), plan = join(dir, "plan.json"), copy = join(dir, "copy.json"), output = join(dir, "out.mp4");
  const env = { ...process.env, PATH: dir, TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg", TOOLDRAWER_CHROME_PATH: "/missing" };
  const cli = (...args) => run(process.execPath, [bin, "reframe-video", input, "--offline", "--json", "--full",
    "--analysis-out", copy, "--overwrite", ...args], { env });
  for (const delay of ["0.834167", "0.12", "0.009"]) {
    await run("ffmpeg", ["-v", "error", "-y", "-itsoffset", delay, "-i", clip, "-i", clip,
      "-map", "0:v", "-map", "1:a", "-c", "copy", "-movie_timescale", "1000000", input]);
    const { streams: [video] } = JSON.parse((await run("ffprobe", ["-v", "error", "-show_entries",
      "stream=width,height,start_time,duration", "-of", "json", input])).stdout);
    const source = await videoSource(input);
    const save = duration => writeExternalAnalysis(plan, { width: video.width, height: video.height, duration,
      shots: [{ id: 0, start: 0, end: duration }], tracks: [] }, source, { overwrite: true });
    await save(Number(video.duration));
    await writeFile(copy, "keep");
    for (const flags of [["--analyze-only"], ["-o", output]]) {
      await assert.rejects(cli("--analysis-in", plan, ...flags), error => error.code === 2 && JSON.parse(error.stdout).error.code === "invalid_input");
      assert.equal(await readFile(copy, "utf8"), "keep");
      assert.equal(existsSync(output), false);
    }
    if (delay === "0.009") {
      // A short plan even in a current envelope must trigger fresh analysis.
      // With ffprobe hidden, that should fail without overwriting the file.
      const meta = await computeAnalysisKey(input);
      const folder = join(dir, "reframe-analysis"), entry = join(folder, meta.key + ".json.gz");
      await mkdir(folder);
      await writeFile(entry, encodeCacheEnvelope(JSON.parse(await readFile(plan, "utf8")), meta));
      await assert.rejects(cli("--analyze-only"), error => error.code === 4 && /ffprobe/.test(error.stdout));
      assert.equal(existsSync(entry), false);
      assert.equal(await readFile(copy, "utf8"), "keep");
    }
    const duration = Number(video.start_time) + Number(video.duration);
    await save(duration);
    const result = JSON.parse((await cli("--analysis-in", plan, "--analyze-only")).stdout);
    assert.equal(result.analysisCached, true);
    assert.equal(result.durationSec, Number(duration.toFixed(3)));
    assert.deepEqual(await readFile(copy), await readFile(plan));
  }
});

test("speaker scoring windows start on the same frames as uninterrupted 25 Hz decoding", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("Requires FFmpeg, ffprobe and the CLI video runtime");
  const { scoringFrames } = await import("../src/core/native-reframe.mjs");
  const dir = await mkdtemp(join(tmpdir(), "reframe-score-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const picture = join(dir, "picture.mp4"), delayed = join(dir, "delayed.mp4");
  const speech = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30000/1001:d=22",
    "-c:v", "libx264", picture]);
  await run("ffmpeg", ["-v", "error", "-itsoffset", "0.834167", "-i", picture, "-i", speech,
    "-map", "0:v", "-map", "1:a", "-c", "copy", "-movie_timescale", "1000000", delayed]);
  const bytes = 160 * 90 * 4;
  for (const [input, start] of [[picture, 0], [delayed, 21]]) {
    const { stdout } = await run("ffmpeg", ["-v", "error", "-i", input, "-an", "-vf", "fps=25:start_time=0",
      "-pix_fmt", "rgba", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 600 * bytes });
    for (const first of [start, 51, start + 500]) {
      let i = first;
      for await (const frame of scoringFrames(input, 160, 90, first, 10, t.signal)) {
        assert.ok(frame.equals(stdout.subarray(i * bytes, (i + 1) * bytes)), `tick ${i} in window ${first}`);
        i++;
      }
      assert.equal(i, first + 10);
    }
  }
});

test("fresh native analysis works offline on silent footage and can be reused", async t => {
  const { reframeCacheStatus } = await import("../src/core/reframe-assets.mjs");
  if (!(await nativeSupport()).speakerTracking || !(await reframeCacheStatus()).ready)
    return t.skip("Build the CLI and prepare reframe-video models before the offline test");
  const dir = await mkdtemp(join(tmpdir(), "silent-reframe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "silent.mp4"), data = join(dir, "saved.json");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10:d=2", "-c:v", "libx264", input]);
  const reframe = async flags => {
    const { stdout, stderr } = await run(process.execPath, [bin, "reframe-video", input,
      "--json", "--offline", "--full", "--no-analysis-cache", ...flags],
      { env: { ...process.env, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg", TOOLDRAWER_CHROME_PATH: "/missing" } });
    assert.doesNotMatch(stderr, /Mediabunny was loaded twice/i);
    return JSON.parse(stdout);
  };
  const fresh = await reframe(["--analysis-out", data, "-o", join(dir, "fresh.mp4")]);
  assert.equal(fresh.analysisCached, false);
  assert.equal(fresh.engine, "ffmpeg");
  assert.ok(fresh.scenes.length);
  const saved = await reframe(["--analysis-in", data, "--analyze-only"]);
  assert.equal(saved.analysisCached, true);
  assert.deepEqual(saved.scenes, fresh.scenes);
});
