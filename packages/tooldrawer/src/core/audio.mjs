import { execFile } from "node:child_process";
import { open, readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { promisify } from "node:util";
import { encodeWav } from "../shared/encode-wav.js";
import { inputError, unsupportedError } from "./errors.mjs";
import { ensureReadableFile, sha256, writeOutputFile } from "./io.mjs";

const execFileAsync = promisify(execFile);

function readAscii(bytes, offset, length) {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

export function parseWavBuffer(buf) {
  let bytes;
  if (buf instanceof Uint8Array) {
    bytes = buf;
  } else if (buf instanceof ArrayBuffer) {
    bytes = new Uint8Array(buf);
  } else if (ArrayBuffer.isView(buf)) {
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    throw inputError("Invalid WAV buffer.", "Provide a Buffer, Uint8Array, or ArrayBuffer.");
  }

  if (bytes.byteLength < 12) {
    throw inputError("Invalid WAV data: buffer is too short.", "Ensure the file is a complete WAV recording.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") {
    throw inputError("Invalid WAV header: expected RIFF/WAVE.", "Ensure the file is a standard WAV file.");
  }

  let fmtFound = false;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    const available = bytes.byteLength - chunkStart;
    const clampedSize = Math.min(chunkSize, available);

    if (chunkId === "fmt ") {
      if (clampedSize < 16) {
        throw inputError("Invalid WAV file: truncated fmt chunk.");
      }
      audioFormat = view.getUint16(chunkStart, true);
      channels = view.getUint16(chunkStart + 2, true);
      sampleRate = view.getUint32(chunkStart + 4, true);
      blockAlign = view.getUint16(chunkStart + 12, true);
      bitsPerSample = view.getUint16(chunkStart + 14, true);

      if (audioFormat === 0xfffe) {
        if (clampedSize < 40) {
          throw inputError("Invalid WAV file: truncated WAVE_FORMAT_EXTENSIBLE fmt chunk.");
        }
        audioFormat = view.getUint16(chunkStart + 24, true);
      }
      fmtFound = true;
    } else if (chunkId === "data") {
      dataOffset = chunkStart;
      dataSize = clampedSize;
    }

    if (chunkSize === 0xffffffff) break;
    const nextOffset = chunkStart + chunkSize + (chunkSize & 1);
    if (nextOffset <= offset || nextOffset > bytes.byteLength) break;
    offset = nextOffset;
  }

  if (!fmtFound) {
    throw inputError("Invalid WAV file: missing fmt chunk.");
  }
  if (dataOffset < 0) {
    throw inputError("Invalid WAV file: missing data chunk.");
  }
  if (channels < 1 || sampleRate < 1) {
    throw inputError("Invalid WAV file: invalid channels or sample rate.");
  }

  const isPcm = audioFormat === 1 && (bitsPerSample === 8 || bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = audioFormat === 3 && (bitsPerSample === 32 || bitsPerSample === 64);
  if (!isPcm && !isFloat) {
    throw unsupportedError(
      `Unsupported WAV encoding (format=${audioFormat}, bits=${bitsPerSample}).`,
      "Convert the WAV file to 8/16/24/32-bit PCM or 32-bit IEEE float.",
    );
  }

  const bytesPerSample = bitsPerSample / 8;
  const minFrameBytes = bytesPerSample * channels;
  const frameBytes = blockAlign >= minFrameBytes ? blockAlign : minFrameBytes;
  const frameCount = Math.floor(dataSize / frameBytes);
  const samples = new Float32Array(frameCount);
  const invChannels = 1 / channels;

  for (let f = 0; f < frameCount; f++) {
    const framePos = dataOffset + f * frameBytes;
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const pos = framePos + c * bytesPerSample;
      let val = 0;
      if (audioFormat === 1) {
        if (bitsPerSample === 8) {
          val = (bytes[pos] - 128) / 128;
        } else if (bitsPerSample === 16) {
          val = view.getInt16(pos, true) / 32768;
        } else if (bitsPerSample === 24) {
          let int24 = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
          if (int24 & 0x800000) int24 |= ~0xffffff;
          val = int24 / 8388608;
        } else if (bitsPerSample === 32) {
          val = view.getInt32(pos, true) / 2147483648;
        }
      } else if (audioFormat === 3) {
        val = bitsPerSample === 32 ? view.getFloat32(pos, true) : view.getFloat64(pos, true);
        if (!Number.isFinite(val)) val = 0;
      }
      sum += val;
    }
    const mono = sum * invChannels;
    samples[f] = mono > 1 ? 1 : mono < -1 ? -1 : mono;
  }

  return {
    samples,
    sampleRate,
    channels,
    bitsPerSample,
    durationSec: frameCount / sampleRate,
  };
}

export function resampleLinear(samples, fromRate, toRate) {
  if (!Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) {
    throw inputError("Sample rates must be positive numbers.", "Pass valid source and target sample rates.");
  }
  const input = samples instanceof Float32Array ? samples : Float32Array.from(samples ?? []);
  if (input.length === 0) return new Float32Array(0);
  if (fromRate === toRate) return input;

  const ratio = fromRate / toRate;
  let source = input;

  // Apply a zero-phase box low-pass prefilter when downsampling by >1.5x to reduce aliasing.
  if (ratio > 1.5 && input.length > 2) {
    const half = Math.max(1, Math.floor(ratio / 2));
    const n = input.length;
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      prefix[i + 1] = prefix[i] + input[i];
    }
    const filtered = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const lo = i > half ? i - half : 0;
      const hi = i + half < n ? i + half : n - 1;
      filtered[i] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
    }
    source = filtered;
  }

  const outLength = Math.max(1, Math.round(source.length / ratio));
  const out = new Float32Array(outLength);
  const maxIndex = source.length - 1;

  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    if (idx >= maxIndex) {
      out[i] = source[maxIndex];
    } else {
      const frac = pos - idx;
      out[i] = source[idx] + (source[idx + 1] - source[idx]) * frac;
    }
  }

  return out;
}

async function isWavHeader(absPath) {
  const fh = await open(absPath, "r");
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await fh.read(header, 0, 12, 0);
    return (
      bytesRead >= 12 &&
      header.toString("ascii", 0, 4) === "RIFF" &&
      header.toString("ascii", 8, 12) === "WAVE"
    );
  } finally {
    await fh.close();
  }
}

export async function decodeAudioToMono(inputPath, targetRate = 16000, { signal } = {}) {
  signal?.throwIfAborted();
  if (!Number.isFinite(targetRate) || targetRate <= 0) {
    throw inputError("Target sample rate must be a positive number.");
  }

  const absPath = await ensureReadableFile(inputPath);

  if (await isWavHeader(absPath)) {
    const buf = await readFile(absPath, { signal });
    const parsed = parseWavBuffer(buf);
    const samples =
      parsed.sampleRate === targetRate
        ? parsed.samples
        : resampleLinear(parsed.samples, parsed.sampleRate, targetRate);
    return {
      samples,
      sampleRate: targetRate,
      originalSampleRate: parsed.sampleRate,
      channels: parsed.channels,
      durationSec: samples.length / targetRate,
      format: "wav",
    };
  }

  let stdout;
  try {
    const result = await execFileAsync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        absPath,
        "-ac",
        "1",
        "-ar",
        String(targetRate),
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "pipe:1",
      ],
      {
        maxBuffer: 256 * 1024 * 1024,
        encoding: "buffer",
        signal,
      },
    );
    stdout = result.stdout;
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw unsupportedError(
        "Non-WAV audio requires ffmpeg on PATH.",
        "Convert to WAV or install ffmpeg.",
      );
    }
    if (signal?.aborted || err?.name === "AbortError" || err?.code === "ABORT_ERR") {
      throw err;
    }
    const detail = err?.stderr ? Buffer.from(err.stderr).toString("utf8").trim() : err?.message;
    throw inputError(
      `Failed to decode audio file${detail ? `: ${detail}` : "."}`,
      "Verify the file is a valid audio or video file.",
      { path: absPath },
    );
  }

  const alignedBytes = Math.floor(stdout.byteLength / 4) * 4;
  let samples;
  if (stdout.byteOffset % 4 === 0) {
    samples = new Float32Array(stdout.buffer, stdout.byteOffset, alignedBytes / 4);
  } else {
    const copy = new Uint8Array(alignedBytes);
    copy.set(stdout.subarray(0, alignedBytes));
    samples = new Float32Array(copy.buffer);
  }

  const ext = extname(absPath).slice(1).toLowerCase();
  return {
    samples,
    sampleRate: targetRate,
    originalSampleRate: targetRate,
    channels: 1,
    durationSec: samples.length / targetRate,
    format: ext || "audio",
  };
}

export async function writeMonoWav(outputPath, samples, sampleRate, writeOptions = {}) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw inputError("Sample rate must be a positive number.");
  }

  let int16;
  if (samples instanceof Int16Array) {
    int16 = samples;
  } else if (samples instanceof Float32Array || Array.isArray(samples) || ArrayBuffer.isView(samples)) {
    int16 = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const raw = samples[i];
      const clamped = Number.isFinite(raw) ? (raw > 1 ? 1 : raw < -1 ? -1 : raw) : 0;
      // The same rounding as the website's Audio Enhancer (quantize in src/tools/sound.js), so
      // the CLI and the browser write the same samples for the same audio (docs/parity.md).
      int16[i] = Math.round(clamped * 0x7fff);
    }
  } else {
    throw inputError("Audio samples must be a Float32Array or Int16Array.");
  }

  const blob = encodeWav([int16], sampleRate);
  const wavBuf = Buffer.from(await blob.arrayBuffer());
  const resolvedPath = await writeOutputFile(outputPath, wavBuf, writeOptions);

  return {
    path: resolve(resolvedPath),
    bytes: wavBuf.length,
    sha256: sha256(wavBuf),
    durationSec: int16.length / sampleRate,
    sampleRate,
  };
}
