import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { splitScenes } from "../src/core/split-scenes.mjs";
import { subtitleWords } from "../src/core/subtitle-input.mjs";
import { nativeSupport } from "../src/core/native-support.mjs";
import { captionFileKey, captionWords, readCachedCaptionWords, writeCachedCaptionWords } from "../src/core/caption-cache.mjs";
import { clearCache, listCache } from "../src/core/assets.mjs";
import { addCaptions } from "../src/tools/edit-video.mjs";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const words = [{ text: "Good", start: 0.05, end: 0.45 }, { text: "morning!", start: 0.45, end: 0.9 }];
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), "caption-native-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("SRT and WebVTT cues turn into bounded words and reject reversed clocks", () => {
  const expected = [{ text: "Good", start: 1, end: 1.5 }, { text: "morning!", start: 1.5, end: 2 }];
  assert.deepEqual(subtitleWords("1\r\n00:00:01,000 --> 00:00:02,000\r\nGood\r\nmorning!"), expected);
  assert.deepEqual(subtitleWords("WEBVTT\n\n00:01.000 --> 00:02.000 align:center\nGood <i>morning!</i>"), expected);
  assert.throws(() => subtitleWords("00:01.000 --> 00:00.500\nOops"), /ordered/);
});

test("word cache uses audio content, permits opt-out and recovers from damaged entries", async t => {
  const dir = await scratch(t);
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
  });
  let calls = 0;
  const lookup = (n, cache) => captionWords(new Float32Array([n]), 1, async () => {
    calls++;
    return { words };
  }, new AbortController().signal, cache);
  assert.equal((await lookup(1)).analysisCached, false);
  assert.equal((await lookup(1)).analysisCached, true);
  assert.equal(calls, 1);
  assert.equal((await lookup(1, false)).analysisCached, false);
  const file = (await listCache()).files[0].name;
  await writeFile(join(dir, file), "broken");
  assert.equal((await lookup(1)).analysisCached, false);
  assert.equal((await lookup(2)).analysisCached, false);
  assert.equal((await clearCache()).removedFiles, 2);

  // File-keyed cache used by the default Chrome caption path.
  const clip = join(dir, "sample.mp4");
  await writeFile(clip, "video-bytes");
  const key = await captionFileKey(clip);
  assert.equal(await readCachedCaptionWords(key), null);
  await writeCachedCaptionWords(key, words);
  assert.deepEqual(await readCachedCaptionWords(key), words);
  const cachedFile = (await listCache()).files[0].name;
  await writeFile(join(dir, cachedFile), "broken");
  assert.equal(await readCachedCaptionWords(key), null);
  assert.equal((await clearCache()).removedFiles, 1);
});

test("CLI and stdio MCP render reviewed words offline without Chrome or speech models", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const dir = await scratch(t);
  const inputPath = join(dir, "short clip.mp4"), wordsPath = join(dir, "words.json"), layoutPath = join(dir, "layout.json");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=180x320:r=24:d=1",
    "-i", fileURLToPath(new URL("../../../public/examples/jfk.wav", import.meta.url)),
    "-t", "1", "-c:v", "libx264", "-c:a", "aac", inputPath]);
  await writeFile(wordsPath, JSON.stringify({ version: 1, words }));
  await writeFile(layoutPath, JSON.stringify([{ start: 0, end: 1, layout: "split" }]));
  const env = { PATH: process.env.PATH, TMPDIR: dir, TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" };
  const dry = await run(process.execPath, [bin, "add-captions", inputPath, "--dry-run", "--json", "--offline"], { env });
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.needsRecognition, true);
  await assert.rejects(readFile(plan.plannedOutput), { code: "ENOENT" });
  const config = join(dir, "style.json");
  await writeFile(config, JSON.stringify({ position: "top", maxWords: 2 }));
  const { stdout, stderr } = await run(process.execPath, [bin, "add-captions", inputPath, "--transcript", wordsPath,
    "--layout-file", layoutPath, "--config", config, "--position", "auto", "--json", "--progress-json", "--offline"], { env });
  const receipt = JSON.parse(stdout);
  assert.equal(receipt.engine, "ffmpeg");
  assert.equal(receipt.wordCount, 2);
  assert.equal(receipt.words, undefined);
  assert.equal(stderr.trim().split("\n").map(x => JSON.parse(x)).at(-1).progress, 1);
  const { stdout: frame } = await run("ffmpeg", ["-v", "error", "-ss", "0.2", "-i", receipt.path,
    "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"], { encoding: "buffer" });
  assert.ok(frame.subarray(135 * 180, 185 * 180).some(v => v > 180));
  assert.ok(frame.subarray(205 * 180).every(v => v < 40));
  const audioHash = async path => (await run("ffmpeg", ["-v", "error", "-i", path, "-map", "0:a", "-c", "copy", "-f", "hash", "-"])).stdout;
  assert.equal(await audioHash(receipt.path), await audioHash(inputPath));
  for (const style of ["classic", "stack", "editorial", "solo"]) {
    const rendered = await addCaptions({ inputPath, wordsPath, offline: true, style, maxWords: 2,
      previewStart: 0.2, previewDuration: 0.5, outputPath: join(dir, style + ".mp4") });
    assert.ok(Math.abs(rendered.durationSec - 0.5) < 0.1, style);
  }
  const client = new Client({ name: "local-caption-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env }));
  t.after(() => client.close());
  const outputPath = join(dir, "review.mp4");
  const response = await client.callTool({ name: "add_captions", arguments: { inputPath, wordsPath, outputPath,
    offline: true, full: true, style: "karaoke", position: "top" } });
  assert.ok(!response.isError, JSON.stringify(response.content));
  assert.deepEqual(response.structuredContent.words, words);
  assert.equal((await readFile(outputPath)).toString("ascii", 4, 8), "ftyp");
  await writeFile(wordsPath, JSON.stringify([{ ...words[0], end: 50 }]));
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, outputPath, overwrite: true }),
    error => error.code === "invalid_input" && /ordered timed words/.test(error.message),
  );
  assert.equal((await readFile(outputPath)).length, response.structuredContent.bytes);
});

test("the divider must persist with picture above and below it", () => {
  const clip = Buffer.alloc(512 * 15, 90);
  for (const n of [0, 3, 4, 5, 6]) clip.fill(13, n * 512 + 128, n * 512 + 384);
  clip.fill(0, 10 * 512);
  assert.deepEqual(splitScenes(clip, 1.5), [{ layout: "split", start: 0.3, end: 0.7 }]);
});

test("video subtitles, cached words and vertical exports keep late sound on the picture clock", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const { decodeAudioToMono } = await import("../src/core/audio.mjs");
  const { videoPcm } = await import("../src/core/local-video.mjs");
  const { transcribe } = await import("../src/tools/transcribe.mjs");
  const { reframeVideo } = await import("../src/tools/reframe-video.mjs");
  const dir = await scratch(t);
  const settings = { TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const onset = pcm => {
    const sample = pcm.findIndex(x => Math.abs(x) > 0.025);
    assert.ok(sample >= 0);
    return sample / 16000;
  };
  for (const delay of [0, 1]) {
    const inputPath = join(dir, delay + ".mp4");
    await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=10:d=3",
      "-itsoffset", String(delay), "-f", "lavfi", "-i", "anoisesrc=d=2:r=48000:seed=17:a=0.2",
      "-c:v", "libx264", "-c:a", "aac", inputPath]);
    const pcm = await videoPcm(inputPath);
    assert.ok(Math.abs(onset(pcm) - delay) < 0.04);
    assert.ok(Math.abs(pcm.length / 16000 - (2 + delay)) < 0.04);
    if (!delay) {
      const { stdout } = await run("ffmpeg", ["-v", "error", "-i", inputPath, "-vn", "-ac", "1",
        "-ar", "16000", "-f", "f32le", "-"], { encoding: "buffer" });
      assert.deepEqual(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), stdout);
    }

    // Stand in only for recognition. Both tools must hit this same PCM-keyed entry.
    const timed = words.map(w => ({ ...w, start: w.start + delay, end: w.end + delay }));
    const seeded = await captionWords(pcm, 3, async () => ({ words: timed }), new AbortController().signal);
    assert.equal(seeded.analysisCached, false);
    const options = { inputPath, offline: true };
    const transcript = await transcribe({ ...options, wordTimestamps: true });
    const captions = await addCaptions({ ...options, full: true });
    for (const result of [transcript, captions]) {
      assert.equal(result.analysisCached, true);
      assert.deepEqual(result.words, timed);
    }
    const streamed = await decodeAudioToMono(inputPath, 16000, { videoClock: true });
    assert.ok(Math.abs(onset(streamed.samples) - delay) < 0.04);
    const vertical = await reframeVideo({ ...options, mode: "fit" });
    for (const result of [captions, vertical]) {
      const sound = await videoPcm(result.path);
      assert.ok(Math.abs(onset(sound) - delay) < 0.04);
    }
    const visible = async at => {
      const { stdout } = await run("ffmpeg", ["-v", "error", "-ss", String(at), "-i", captions.path,
        "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"], { encoding: "buffer" });
      assert.equal(stdout.length, 320 * 180);
      return stdout.some(v => v > 180);
    };
    assert.equal(await visible(0.3), !delay);
    assert.equal(await visible(1.3), !!delay);
  }
});

test("native captions show speech that starts before the first picture", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const dir = await scratch(t);
  const source = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  const input = join(dir, "speech-first.mp4"), transcript = join(dir, "words.json");
  // Keep the original speech at zero. An empty video edit delays the picture alone.
  await run("ffmpeg", ["-v", "error", "-itsoffset", "1.25", "-i", source, "-i", source,
    "-map", "0:v", "-map", "1:a", "-c", "copy", "-t", "3", "-use_editlist", "1", input]);
  await writeFile(transcript, JSON.stringify([
    { text: "red", start: 0.38, end: 0.64 },
    { text: "sky", start: 1.6, end: 2.07 },
  ]));
  const render = async (name, ...flags) => JSON.parse((await run(process.execPath,
    [bin, "add-captions", input, "--offline", "--json", "--transcript", transcript,
      "--highlight-color", "#00ff00", "-o", join(dir, name), ...flags],
    { env: { ...process.env, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" } })).stdout);
  const saved = await render("saved.mp4");
  assert.equal(saved.wordCount, 2);
  const frame = async (at, path = saved.path) => {
    // Bound the actual frame PTS. Seeking alone can return the first later picture.
    const { stdout: rgb } = await run("ffmpeg", ["-v", "error", "-i", path,
      "-vf", "select='between(t," + at + "," + (at + 0.1) + ")',scale=400:-2",
      "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { encoding: "buffer" });
    return rgb;
  };
  const highlighted = async (at, path) => {
    const rgb = await frame(at, path);
    let green = 0;
    for (let i = 0; i < rgb.length; i += 3) {
      if (rgb[i] < 90 && rgb[i + 1] > 160 && rgb[i + 2] < 90) green++;
    }
    return green > 20;
  };
  assert.ok(await highlighted(1.8), "sky should appear after the picture starts");
  assert.equal(await highlighted(1.35), false, "no highlight between words");
  assert.ok(await highlighted(0.5), "red should appear during the audio lead-in");
  // The top of the story clip is white. Keep it hidden until its real onset.
  assert.ok((await frame(1.18))[0] < 20);
  assert.ok((await frame(1.25))[0] > 200);
  const { videoPcm } = await import("../src/core/local-video.mjs");
  const original = await videoPcm(input), exported = await videoPcm(saved.path);
  assert.equal(exported.length, original.length);
  assert.ok(exported.every((sample, i) => sample === original[i]));
  const preview = await render("preview.mp4", "--preview-start", "0.2", "--preview-duration", "0.6");
  assert.ok(await highlighted(0.3, preview.path));
  const sound = await videoPcm(preview.path);
  assert.ok(Math.abs(sound.length / 16000 - 0.6) < 0.05 && sound.some(x => Math.abs(x) > 0.025));
  // Start just before the picture, or stop on either side of the join.
  for (const [start, duration] of [[1.249995, 1], [1.2499999, 1], [0.25, 1], [0.25, 1.001]]) {
    const clip = await render(start + "-" + duration + ".mp4",
      "--preview-start", String(start), "--preview-duration", String(duration));
    const { times, end } = await pictureTimes(clip.path);
    assert.ok(Math.abs(end - duration) < 0.00001);
    const firstPicture = Math.round((1.25 - start) * 1e6) / 1e6;
    assert.equal(times.includes(firstPicture), firstPicture < duration);
  }
});

async function pictureTimes(path) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-of", "json",
    "-show_entries", "packet=pts_time,duration_time:stream=duration:format=duration", path]);
  const { packets, streams, format } = JSON.parse(stdout);
  packets.sort((a, b) => a.pts_time - b.pts_time);
  const times = packets.map(p => Number(p.pts_time));
  assert.ok(times.every((time, i) => !i || time > times[i - 1]), "picture timestamps must be distinct");
  const end = times.at(-1) + Number(packets.at(-1).duration_time);
  assert.ok(Math.abs(Number(streams[0].duration) - end) < 0.001, "video duration must include the last frame");
  assert.ok(Math.abs(Number(format.duration) - end) < 0.001, "movie duration must include the last frame");
  return { times, end };
}

test("native captions retain slow pictures through the end of the last frame", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const dir = await scratch(t);
  const source = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  const transcript = join(dir, "words.json");
  await writeFile(transcript, JSON.stringify(words));
  for (const fps of [2, 5, 10]) await t.test(fps + " fps", async () => {
    const input = join(dir, fps + ".mp4");
    await run("ffmpeg", ["-v", "error", "-itsoffset", "1.25", "-i", source, "-i", source,
      "-map", "0:v", "-map", "1:a", "-vf", "fps=" + fps + ",scale=320:180", "-c:v", "libx264", "-c:a", "copy", input]);
    const output = join(dir, fps + "-saved.mp4");
    await run(process.execPath, [bin, "add-captions", input, "--offline", "--transcript", transcript, "-o", output],
      { env: { ...process.env, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" } });
    const { times, end } = await pictureTimes(output);
    const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-of", "json",
      "-show_entries", "stream=start_time,duration,nb_frames", input]);
    const [original] = JSON.parse(stdout).streams;
    const start = Number(original.start_time);
    assert.ok(start > 0);
    assert.equal(times[0], 0);
    assert.ok(Math.abs(end - start - Number(original.duration)) < 0.001);
    const real = times.slice(-Number(original.nb_frames));
    assert.ok(real.every((time, i) => Math.abs(time - start - i / fps) < 0.00001));
    if (fps === 2) {
      const preview = await addCaptions({ inputPath: input, wordsPath: transcript, offline: true,
        previewStart: 0.2, previewDuration: 0.6, outputPath: join(dir, "opening.mp4") });
      assert.ok(Math.abs((await pictureTimes(preview.path)).end - 0.6) < 0.001);
    }
  });
});

test("native caption previews keep the picture and subtitles after sound ends", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const dir = await scratch(t);
  const input = join(dir, "tail.mp4"), transcript = join(dir, "tail.srt");
  // Sound ends at 1 s. The picture changes from black to gray at 2 s.
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "color=black:s=320x180:r=2:d=3,drawbox=color=gray:t=fill:enable='gte(t,2)'",
    "-t", "1", "-i", fileURLToPath(new URL("../../../public/examples/jfk.wav", import.meta.url)),
    "-c:v", "libx264", "-c:a", "aac", input]);
  await writeFile(transcript, "1\n00:00:02,000 --> 00:00:02,400\nEnd\n");
  const preview = async (start, duration, source = input) => {
    const output = join(dir, start + ".mp4");
    await run(process.execPath, [bin, "add-captions", source, "--offline", "--transcript", transcript,
      "--preview-start", String(start), "--preview-duration", String(duration), "--style", "classic", "-o", output],
      { env: { ...process.env, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" } });
    return output;
  };
  const path = await preview(1.75, 0.6);
  assert.deepEqual(await pictureTimes(path), { times: [0, 0.25], end: 0.6 });
  const decode = async clip => (await run("ffmpeg", ["-v", "error", "-i", clip,
    "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "-"], { encoding: "buffer" })).stdout;
  const frames = await decode(path);
  const size = 320 * 180;
  assert.equal(frames.length, 2 * size);
  assert.ok(frames.subarray(0, size).every(v => v < 40), "hold the picture visible at 1.75 s");
  assert.ok(frames[size] > 100 && frames.subarray(size).some(v => v > 200), "subtitle over gray at 2 s");
  assert.deepEqual(await pictureTimes(await preview(2.8, 1)), { times: [0], end: 0.2 });
  assert.deepEqual(await pictureTimes(await preview(1, 0.1)), { times: [0], end: 0.1 });
  // Both pictures fall in the last cue's 160 ms hold, within one caption tick.
  const brief = await decode(await preview(2.494, 0.012));
  assert.equal(brief.length, 2 * size);
  for (const frame of [brief.subarray(0, size), brief.subarray(size)]) {
    assert.ok(frame.some(v => v > 200), "keep the final cue through the last picture");
  }

  // Matroska often has no stream duration. Keep sound when the cut straddles
  // its end, and allow a silent clip only when the sound is over.
  const mkv = join(dir, "tail.mkv");
  await run("ffmpeg", ["-v", "error", "-i", input, "-c", "copy", mkv]);
  const audio = async path => (await run("ffprobe", ["-v", "error", "-select_streams", "a:0",
    "-show_entries", "stream=codec_name", "-of", "csv=p=0", path])).stdout.trim();
  assert.equal(await audio(path), "");
  assert.equal(await audio(await preview(0.5, 1, mkv)), "aac");
  assert.equal(await audio(await preview(1.5, 0.5, mkv)), "");

  // Start between pictures while the last quarter-second of speech is
  // still playing. The subtitle arrives a full second after sound stops.
  const crossing = await preview(0.75, 1.4);
  assert.deepEqual(await pictureTimes(crossing), { times: [0, 0.25, 0.75, 1.25], end: 1.4 });
  const pictures = await decode(crossing);
  assert.equal(pictures.length, 4 * size);
  assert.ok(pictures.subarray(0, 3 * size).every(v => v < 40));
  assert.ok(pictures.subarray(3 * size).some(v => v > 200));
  const { videoPcm } = await import("../src/core/local-video.mjs");
  const original = (await videoPcm(input)).subarray(12000, 16000);
  // The file must say its sound is as long as the speech. Some FFmpeg versions
  // also decode the AAC padding past that point, which a player does not play.
  const { streams: [track] } = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "a:0",
    "-show_entries", "stream=start_time,duration,sample_rate", "-of", "json", crossing])).stdout);
  assert.equal(Number(track.start_time), 0);
  assert.ok(Math.abs(Number(track.duration) * 16000 - 4000) < 16, track.duration);
  const decoded = await videoPcm(crossing), end = Math.round(Number(track.duration) * 16000);
  const sound = decoded.subarray(0, end);
  assert.ok(Math.abs(sound.length - 4000) < 16);
  const shared = Math.min(sound.length, original.length);
  const error = sound.subarray(0, shared).reduce((sum, v, i) => sum + (v - original[i]) ** 2, 0);
  assert.ok(error < original.subarray(0, shared).reduce((sum, v) => sum + v * v, 0) * 0.1, "speech matches the source at 0.75 s");
  // Past the track's end only the faint rest of its last AAC frame may decode:
  // under one frame, and under 1% of the speech just before it.
  const peak = part => part.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  const aacFrame = 1024 * 16000 / Number(track.sample_rate);
  const onlyPadding = (pcm, end) => pcm.length >= end && pcm.length - end < aacFrame &&
    peak(pcm.subarray(end)) < 0.01 * peak(pcm.subarray(end - 100, end));
  assert.ok(peak(sound.subarray(-100)) > 0.05, "speech is still loud where the sound ends");
  assert.ok(onlyPadding(decoded, end), `${decoded.length - end} samples after the end, peak ${peak(decoded.subarray(end))}`);
  // Missing audio, extra speech and a long silence all fail the same check.
  assert.equal(onlyPadding(sound.subarray(0, end - 1), end), false);
  assert.equal(onlyPadding(sound, end - 96), false);
  assert.equal(onlyPadding(Float32Array.from({ length: end + Math.ceil(aacFrame) }, (_, i) => sound[i] ?? 0), end), false);

  // Silence recorded in the track is part of the video. Keep it all.
  const quiet = join(dir, "quiet.mp4");
  await run("ffmpeg", ["-v", "error", "-i", input, "-map", "0:v", "-map", "0:a", "-c:v", "copy", "-c:a", "aac",
    "-af", "atrim=end=1,apad=whole_dur=1.5", quiet]);
  const still = await preview(0.7, 1.4, quiet);
  const kept = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries",
    "stream=duration", "-of", "json", still])).stdout).streams[0].duration;
  assert.ok(Math.abs(Number(kept) * 16000 - 12800) < 16, kept);
  // Its samples must be the source's own: 0.3 s of speech, then silence all the way.
  const saved = await videoPcm(still), source = (await videoPcm(quiet)).subarray(11200, 24000);
  assert.ok(saved.length > 12800 - 16 && saved.length < 12800 + aacFrame, String(saved.length));
  const both = Math.min(saved.length, source.length);
  assert.ok(both > 12800 - 16, String(both));
  const gap = saved.subarray(0, both).reduce((sum, v, i) => sum + (v - source[i]) ** 2, 0);
  assert.ok(gap < source.subarray(0, both).reduce((sum, v) => sum + v * v, 0) * 0.1, "speech and silence match the source at 0.7 s");
  // AAC can smear the last word over two frames.
  assert.ok(peak(saved.subarray(4800 + Math.ceil(2 * aacFrame))) < 0.01 * peak(saved.subarray(0, 4800)), "recorded silence stays silent");
});
