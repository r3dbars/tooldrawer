import { spawn } from "node:child_process";
import { once } from "node:events";
import { openAsBlob } from "node:fs";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { videoPcm } from "./local-video.mjs";
import { step } from "./stage.mjs";
import { checkVideoSize, firstSound, probeVideo, source, trackEnd, videoTrack } from "./video-input.mjs";
import { ToolError } from "./errors.mjs";
import { reframeModels, reframeModel } from "./reframe-assets.mjs";
import { cameraAt } from "../shared/reframe-video/planner.js";
import { pictureLead, scoringWindow } from "./reframe-clock.mjs";
import { createAnalysis, loadLrAsd, SOURCES, boxReader, putScores, paintFrame, createScratch, drawRegion, TALKSET_CROP, settle, pictureSpan } from "../video-runtime/reframe-native.js";

const failure = () => new ToolError("FFmpeg could not read or save the video.", { hint: "Check the input and available disk space." });

export async function inspectVideo(path, signal, saved = false) {
  const { streams, format } = await probeVideo(path, signal, saved);
  const video = videoTrack(streams), audio = streams.find(s => s.codec_type === "audio");
  let { width, height } = video;
  const matroska = format.format_name?.includes("matroska");
  // FFmpeg measures time from the start of the file. Version 8 counts sound
  // that is never played as part of it, and moves picture and sound later by
  // that much. Read the real start, then move both back together.
  let started = Number(format.start_time ?? 0), soundStart = audio?.start_time, clock = [];
  if (matroska && Number(audio?.initial_padding) > 0 && Number(audio.start_time) === started) {
    const heard = await firstSound(path, signal).catch(() => NaN);
    signal?.throwIfAborted();
    const real = Math.min(heard, Number(video.start_time));
    if (real > started) {
      clock = ["-itsoffset", (started - real).toFixed(6)];
      [started, soundStart] = [real, heard];
    }
  }
  const pictureStart = pictureLead(video?.start_time, soundStart, format.start_time === undefined ? undefined : started);
  // Sound that starts after the picture. Saving has to keep that gap exactly.
  const soundLate = Number(soundStart) > Number(video.start_time);
  let span = Number(video?.duration);
  if (pictureStart && span && video.avg_frame_rate !== video.r_frame_rate) {
    // Only remove overlap with the lead. Keep the stream clock when
    // packet times run longer or the container has no usable index.
    const pictures = await pictureSpan(await openAsBlob(path)).catch(() => null);
    signal?.throwIfAborted();
    if (pictures > 0 && pictures + pictureStart + 0.000002 >= span && pictures < span - 0.000002) span = pictures;
  }
  // Matroska reports the absolute end of the segment, including its origin.
  const origin = matroska ? Math.max(0, started) : 0;
  const duration = span ? pictureStart + span : Number(format.duration) - origin;
  if (!saved) await step("input_read", () => checkVideoSize(video, duration > pictureStart ? duration : 0, 30));
  else if (!(duration > pictureStart)) throw failure();
  if (Math.abs(video.side_data_list?.find(s => s.rotation)?.rotation) % 180 === 90) [width, height] = [height, width];
  const [n, d] = video.avg_frame_rate.split("/").map(Number);
  const fps = n / d >= 1 && n / d <= 60 ? n / d : 30;
  const w = Math.min(width, height) >= 1000 ? 1080 : 720;
  return { audio, plays: Number(format.duration), video: { width, height, pictureStart, soundLate, clock, origin, wholeFile: !span, duration, fps, hasAudio: !!audio, hasSound: !!audio, out: { w, h: w * 16 / 9 } } };
}

// Raw video has no timestamps. Start the pipe at the first real frame so
// FFmpeg doesn't duplicate it into the gap. Callers restore movie time.
const sample = (fps, start) => (start ? "setpts=PTS-STARTPTS," : "") + "fps=" + fps;

// A single bounded frame at a time. Backpressure reaches the decoder during inference.
async function* frames(path, filter, bytes, signal, seek = []) {
  const child = spawn("ffmpeg", ["-nostdin", "-v", "error", ...seek, ...source(path), "-an", "-vf", filter,
    "-pix_fmt", "rgba", "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "ignore"], signal });
  const closed = once(child, "close").catch(() => [-1]);
  let frame = Buffer.allocUnsafe(bytes), used = 0;
  try {
    for await (const chunk of child.stdout) {
      for (let offset = 0; offset < chunk.length;) {
        const count = chunk.copy(frame, used, offset, offset + bytes - used);
        used += count;
        offset += count;
        if (used === bytes) {
          yield frame;
          frame = Buffer.allocUnsafe(bytes);
          used = 0;
        }
      }
    }
    if ((await closed)[0] || used) throw failure();
  } finally {
    child.kill();
    await closed;
    signal.throwIfAborted();
  }
}

export async function trackSpeakers(path, video, { offline, signal, tell }) {
  const ort = await import("./ort.mjs");
  const models = await reframeModels(), sessions = new Set();
  const runtime = () => ({
    Tensor: ort.Tensor,
    InferenceSession: { async create(data) {
      const session = await ort.InferenceSession.create(data, { executionProviders: ["cpu"], intraOpNumThreads: 3, logSeverityLevel: 3 });
      sessions.add(session);
      return { run: feeds => session.run(feeds), release: () => { sessions.delete(session); return session.release(); } };
    } },
  });
  const fetchAsset = async name => {
    const key = SOURCES[name === "lr-asd" ? "lr-asd.model" : name].join("/");
    const { bytes } = await reframeModel(models.find(m => m.name === key), { offline, signal, engine: "node" });
    const data = new Uint8Array(bytes);
    return name === "lr-asd" ? loadLrAsd(signal, undefined, undefined, data) : data;
  };
  const run = createAnalysis({ runtime, fetchAsset, post() {} });
  try {
    tell({ stage: "analysis", message: "Finding scenes and people locally", progress: 0.01 });
    await run({ type: "init", video });
    let i = 0;
    const { pictureStart, clock } = video;
    for await (const rgba of frames(path, sample(30, pictureStart) + ",scale=100:100,tile=25x1", 25 * 100 * 100 * 4, signal, clock)) {
      const times = Array.from({ length: 25 }, () => pictureStart + i++ / 30).filter(t => t < video.duration);
      if (times.length) await run({ type: "sceneBatch", rgba, times });
    }
    i = 0;
    for await (const rgba of frames(path, sample(5, pictureStart) + ",scale=640:360", 640 * 360 * 4, signal, clock)) {
      const t = pictureStart + i++ / 5;
      await run({ type: "detectFrame", rgba, width: 640, height: 360, t });
      if (i % 10 === 1) tell({ stage: "analysis", message: "Tracking people", progress: 0.1 + 0.35 * t / video.duration });
    }
    const { analysis, multiFaceRanges, trackBoxesByShot } = await run({ type: "finishPass1" });
    if (!video.hasAudio || !multiFaceRanges.length) return settle(analysis);
    tell({ stage: "analysis", message: "Matching voices to faces", progress: 0.46 });
    const pcm = await videoPcm(path, signal, clock);
    const { spoken, audio } = await run({ type: "initAsd", pcm, ranges: multiFaceRanges });
    analysis.audio = audio;
    for (const range of spoken) {
      signal.throwIfAborted();
      await scoreRange(path, video, range, trackBoxesByShot[range.shotId], analysis, run, signal);
      tell({ stage: "analysis", message: "Checking speakers", progress: 0.46 + 0.19 * range.end / video.duration });
    }
    analysis.speakerChecked = true;
    return settle(analysis);
  } finally {
    await Promise.allSettled([...sessions].map(s => s.release()));
  }
}

export function scoringFrames(path, width, height, first, count, signal, clock = []) {
  // Seeking straight to a tick discards the picture already on screen.
  // Decode up to a second earlier on the same 25 Hz grid, then trim the
  // sampled frames. One extra tick lets fps choose the last picture.
  const { filter, seekSeconds, durationSeconds } = scoringWindow(first, count);
  return frames(path, filter, width * height * 4, signal,
    [...clock, "-ss", String(seekSeconds), "-t", String(durationSeconds)]);
}

async function scoreRange(path, { width, height, pictureStart, clock }, range, boxes, analysis, run, signal) {
  const tracks = range.tracks.map(({ trackId }) => ({ trackId, at: boxReader(boxes[trackId]) }));
  const { size, sideFactor, yShiftFactor, padValue } = TALKSET_CROP;
  const input = createCanvas(width, height), ctx = input.getContext("2d");
  const patch = createCanvas(size, size).getContext("2d");
  const end = Math.ceil(range.end * 25 - 0.01);
  // Match TalkSet's training crop, 25 frames per second, in bounded windows.
  for (let first = Math.ceil(Math.max(range.start, pictureStart) * 25 - 0.01); first < end; first += 500) {
    const count = Math.min(500, end - first);
    const trackCrops = tracks.map(({ trackId }) => ({ trackId, crops: new Uint8Array(count * size ** 2), present: new Uint8Array(count) }));
    let i = 0;
    for await (const rgba of scoringFrames(path, width, height, first, count, signal, clock)) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), width, height), 0, 0);
      for (const [j, track] of tracks.entries()) {
        const box = track.at((first + i) / 25);
        if (!box) continue;
        const m = Math.max(box.w, box.h), side = m * sideFactor;
        const x = box.x + (box.w - side) / 2, y = box.y + (box.h - side) / 2 + m * yShiftFactor;
        patch.fillStyle = "rgb(" + [padValue, padValue, padValue].join(",") + ")";
        patch.fillRect(0, 0, size, size);
        drawRegion(patch, input, { x, y, w: side, h: side }, { x: 0, y: 0, w: size, h: size }, width, height);
        const { data } = patch.getImageData(0, 0, size, size);
        const { present, crops } = trackCrops[j];
        present[i] = 1;
        for (let p = 0, k = i * size * size; p < data.length; p += 4) {
          crops[k++] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
        }
      }
      i++;
    }
    if (!i) throw failure();
    for (const { trackId, scores } of await run({ type: "score", startFrame: first, trackCrops }))
      putScores(analysis.tracks.find(t => t.id === trackId).frames, first, scores);
  }
}

// Whether the picture ended where it should. WebM only says how long the whole
// file is, and its sound may play on after the last picture. Then the picture
// must reach its own last packet, and the sound the end of the file. A file that
// was cut short has neither.
export async function pictureWhole(path, { duration, origin, wholeFile }, end, allowed, signal) {
  if (Math.abs(end - duration) <= allowed) return true;
  if (!wholeFile || end > duration) return false;
  const [picture, sound] = await Promise.all(["V:0", "a:0"].map(track => trackEnd(path, track, signal))).catch(() => []);
  return Math.abs(end - (picture - origin)) <= allowed && Math.abs(sound - origin - duration) <= allowed;
}

// Draw the same views as the website. Feed the encoder at a fixed rate so
// camera time and sound stay aligned even on variable-rate phone recordings.
// Returns how long the saved video plays, to the end of whichever track is longer.
export async function renderPlan(path, output, { video, audio }, plan, { signal, tell }) {
  const { width, height, fps, duration, pictureStart, soundLate, clock } = video;
  const { outW: w, outH: h } = cameraAt(plan, 0);
  const canvas = createCanvas(w, h), ctx = canvas.getContext("2d"), scratch = createScratch(createCanvas);
  const input = createCanvas(width, height), sourceCtx = input.getContext("2d");
  // A lead need not be a whole number of frames. Preserve it on the video
  // stream alone, leaving the original audio on its own clock.
  const timing = pictureStart ? ["-vf", "settb=AVTB,setpts=PTS+" + Math.round(pictureStart * 1e6),
    "-enc_time_base:v", "1:1000000", "-fps_mode:v", "passthrough"] : [];
  // FFmpeg 8 rounds the gap before either track to a millisecond by default.
  if (pictureStart || soundLate) timing.push("-movie_timescale", "1000000");
  const encoder = spawn("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", w + "x" + h,
    "-framerate", String(fps), "-i", "-", ...clock, ...source(path), "-map", "0:v", "-map", "1:a:0?", "-c:v", "libx264",
    "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", audio?.codec_name === "aac" ? "copy" : "aac",
    ...timing, "-movflags", "+faststart", output], { signal, stdio: ["pipe", "ignore", "ignore"] });
  const closed = once(encoder, "close").catch(() => [-1]);
  encoder.stdin.on("error", () => {}); // A closed pipe also fails the write or the exit check.
  let i = 0;
  try {
    for await (const rgba of frames(path, sample(fps, pictureStart), width * height * 4, signal, clock)) {
      const t = pictureStart + i++ / fps;
      sourceCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), width, height), 0, 0);
      paintFrame(ctx, input, cameraAt(plan, t), w, h, scratch);
      await new Promise((resolve, reject) => encoder.stdin.write(canvas.data(), err => err ? reject(failure()) : resolve()));
      if (i % 30 === 1) tell({ stage: "render", message: "Making the vertical video", progress: 0.65 + 0.33 * t / duration });
    }
    encoder.stdin.end();
    if ((await closed)[0] !== 0 || !i || !await pictureWhole(path, video, pictureStart + i / fps, Math.max(0.15, 1 / fps), signal)) throw failure();
    const saved = await inspectVideo(output, signal, true);
    if (saved.video.width !== w || saved.video.height !== h || !!saved.audio !== !!audio) throw failure();
    if (Math.abs(saved.video.pictureStart - pictureStart) > 0.001 || !(saved.plays > 0)) throw failure();
    return saved.plays;
  } finally {
    encoder.kill();
    await closed;
    signal.throwIfAborted();
  }
}
