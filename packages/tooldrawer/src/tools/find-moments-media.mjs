// FFmpeg probing, frame/audio streaming, index cache, clip export and
// thumbnail export helpers for Find Video Moments.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { getCacheDir } from "../core/assets.mjs";
import { checkVideoCopy, unreadableVideo, VIDEO_HINT } from "../core/video-input.mjs";
import { inputError, ToolError, unsupportedError } from "../core/errors.mjs";
import { assertOutputPathAllowed, atomicWriteFile, hashFile, sha256, temporaryOutputPath, writeOutputFile } from "../core/io.mjs";
import { AUDIO_RMS_RATE, CLIP_SIZE, audioRmsSampleWindows } from "../shared/find-moments/core.js";

const execFileAsync = promisify(execFile);

const INDEX_CACHE_FOLDER = "find-moments-index";
const INDEX_CACHE_VERSION = 3;
const BATCH_SIZE = 8;
const FRAME_BYTES = CLIP_SIZE * CLIP_SIZE * 3;
const AUDIO_RATE = AUDIO_RMS_RATE;

export function formatFileStamp(sec) {
  const whole = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) + 1e-6));
  const m = String(Math.floor(whole / 60)).padStart(2, "0");
  const s = String(whole % 60).padStart(2, "0");
  return `${m}m${s}s`;
}

export function emitProgress(onProgress, event) {
  if (typeof onProgress === "function") onProgress(event);
}

function ffmpegMissingError() {
  return unsupportedError(
    "Find Video Moments requires ffmpeg on PATH.",
    "Install ffmpeg (for example `brew install ffmpeg` on macOS) and try again.",
  );
}

export async function checkAndProbeVideo(inputPath, signal) {
  await checkVideoCopy(inputPath, signal);
  let stderr = "";
  try {
    await execFileAsync("ffmpeg", ["-hide_banner", "-i", inputPath], {
      signal,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    if (err?.code === "ENOENT" || err?.code === "EACCES") throw ffmpegMissingError();
    stderr = String(err?.stderr ?? "");
  }

  const hasVideo = stderr.split("\n").some(line =>
    /^\s*Stream\s+#\d+:\d+.*:\s+Video:/i.test(line) && !/\(attached pic\)/i.test(line));
  if (!hasVideo) throw inputError("No readable video track found.", "Choose a playable MP4, MOV, MKV or WebM with a picture.");
  const hasAudio = /Stream\s+#\d+:\d+.*:\s+Audio:/i.test(stderr);
  const durMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const durationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : null;
  if (!(Number.isFinite(durationSec) && durationSec > 0)) {
    throw inputError("Could not determine the video duration.", VIDEO_HINT);
  }
  // WebM and MKV lengths are counted from zero, even when the first sound or picture comes later.
  const start = Number(stderr.match(/Duration:[^\n]*start: (-?[\d.]+)/)?.[1]);
  if (start > 0 && /Input #0, matroska/.test(stderr)) {
    return { durationSec: Math.max(durationSec - start, await storedEnd(inputPath, durationSec - start, signal)), hasAudio };
  }
  return { durationSec, hasAudio };
}

// When the last sound or picture near `end` stops, counted from the first one. Some files leave the
// late start out of their length, so what they store beyond it is kept.
async function storedEnd(inputPath, end, signal) {
  const { stdout } = await execFileAsync("ffmpeg", [
    "-v", "error", "-nostdin", ...landingInput(inputPath, Math.max(0, end - 1)),
    "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-f", "framecrc", "-",
  ], { signal, maxBuffer: 64 * 1024 * 1024 }).catch(() => {
    signal?.throwIfAborted();
    throw unreadableVideo();
  });
  const units = Array.from(stdout.matchAll(/^#tb \d+: (\d+)\/(\d+)/gm), m => m[1] / m[2]);
  let last = 0;
  for (const [, stream, pts, length] of stdout.matchAll(/^(\d+), *-?\d+, *(-?\d+), *(\d+),/gm)) {
    last = Math.max(last, (Number(pts) + Number(length)) * units[stream]);
  }
  return last;
}

export async function streamEncodeVideoFrames(
  inputPath,
  { fps, startSec, frameCount, encodeBatch, signal, onProgress },
) {
  signal?.throwIfAborted();
  // The picture on screen at the start can be stored long before it.
  const from = startSec > 0 ? (await exportFrameTimes(inputPath, [startSec], signal)).seeks.get(startSec).from : 0;
  // Align FFmpeg's fps filter bin boundaries with browser <video>.currentTime
  // (largest pts <= target). Default round=near sends exact half-step frames
  // (idx + 0.5)/fps into the next bin, picking 1 source frame early on 24/30/60
  // fps streams. Shifting PTS by -100 us in AVTB microseconds keeps exact ties
  // in bin idx without affecting non-boundary frames.
  // Count from the start even when the first picture comes later, and hold the
  // last picture, which is stored once however long it stays on screen. The fps
  // filter drops a last picture that ends inside its bin, so hold it before too.
  const args = [
    "-v",
    "error",
    "-nostdin",
    ...landingInput(inputPath, from),
    "-map",
    "0:v:0",
    "-vf",
    `settb=AVTB,setpts='max(PTS-${Math.round(startSec * 1e6)},0)-100',` +
      `tpad=stop_duration=${1 / fps}:stop_mode=clone,fps=${fps}:start_time=0,format=rgb24,` +
      `scale=${CLIP_SIZE}:${CLIP_SIZE}:flags=area,tpad=stop=-1:stop_mode=clone`,
    "-frames:v",
    String(frameCount),
    "-fps_mode",
    "passthrough",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "pipe:1",
  ];

  const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "ignore"] });
  let spawnErr = null;
  let exitCode = null;

  const exitPromise = new Promise((resolve) => {
    child.once("error", (err) => {
      spawnErr = err;
      resolve();
    });
    child.once("close", (code) => {
      exitCode = code;
      resolve();
    });
  });

  const onAbort = () => {
    try { child.kill("SIGKILL"); } catch {}
    child.stdout.destroy();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const embeddings = [];
  let dim = 512;
  let batch = [];
  let frameBuf = Buffer.allocUnsafe(FRAME_BYTES);
  let frameOffset = 0;

  async function flushBatch() {
    if (!batch.length) return;
    const toEncode = batch;
    batch = [];
    const encoded = await encodeBatch(toEncode, signal);
    dim = encoded.dim;
    for (const emb of encoded.embeddings) embeddings.push(emb);
    const done = embeddings.length;
    emitProgress(onProgress, {
      stage: "index",
      message: `Indexing video frames (${done}/${frameCount})`,
      progress: 0.36 + 0.49 * Math.min(1, done / frameCount),
    });
  }

  try {
    for await (const chunk of child.stdout) {
      signal?.throwIfAborted();
      let offset = 0;
      while (offset < chunk.length) {
        const needed = FRAME_BYTES - frameOffset;
        const take = Math.min(needed, chunk.length - offset);
        chunk.copy(frameBuf, frameOffset, offset, offset + take);
        frameOffset += take;
        offset += take;
        if (frameOffset === FRAME_BYTES) {
          batch.push(frameBuf);
          frameBuf = Buffer.allocUnsafe(FRAME_BYTES);
          if (batch.length >= BATCH_SIZE) await flushBatch();
          frameOffset = 0;
        }
      }
    }
    signal?.throwIfAborted();
    await flushBatch();
    await exitPromise;
    signal?.throwIfAborted();

    if (spawnErr) throw ffmpegMissingError();
    if (exitCode !== 0) throw unreadableVideo();
    return { embeddings, dim };
  } catch (err) {
    if (child.exitCode === null && !child.killed) {
      try { child.kill("SIGKILL"); } catch {}
    }
    child.stdout.destroy();
    if (signal?.aborted) throw signal.reason || err;
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (child.exitCode === null && !child.killed) {
      try { child.kill("SIGKILL"); } catch {}
    }
  }
}

function parseStreamingWavHeader(buf) {
  if (buf.length < 12) return null;
  if (buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") {
    return { invalid: true };
  }
  let channels = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString("latin1", off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    const dataStart = off + 8;
    if (id === "fmt ") {
      if (buf.length < dataStart + 4) return null;
      channels = buf.readUInt16LE(dataStart + 2);
    } else if (id === "data") {
      return channels > 0 ? { channels, dataStart } : { invalid: true };
    }
    if (sz === 0xffffffff) return { invalid: true };
    const next = dataStart + sz + (sz & 1);
    if (next > buf.length) return null;
    off = next;
  }
  return null;
}

function finiteRms(sumSq, count) {
  if (!(count > 0) || !Number.isFinite(sumSq)) return 0;
  const rms = Math.sqrt(sumSq / count);
  return Number.isFinite(rms) ? rms : 0;
}

export function extractAudioRmsStreaming(inputPath, stepSec, { timestamps, startSec = 0, endSec, signal } = {}) {
  return new Promise((resolve) => {
    const args = ["-v", "error", "-nostdin"];
    if (startSec > 0) args.push("-ss", String(startSec));
    if (Number.isFinite(endSec) && endSec > startSec) args.push("-to", String(endSec));
    args.push(
      "-i",
      inputPath,
      "-vn",
      "-map_metadata",
      "-1",
      "-fflags",
      "+bitexact",
      "-ar",
      String(AUDIO_RATE),
      "-f",
      "wav",
      "-acodec",
      "pcm_f32le",
      "pipe:1",
    );

    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "ignore"] });
    const useWindows = Array.isArray(timestamps) && timestamps.length > 0;
    const windows = useWindows
      ? audioRmsSampleWindows(timestamps, stepSec, AUDIO_RATE, { offsetSec: startSec })
      : null;
    const windowSums = useWindows ? new Float64Array(windows.length) : null;
    const windowCounts = useWindows ? new Uint32Array(windows.length) : null;
    let activeStart = 0;

    const samplesPerBin = Math.max(1, stepSec * AUDIO_RATE);
    const rmsBins = [];
    let carry = Buffer.alloc(0);
    let channels = 0;
    let headerFailed = false;
    let sampleIdx = 0;
    let curBin = 0;
    let sumSq = 0;
    let binCount = 0;

    const onAbort = () => {
      try { child.kill("SIGKILL"); } catch {}
      resolve(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk) => {
      if (headerFailed) return;
      let buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      if (!channels) {
        const parsed = parseStreamingWavHeader(buf);
        if (!parsed) {
          carry = buf;
          return;
        }
        if (parsed.invalid) {
          headerFailed = true;
          carry = Buffer.alloc(0);
          return;
        }
        channels = parsed.channels;
        buf = buf.subarray(parsed.dataStart);
      }

      const frameBytes = channels * 4;
      const usableBytes = buf.length - (buf.length % frameBytes);
      carry = usableBytes < buf.length ? Buffer.from(buf.subarray(usableBytes)) : Buffer.alloc(0);

      for (let off = 0; off < usableBytes; off += frameBytes) {
        let sample = 0;
        let ok = 0;
        for (let c = 0; c < channels; c++) {
          const v = buf.readFloatLE(off + c * 4);
          if (!Number.isFinite(v)) continue;
          sample += v;
          ok++;
        }
        if (!ok) {
          sampleIdx++;
          continue;
        }
        sample /= ok;
        const sq = sample * sample;
        if (!Number.isFinite(sq)) {
          sampleIdx++;
          continue;
        }

        if (useWindows) {
          while (activeStart < windows.length && windows[activeStart][1] <= sampleIdx) {
            activeStart++;
          }
          for (let w = activeStart; w < windows.length && windows[w][0] <= sampleIdx; w++) {
            if (sampleIdx < windows[w][1]) {
              windowSums[w] += sq;
              windowCounts[w]++;
            }
          }
        } else {
          const bin = Math.floor(sampleIdx / samplesPerBin);
          while (curBin < bin) {
            rmsBins.push(binCount > 0 ? finiteRms(sumSq, binCount) : 0);
            sumSq = 0;
            binCount = 0;
            curBin++;
          }
          sumSq += sq;
          binCount++;
        }
        sampleIdx++;
      }
    });
    child.on("error", () => {
      signal?.removeEventListener("abort", onAbort);
      resolve(null);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted || headerFailed || code !== 0 || sampleIdx === 0) {
        resolve(null);
        return;
      }
      if (useWindows) {
        resolve(Array.from(windowSums, (sum, i) => finiteRms(sum, windowCounts[i])));
        return;
      }
      if (binCount > 0) {
        rmsBins.push(finiteRms(sumSq, binCount));
      }
      resolve(rmsBins);
    });
  });
}

export function indexCachePath({ modelSha256, filePath, size, mtimeMs, fps, startSec, endSec, engine }) {
  const key = createHash("sha256")
    .update(
      JSON.stringify({
        v: INDEX_CACHE_VERSION,
        engine,
        // Older browser scans could score the previous picture, miss a delayed start, or take the
        // next slide for one that stays on screen for long.
        browserClock: engine === "browser" ? 3 : undefined,
        // Older native scans could miss a long last picture, or count from a late first one.
        nativeClock: engine === "browser" ? undefined : 2,
        model: modelSha256,
        file: filePath,
        size,
        mtimeMs: Math.round(mtimeMs),
        fps: Math.round(fps * 1000) / 1000,
        startSec: Math.round(startSec * 1000) / 1000,
        endSec: endSec === null ? null : Math.round(endSec * 1000) / 1000,
      }),
    )
    .digest("hex");
  return join(getCacheDir(), INDEX_CACHE_FOLDER, `${key}.json`);
}

export async function readIndexCache(cachePath) {
  try {
    const raw = JSON.parse(await readFile(cachePath, "utf8"));
    if (raw?.v !== INDEX_CACHE_VERSION || !Array.isArray(raw.timestamps) || typeof raw.embeddingsBase64 !== "string") {
      return null;
    }
    const dim = Number(raw.dim);
    const count = raw.timestamps.length;
    if (!(dim > 0 && count > 0)) return null;
    const buf = Buffer.from(raw.embeddingsBase64, "base64");
    if (buf.byteLength !== count * dim * 4) return null;
    const flat = new Float32Array(buf.buffer, buf.byteOffset, count * dim);
    const frames = [];
    for (let i = 0; i < count; i++) {
      frames.push({
        t: raw.timestamps[i],
        embedding: flat.slice(i * dim, (i + 1) * dim),
        audioRms: Array.isArray(raw.audioRms) ? raw.audioRms[i] : null,
      });
    }
    return { durationSec: raw.durationSec, fps: raw.fps, frames };
  } catch {
    return null;
  }
}

export async function writeIndexCache(cachePath, { durationSec, fps, frames, dim }) {
  try {
    const flat = new Float32Array(frames.length * dim);
    const timestamps = new Array(frames.length);
    const audioRms = new Array(frames.length);
    let hasAudio = false;
    for (let i = 0; i < frames.length; i++) {
      timestamps[i] = frames[i].t;
      flat.set(frames[i].embedding, i * dim);
      audioRms[i] = frames[i].audioRms;
      if (frames[i].audioRms !== null) hasAudio = true;
    }
    const bytes = Buffer.from(flat.buffer, flat.byteOffset, flat.byteLength);
    const payload = JSON.stringify({
      v: INDEX_CACHE_VERSION,
      durationSec,
      fps,
      dim,
      timestamps,
      audioRms: hasAudio ? audioRms : null,
      embeddingsBase64: bytes.toString("base64"),
    });
    await atomicWriteFile(cachePath, payload);
  } catch {
    // Cache write failures must never break indexing.
  }
}

// Start decoding at a proven landing, or at the beginning, on the source clock.
function landingInput(inputPath, from) {
  return [...(from > 0 ? ["-ss", String(from), "-noaccurate_seek"] : []), "-copyts", "-start_at_zero", "-i", inputPath];
}

// Drop what the landing decodes before the picture. Its time is in whole microseconds.
const fromPicture = frame => `settb=1/1000000000,trim=start_pts=${Math.round(frame * 1e6) * 1000}`;

/**
 * Finds the picture on screen at each time: `frame`, when it starts, and `from`, a seek that is
 * known to decode it. Accurate seek skips that picture, so land on a key frame before it and stop
 * after the first picture beyond the requested time. One landing often covers a clip's start and
 * its thumbnail.
 *
 * Key frames are found by the order pictures are stored in. When one stays on screen for long, the
 * next key frame can be stored before the requested time but shown after it. Then land earlier.
 * `last` is the last picture's time, if a requested time reached it.
 */
export async function exportFrameTimes(inputPath, times, signal) {
  const seeks = new Map();
  let last = Infinity;
  const pending = [...new Set(times)].sort((a, b) => a - b);
  let back = 0;
  while (pending.length) {
    const time = pending.at(-1);
    const target = Math.round(time * 1e9);
    const from = Math.max(0, time - back);
    // Write only frame timestamps to stdout, independent of FFmpeg log formatting.
    const { stdout } = await execFileAsync("ffmpeg", [
      "-v", "error", "-nostdin", ...landingInput(inputPath, from), "-map", "0:v:0",
      "-vf", [
        "settb=1/1000000000",
        "metadata=mode=add:key=frame:value=1",
        "metadata=mode=print:key=frame:file=-",
        `select='gt(pts,${target})'`,
      ].join(","),
      "-frames:v", "1", "-fps_mode", "passthrough", "-f", "null", "-",
    ], { signal, maxBuffer: 4 * 1024 * 1024 }).catch(err => {
      signal?.throwIfAborted();
      if (err.code === "ENOENT" || err.code === "EACCES") throw ffmpegMissingError();
      throw unreadableVideo();
    });
    const frames = Array.from(stdout.matchAll(/^frame:\d+\s+pts:\s*(\d+)/gm), m => Number(m[1]));
    if (from > 0 && !(frames[0] <= target)) {
      back = back * 2 || 1;
      continue;
    }
    back = 0;
    if (!frames.length) {
      throw inputError("Could not locate the video frame.", "Check that the video plays at the requested time.");
    }
    // Floor to FFmpeg's microsecond seek precision only after comparing PTS.
    const seconds = pts => Math.floor(pts / 1000) / 1e6;
    // Audio may start before the first picture. Earlier times show that picture.
    if (frames[0] > target) {
      for (const early of pending) seeks.set(early, { frame: seconds(frames[0]), from });
      break;
    }
    if (frames.at(-1) <= target) last = seconds(frames.at(-1));
    while (pending.length && Math.round(pending.at(-1) * 1e9) >= frames[0]) {
      const requested = pending.pop();
      while (frames.at(-1) > Math.round(requested * 1e9)) frames.pop();
      const seek = { frame: seconds(frames.at(-1)), from };
      seeks.set(requested, seek);
      if (seek.frame === last) seeks.set(last, seek);
    }
  }
  return { seeks, last };
}

export async function exportMomentClip(inputPath, outPath, startSec, endSec, { overwrite, signal, stage, inputPaths = [inputPath], seek, hasAudio }) {
  const target = await assertOutputPathAllowed(outPath, { overwrite, inputPaths });
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = temporaryOutputPath(target, ".tmp.mp4");
  const start = Math.round(startSec * 1e6);
  const end = Math.round(endSec * 1e6);
  const duration = end - start;
  // Seeking directly into an MP4 edit list can skip the last AAC packets.
  // Give audio its own bounded preroll without decoding extra video.
  // Even -ss 0 can skip leading speech when the first picture is delayed.
  const audioInput = [];
  if (hasAudio) {
    if (startSec > 2) audioInput.push("-ss", String(startSec - 2));
    audioInput.push("-vn", "-i", inputPath);
  }
  // Trim on the source clock before subtracting the start. Rebasing at the
  // rounded seek can otherwise pull the excluded end frame into the clip.
  // Hold the first picture from zero and the last until the requested end.
  const args = [
    "-v",
    "error",
    "-nostdin",
    "-y",
    "-progress",
    "pipe:1",
    ...landingInput(inputPath, seek.from),
    ...audioInput,
    "-map",
    "0:v:0",
    "-map",
    hasAudio ? "1:a" : "0:a?",
    "-vf",
    `${fromPicture(seek.frame)}:end_pts=${end * 1000},settb=AVTB,setpts='if(eq(N,0),0,PTS-${start})'`,
    "-fps_mode",
    "passthrough",
    "-enc_time_base:v",
    "1:1000000",
    "-c:v",
    "libx264",
    "-bf",
    "0",
    "-bsf:v",
    `setts=duration='if(gt(NEXT_PTS,PTS),NEXT_PTS-PTS,${duration}-PTS)'`,
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-af",
    `atrim=start=${start}us:end=${end}us,asetpts=PTS-round(${start}/1000000/TB),aresample=async=1:first_pts=0`,
    "-movflags",
    "+faststart",
    tmp,
  ];
  try {
    const { stdout } = await execFileAsync("ffmpeg", args, { signal, maxBuffer: 4 * 1024 * 1024 }).catch(err => {
      signal?.throwIfAborted();
      if (err.code === "ENOENT") throw ffmpegMissingError();
      throw new ToolError("Could not save the clip.", { hint: "Check the video and available disk space, then try a shorter clip." });
    });
    signal?.throwIfAborted();
    // An optional audio track can be empty for this interval. Require a
    // video frame before publishing, even if FFmpeg wrote audio or headers.
    if (!/^frame=\s*[1-9]\d*\s*$/m.test(stdout)) {
      throw inputError("No video frames in this clip.", "Choose a range that contains a picture.");
    }
    const info = await hashFile(tmp, signal);
    await assertOutputPathAllowed(target, { overwrite, inputPaths });
    signal?.throwIfAborted();
    await stage(tmp, target);
    return { path: target, ...info };
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function exportMomentThumbnail(inputPath, outPath, seek, { overwrite, signal, stage, inputPaths = [inputPath] }) {
  const target = await assertOutputPathAllowed(outPath, { overwrite, inputPaths });
  const { stdout } = await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      ...landingInput(inputPath, seek.from),
      "-map",
      "0:v:0",
      "-vf",
      fromPicture(seek.frame),
      "-fps_mode",
      "passthrough",
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ],
    { signal, encoding: "buffer", maxBuffer: 25 * 1024 * 1024 },
  ).catch(err => {
    signal?.throwIfAborted();
    if (err.code === "ENOENT") throw ffmpegMissingError();
    throw unreadableVideo();
  });
  if (!stdout.length) throw inputError("No picture found at this time.", "Choose a time inside the video.");
  const jpeg = await sharp(stdout)
    .resize({ width: 640, withoutEnlargement: true })
    .jpeg({ quality: 84 })
    .toBuffer();
  await writeOutputFile(target, jpeg, { overwrite, inputPaths, signal, stage });
  return { path: target, bytes: jpeg.length, sha256: sha256(jpeg) };
}
