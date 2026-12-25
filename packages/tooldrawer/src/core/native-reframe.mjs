import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { openAsBlob } from "node:fs";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { source, videoPcm } from "./local-video.mjs";
import { inputError, ToolError, unsupportedError } from "./errors.mjs";
import { reframeModels, reframeModel } from "./reframe-assets.mjs";
import { cameraAt } from "../shared/reframe-video/planner.js";
import { createAnalysis, loadLrAsd, SOURCES, boxReader, putScores, paintFrame, createScratch, drawRegion, TALKSET_CROP, settle, pictureSpan } from "../video-runtime/reframe-native.js";

const failure = () => new ToolError("FFmpeg could not read or save the video.", { hint: "Check the input and available disk space." });

export async function inspectVideo(path, signal) {
  const { stdout } = await promisify(execFile)("ffprobe", ["-v", "error", "-show_entries",
    "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,sample_rate,start_time,duration:stream_side_data=rotation:format=format_name,start_time,duration", "-of", "json", ...source(path)], { signal })
    .catch(error => {
      if (error.code === "ENOENT") throw unsupportedError("Install FFmpeg with ffprobe to reframe this video locally.");
      throw error;
    });
  const { streams, format } = JSON.parse(stdout);
  const video = streams.find(s => s.codec_type === "video"), audio = streams.find(s => s.codec_type === "audio");
  let { width, height } = video ?? {};
  // FFmpeg measures time from the start of the file.
  const pictureStart = Number(video?.start_time) > Number(audio?.start_time)
    ? Math.max(0, Number(video.start_time) - Number(format.start_time ?? audio.start_time)) : 0;
  let span = Number(video?.duration);
  if (pictureStart && span && video.avg_frame_rate !== video.r_frame_rate) {
    // Only remove overlap with the lead. Keep the stream clock when
    // packet times run longer or the container has no usable index.
    const pictures = await pictureSpan(await openAsBlob(path)).catch(() => null);
    signal?.throwIfAborted();
    if (pictures > 0 && pictures + pictureStart + 0.000002 >= span && pictures < span - 0.000002) span = pictures;
  }
  // Matroska reports the absolute end of the segment, including its origin.
  const origin = format.format_name?.includes("matroska") ? Math.max(0, Number(format.start_time ?? 0)) : 0;
  const duration = span ? pictureStart + span : Number(format.duration) - origin;
  if (!(width && height && duration > pictureStart && duration <= 1800 && Math.max(width, height) <= 4096))
    throw inputError("For FFmpeg, choose a video up to 30 minutes and 4096 pixels per side.");
  if (Math.abs(video.side_data_list?.find(s => s.rotation)?.rotation) % 180 === 90) [width, height] = [height, width];
  const [n, d] = video.avg_frame_rate.split("/").map(Number);
  const fps = n / d >= 1 && n / d <= 60 ? n / d : 30;
  const w = Math.min(width, height) >= 1000 ? 1080 : 720;
  return { audio, video: { width, height, pictureStart, duration, fps, hasAudio: !!audio, hasSound: !!audio, out: { w, h: w * 16 / 9 } } };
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
  const ort = await import("onnxruntime-node");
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
    const { bytes } = await reframeModel(models.find(m => m.name === key), { offline, signal });
    const data = new Uint8Array(bytes);
    return name === "lr-asd" ? loadLrAsd(signal, undefined, undefined, data) : data;
  };
  const run = createAnalysis({ runtime, fetchAsset, post() {} });
  try {
    tell({ stage: "analysis", message: "Finding scenes and people locally", progress: 0.01 });
    await run({ type: "init", video });
    let i = 0;
    const { pictureStart } = video;
    for await (const rgba of frames(path, sample(30, pictureStart) + ",scale=100:100,tile=25x1", 25 * 100 * 100 * 4, signal)) {
      const times = Array.from({ length: 25 }, () => pictureStart + i++ / 30).filter(t => t < video.duration);
      if (times.length) await run({ type: "sceneBatch", rgba, times });
    }
    i = 0;
    for await (const rgba of frames(path, sample(5, pictureStart) + ",scale=640:360", 640 * 360 * 4, signal)) {
      const t = pictureStart + i++ / 5;
      await run({ type: "detectFrame", rgba, width: 640, height: 360, t });
      if (i % 10 === 1) tell({ stage: "analysis", message: "Tracking people", progress: 0.1 + 0.35 * t / video.duration });
    }
    const { analysis, multiFaceRanges, trackBoxesByShot } = await run({ type: "finishPass1" });
    if (!video.hasAudio || !multiFaceRanges.length) return settle(analysis);
    tell({ stage: "analysis", message: "Matching voices to faces", progress: 0.46 });
    const pcm = await videoPcm(path, signal);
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

export function scoringFrames(path, width, height, first, count, signal) {
  // Seeking straight to a tick discards the picture already on screen.
  // Decode up to a second earlier on the same 25 Hz grid, then trim the
  // sampled frames. One extra tick lets fps choose the last picture.
  const lead = Math.min(first, 25), end = lead + count;
  const filter = `fps=25:start_time=0,trim=start_frame=${lead}:end_frame=${end},setpts=PTS-STARTPTS`;
  return frames(path, filter, width * height * 4, signal,
    ["-ss", String((first - lead) / 25), "-t", String((end + 1) / 25)]);
}

async function scoreRange(path, { width, height, pictureStart }, range, boxes, analysis, run, signal) {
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
    for await (const rgba of scoringFrames(path, width, height, first, count, signal)) {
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

// Draw the same views as the website. Feed the encoder at a fixed rate so
// camera time and sound stay aligned even on variable-rate phone recordings.
export async function renderPlan(path, output, { video, audio }, plan, { signal, tell }) {
  const { width, height, fps, duration, pictureStart } = video;
  const { outW: w, outH: h } = cameraAt(plan, 0);
  const canvas = createCanvas(w, h), ctx = canvas.getContext("2d"), scratch = createScratch(createCanvas);
  const input = createCanvas(width, height), sourceCtx = input.getContext("2d");
  // A lead need not be a whole number of frames. Preserve it on the video
  // stream alone, leaving the original audio on its own clock.
  const timing = pictureStart ? ["-vf", "settb=AVTB,setpts=PTS+" + Math.round(pictureStart * 1e6),
    "-enc_time_base:v", "1:1000000", "-fps_mode:v", "passthrough", "-movie_timescale", "1000000"] : [];
  const encoder = spawn("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", w + "x" + h,
    "-framerate", String(fps), "-i", "-", ...source(path), "-map", "0:v", "-map", "1:a:0?", "-c:v", "libx264",
    "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", audio?.codec_name === "aac" ? "copy" : "aac",
    ...timing, "-movflags", "+faststart", output], { signal, stdio: ["pipe", "ignore", "ignore"] });
  const closed = once(encoder, "close").catch(() => [-1]);
  encoder.stdin.on("error", () => {}); // A closed pipe also fails the write or the exit check.
  let i = 0;
  try {
    for await (const rgba of frames(path, sample(fps, pictureStart), width * height * 4, signal)) {
      const t = pictureStart + i++ / fps;
      sourceCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), width, height), 0, 0);
      paintFrame(ctx, input, cameraAt(plan, t), w, h, scratch);
      await new Promise((resolve, reject) => encoder.stdin.write(canvas.data(), err => err ? reject(failure()) : resolve()));
      if (i % 30 === 1) tell({ stage: "render", message: "Making the vertical video", progress: 0.65 + 0.33 * t / duration });
    }
    encoder.stdin.end();
    if ((await closed)[0] !== 0 || !i || Math.abs(pictureStart + i / fps - duration) > Math.max(0.15, 1 / fps)) throw failure();
    const saved = await inspectVideo(output, signal);
    if (saved.video.width !== w || saved.video.height !== h || !!saved.audio !== !!audio) throw failure();
    if (Math.abs(saved.video.pictureStart - pictureStart) > 0.001) throw failure();
  } finally {
    encoder.kill();
    await closed;
    signal.throwIfAborted();
  }
}
