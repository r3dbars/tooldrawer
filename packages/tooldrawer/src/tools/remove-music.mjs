// Native Node CLI & local MCP implementation for Remove Background Music.
// Separates voice and background music at 44.1 kHz stereo with SCNet via
// onnxruntime-node, streaming decode -> overlap-add -> incremental WAV output
// in bounded memory (supporting multi-hour VODs), with lossless video
// stream-copy remux for MP4/MOV/MKV/WebM via ffmpeg.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, parse } from "node:path";
import ort from "onnxruntime-node";
import { resample } from "../core/audio.mjs";
import { inputError, ToolError, unsupportedError } from "../core/errors.mjs";
import {
  assertOutputPathAllowed,
  ensureReadableFile,
  hashFile,
  localPath,
} from "../core/io.mjs";
import {
  expandOriginModels,
  fetchOriginModel,
  originCacheStatus,
  prepareOriginModels,
  readOriginPins,
} from "../core/origin-assets.mjs";
import { step as stageStep } from "../core/stage.mjs";
import { missingWavFrames } from "../shared/encode-wav.js";
import {
  buildStereoWavHeader,
  encodeStereoPcm16,
  finalizeSeparationMetrics,
  istftScnet,
  packScnetInput,
  padForEvenFrames,
  SCNET_HOP,
  SCNET_N_FFT,
  SCNET_SAMPLE_RATE,
  stftScnet,
  unpackScnetVocals,
} from "../shared/remove-music/core.js";

const TOOL_ID = "remove-music";
const TOOL_TITLE = "Remove Background Music";
const ORIGIN_SHARED_NAME = "remove-music-origins.json";
const ORIGIN_CHECKOUT_REL = "../../../../src/tools/remove-music/origins.json";
const DEFAULT_NODE_CHUNK_SEC = 8;
const WAV_READ_FRAMES = 65536;
const WAV_MAX_DATA_BYTES = 0xffffffff - 36;
const STANDALONE_WAV_MODE = 0o644;
const VALID_STEMS = new Set(["voice", "music", "both"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v"]);
const OPUS_SAMPLE_RATES = new Set([8000, 12000, 16000, 24000, 48000]);

let pinsPromise = null;
let cachedSessionKey = null;
let cachedSessionPromise = null;
let inferenceQueue = Promise.resolve();

function enqueueInference(fn) {
  const task = inferenceQueue.then(fn, fn);
  inferenceQueue = task.then(
    () => {},
    () => {},
  );
  return task;
}

function loadPins() {
  pinsPromise ??= readOriginPins(ORIGIN_SHARED_NAME, ORIGIN_CHECKOUT_REL).catch((err) => {
    pinsPromise = null;
    throw err;
  });
  return pinsPromise;
}

export async function removeMusicModels() {
  return expandOriginModels(await loadPins());
}

export async function prepareRemoveMusicModels(options = {}) {
  return prepareOriginModels(TOOL_ID, TOOL_TITLE, await loadPins(), options);
}

export async function removeMusicCacheStatus() {
  return originCacheStatus(TOOL_ID, await loadPins());
}

async function loadScnetSession({ offline = false, signal, onProgress } = {}) {
  const models = await removeMusicModels();
  const scnetModel = models.find((m) => m.file === "scnet.onnx") || models[0];
  if (!scnetModel) {
    throw inputError("Remove Background Music model pins are incomplete.");
  }

  const sessionKey = scnetModel.sha256;
  if (cachedSessionPromise && cachedSessionKey === sessionKey) {
    return cachedSessionPromise;
  }

  const promise = (async () => {
    const asset = await fetchOriginModel(TOOL_ID, TOOL_TITLE, scnetModel, {
      offline,
      signal,
      onProgress: (ev) => {
        if (ev?.total) {
          onProgress?.({
            stage: "download",
            message: `Downloading ${scnetModel.file}`,
            loaded: ev.loaded,
            total: ev.total,
            progress: 0.05 + 0.1 * (ev.loaded / ev.total),
          });
        }
      },
    });
    signal?.throwIfAborted();
    const session = await stageStep("model_session", () =>
      ort.InferenceSession.create(asset.path || asset.bytes, {
        executionProviders: ["cpu"],
        logSeverityLevel: 3,
      }),
    );
    return { session, sha256: sessionKey };
  })().catch((err) => {
    if (cachedSessionPromise === promise) {
      cachedSessionPromise = null;
      cachedSessionKey = null;
    }
    throw err;
  });

  cachedSessionKey = sessionKey;
  cachedSessionPromise = promise;
  return promise;
}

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
async function probeMediaStreams(filePath, signal) {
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

async function openStereo44kStream(filePath, probeInfo, signal) {
  const native = await openNativeWavStereoStream(filePath, signal);
  if (native) return native;
  return openFfmpegStereoStream(filePath, {
    durationSec: probeInfo?.durationSec ?? null,
    signal,
  });
}

// Rolling bounded-memory stereo queue backed by an async iterable of { left, right }.
class StereoSampleQueue {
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
async function createStreamingWavWriter(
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

async function remuxVideoWithAudio({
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

function planOutputPaths({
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
        `Unsupported output file type: ${outExt}.`,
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

export async function removeMusic({
  inputPath,
  outputPath,
  stem = "voice",
  musicOutputPath,
  keepVideo,
  overwrite = false,
  offline = false,
  full = false,
  chunkSec = DEFAULT_NODE_CHUNK_SEC,
  onProgress = () => {},
  signal,
} = {}) {
  signal?.throwIfAborted();
  void full;

  if (!VALID_STEMS.has(stem)) {
    throw inputError(
      `Invalid stem: "${stem}". Expected "voice", "music", or "both".`,
      'Use stem: "voice", "music", or "both".',
    );
  }
  if (typeof chunkSec !== "number" || !Number.isFinite(chunkSec) || chunkSec <= 0) {
    throw inputError("chunkSec must be a positive finite number.");
  }

  const absInput = await ensureReadableFile(inputPath);
  const inputExt = extname(absInput).toLowerCase();
  const shouldProbe = VIDEO_EXTS.has(inputExt) || keepVideo === true;
  const probeInfo = shouldProbe ? await probeMediaStreams(absInput, signal) : null;
  signal?.throwIfAborted();

  const { primaryTarget, musicTarget, copyVideo } = planOutputPaths({
    absInput,
    outputPath,
    musicOutputPath,
    stem,
    keepVideo,
    hasVideoStream: probeInfo ? probeInfo.hasVideo : undefined,
  });

  const primaryPath = await assertOutputPathAllowed(primaryTarget, {
    overwrite,
    inputPaths: [absInput],
  });
  const musicPath = musicTarget
    ? await assertOutputPathAllowed(musicTarget, { overwrite, inputPaths: [absInput] })
    : null;

  onProgress({ stage: "decode", message: "Opening 44.1 kHz stereo audio stream", progress: 0 });
  const audioStream = await stageStep("input_decode", () =>
    openStereo44kStream(absInput, probeInfo, signal),
  );
  signal?.throwIfAborted();

  onProgress({ stage: "model", message: "Loading SCNet music separation model", progress: 0.05 });
  const { session } = await loadScnetSession({ offline, signal, onProgress });
  signal?.throwIfAborted();

  const sampleRate = SCNET_SAMPLE_RATE;
  const primaryUsesMusic = stem === "music";
  const segSamples = Math.max(SCNET_N_FFT, Math.round(chunkSec * sampleRate));
  const overlap = Math.min(Math.floor(segSamples * 0.25), segSamples - SCNET_HOP);
  const stride = Math.max(SCNET_HOP, segSamples - overlap);

  const runModelChunk = (specData, dims) =>
    enqueueInference(async () => {
      signal?.throwIfAborted();
      let inputTensor = null;
      let outputs = null;
      try {
        inputTensor = new ort.Tensor("float32", specData, dims);
        outputs = await session.run({ spec: inputTensor });
        const outKey = outputs.y ? "y" : Object.keys(outputs)[0];
        const outTensor = outputs[outKey];
        return new Float32Array(outTensor.data);
      } finally {
        if (outputs && typeof outputs === "object") {
          for (const t of Object.values(outputs)) {
            t?.dispose?.();
          }
        }
        inputTensor?.dispose?.();
      }
    });

  let remuxTmpDir = null;
  let primaryWavWriter = null;
  let musicWavWriter = null;
  const queue = new StereoSampleQueue(audioStream.blocks);

  let totalFrames = 0;
  let mixEnergy = 0;
  let voiceEnergy = 0;
  let voicePeak = 0;
  let finalPrimaryPath = null;
  let primaryBytes = 0;
  let primarySha256 = null;
  let outSampleRate = sampleRate;
  let savedMusicPath = null;
  let musicInfo = null;

  try {
    let remuxTmpWavPath = null;
    if (copyVideo) {
      remuxTmpDir = await mkdtemp(join(tmpdir(), "tooldrawer-remove-music-"));
      remuxTmpWavPath = join(remuxTmpDir, "separated.wav");
      primaryWavWriter = await createStreamingWavWriter(remuxTmpWavPath, {
        sampleRate,
        tempOnly: true,
        signal,
      });
    } else {
      primaryWavWriter = await stageStep("output", () =>
        createStreamingWavWriter(primaryPath, {
          sampleRate,
          overwrite,
          inputPaths: [absInput],
          signal,
        }),
      );
    }

    if (musicPath) {
      musicWavWriter = await stageStep("output", () =>
        createStreamingWavWriter(musicPath, {
          sampleRate,
          overwrite,
          inputPaths: [absInput],
          signal,
        }),
      );
    }

    const tailVoiceL = new Float32Array(overlap);
    const tailVoiceR = new Float32Array(overlap);
    const tailW = new Float32Array(overlap);
    let hasTail = false;
    let chunkIdx = 0;

    const estTotalFrames = audioStream.durationSec
      ? Math.max(1, Math.round(audioStream.durationSec * sampleRate))
      : null;

    onProgress({
      stage: "separate",
      message: "Separating voice from background music",
      progress: 0.15,
    });

    for (;;) {
      signal?.throwIfAborted();
      await stageStep("input_decode", () => queue.fill(segSamples + 1));
      if (queue.length === 0) {
        if (chunkIdx === 0) {
          throw inputError("Input audio contains no readable samples.");
        }
        break;
      }

      const actualLen = Math.min(queue.length, segSamples);
      const isLast = queue.length <= segSamples;
      const { left: chunkMixL, right: chunkMixR } = queue.peek(actualLen);

      const pad = padForEvenFrames(actualLen);
      const padLen = actualLen + pad;
      const cL = new Float32Array(padLen);
      const cR = new Float32Array(padLen);
      cL.set(chunkMixL, 0);
      cR.set(chunkMixR, 0);

      const sL = stftScnet(cL);
      const sR = stftScnet(cR);
      const { data: specData, dims } = packScnetInput(sL, sR);

      const y = await stageStep("model_infer", () => runModelChunk(specData, dims));
      signal?.throwIfAborted();

      const { reL, imL, reR, imR } = unpackScnetVocals(y, sL.F, sL.T);
      const vL = istftScnet(reL, imL, sL.F, sL.T, padLen);
      const vR = istftScnet(reR, imR, sR.F, sR.T, padLen);

      // Finalize all non-overlapping samples in this chunk (all of actualLen if isLast,
      // otherwise `stride = segSamples - overlap`, keeping the last `overlap` samples
      // weighted in tail buffers for the next chunk's linear crossfade).
      const emitLen = isLast ? actualLen : stride;
      const outVoiceL = new Float32Array(emitLen);
      const outVoiceR = new Float32Array(emitLen);
      const needMusic = primaryUsesMusic || Boolean(musicWavWriter);
      const outMusicL = needMusic ? new Float32Array(emitLen) : null;
      const outMusicR = needMusic ? new Float32Array(emitLen) : null;

      for (let i = 0; i < emitLen; i++) {
        const sl = Number.isFinite(vL[i]) ? vL[i] : 0;
        const sr = Number.isFinite(vR[i]) ? vR[i] : 0;
        let vl;
        let vr;
        if (hasTail && i < overlap) {
          const wIn = overlap > 0 ? i / overlap : 1;
          const totW = tailW[i] + wIn;
          const inv = totW > 1e-8 ? 1 / totW : 1;
          vl = (tailVoiceL[i] + sl * wIn) * inv;
          vr = (tailVoiceR[i] + sr * wIn) * inv;
        } else {
          vl = sl;
          vr = sr;
        }
        outVoiceL[i] = vl;
        outVoiceR[i] = vr;

        const ml = Number.isFinite(chunkMixL[i]) ? chunkMixL[i] : 0;
        const mr = Number.isFinite(chunkMixR[i]) ? chunkMixR[i] : 0;
        if (needMusic) {
          outMusicL[i] = ml - vl;
          outMusicR[i] = mr - vr;
        }
        mixEnergy += ml * ml + mr * mr;
        voiceEnergy += vl * vl + vr * vr;
        const p = Math.max(Math.abs(vl), Math.abs(vr));
        if (p > voicePeak) voicePeak = p;
      }
      totalFrames += emitLen;

      await stageStep("output", async () => {
        await primaryWavWriter.writeChunk(
          primaryUsesMusic ? outMusicL : outVoiceL,
          primaryUsesMusic ? outMusicR : outVoiceR,
        );
        if (musicWavWriter) {
          await musicWavWriter.writeChunk(outMusicL, outMusicR);
        }
      });

      if (!isLast) {
        for (let j = 0; j < overlap; j++) {
          const i = stride + j;
          const wOut = overlap > 0 ? (overlap - 1 - j) / overlap : 1;
          const sl = Number.isFinite(vL[i]) ? vL[i] : 0;
          const sr = Number.isFinite(vR[i]) ? vR[i] : 0;
          tailVoiceL[j] = sl * wOut;
          tailVoiceR[j] = sr * wOut;
          tailW[j] = wOut;
        }
        hasTail = true;
        queue.discard(stride);
      } else {
        queue.discard(actualLen);
      }

      chunkIdx++;
      const fraction = isLast
        ? 1
        : estTotalFrames
          ? Math.min(0.99, totalFrames / estTotalFrames)
          : Math.min(0.95, 1 - 1 / (chunkIdx + 1));
      onProgress({
        stage: "separate",
        message: "Separating voice from background music",
        progress: 0.15 + 0.75 * fraction,
      });

      if (isLast) break;
    }

    signal?.throwIfAborted();

    if (copyVideo) {
      await primaryWavWriter.finalize();
      primaryWavWriter = null;
      onProgress({ stage: "remux", message: "Copying video stream with separated audio", progress: 0.92 });
      const remuxed = await stageStep("output", () =>
        remuxVideoWithAudio({
          inputVideoPath: absInput,
          audioWavPath: remuxTmpWavPath,
          outputVideoPath: primaryPath,
          audioSampleRate: probeInfo?.audioSampleRate ?? null,
          overwrite,
          signal,
        }),
      );
      finalPrimaryPath = remuxed.path;
      outSampleRate = remuxed.sampleRate;
      const hashed = await hashFile(finalPrimaryPath, signal);
      primaryBytes = hashed.bytes;
      primarySha256 = hashed.sha256;
    } else {
      onProgress({ stage: "encode", message: "Finalizing separated stereo WAV", progress: 0.92 });
      const fin = await stageStep("output", () => primaryWavWriter.finalize());
      primaryWavWriter = null;
      finalPrimaryPath = fin.path;
      const hashed = await hashFile(finalPrimaryPath, signal);
      primaryBytes = hashed.bytes;
      primarySha256 = hashed.sha256;
    }

    if (musicWavWriter) {
      onProgress({ stage: "encode", message: "Finalizing music stem WAV", progress: 0.97 });
      const finMusic = await stageStep("output", () => musicWavWriter.finalize());
      musicWavWriter = null;
      savedMusicPath = finMusic.path;
      const hashedMusic = await hashFile(savedMusicPath, signal);
      musicInfo = {
        bytes: hashedMusic.bytes,
        sha256: hashedMusic.sha256,
      };
    }
  } finally {
    await queue.close();
    if (primaryWavWriter) await primaryWavWriter.abort();
    if (musicWavWriter) await musicWavWriter.abort();
    if (remuxTmpDir) {
      await rm(remuxTmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const metrics = finalizeSeparationMetrics({
    totalFrames,
    mixEnergy,
    voiceEnergy,
    voicePeak,
    sampleRate,
  });

  onProgress({ stage: "done", message: "Background music removed", progress: 1 });

  return {
    tool: TOOL_ID,
    inputPath: absInput,
    path: finalPrimaryPath,
    outputPath: finalPrimaryPath,
    musicPath: savedMusicPath,
    stem,
    videoCopied: copyVideo,
    durationSec: metrics.durationSec,
    sampleRate: outSampleRate,
    channels: 2,
    musicRemovedDb: metrics.musicRemovedDb,
    voiceRatio: metrics.voiceRatio,
    lowVoiceWarning: metrics.lowVoiceWarning,
    bytes: primaryBytes,
    sha256: primarySha256,
    ...(musicInfo ? { musicBytes: musicInfo.bytes, musicSha256: musicInfo.sha256 } : {}),
  };
}
