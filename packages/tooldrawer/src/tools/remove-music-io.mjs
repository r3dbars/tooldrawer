// WAV/FFmpeg streaming decode, ffprobe inspection, rolling stereo sample queue,
// incremental WAV output writer, video remuxing, and output path planning for
// Remove Background Music.
import { spawn } from "node:child_process";
import { mkdir, open, rm } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { inputError, ToolError, unsupportedError } from "../core/errors.mjs";
import { defaultRemoveMusicOutputExt, FIND_MOMENTS_VIDEO } from "../core/composition.mjs";
import { assertOutputPathAllowed, defaultOutputPath, fileType, hashFile, outputFilePath, temporaryOutputPath, withOutputGroup } from "../core/io.mjs";
import { cutShort, inspectAudio, noSamples, unreadableAudio } from "../core/audio.mjs";
import {
  buildStereoWavHeader,
  createSincResampler,
  encodeStereoPcm16,
  MAX_RESAMPLE_FILTER_FLOATS,
  SCNET_SAMPLE_RATE,
  sincFilterFloatCount,
} from "../shared/remove-music/core.js";

const WAV_READ_FRAMES = 65536;
const WAV_MAX_DATA_BYTES = 0xffffffff - 36;
const tooLong = () => inputError(
  "Separated audio exceeds the 4 GB WAV file size limit.",
  "Split the recording into parts of 6 hours or less.",
);
const STANDALONE_WAV_MODE = 0o644;
export const VIDEO_EXTS = new Set(FIND_MOMENTS_VIDEO);
const VIDEO_EXT_HINT = FIND_MOMENTS_VIDEO.join(", ");
const OPUS_SAMPLE_RATES = new Set([8000, 12000, 16000, 24000, 48000]);

const PCM_READERS = {
  8: (bytes, at) => (bytes[at] - 128) / 128,
  16: (bytes, at) => bytes.readInt16LE(at) / 32768,
  24: (bytes, at) => bytes.readIntLE(at, 3) / 8388608,
  32: (bytes, at) => bytes.readInt32LE(at) / 2147483648,
};

const FLOAT_READERS = {
  32: (bytes, at) => bytes.readFloatLE(at) || 0,
  64: (bytes, at) => bytes.readDoubleLE(at) || 0,
};

// Probe source streams with ffprobe to detect video presence (avoiding crashes
// on audio-only .mp4/.m4v), source audio sample rate (e.g. 48 kHz pro video),
// and duration for streaming progress. Returns null if ffprobe is unavailable.
export async function probeMediaStreams(filePath, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffprobe",
      ["-v", "error", "-show_streams", "-show_format", "-of", "json", filePath],
      { stdio: ["ignore", "pipe", "ignore"], signal },
    );
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out += chunk;
    });
    child.on("error", (err) => {
      if (signal?.aborted) {
        reject(signal.reason || err);
        return;
      }
      resolve(null);
    });
    child.on("close", (code) => {
      if (signal?.aborted) {
        reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
        return;
      }
      if (code !== 0 || !out.trim()) {
        resolve(null);
        return;
      }
      try {
        const parsed = JSON.parse(out);
        const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
        const videoStream = streams.find(
          (s) => s?.codec_type === "video" && s?.disposition?.attached_pic !== 1,
        );
        const audioStream = streams.find((s) => s?.codec_type === "audio");
        const rawSr = Number(audioStream?.sample_rate);
        const audioSampleRate =
          Number.isInteger(rawSr) && rawSr >= 8000 && rawSr <= 192000 ? rawSr : null;
        const rawDur = Number(
          audioStream?.duration ?? videoStream?.duration ?? parsed?.format?.duration,
        );
        const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : null;
        resolve({
          hasVideo: Boolean(videoStream),
          audioSampleRate,
          durationSec,
        });
      } catch {
        resolve(null);
      }
    });
  });
}

// Inspect a WAV header and return a bounded-memory async stereo block stream,
// or null if the file is not an uncompressed 1-2 channel WAV (returning null
// for multichannel >2ch WAVs so ffmpeg `-ac 2` performs ITU-R 5.1 downmix!).
async function openNativeWavStereoStream(filePath, signal) {
  const file = await open(filePath, "r");
  let fmt, handoff = false;
  try {
    fmt = await inspectAudio(file);
    if (!fmt || fmt.unsupported) return null;
    // A known PCM length predicts the size of the stereo 16-bit WAV, including
    // the temporary WAV used to remux video. Compressed streams check as they go.
    if (Math.floor(fmt.frames * SCNET_SAMPLE_RATE / fmt.sampleRate) * 4 > WAV_MAX_DATA_BYTES) throw tooLong();
    // ffmpeg downmixes multichannel surround sound to stereo.
    if (fmt.channels > 2) return null;
    if (
      fmt.sampleRate !== SCNET_SAMPLE_RATE &&
      sincFilterFloatCount(fmt.sampleRate, SCNET_SAMPLE_RATE) > MAX_RESAMPLE_FILTER_FLOATS
    ) {
      return null; // Let ffmpeg handle extreme sample-rate ratios.
    }

    handoff = true;
  } finally {
    if (!handoff) {
      await file.close();
    }
  }

  const { frames, sampleBytes, frameBytes } = fmt;
  const reader = (fmt.float ? FLOAT_READERS : PCM_READERS)[fmt.bits];
  const durationSec = frames / fmt.sampleRate;

  // A generator that never started won't run its finally block. The caller
  // can also close the input if setup fails before the first read.
  const close = () => file.close().catch(() => {});

  async function* rawStereoBlocks() {
    const raw = Buffer.alloc(WAV_READ_FRAMES * frameBytes);
    try {
      for (let done = 0; done < frames; ) {
        signal?.throwIfAborted();
        const wantFrames = Math.min(WAV_READ_FRAMES, frames - done);
        const wantBytes = wantFrames * frameBytes;
        const { bytesRead } = await file.read(raw, 0, wantBytes, fmt.start + done * frameBytes);
        const gotFrames = Math.floor(bytesRead / frameBytes);
        if (gotFrames <= 0) {
          throw cutShort("WAV file");
        }
        const left = new Float32Array(gotFrames);
        const right = new Float32Array(gotFrames);
        for (let f = 0; f < gotFrames; f++) {
          const base = f * frameBytes;
          const c0 = reader(raw, base);
          const l = Number.isFinite(c0) ? Math.max(-1, Math.min(1, c0)) : 0;
          if (fmt.channels === 1) {
            left[f] = l;
            right[f] = l;
          } else {
            const c1 = reader(raw, base + sampleBytes);
            const r = Number.isFinite(c1) ? Math.max(-1, Math.min(1, c1)) : 0;
            left[f] = l;
            right[f] = r;
          }
        }
        done += gotFrames;
        yield { left, right };
      }
    } finally {
      await close();
    }
  }

  // Stream-resample L and R in lockstep using the shared windowed-sinc resampler
  // from core.js so Browser and Node produce identical 44.1 kHz samples and lengths.
  async function* resampledStereoBlocks() {
    const resL = createSincResampler(fmt.sampleRate, SCNET_SAMPLE_RATE);
    const resR = fmt.channels === 1
      ? null
      : createSincResampler(fmt.sampleRate, SCNET_SAMPLE_RATE, { filters: resL.filters });
    for await (const block of rawStereoBlocks()) {
      signal?.throwIfAborted();
      const outL = resL.push(block.left);
      if (resR) {
        const outR = resR.push(block.right);
        const len = Math.min(outL.length, outR.length);
        if (len > 0) {
          yield {
            left: outL.length === len ? outL : outL.subarray(0, len),
            right: outR.length === len ? outR : outR.subarray(0, len),
          };
        }
      } else if (outL.length > 0) {
        yield { left: outL, right: outL };
      }
    }
    signal?.throwIfAborted();
    const tailL = resL.flush();
    if (resR) {
      const tailR = resR.flush();
      const len = Math.min(tailL.length, tailR.length);
      if (len > 0) {
        yield {
          left: tailL.length === len ? tailL : tailL.subarray(0, len),
          right: tailR.length === len ? tailR : tailR.subarray(0, len),
        };
      }
    } else if (tailL.length > 0) {
      yield { left: tailL, right: tailL };
    }
  }

  const blocks = fmt.sampleRate === SCNET_SAMPLE_RATE ? rawStereoBlocks() : resampledStereoBlocks();
  return { durationSec, blocks, close };
}

// True when the sound ffmpeg picks from this file has one channel. It opens the file
// and decodes nothing. Anything unclear is false, and decoding reports the problem.
function hasOneChannel(filePath, signal) {
  return new Promise((resolve) => {
    const child = spawn("ffmpeg", ["-nostdin", "-hide_banner", "-nostats", "-loglevel", "info", "-i", filePath, "-vn", "-t", "0", "-f", "null", "-"],
      { stdio: ["ignore", "ignore", "pipe"], signal });
    let text = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (text.length < 65536) text += chunk;
    });
    child.on("error", () => resolve(false));
    child.on("close", () => {
      const [, picked = ""] = /Output #0[\s\S]*?Stream #0:0[^\n]*?: Audio: ([^\n]*)/.exec(text) ?? [];
      resolve(/, (mono|1 channels)\b/.test(picked));
    });
  });
}

// Stream-decode any audio/video/multichannel input via ffmpeg into bounded-memory
// 44.1 kHz stereo Float32 blocks (no full-file Buffer.concat!).
function openFfmpegStereoStream(filePath, { durationSec = null, signal } = {}) {
  async function* blocks() {
    signal?.throwIfAborted();
    // `-ac 2` turns one channel down 3 dB on each side. Copy it unchanged, as the
    // WAV reader does. More than two channels still need ffmpeg's own mix.
    const toStereo = await hasOneChannel(filePath, signal) ? ["-af", "pan=stereo|c0=c0|c1=c0"] : ["-ac", "2"];
    signal?.throwIfAborted();
    const child = spawn(
      "ffmpeg",
      [
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-loglevel",
        "level+error",
        "-i",
        filePath,
        "-vn",
        "-map_metadata",
        "-1",
        "-fflags",
        "+bitexact",
        "-ar",
        String(SCNET_SAMPLE_RATE),
        ...toStereo,
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "pipe:1",
      ],
      { stdio: ["ignore", "pipe", "pipe"], signal },
    );

    let errText = "";
    let spawnErr = null;
    let closed = false;
    let exitCode = null;

    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (errText.length < 32768) errText += chunk;
    });

    const donePromise = new Promise((resolve) => {
      child.on("error", (err) => {
        spawnErr = err;
        closed = true;
        resolve();
      });
      child.on("close", (code) => {
        exitCode = code;
        closed = true;
        resolve();
      });
    });

    let remainder = Buffer.alloc(0);
    let totalFrames = 0;

    try {
      for await (const chunk of child.stdout) {
        signal?.throwIfAborted();
        const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
        const frames = Math.floor(combined.byteLength / 8); // 2 channels * 4 bytes/sample
        const usableBytes = frames * 8;
        remainder = usableBytes < combined.byteLength
          ? Buffer.from(combined.subarray(usableBytes))
          : Buffer.alloc(0);

        if (frames > 0) {
          const left = new Float32Array(frames);
          const right = new Float32Array(frames);
          for (let i = 0; i < frames; i++) {
            const off = i * 8;
            left[i] = combined.readFloatLE(off);
            right[i] = combined.readFloatLE(off + 4);
          }
          totalFrames += frames;
          yield { left, right };
        }
      }

      await donePromise;

      if (signal?.aborted) {
        throw signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" });
      }
      if (spawnErr) {
        if (spawnErr?.code === "ENOENT") {
          throw unsupportedError(
            "ffmpeg is required to read this audio or video format.",
            "Install ffmpeg, or convert the input to a PCM WAV file.",
          );
        }
        throw unsupportedError("Could not start ffmpeg.", "Check that ffmpeg can run, or use a PCM WAV file.");
      }
      if (/Output file .*does not contain any stream/i.test(errText)) {
        throw inputError(
          "This file contains no readable audio track.",
          "Choose an audio file or a video with an audio track.",
        );
      }
      if (exitCode !== 0) {
        throw unreadableAudio();
      }
      if (totalFrames <= 0) {
        throw noSamples();
      }
    } catch (err) {
      if (spawnErr?.code === "ENOENT") {
        throw unsupportedError(
          "ffmpeg is required to read this audio or video format.",
          "Install ffmpeg, or convert the input to a PCM WAV file.",
        );
      }
      throw err;
    } finally {
      if (!closed) {
        try { child.kill(); } catch {}
      }
    }
  }

  return { durationSec, blocks: blocks() };
}

export async function openStereo44kStream(filePath, probeInfo, signal) {
  const native = await openNativeWavStereoStream(filePath, signal);
  if (native) return native;
  return openFfmpegStereoStream(filePath, {
    durationSec: probeInfo?.durationSec ?? null,
    signal,
  });
}

// Rolling bounded-memory stereo queue backed by an async iterable of { left, right }.
export class StereoSampleQueue {
  constructor(blocks) {
    this._iter = blocks[Symbol.asyncIterator]();
    this._chunks = [];
    this._headOffset = 0;
    this.length = 0;
    this.done = false;
  }

  async fill(needed) {
    while (this.length < needed && !this.done) {
      const step = await this._iter.next();
      if (step.done) {
        this.done = true;
        break;
      }
      const { left, right } = step.value;
      const len = Math.min(left.length, right.length);
      if (len > 0) {
        this._chunks.push({
          left: left.length === len ? left : left.subarray(0, len),
          right: right.length === len ? right : right.subarray(0, len),
        });
        this.length += len;
      }
    }
    return this.length;
  }

  peek(count) {
    const n = Math.min(count, this.length);
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    let written = 0;
    let idx = 0;
    let off = this._headOffset;
    while (written < n && idx < this._chunks.length) {
      const chunk = this._chunks[idx];
      const avail = chunk.left.length - off;
      const take = Math.min(n - written, avail);
      left.set(chunk.left.subarray(off, off + take), written);
      right.set(chunk.right.subarray(off, off + take), written);
      written += take;
      off += take;
      if (off >= chunk.left.length) {
        idx++;
        off = 0;
      }
    }
    return { left, right };
  }

  discard(count) {
    let rem = Math.min(count, this.length);
    this.length -= rem;
    while (rem > 0 && this._chunks.length > 0) {
      const chunk = this._chunks[0];
      const avail = chunk.left.length - this._headOffset;
      if (rem >= avail) {
        rem -= avail;
        this._chunks.shift();
        this._headOffset = 0;
      } else {
        this._headOffset += rem;
        rem = 0;
      }
    }
  }

  async close() {
    this._chunks = [];
    this.length = 0;
    await this._iter.return?.().catch?.(() => {});
  }
}

// Hash the finished temporary file before handing it to the group. Once
// published, neither a failed read nor cancellation can undo the last save.
async function finishOutput(tmp, target, { overwrite, inputPaths, signal, stage }) {
  const info = await hashFile(tmp, signal);
  await assertOutputPathAllowed(target, { overwrite, inputPaths });
  signal?.throwIfAborted();
  if (stage) await stage(tmp, target);
  else await withOutputGroup({ overwrite, signal }, stageFile => stageFile(tmp, target));
  return { path: target, ...info };
}

async function writeAll(file, bytes, position) {
  for (let offset = 0; offset < bytes.byteLength;) {
    const { bytesWritten } = await file.write(bytes, offset, bytes.byteLength - offset, position + offset);
    if (bytesWritten <= 0) throw new ToolError("Short write while writing WAV output.");
    offset += bytesWritten;
  }
}

// Incremental WAV writer that stages to a temp file, writes a 44-byte placeholder
// header, appends finalized soft-limited PCM16 chunks in bounded memory, patches
// the exact RIFF/data byte lengths at offset 0 on EOF, and publishes atomically
// with mode 0644 (for standalone WAVs).
export async function createStreamingWavWriter(
  targetPath,
  { sampleRate = SCNET_SAMPLE_RATE, overwrite = false, inputPaths = [], signal, tempOnly = false } = {},
) {
  const target = tempOnly
    ? targetPath
    : await assertOutputPathAllowed(targetPath, { overwrite, inputPaths });
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const stagePath = tempOnly ? target : temporaryOutputPath(target);
  const mode = tempOnly ? 0o600 : STANDALONE_WAV_MODE;

  const fh = await open(stagePath, "wx", mode);
  let closed = false;
  let handedOff = false;
  let dataBytes = 0;

  try {
    const placeholder = buildStereoWavHeader(0, sampleRate);
    await writeAll(fh, placeholder, 0);
  } catch (err) {
    await fh.close().catch(() => {});
    closed = true;
    await rm(stagePath, { force: true }).catch(() => {});
    throw err;
  }

  return {
    async writeChunk(left, right) {
      if (left.length === 0) return;
      const pcm = encodeStereoPcm16(left, right, { softLimit: true });
      if (dataBytes + pcm.byteLength > WAV_MAX_DATA_BYTES) {
        throw tooLong();
      }
      await writeAll(fh, pcm, 44 + dataBytes);
      dataBytes += pcm.byteLength;
    },

    async finalize(stage) {
      await writeAll(fh, buildStereoWavHeader(dataBytes, sampleRate), 0);
      await fh.sync();
      await fh.close();
      closed = true;

      const result = tempOnly
        ? { path: target }
        : await finishOutput(stagePath, target, { overwrite, inputPaths, signal, stage });
      handedOff = true;
      return { ...result, dataBytes, totalBytes: 44 + dataBytes };
    },

    async abort() {
      if (!closed) {
        closed = true;
        await fh.close().catch(() => {});
      }
      if (!handedOff) {
        await rm(stagePath, { force: true }).catch(() => {});
      }
    },
  };
}

export async function remuxVideoWithAudio({
  inputVideoPath,
  audioWavPath,
  outputVideoPath,
  audioSampleRate,
  overwrite,
  signal,
  stage,
}) {
  const target = await assertOutputPathAllowed(outputVideoPath, {
    overwrite,
    inputPaths: [inputVideoPath],
  });
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const ext = extname(target).toLowerCase();
  const tmpOut = temporaryOutputPath(target, ext || ".mp4");

  const args = [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    inputVideoPath,
    "-i",
    audioWavPath,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
  ];

  let outSampleRate = audioSampleRate || SCNET_SAMPLE_RATE;
  if (ext === ".webm") {
    outSampleRate = OPUS_SAMPLE_RATES.has(audioSampleRate) ? audioSampleRate : 48000;
    args.push("-c:a", "libopus", "-b:a", "192k", "-ar", String(outSampleRate));
  } else {
    args.push("-c:a", "aac", "-b:a", "192k");
    if (audioSampleRate) {
      args.push("-ar", String(audioSampleRate));
    }
    if (ext === ".mp4" || ext === ".mov" || ext === ".m4v") {
      args.push("-movflags", "+faststart");
    }
  }
  // Never pass `-shortest`: preserve 100% of video frames without truncating the tail.
  args.push(tmpOut);

  let handedOff = false;
  try {
    await new Promise((resolve, reject) => {
      const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"], signal });
      let errText = "";
      child.stderr.setEncoding("utf8").on("data", (chunk) => {
        errText += chunk;
      });
      child.on("error", (err) => {
        // Abort emits error before close. Wait until ffmpeg stops writing
        // before removing its temporary file.
        if (signal?.aborted) return;
        if (err?.code === "ENOENT") {
          reject(
            unsupportedError(
              "ffmpeg is required to remux the video with the separated audio track.",
              "Install ffmpeg, or pass a .wav outputPath to export audio only.",
            ),
          );
        } else {
          reject(unsupportedError("Could not start ffmpeg.", "Check that ffmpeg can run, or save the audio as a WAV."));
        }
      });
      child.on("close", (code) => {
        if (signal?.aborted) {
          reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
          return;
        }
        if (/No space left on device|Disk quota exceeded/i.test(errText)) {
          reject(new ToolError("There is not enough space to save the video.", { code: "ENOSPC" }));
          return;
        }
        if (code !== 0) {
          reject(new ToolError("Could not add the separated audio to the video.", {
            hint: "Try an MP4 video or save just the audio as a WAV.",
          }));
          return;
        }
        resolve();
      });
    });

    signal?.throwIfAborted();
    const result = await finishOutput(tmpOut, target, {
      overwrite, inputPaths: [inputVideoPath], signal, stage,
    });
    handedOff = true;
    return { ...result, sampleRate: outSampleRate };
  } finally {
    if (!handedOff) {
      await rm(tmpOut, { force: true }).catch(() => {});
    }
  }
}

export function planOutputPaths({
  absInput,
  outputPath,
  musicOutputPath,
  stem,
  keepVideo,
  hasVideoStream,
}) {
  const inputExt = extname(absInput).toLowerCase();
  const inputIsVideo = hasVideoStream !== undefined ? hasVideoStream : VIDEO_EXTS.has(inputExt);
  // Preserve .webm and .mkv; other video containers become MP4 (including MOV and M4V).
  const planned = defaultRemoveMusicOutputExt(inputExt);
  const defaultVideoExt = planned === ".wav" ? ".mp4" : planned;

  let copyVideo;
  let primaryTarget;

  if (outputPath != null) {
    const resolved = outputFilePath(outputPath);
    const outExt = extname(resolved).toLowerCase();
    if (outExt === ".wav") {
      if (keepVideo === true) {
        throw inputError(
          "Cannot keep video when outputPath ends with .wav.",
          `Use a video output path (${VIDEO_EXT_HINT}) or omit keepVideo.`,
        );
      }
      copyVideo = false;
      primaryTarget = resolved;
    } else if (VIDEO_EXTS.has(outExt)) {
      if (!inputIsVideo) {
        throw inputError(
          `Cannot write a ${outExt.slice(1).toUpperCase()} video from an audio-only input.`,
          "Use a .wav output path.",
        );
      }
      if (keepVideo === false) {
        throw inputError(
          "keepVideo is false, but outputPath is a video file.",
          "Use a .wav output path or enable keepVideo.",
        );
      }
      copyVideo = true;
      primaryTarget = resolved;
    } else if (!outExt) {
      copyVideo = inputIsVideo && keepVideo !== false;
      primaryTarget = `${resolved}${copyVideo ? defaultVideoExt : ".wav"}`;
    } else {
      const type = fileType(resolved);
      throw inputError(
        type ? `This tool saves WAV or video files, not ${type.toUpperCase()}.` : "This tool saves WAV or video files.",
        `Save as .wav (audio) or ${VIDEO_EXT_HINT} (for video inputs).`,
      );
    }
  } else {
    if (keepVideo === true && !inputIsVideo) {
      throw inputError(
        "keepVideo requires a video input file.",
        `Pass a video input (${VIDEO_EXT_HINT}) or omit keepVideo.`,
      );
    }
    copyVideo = inputIsVideo && keepVideo !== false;
    const suffix = stem === "music" ? "-music" : copyVideo ? "-no-music" : "-voice";
    primaryTarget = defaultOutputPath(absInput, suffix + (copyVideo ? defaultVideoExt : ".wav"));
  }

  let musicTarget = null;
  if (stem === "both" || musicOutputPath != null) {
    if (musicOutputPath != null) {
      const resolvedMusic = outputFilePath(musicOutputPath);
      const ext = extname(resolvedMusic).toLowerCase();
      if (!ext) {
        musicTarget = `${resolvedMusic}.wav`;
      } else if (ext === ".wav") {
        musicTarget = resolvedMusic;
      } else {
        throw inputError(
          "musicOutputPath must be a .wav file.",
          "Pass a .wav path for musicOutputPath.",
        );
      }
    } else {
      musicTarget = defaultOutputPath(absInput, "-music.wav", dirname(primaryTarget));
    }
    if (musicTarget === primaryTarget) {
      throw inputError(
        "musicOutputPath cannot be the same as outputPath.",
        "Choose distinct paths for the voice and music outputs.",
      );
    }
  }

  return { primaryTarget, musicTarget, copyVideo };
}
