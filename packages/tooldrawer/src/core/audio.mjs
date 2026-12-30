import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { invalidWavFrame, missingWavFrames, wavHeader } from "../shared/encode-wav.js";
import { corruptInput, inputError, ToolError, unsupportedError } from "./errors.mjs";
import { ensureReadableFile, writeOutputFile } from "./io.mjs";
import { step } from "./stage.mjs";
import { incompleteAudio } from "../shared/audio-copy.js";

// The longest recording one command reads. A 48 kHz mono WAV of 12 hours is
// the last whole hour that fits the format's 4 GB size field.
export const MAX_AUDIO_HOURS = 12;

const WAV_READ_FRAMES = 65536;

const CUT_HINT = "If it is still copying or downloading, run this again when that finishes. If the rest is lost, open the file in an audio app, save it as a new WAV and use that.";
export const cutShort = (kind) => corruptInput(`This ${kind} is incomplete. The end of its sound is missing.`, CUT_HINT);

const invalidWav = (reason) => corruptInput(
  `Invalid WAV file: ${reason}.`,
  "Wait for the recording to finish saving, or export a new PCM WAV from the original.",
);
export const noSamples = () => inputError(
  "Input audio contains no readable samples.",
  "Wait for the recording to finish saving, then choose a copy with sound.",
  { reason: "empty_input" },
);
export const unreadableAudio = () => inputError(
  "Could not read the audio in this file.",
  "Check that the file has finished copying and plays on this computer, or export it as a WAV.",
);
const tooLong = () => inputError(
  `This recording is longer than ${MAX_AUDIO_HOURS} hours.`,
  `Split it into parts of ${MAX_AUDIO_HOURS} hours or less.`,
  { maxHours: MAX_AUDIO_HOURS },
);

// Both mono and stereo readers check the same file before starting a model.
// Leave the handle open for the caller. Other formats go to ffmpeg.
export async function inspectAudio(file) {
  const read = async (offset, length) => {
    const bytes = Buffer.alloc(length);
    const { bytesRead } = await file.read(bytes, 0, length, offset);
    return bytes.subarray(0, bytesRead);
  };
  const { size } = await file.stat();
  const wav = await wavChunks(read, size);
  if (!wav) {
    const kind = await incompleteAudio(read, size);
    if (kind) throw cutShort(kind);
  }
  return wav;
}

async function wavChunks(read, size) {
  const riff = await read(0, 12);
  if (riff.length < 12 || riff.toString("latin1", 0, 4) !== "RIFF" || riff.toString("latin1", 8, 12) !== "WAVE") return null;

  let fmt = null;
  let data = null;
  for (let offset = 12; offset + 8 <= size; ) {
    const head = await read(offset, 8);
    if (head.length < 8) throw cutShort("WAV file");
    const id = head.toString("latin1", 0, 4), length = head.readUInt32LE(4), start = offset + 8;
    if (id === "fmt ") {
      const bytes = await read(start, Math.min(length, size - start, 40));
      if (bytes.length < 16) throw invalidWav("truncated fmt chunk");
      fmt = {
        encoding: bytes.readUInt16LE(0),
        channels: bytes.readUInt16LE(2),
        sampleRate: bytes.readUInt32LE(4),
        blockAlign: bytes.readUInt16LE(12),
        bits: bytes.readUInt16LE(14),
      };
      if (fmt.encoding === 0xfffe) {
        if (bytes.length < 40) throw invalidWav("truncated WAVE_FORMAT_EXTENSIBLE fmt chunk");
        fmt.encoding = bytes.readUInt16LE(24);
      }
    } else if (id === "data") {
      data = { start, bytes: Math.min(length, size - start), stated: length };
    }
    // A recorder that streams its output leaves the last size unset.
    if (length === 0xffffffff) break;
    offset = start + length + (length & 1);
  }

  if (!fmt) throw invalidWav("missing fmt chunk");
  if (!data) throw invalidWav("missing data chunk");
  if (fmt.channels < 1 || fmt.sampleRate < 1 || fmt.sampleRate > 768000) {
    throw invalidWav("invalid channels or sample rate");
  }
  if (invalidWavFrame(fmt.encoding, fmt.channels, fmt.bits, fmt.blockAlign)) {
    throw invalidWav("the sample size does not match the number of channels");
  }
  const sampleBytes = fmt.bits / 8;
  const frameBytes = Math.max(fmt.blockAlign, sampleBytes * fmt.channels, 1);
  const frames = Math.floor(data.bytes / frameBytes);
  // A copy or download that stopped early. What is there would play, so nothing
  // later could tell that the end of the recording is missing.
  if (missingWavFrames(data.stated, data.bytes, frameBytes)) {
    throw corruptInput(
      `This WAV file is incomplete. It has ${data.bytes} of the ${data.stated} bytes of sound it should.`,
      CUT_HINT,
    );
  }
  if (!data.bytes) throw noSamples();
  const pcm = fmt.encoding === 1 && [8, 16, 24, 32].includes(fmt.bits);
  const float = fmt.encoding === 3 && [32, 64].includes(fmt.bits);
  // Phone and voicemail systems save WAV files in other encodings, which ffmpeg reads.
  if (!pcm && !float) return { unsupported: unsupportedError(
    `Unsupported WAV encoding (format=${fmt.encoding}, bits=${fmt.bits}).`,
    "Install ffmpeg, or convert the WAV file to 8/16/24/32-bit PCM or 32-bit IEEE float.",
  ) };
  if (!frames) throw noSamples();
  return { ...fmt, float, sampleBytes, frameBytes, start: data.start, frames };
}

const READERS = {
  8: (bytes, at) => (bytes[at] - 128) / 128,
  16: (bytes, at) => bytes.readInt16LE(at) / 32768,
  24: (bytes, at) => bytes.readIntLE(at, 3) / 8388608,
  32: (bytes, at) => bytes.readInt32LE(at) / 2147483648,
};
const FLOAT_READERS = {
  32: (bytes, at) => bytes.readFloatLE(at) || 0,
  64: (bytes, at) => bytes.readDoubleLE(at) || 0,
};

async function* wavBlocks(path, wav, recoverInverted, signal) {
  const sample = (wav.float ? FLOAT_READERS : READERS)[wav.bits];
  // Keep the same memory budget even for unusually wide multichannel audio.
  const blockFrames = Math.min(WAV_READ_FRAMES, Math.floor(2 ** 20 / wav.frameBytes));
  const bytes = Buffer.alloc(blockFrames * wav.frameBytes);
  const file = await open(path, "r");
  async function readBlock(done) {
    signal?.throwIfAborted();
    const want = Math.min(blockFrames, wav.frames - done) * wav.frameBytes;
    const { bytesRead } = await file.read(bytes, 0, want, wav.start + done * wav.frameBytes);
    const frames = Math.floor(bytesRead / wav.frameBytes);
    if (!frames) throw cutShort("WAV file");
    return frames;
  }
  // Match stereo-pair.js. A later independent channel rules out a reversed
  // microphone, so decide once for the recording before emitting any mono.
  async function invertedPair() {
    let audible = false;
    for (let done = 0; done < wav.frames; ) {
      const frames = await readBlock(done);
      for (let at = 0; at < frames * wav.frameBytes; at += wav.frameBytes) {
        const left = sample(bytes, at), sum = left + sample(bytes, at + wav.sampleBytes);
        if (!Number.isFinite(sum) || Math.abs(sum) > 1 / 32768) return false;
        if (Math.abs(left) > 0.001) audible = true;
      }
      done += frames;
    }
    return audible;
  }
  try {
    const channels = recoverInverted && wav.channels === 2 && await invertedPair() ? 1 : wav.channels;
    for (let done = 0; done < wav.frames; ) {
      const frames = await readBlock(done);
      const mono = new Float32Array(frames);
      for (let f = 0; f < frames; f++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += sample(bytes, f * wav.frameBytes + c * wav.sampleBytes);
        mono[f] = Math.max(-1, Math.min(1, sum / channels));
      }
      done += frames;
      yield mono;
    }
  } finally {
    await file.close();
  }
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

// Change the sample rate of a stream with a windowed-sinc low-pass filter, so
// sound above the new rate's range is removed instead of folding into speech.
export async function* resample(blocks, from, to) {
  if (from === to) {
    yield* blocks;
    return;
  }
  const divisor = gcd(from, to), up = to / divisor, down = from / divisor;
  // Level up to about 86% of the narrower range, silent just past its edge.
  const cutoff = 0.95 * Math.min(1, to / from);
  const half = Math.ceil(32 / cutoff), taps = 2 * half;
  // One filter per position between two input samples. Common rates need at
  // most 640; an unusual pair rounds to the nearest of 1,024.
  const phases = Math.min(up, 1024);
  const filters = Array.from({ length: phases + 1 }, () => null);
  const filterFor = (phase) => {
    const filter = new Float32Array(taps);
    let sum = 0;
    for (let j = 0; j < taps; j++) {
      const t = j - half + 1 - phase / phases;
      const x = Math.PI * cutoff * t, w = Math.PI * t / half;
      const window = Math.abs(t) < half ? 0.42 + 0.5 * Math.cos(w) + 0.08 * Math.cos(2 * w) : 0;
      filter[j] = (x ? Math.sin(x) / x : 1) * window;
      sum += filter[j];
    }
    return filter.map((v) => v / sum);
  };

  // `held` starts at input sample `base`; zeros stand in before the recording.
  let held = new Float32Array(half), base = -half, read = 0, made = 0;
  const convert = (block, last) => {
    const input = new Float32Array(held.length + block.length + (last ? half + 1 : 0));
    input.set(held);
    input.set(block, held.length);
    read += block.length;
    const total = Math.max(1, Math.round((read * up) / down));
    const out = [];
    for (;;) {
      const position = made * down, whole = Math.floor(position / up);
      if (last ? made >= total : whole + half >= read) break;
      const phase = Math.round(((position % up) * phases) / up);
      const filter = (filters[phase] ??= filterFor(phase));
      const start = whole - half + 1 - base;
      let v = 0;
      for (let j = 0; j < taps; j++) v += input[start + j] * filter[j];
      out.push(v);
      made++;
    }
    const keep = Math.floor((made * down) / up) - half + 1 - base;
    held = input.slice(keep);
    base += keep;
    return Float32Array.from(out);
  };
  for await (const block of blocks) {
    const out = convert(block, false);
    if (out.length) yield out;
  }
  if (read) yield convert(new Float32Array(0), true);
}

// Raw samples have no timestamps. Materialize the gap before a late audio
// track so the first sample is at movie time zero, even for streaming subtitles.
export const VIDEO_AUDIO_FILTER = "aresample=async=1:first_pts=0";

// Decode any other format with ffmpeg, reading its output as it arrives. The
// channels are averaged here, as the website and the WAV reader do: ffmpeg's own
// stereo to mono mix is 3 dB louder and can clip.
async function* ffmpegBlocks(audio, path, rate, signal, unsupported, videoClock) {
  // Each log line carries its level, so the length and any error can be told apart.
  const child = spawn("ffmpeg", [
    "-nostdin", "-hide_banner", "-nostats", "-loglevel", "level+info",
    "-i", path, "-vn", ...(videoClock ? ["-map", "0:a:0?", "-af", VIDEO_AUDIO_FILTER] : []),
    "-map_metadata", "-1", "-fflags", "+bitexact", "-ar", String(rate), "-f", "wav", "-acodec", "pcm_f32le", "pipe:1",
  ], { stdio: ["ignore", "pipe", "pipe"], signal });
  let log = "", noAudio = false, failure, partial = false;
  child.stderr.setEncoding("utf8").on("data", (text) => {
    const lines = (log + text).split("\n");
    log = lines.pop();
    for (const line of lines) {
      const length = /^\[info\]\s+Duration: (\d+):(\d+):([\d.]+)/.exec(line);
      if (length) audio.seconds ??= length[1] * 3600 + length[2] * 60 + Number(length[3]);
      // An indexed MP4 or M4A can decode with exit 0 even when the
      // demuxer reports a missing packet for the requested audio stream.
      if (/\[error\] stream \d+, offset 0x[0-9a-f]+: partial file\s*$/i.test(line)) partial = true;
      // With video disabled, ffmpeg has nothing to write for a video-only file.
      // Other decoder errors can include file paths and multiple lines of logs.
      if (/\[(?:error|fatal)\] Output file .*does not contain any stream/i.test(line)) noAudio = true;
    }
  });
  const ended = new Promise((resolve) => {
    child.on("error", resolve);
    child.on("close", (code) => resolve(code ? Error("ffmpeg stopped") : null));
  });
  let rest = Buffer.alloc(0), channels = 0, done = false;
  try {
    for await (const chunk of child.stdout) {
      let bytes = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      if (!channels) {
        // The WAV header holds the channel count, then the samples follow "data" and a size.
        const data = bytes.indexOf("data", 36);
        if (data < 0 || bytes.length < data + 8) {
          rest = bytes;
          continue;
        }
        channels = bytes.readUInt16LE(22);
        bytes = bytes.subarray(data + 8);
      }
      const frames = Math.floor(bytes.length / 4 / channels), used = frames * 4 * channels;
      rest = bytes.subarray(used);
      if (!frames) continue;
      const samples = new Float32Array(new Uint8Array(bytes.subarray(0, used)).buffer);
      if (channels === 1) {
        yield samples;
        continue;
      }
      const mono = new Float32Array(frames);
      for (let f = 0; f < frames; f++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += samples[f * channels + c];
        mono[f] = sum / channels;
      }
      yield mono;
    }
    done = true;
  } catch (error) {
    failure = error;
  } finally {
    if (!done) child.kill();
  }
  failure = (await ended) ?? failure;
  signal?.throwIfAborted();
  if (failure && unsupported) throw unsupported;
  if (failure?.code === "ENOENT") {
    throw unsupportedError("Non-WAV audio requires ffmpeg on PATH.", "Convert to WAV or install ffmpeg.");
  }
  if (partial || failure) await step("input_read", () => {
    if (partial) throw cutShort("file");
    if (noAudio) throw inputError("This file has no audio track.", "Choose a video with sound or an audio file.");
    throw unreadableAudio();
  });
}

async function* limited(blocks, rate, signal) {
  const limit = MAX_AUDIO_HOURS * 3600 * rate;
  let left = limit;
  for await (const block of blocks) {
    signal?.throwIfAborted();
    if ((left -= block.length) < 0) {
      throw tooLong();
    }
    yield block;
  }
  // Silence has samples. An empty or unfinished recording has none, so
  // saving an empty transcript would incorrectly mark a batch item done.
  signal?.throwIfAborted();
  if (left === limit) {
    await step("input_read", () => {
      throw noSamples();
    });
  }
}

// Open a recording as mono blocks at `rate`, decoded as they are read, so its
// length never decides how much memory a tool needs. `seconds` is the length
// the file states, for progress only; ffmpeg reports it with the first block.
export async function openAudio(inputPath, rate, { signal, videoClock = false, recoverInverted = false } = {}) {
  const path = await ensureReadableFile(inputPath);
  signal?.throwIfAborted();
  const wav = await step("input_read", async () => {
    const file = await open(path, "r");
    try {
      const format = await inspectAudio(file);
      if (format && format.frames > MAX_AUDIO_HOURS * 3600 * format.sampleRate) throw tooLong();
      return format;
    } finally {
      await file.close();
    }
  });
  const audio = { seconds: wav?.frames ? wav.frames / wav.sampleRate : null };
  audio.blocks = limited(
    wav?.frames !== undefined
      ? resample(wavBlocks(path, wav, recoverInverted, signal), wav.sampleRate, rate)
      : ffmpegBlocks(audio, path, rate, signal, wav?.unsupported, videoClock),
    rate, signal,
  );
  return audio;
}

// Buffers a stream of blocks so a tool can look ahead and take exact lengths.
export class SampleQueue {
  #blocks;
  #held = [];
  length = 0;
  ended = false;

  constructor(blocks) {
    this.#blocks = blocks[Symbol.asyncIterator]();
  }

  // Read until `count` samples are waiting or the recording ends.
  async fill(count) {
    while (this.length < count && !this.ended) {
      const { value, done } = await this.#blocks.next();
      if (done) this.ended = true;
      else {
        this.#held.push(value);
        this.length += value.length;
      }
    }
  }

  // The waiting samples, up to `count`, left in place.
  peek(count = this.length) {
    const out = new Float32Array(Math.min(count, this.length));
    let at = 0;
    for (const block of this.#held) {
      if (at === out.length) break;
      const part = block.subarray(0, out.length - at);
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  take(count) {
    const out = this.peek(count);
    this.length -= out.length;
    let left = out.length;
    while (left && this.#held[0].length <= left) left -= this.#held.shift().length;
    if (left) this.#held[0] = this.#held[0].slice(left);
    return out;
  }

  // Stop reading early and release the file or ffmpeg.
  close() {
    return this.#blocks.return?.();
  }
}

// A whole recording in memory, for short clips.
export async function decodeAudioToMono(inputPath, sampleRate = 16000, options) {
  const queue = new SampleQueue((await openAudio(inputPath, sampleRate, options)).blocks);
  await queue.fill(Infinity);
  const samples = queue.take(queue.length);
  return { samples, sampleRate, durationSec: samples.length / sampleRate };
}

// Float samples to 16-bit PCM, rounded as the website's Clean Up Audio rounds
// them (quantize in src/tools/sound.js), so both write the same samples for the
// same audio (docs/parity.md).
export function toPcm16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = Math.round(Math.max(-1, Math.min(1, samples[i] || 0)) * 0x7fff);
  }
  return out;
}

const bytesOf = (view) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

// Save `length` mono samples, delivered in blocks, as a 16-bit WAV.
export async function writeMonoWav(outputPath, blocks, length, sampleRate, writeOptions = {}) {
  const hash = createHash("sha256");
  async function* file() {
    const header = new Uint8Array(wavHeader(length * 2, sampleRate));
    hash.update(header);
    yield header;
    let remaining = length;
    for await (const block of blocks) {
      remaining -= block.length;
      if (remaining < 0) throw new ToolError("The audio is longer than the WAV header indicates.");
      const bytes = bytesOf(toPcm16(block));
      hash.update(bytes);
      yield bytes;
    }
    if (remaining !== 0) throw new ToolError("The audio ended before the WAV was complete.");
  }
  const path = await writeOutputFile(outputPath, file(), writeOptions);
  return { path, bytes: 44 + length * 2, sha256: hash.digest("hex"), durationSec: length / sampleRate, sampleRate };
}

export const clock = (seconds) => {
  const whole = Math.floor(seconds), two = (n) => String(n).padStart(2, "0");
  const minutes = Math.floor(whole / 60) % 60, hours = Math.floor(whole / 3600);
  return hours ? `${hours}:${two(minutes)}:${two(whole % 60)}` : `${minutes}:${two(whole % 60)}`;
};
