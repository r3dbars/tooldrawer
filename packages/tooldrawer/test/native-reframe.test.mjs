import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { nativeSupport } from "../src/core/native-support.mjs";
import { pictureLead, scoringWindow } from "../src/core/reframe-clock.mjs";
import { computeAnalysisKey, encodeCacheEnvelope, videoSource, writeExternalAnalysis } from "../src/core/reframe-analysis-cache.mjs";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));

test("pictureLead is the delay of pictures after sound, never negative", () => {
  assert.equal(pictureLead(0, 0, 0), 0);
  assert.equal(pictureLead(0.917, 0, 0), 0.917);
  assert.equal(pictureLead(0.12, 0, 0), 0.12);
  assert.equal(pictureLead(0.009, 0, 0), 0.009);
  assert.equal(pictureLead(0, 0.5, 0), 0);
  assert.equal(pictureLead(1.25, 0.25, 0.25), 1);
  assert.equal(pictureLead(-1, 0, 0), 0);
  assert.equal(pictureLead(undefined, undefined, 0), 0);
});

test("scoringWindow decodes a 1s preroll on the 25 Hz grid", () => {
  const start = scoringWindow(0, 10);
  assert.equal(start.lead, 0);
  assert.equal(start.end, 10);
  assert.equal(start.filter, "fps=25:start_time=0,trim=start_frame=0:end_frame=10,setpts=PTS-STARTPTS");
  assert.deepEqual(["-ss", String(start.seekSeconds), "-t", String(start.durationSeconds)], ["-ss", "0", "-t", "0.44"]);
  const delayed = scoringWindow(21, 10);
  assert.equal(delayed.lead, 21);
  assert.equal(delayed.seekSeconds, 0);
  const later = scoringWindow(51, 10);
  assert.equal(later.lead, 25);
  assert.equal(later.seekSeconds, (51 - 25) / 25);
  assert.equal(later.filter, "fps=25:start_time=0,trim=start_frame=25:end_frame=35,setpts=PTS-STARTPTS");
});

test("native reframe switches from left to right in the saved video with Chrome disabled", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("needs FFmpeg with libx264, ffprobe, canvas, and npm run build:video-cli");
  if (!existsSync(new URL("../src/video-runtime/reframe-native.js", import.meta.url))) return t.skip("needs npm run build:video-cli first");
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
  if (!(await nativeSupport()).speakerTracking) return t.skip("needs FFmpeg with libx264, ffprobe, canvas, and npm run build:video-cli");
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

test("native framing measures delayed pictures from the start of playback", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("needs FFmpeg with libx264, ffprobe, canvas, and npm run build:video-cli");
  const { inspectVideo } = await import("../src/core/native-reframe.mjs");
  const dir = await mkdtemp(join(tmpdir(), "reframe-clock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const speech = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  const env = { ...process.env, TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" };
  const ffmpeg = (...args) => run("ffmpeg", ["-v", "error", ...args]);
  const check = async (input, expected, lead, oldDuration) => {
    const { video } = await inspectVideo(input, t.signal);
    assert.ok(Math.abs(video.duration - expected) < 0.000002, String(video.duration));
    assert.ok(Math.abs(video.pictureStart - lead) < 0.000002, String(video.pictureStart));
    const file = input + ".json", output = input + ".out.mp4";
    const source = await videoSource(input);
    const save = duration => writeExternalAnalysis(file, { width: video.width, height: video.height, duration,
      shots: [{ id: 0, start: 0, end: duration }], tracks: [] }, source, { overwrite: true });
    const cli = (...flags) => run(process.execPath, [bin, "reframe-video", input, "--offline", "--json", "--full",
      "--analysis-in", file, ...flags], { env });
    if (lead) {
      await save(video.duration - lead);
      await assert.rejects(cli("--analyze-only"), e => e.code === 2 && /misses speech/.test(e.stdout));
    }
    if (oldDuration) {
      await save(oldDuration);
      const copy = input + ".copy.json";
      await writeFile(copy, "keep");
      for (const PATH of [process.env.PATH, dir]) {
        await assert.rejects(run(process.execPath, [bin, "reframe-video", input, "--offline", "--json", "--analyze-only",
          "--analysis-in", file, "--analysis-out", copy, "--overwrite"], { env: { ...env, PATH } }),
          e => e.code === 2 && /does not match/.test(e.stdout));
        assert.equal(await readFile(copy, "utf8"), "keep");
      }
    }
    await save(video.duration);
    assert.equal(JSON.parse((await cli("--analyze-only")).stdout).analysisCached, true);
    assert.equal(JSON.parse((await cli("-o", output)).stdout).engine, "ffmpeg");
    const { frames } = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_frames",
      "-show_entries", "frame=pts_time,duration_time", "-of", "json", output])).stdout);
    assert.ok(Math.abs(Number(frames[0].pts_time) - lead) < 0.000002);
    const last = frames.at(-1);
    assert.ok(Math.abs(Number(last.pts_time) + Number(last.duration_time) - expected) <= 1 / video.fps);
  };
  const fixture = async (name, filter, delay, offset, timescale, webm = false) => {
    const base = join(dir, "base-" + name), input = join(dir, name);
    const times = webm ? [] : ["-movie_timescale", String(timescale), "-video_track_timescale", "24000"];
    await ffmpeg("-f", "lavfi", "-i", "testsrc2=s=160x90:r=60:d=1.2", "-i", speech, "-map", "0:v", "-map", "1:a",
      "-t", "1.2", "-vf", filter, "-fps_mode", "passthrough", "-c:v", webm ? "libvpx" : "libx264",
      "-threads", "1", "-c:a", webm ? "libopus" : "aac", "-ar", webm ? "48000" : "44100", ...times, base);
    await ffmpeg("-itsoffset", String(offset + delay), "-i", base, "-itsoffset", String(offset), "-i", base,
      "-map", "0:v", "-map", "1:a", "-c", "copy", ...times, input);
    return input;
  };
  await t.test("5 to 60 fps MP4 counts a delayed start once", async () => {
    const input = await fixture("mixed.mp4", "select='if(lt(t,0.6),not(mod(n,12)),1)'", 0.21, 0, 1000000);
    await check(input, 1.41, 0.21, 1.62);
  });
  await t.test("a nonzero WebM origin is outside the playback span", async t => {
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-encoders"]);
    if (!/\blibvpx\b/.test(stdout) || !/\blibopus\b/.test(stdout)) return t.skip("needs libvpx and libopus in this FFmpeg build");
    await check(await fixture("origin.webm", "fps=25", 0.089, 0.33, 1000, true), 1.289, 0.089, 1.619);
  });
  await t.test("a fractional movie tick may be absent on the native clock", async () => {
    const input = await fixture("edit.mp4", "fps=24000/1001", 0.0005, 0, 1000);
    await check(input, 29 * 1001 / 24000, 0);
  });
  await t.test("a real half millisecond lead still invalidates a short plan", async () => {
    const input = await fixture("lead.mp4", "fps=24000/1001", 0.0005, 0, 1000000);
    await check(input, 29 * 1001 / 24000 + 0.0005, 0.0005);
  });
});

test("a saved vertical video keeps a flash and a beep together, and real delays stay", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("needs FFmpeg with libx264, ffprobe, canvas, and npm run build:video-cli");
  const { stdout: encoders } = await run("ffmpeg", ["-hide_banner", "-encoders"]);
  if (!/\blibvpx\b/.test(encoders) || !/\blibopus\b/.test(encoders)) return t.skip("needs libvpx and libopus in this FFmpeg build");
  const { inspectVideo } = await import("../src/core/native-reframe.mjs");
  const dir = await mkdtemp(join(tmpdir(), "reframe-sync-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = (...args) => run("ffmpeg", ["-v", "error", ...args], { encoding: "buffer", maxBuffer: 64 << 20 });
  // Each starts one track late on a clock that does not start at zero. The flash and the beep are one moment.
  // The sound before the beep is recorded silence, and must stay as long as it is.
  // In the last one the sound plays on for 250 ms after the last picture, with a tone up to its end.
  for (const [name, picture, sound, soundEnd] of [["sound first", 0.089, 0, 2], ["picture first", 0, 0.25, 2],
    ["sound outlasts the picture", 0, 0.25, 2.25]]) await t.test(name, async t => {
    const tail = soundEnd > picture + 2;
    const file = end => join(dir, name + end), input = file(".webm"), output = file(".mp4"), flashAt = picture + 1;
    await ffmpeg("-f", "lavfi", "-i", "color=black:s=160x90:r=25:d=2,drawbox=color=white:t=fill:enable='between(t,1,1.19)'",
      "-f", "lavfi", "-i", `aevalsrc='0.6*sin(2*PI*1000*t)*(between(t,${flashAt - sound},${flashAt - sound + 0.2})${tail ? `+gte(t,${2.05 - sound})` : ""})':s=48000:d=${soundEnd - sound}`,
      "-c:v", "libvpx", "-c:a", "libopus", file("-base.webm"));
    await ffmpeg("-itsoffset", String(0.33 + picture), "-i", file("-base.webm"), "-itsoffset", String(0.33 + sound), "-i", file("-base.webm"),
      "-map", "0:v", "-map", "1:a", "-c", "copy", input);
    const { video } = await inspectVideo(input, t.signal);
    assert.ok(Math.abs(video.pictureStart - picture) < 0.000002, String(video.pictureStart));
    await writeExternalAnalysis(file(".json"), { width: video.width, height: video.height, duration: video.duration,
      shots: [{ id: 0, start: 0, end: video.duration }], tracks: [] }, await videoSource(input), { overwrite: true });
    const cli = async (...args) => JSON.parse((await run(process.execPath, [bin, "reframe-video", input, "--offline", "--json", "--full",
      "--analysis-in", file(".json"), ...args], { env: { ...process.env, TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" } })).stdout);
    // Without a new video, the length is the original's: where its header says it ends, less where it really starts.
    const probe = async (...args) => JSON.parse((await run("ffprobe", ["-v", "error", ...args, "-of", "json", input])).stdout);
    const { format } = await probe("-show_entries", "format=duration");
    const firsts = await Promise.all(["v:0", "a:0"].map(async stream =>
      Number((await probe("-select_streams", stream, "-read_intervals", "%+#4", "-show_entries", "frame=pts_time")).frames[0].pts_time)));
    const planned = await cli("--analyze-only");
    assert.ok(Math.abs(planned.durationSec - (Number(format.duration) - Math.min(...firsts))) < 0.001, `plan says ${planned.durationSec}`);
    assert.equal(existsSync(output), false);
    const plan = await readFile(file(".json"));
    const receipt = await cli("-o", output);
    assert.deepEqual(await readFile(file(".json")), plan);
    const times = async stream => JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", stream, "-show_entries",
      "frame=pts_time", "-of", "json", output])).stdout).frames.map(frame => Number(frame.pts_time));
    const { stdout: gray } = await ffmpeg("-i", output, "-map", "0:v", "-fps_mode", "passthrough", "-vf", "scale=8:8,format=gray", "-f", "rawvideo", "-");
    const { stdout: raw } = await ffmpeg("-i", output, "-map", "0:a", "-ac", "1", "-ar", "48000", "-f", "f32le", "-");
    const pictures = await times("v:0");
    const blocks = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries",
      "frame=pts_time,nb_samples", "-of", "json", output])).stdout).frames.map(f => ({ at: Number(f.pts_time), samples: Number(f.nb_samples) }));
    const soundStart = blocks[0].at;
    const pcm = new Float32Array(new Uint8Array(raw).buffer), loud = v => Math.abs(v) > 0.1;
    const lit = pictures.findIndex((_, i) => gray[i * 64 + 36] > 128), heard = pcm.findIndex(loud);
    assert.ok(lit >= 0 && heard >= 0, "the flash and the beep are both there");
    // Counting samples only tells the time if none are missing. Each block must start where the last one ended.
    let counted = 0;
    for (const { at, samples } of blocks) {
      assert.ok(Math.abs(at - soundStart - counted / 48000) < 1.5 / 48000, `a gap or overlap in the sound at ${at}`);
      counted += samples;
    }
    assert.equal(pcm.length, counted, "every sample that was timed was decoded");
    for (let i = 1; i < pictures.length; i++) {
      assert.ok(Math.abs(pictures[i] - pictures[i - 1] - 0.04) < 0.000002, `a gap in the picture at ${pictures[i]}`);
    }
    const flash = pictures[lit], beep = soundStart + heard / 48000;
    assert.equal(pictures.length, 50);
    assert.ok(Math.abs(pictures[0] - picture) < 0.000002, "first picture at " + pictures[0]);
    // AAC opens with one packet that only prepares the decoder. The real sound starts where that packet ends.
    const { packets, streams } = JSON.parse((await run("ffprobe", ["-v", "error", "-show_entries",
      "packet=codec_type,pts_time,duration_time:stream=codec_type,start_time,duration", "-of", "json", output])).stdout);
    const opening = packets.find(p => p.codec_type === "audio"), soundAt = Number(opening.pts_time) + Number(opening.duration_time);
    assert.ok(Math.abs(soundAt - sound) < 0.0002, "sound starts at " + soundAt);
    const ends = Object.fromEntries(streams.map(s => [s.codec_type, Number(s.start_time) + Number(s.duration)]));
    assert.ok(Math.abs(ends.video - picture - 2) < 0.001, "picture ends at " + ends.video);
    assert.ok(Math.abs(ends.audio - soundEnd) < 0.001, "sound ends at " + ends.audio);
    // With one, it is how long that video plays, to the end of its longer track.
    assert.ok(Math.abs(receipt.durationSec - Math.max(ends.video, ends.audio)) < 0.001, `receipt says ${receipt.durationSec}`);
    assert.ok(Math.abs(receipt.durationSec - Math.max(picture + 2, soundEnd)) < 0.001, `receipt says ${receipt.durationSec}`);
    if (tail) {
      const at = time => Math.round((time - soundStart) * 48000);
      assert.ok(!pcm.subarray(at(1.3), at(2.04)).some(loud), "quiet before the closing tone");
      for (let time = 2.06; time < 2.24; time += 0.01) assert.ok(pcm.subarray(at(time), at(time + 0.005)).some(loud), "closing tone at " + time);
      const last = soundStart + pcm.findLastIndex(loud) / 48000;
      assert.ok(Math.abs(last - soundEnd) < 0.002, "closing tone ends at " + last);
    }
    assert.ok(Math.abs(flash - flashAt) < 0.000002, "flash at " + flash);
    // One track corrected without the other would move these 7 ms apart.
    assert.ok(Math.abs(beep - flash) < 0.0002, `beep ${beep}, flash ${flash}`);
  });
});

test("a WebM cut short is still refused when its length says there is more", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("needs FFmpeg with libx264, ffprobe, canvas, and npm run build:video-cli");
  const { stdout: encoders } = await run("ffmpeg", ["-hide_banner", "-encoders"]);
  if (!/\blibvpx\b/.test(encoders) || !/\blibopus\b/.test(encoders)) return t.skip("needs libvpx and libopus in this FFmpeg build");
  const { inspectVideo, pictureWhole } = await import("../src/core/native-reframe.mjs");
  const dir = await mkdtemp(join(tmpdir(), "reframe-cut-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const whole = join(dir, "whole.webm"), input = join(dir, "cut.webm"), plan = join(dir, "cut.json"), output = join(dir, "cut.mp4");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=25:d=4", "-f", "lavfi", "-i", "sine=d=4",
    "-c:v", "libvpx", "-g", "10", "-c:a", "libopus", "-cluster_time_limit", "500", whole]);
  // A picture that stops early, and a length neither track reaches, are both damage. Neither is a long sound track.
  const full = { ...(await inspectVideo(whole, t.signal)).video }, check = (video, end) => pictureWhole(whole, video, end, 0.15, t.signal);
  assert.equal(await check(full, 4), true);
  assert.equal(await check(full, 2), false);
  assert.equal(await check({ ...full, duration: 6 }, 4), false);
  const bytes = await readFile(whole);
  await writeFile(input, bytes.subarray(0, Math.floor(bytes.length / 2)));
  const { video } = await inspectVideo(input, t.signal);
  assert.ok(video.duration > 3.9, "the header still promises 4 s, not " + video.duration);
  await writeExternalAnalysis(plan, { width: video.width, height: video.height, duration: video.duration,
    shots: [{ id: 0, start: 0, end: video.duration }], tracks: [] }, await videoSource(input), { overwrite: true });
  await assert.rejects(run(process.execPath, [bin, "reframe-video", input, "--offline", "--json", "--analysis-in", plan, "-o", output],
    { env: { ...process.env, TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" } }), e => e.code === 2 && /The end of this video is missing/.test(e.stdout));
  assert.equal(existsSync(output), false);
});

test("speaker scoring windows start on the same frames as uninterrupted 25 Hz decoding", async t => {
  if (!(await nativeSupport()).speakerTracking) return t.skip("needs FFmpeg with libx264, ffprobe, canvas, and npm run build:video-cli");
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
    return t.skip("needs npm run build:video-cli and cached reframe-video models; run npm run models -- --cache first");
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

test("only fresh FFmpeg analysis reports a native Reframe session", async t => {
  const inputPath = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  if (!existsSync(inputPath) || !(await nativeSupport()).speakerTracking)
    return t.skip("needs the example video, FFmpeg and npm run build:video-cli");
  const { findCachedOrigin } = await import("../src/core/origin-assets.mjs");
  const { reframeModels } = await import("../src/core/reframe-assets.mjs");
  const { RUNTIMES, modelIdentity } = await import("../src/core/model-identity.mjs");
  const { measure } = await import("../src/core/diagnostics.mjs");
  const { reframeVideo } = await import("../src/tools/reframe-video.mjs");
  const dir = await mkdtemp(join(tmpdir(), "td-reframe-runtime-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const model of await reframeModels()) {
    const hit = await findCachedOrigin("reframe-video", model);
    if (!hit) return t.skip("needs cached reframe models");
    await copyFile(hit.path, join(dir, model.sha256 + ".bin"), constants.COPYFILE_FICLONE);
  }
  const prior = process.env;
  process.env = { ...prior, TOOLDRAWER_CACHE_DIR: dir, QA_MODEL_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg",
    TOOLDRAWER_DIAGNOSTICS: "audit", DO_NOT_TRACK: "" };
  t.after(() => { process.env = prior; });
  const reports = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://tooldrawer.app/api/local-events");
    assert.equal(new Headers(init.headers).get("x-tooldrawer-probe"), "audit");
    reports.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  });
  const analyze = () => measure("reframe-video", "0.12.0", null, false,
    () => reframeVideo({ inputPath, analyzeOnly: true }));
  const fresh = await analyze(), cached = await analyze();
  assert.equal(fresh.engine, "ffmpeg");
  assert.equal(fresh.analysisCached, false);
  assert.equal(cached.analysisCached, true);
  assert.deepEqual(cached.scenes, fresh.scenes);
  assert.equal(reports.length, 2);
  const browser = modelIdentity("dfine-nano-coco-ONNX", "onnx/model.onnx", "cache");
  assert.equal(browser.runtime, RUNTIMES.videoChecks);
  assert.deepEqual(reports.map(r => [r.model_rev, r.model_variant, r.runtime]), [
    [browser.model_rev, browser.model_variant, RUNTIMES.onnx],
    [undefined, undefined, undefined],
  ]);
});
