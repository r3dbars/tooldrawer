// WAV/FFmpeg streaming decode, ffprobe inspection, rolling stereo sample queue,
// incremental WAV output writer, video remuxing, and output path planning for
// Remove Background Music.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join, parse } from "node:path";
import { resample } from "../core/audio.mjs";
import { inputError, ToolError, unsupportedError } from "../core/errors.mjs";
import { assertOutputPathAllowed, localPath } from "../core/io.mjs";
import { missingWavFrames } from "../shared/encode-wav.js";
import {
  buildStereoWavHeader,
  encodeStereoPcm16,
  SCNET_SAMPLE_RATE,
} from "../shared/remove-music/core.js";

const WAV_READ_FRAMES = 65536;
const WAV_MAX_DATA_BYTES = 0xffffffff - 36;
const STANDALONE_WAV_MODE = 0o644;
export const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v"]);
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
      { stdio: ["ignore", "pipe", "pipe"], signal },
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
  const readSlice = async (offset, length) => {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await file.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  };

  let fmt = null;
  let data = null;
  let frames = 0;
  let sampleBytes = 0;
  let frameBytes = 0;
  let isFloat = false;
  let handoff = false;

  try {
    const { size } = await file.stat();
    const riff = await readSlice(0, 12);
    if (
      riff.length < 12 ||
      riff.toString("latin1", 0, 4) !== "RIFF" ||
      riff.toString("latin1", 8, 12) !== "WAVE"
    ) {
      return null;
    }

    for (let offset = 12; offset + 8 <= size; ) {
      const head = await readSlice(offset, 8);
      if (head.length < 8) break;
      const id = head.toString("latin1", 0, 4);
      const length = head.readUInt32LE(4);
      const start = offset + 8;
      if (id === "fmt ") {
        const bytes = await readSlice(start, Math.min(length, size - start, 40));
        if (bytes.length < 16) throw inputError("Invalid WAV file: truncated fmt chunk.");
        fmt = {
          encoding: bytes.readUInt16LE(0),
          channels: bytes.readUInt16LE(2),
          sampleRate: bytes.readUInt32LE(4),
          blockAlign: bytes.readUInt16LE(12),
          bits: bytes.readUInt16LE(14),
        };
        if (fmt.encoding === 0xfffe) {
          if (bytes.length < 40) throw inputError("Invalid WAV file: truncated WAVE_FORMAT_EXTENSIBLE fmt chunk.");
          fmt.encoding = bytes.readUInt16LE(24);
        }
      } else if (id === "data") {
        data = { start, bytes: Math.min(length, size - start), stated: length };
      }
      if (length === 0xffffffff) break;
      offset = start + length + (length & 1);
    }

    if (!fmt) throw inputError("Invalid WAV file: missing fmt chunk.");
    if (!data) throw inputError("Invalid WAV file: missing data chunk.");
    if (fmt.channels < 1 || fmt.sampleRate < 1 || fmt.sampleRate > 768000) {
      throw inputError("Invalid WAV file: invalid channels or sample rate.");
    }
    sampleBytes = fmt.bits / 8;
    frameBytes = Math.max(fmt.blockAlign, sampleBytes * fmt.channels, 1);
    if (missingWavFrames(data.stated, data.bytes, frameBytes)) {
      throw inputError("This WAV file is incomplete. The end of its sound is missing.");
    }
    frames = Math.floor(data.bytes / frameBytes);
    if (frames <= 0) {
      throw inputError("Input audio contains no readable samples.");
    }
    // Hand off multichannel (>2ch, e.g. 5.1/7.1) WAVs to ffmpeg (`-ac 2`) so
    // Center dialogue and surround channels are properly ITU-R downmixed.
    if (fmt.channels > 2) return null;

    const isPcm = fmt.encoding === 1 && [8, 16, 24, 32].includes(fmt.bits);
    isFloat = fmt.encoding === 3 && [32, 64].includes(fmt.bits);
    if (!isPcm && !isFloat) return null; // Let ffmpeg handle compressed WAV encodings.

    handoff = true;
  } finally {
    if (!handoff) {
      await file.close();
    }
  }

  const reader = (isFloat ? FLOAT_READERS : PCM_READERS)[fmt.bits];
  const durationSec = frames / fmt.sampleRate;

  async function* rawStereoBlocks() {
    const raw = Buffer.alloc(WAV_READ_FRAMES * frameBytes);
    try {
      for (let done = 0; done < frames; ) {
        signal?.throwIfAborted();
        const wantFrames = Math.min(WAV_READ_FRAMES, frames - done);
        const wantBytes = wantFrames * frameBytes;
        const { bytesRead } = await file.read(raw, 0, wantBytes, data.start + done * frameBytes);
        const gotFrames = Math.floor(bytesRead / frameBytes);
        if (gotFrames <= 0) {
          throw inputError("This WAV file is incomplete. The end of its sound is missing.");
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
      await file.close().catch(() => {});
    }
  }

  if (fmt.sampleRate === SCNET_SAMPLE_RATE) {
    return { durationSec, blocks: rawStereoBlocks() };
  }

  // Stream-resample L and R in lockstep from a single file pass.
  async function* resampledStereoBlocks() {
    const srcIter = rawStereoBlocks()[Symbol.asyncIterator]();
    const rightQueue = [];
    let srcDone = false;

    async function* leftSource() {
      for (;;) {
        const step = await srcIter.next();
        if (step.done) {
          srcDone = true;
          return;
        }
        rightQueue.push(step.value.right);
        yield step.value.left;
      }
    }

    async function* rightSource() {
      for (;;) {
        while (rightQueue.length > 0) {
          yield rightQueue.shift();
        }
        if (srcDone) return;
        const step = await srcIter.next();
        if (step.done) {
          srcDone = true;
          return;
        }
        yield step.value.right;
      }
    }

    const resL = resample(leftSource(), fmt.sampleRate, SCNET_SAMPLE_RATE)[Symbol.asyncIterator]();
    const resR = resample(rightSource(), fmt.sampleRate, SCNET_SAMPLE_RATE)[Symbol.asyncIterator]();
    try {
      for (;;) {
        signal?.throwIfAborted();
        const stepL = await resL.next();
        const stepR = await resR.next();
        if (stepL.done || stepR.done) break;
        const len = Math.min(stepL.value.length, stepR.value.length);
        if (len > 0) {
          yield {
            left: stepL.value.length === len ? stepL.value : stepL.value.subarray(0, len),
            right: stepR.value.length === len ? stepR.value : stepR.value.subarray(0, len),
          };
        }
      }
    } finally {
      await resL.return?.().catch?.(() => {});
      await resR.return?.().catch?.(() => {});
      await srcIter.return?.().catch?.(() => {});
    }
  }

  return { durationSec, blocks: resampledStereoBlocks() };
}

// Stream-decode any audio/video/multichannel input via ffmpeg into bounded-memory
// 44.1 kHz stereo Float32 blocks (no full-file Buffer.concat!).
function openFfmpegStereoStream(filePath, { durationSec = null, signal } = {}) {
  async function* blocks() {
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
        "-ac",
        "2",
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
        throw inputError(`Could not run ffmpeg to decode input: ${spawnErr.message || spawnErr}`);
      }
      if (/Output file .*does not contain any stream/i.test(errText)) {
        throw inputError(
          "This file contains no readable audio track.",
          "Choose an audio file or a video with an audio track.",
        );
      }
      if (exitCode !== 0) {
        const reason = errText.trim().split("\n").pop() || `exit code ${exitCode}`;
        throw inputError(`Could not decode audio with ffmpeg: ${reason}`);
      }
      if (totalFrames <= 0) {
        throw inputError("Input audio contains no readable samples.");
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
  const stagePath = tempOnly
    ? target
    : join(dir, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  const mode = tempOnly ? 0o600 : STANDALONE_WAV_MODE;

  const fh = await open(stagePath, "wx", mode);
  let closed = false;
  let published = false;
  let dataBytes = 0;

  try {
    const placeholder = buildStereoWavHeader(0, sampleRate);
    await fh.write(placeholder, 0, placeholder.byteLength, 0);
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
        throw inputError(
          "Separated audio exceeds the 4 GB WAV file size limit.",
          "Split recordings longer than ~6.7 hours into smaller segments.",
        );
      }
      let offset = 0;
      while (offset < pcm.byteLength) {
        const { bytesWritten } = await fh.write(
          pcm,
          offset,
          pcm.byteLength - offset,
          44 + dataBytes + offset,
        );
        if (bytesWritten <= 0) throw new ToolError("Short write while writing WAV output.");
        offset += bytesWritten;
      }
      dataBytes += pcm.byteLength;
    },

    async finalize() {
      const header = buildStereoWavHeader(dataBytes, sampleRate);
      await fh.write(header, 0, header.byteLength, 0);
      await fh.close();
      closed = true;

      if (tempOnly) {
        published = true;
        return { path: target, dataBytes, totalBytes: 44 + dataBytes };
      }

      signal?.throwIfAborted();
      if (overwrite) {
        await rename(stagePath, target);
      } else {
        try {
          await link(stagePath, target);
          await rm(stagePath, { force: true }).catch(() => {});
        } catch (err) {
          if (err?.code === "EEXIST") {
            throw inputError(
              `Output file already exists: ${target}`,
              "Choose a new output path, or pass --overwrite (CLI) / overwrite: true (MCP) to replace it.",
              { path: target },
            );
          }
          if (await lstat(target).then(() => true, () => false)) {
            throw inputError(
              `Output file already exists: ${target}`,
              "Choose a new output path, or pass --overwrite (CLI) / overwrite: true (MCP) to replace it.",
              { path: target },
            );
          }
          await rename(stagePath, target);
        }
      }
      published = true;
      return { path: target, dataBytes, totalBytes: 44 + dataBytes };
    },

    async abort() {
      if (!closed) {
        closed = true;
        await fh.close().catch(() => {});
      }
      if (!published) {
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
}) {
  const target = await assertOutputPathAllowed(outputVideoPath, {
    overwrite,
    inputPaths: [inputVideoPath],
  });
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const ext = extname(target).toLowerCase();
  const tmpOut = join(dir, `.${basename(target)}.${process.pid}.${randomUUID()}${ext || ".mp4"}`);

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

  let published = false;
  try {
    await new Promise((resolve, reject) => {
      const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"], signal });
      let errText = "";
      child.stderr.setEncoding("utf8").on("data", (chunk) => {
        errText += chunk;
      });
      child.on("error", (err) => {
        if (err?.code === "ENOENT") {
          reject(
            unsupportedError(
              "ffmpeg is required to remux the video with the separated audio track.",
              "Install ffmpeg, or pass a .wav outputPath to export audio only.",
            ),
          );
        } else {
          reject(new ToolError(`Could not run ffmpeg to remux video: ${err.message || err}`));
        }
      });
      child.on("close", (code) => {
        if (signal?.aborted) {
          reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
          return;
        }
        if (code !== 0) {
          const reason = errText.trim().split("\n").pop() || `exit code ${code}`;
          reject(new ToolError(`ffmpeg failed to remux video: ${reason}`));
          return;
        }
        resolve();
      });
    });

    signal?.throwIfAborted();
    if (overwrite) {
      await rename(tmpOut, target);
    } else {
      try {
        await link(tmpOut, target);
        await rm(tmpOut, { force: true }).catch(() => {});
      } catch (err) {
        if (err?.code === "EEXIST") {
          throw inputError(
            `Output file already exists: ${target}`,
            "Choose a new output path, or pass --overwrite (CLI) / overwrite: true (MCP) to replace it.",
            { path: target },
          );
        }
        if (await lstat(target).then(() => true, () => false)) {
          throw inputError(
            `Output file already exists: ${target}`,
            "Choose a new output path, or pass --overwrite (CLI) / overwrite: true (MCP) to replace it.",
            { path: target },
          );
        }
        await rename(tmpOut, target);
      }
    }
    published = true;
    return { path: target, sampleRate: outSampleRate };
  } finally {
    if (!published) {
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
  const parsedInput = parse(absInput);
  const inputExt = parsedInput.ext.toLowerCase();
  const inputIsVideo = hasVideoStream !== undefined ? hasVideoStream : VIDEO_EXTS.has(inputExt);
  // Preserve .webm and .mkv container extensions when stream-copying video.
  const defaultVideoExt = inputExt === ".webm" || inputExt === ".mkv" ? inputExt : ".mp4";

  let copyVideo;
  let primaryTarget;

  const asked = typeof outputPath === "string" ? outputPath.trim() : "";
  if (asked) {
    const resolved = localPath(asked);
    const outExt = extname(resolved).toLowerCase();
    if (outExt === ".wav") {
      if (keepVideo === true) {
        throw inputError(
          "Cannot keep video when outputPath ends with .wav.",
          "Use a video output path (.mp4, .mov, .mkv, .webm) or omit keepVideo.",
          { path: resolved },
        );
      }
      copyVideo = false;
      primaryTarget = resolved;
    } else if (VIDEO_EXTS.has(outExt)) {
      if (!inputIsVideo) {
        throw inputError(
          `Cannot write a ${outExt.slice(1).toUpperCase()} video from an audio-only input.`,
          "Use a .wav output path.",
          { path: resolved },
        );
      }
      if (keepVideo === false) {
        throw inputError(
          "keepVideo is false, but outputPath is a video file.",
          "Use a .wav output path or enable keepVideo.",
          { path: resolved },
        );
      }
      copyVideo = true;
      primaryTarget = resolved;
    } else if (!outExt) {
      copyVideo = inputIsVideo && keepVideo !== false;
      primaryTarget = `${resolved}${copyVideo ? defaultVideoExt : ".wav"}`;
    } else {
      throw inputError(
        `This tool saves WAV or video files, not ${outExt.slice(1).toUpperCase()}.`,
        "Save as .wav (audio) or .mp4, .mov, .mkv, .webm (for video inputs).",
        { path: resolved },
      );
    }
  } else {
    if (keepVideo === true && !inputIsVideo) {
      throw inputError(
        "keepVideo requires a video input file.",
        "Pass a video input (.mp4, .mov, .mkv, .webm) or omit keepVideo.",
      );
    }
    copyVideo = inputIsVideo && keepVideo !== false;
    if (copyVideo) {
      const suffix = stem === "music" ? "-music" : "-no-music";
      primaryTarget = join(parsedInput.dir, `${parsedInput.name}${suffix}${defaultVideoExt}`);
    } else {
      const suffix = stem === "music" ? "-music" : "-voice";
      primaryTarget = join(parsedInput.dir, `${parsedInput.name}${suffix}.wav`);
    }
  }

  let musicTarget = null;
  const askedMusic = typeof musicOutputPath === "string" ? musicOutputPath.trim() : "";
  if (stem === "both" || askedMusic) {
    if (askedMusic) {
      const resolvedMusic = localPath(askedMusic);
      const ext = extname(resolvedMusic).toLowerCase();
      if (!ext) {
        musicTarget = `${resolvedMusic}.wav`;
      } else if (ext === ".wav") {
        musicTarget = resolvedMusic;
      } else {
        throw inputError(
          `musicOutputPath must be a .wav file, got ${ext}.`,
          "Pass a .wav path for musicOutputPath.",
          { path: resolvedMusic },
        );
      }
    } else {
      musicTarget = join(dirname(primaryTarget), `${parsedInput.name}-music.wav`);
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
