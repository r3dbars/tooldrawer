import { Input, BlobSource, ALL_FORMATS, AudioBufferSink, EncodedPacketSink } from "mediabunny";
import { mixMono, resampleMono } from "./mono.js";
import { audibleMicSample, invertedStereo, sideMeter, sidesDiffer } from "./stereo-pair.js";
import { joinPiece, pauseMeter } from "./pauses.js";
import { encodeWav } from "./encode-wav.js";
import { wavFileProblem } from "./wav-input.js";
import { keepVoice } from "./voice-mix.js";
import { MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB } from "./limits.js";

// PEAK: samples behind one bar of the timeline.
const RATE = 48000, SECONDS = 20, PEAK = 4800;
const tooLong = () => Object.assign(new Error(`This recording is over ${MAX_CLEAN_AUDIO_HOURS} hours. Choose a shorter one, or trim it first.`), { code: "too_large" });

// Chrome may smooth over small timestamp gaps in AAC. Each AAC access
// unit decodes to one buffer. Use the container clock so gaps don't add
// up to seconds of drift on a long interview.
async function* timedBuffers(track) {
  const buffers = new AudioBufferSink(track).buffers();
  if (await track.getCodec() !== "aac") {
    yield* buffers;
    return;
  }
  const packets = new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true });
  try {
    for await (const decoded of buffers) {
      const packet = await packets.next();
      yield { buffer: decoded.buffer, timestamp: packet.value?.timestamp ?? decoded.timestamp };
    }
  } finally {
    await packets.return();
  }
}

// A mic cable wired backwards records one voice twice, upside down. Only a recording
// that cancels from start to end counts, so ordinary stereo stops at its first sound.
async function reversedPair(track, signal, pause) {
  if (await track.getNumberOfChannels() !== 2) return false;
  let audible = false, lastYield = performance.now();
  for await (const { buffer } of new AudioBufferSink(track).buffers()) {
    signal.throwIfAborted();
    if (buffer.numberOfChannels !== 2) return false;
    const pair = [buffer.getChannelData(0), buffer.getChannelData(1)];
    // A packet of low-level mic noise can precede the first spoken word.
    // Check polarity per packet, but require audible signal somewhere.
    if (!await invertedStereo(buffer.length, (i, c) => pair[c][i], pause, true)) return false;
    audible ||= pair[0].some(audibleMicSample);
    if (performance.now() - lastYield > 8) {
      await pause();
      lastYield = performance.now();
    }
  }
  return audible;
}

// Group packets before resampling. Whole-second blocks avoid accumulating
// fractional sample errors, even for a two-hour 44.1 kHz recording.
// Each block is [left, right], or [mono] when the recording has no two sides.
async function* blocks(track, signal, limit, padding, nextTask) {
  let block, rate, origin, used = 0, total = 0;
  function convert() {
    return Promise.all(block.map(async side => {
      const samples = side.subarray(0, used);
      return rate === RATE ? samples : (await resampleMono(samples, rate, RATE)).getChannelData(0);
    }));
  }
  const pause = async () => { await nextTask(); signal.throwIfAborted(); };
  const reversed = await reversedPair(track, signal, pause);
  for await (const { buffer, timestamp } of timedBuffers(track)) {
    signal.throwIfAborted();
    if (!block) {
      rate = buffer.sampleRate;
      origin = Math.max(0, timestamp);
      block = [new Float32Array(rate * SECONDS)];
    }
    if (buffer.sampleRate !== rate) throw Object.assign(new Error("The sample rate changed. Try a WAV copy."), { code: "unsupported_format" });
    // Missing packets leave gaps in a recording. Preserve their silence
    // and trim overlapping samples (including negative encoder preroll).
    const start = Math.round((timestamp - origin) * rate);
    const end = start + buffer.length;
    if (end > (limit + padding) * rate) throw tooLong();
    const pair = buffer.numberOfChannels === 2;
    const sides = [pair ? buffer.getChannelData(0) : mixMono(buffer)];
    if (pair && !reversed) {
      sides[1] = buffer.getChannelData(1);
      block[1] ??= block[0].slice();
    }
    while (total < Math.min(end, limit * rate)) {
      signal.throwIfAborted();
      const gap = total < start;
      const n = Math.min(block[0].length - used, (gap ? start : end) - total, limit * rate - total);
      block.forEach((side, c) => {
        if (gap) side.fill(0, used, used + n);
        else side.set((sides[c] ?? sides[0]).subarray(total - start, total - start + n), used);
      });
      total += n;
      used += n;
      if (used === block[0].length) {
        yield await convert();
        used = 0;
      }
    }
  }
  if (used) yield await convert();
  if (!total) throw Object.assign(new Error("No readable audio. Try a WAV copy."), { code: "unsupported_format" });
}

// The same blocks from a short stereo recording the browser has already decoded.
function* decodedBlocks(buffer) {
  const sides = [buffer.getChannelData(0), buffer.getChannelData(1)], size = SECONDS * RATE;
  for (let at = 0; at < buffer.length; at += size) yield sides.map(side => side.subarray(at, at + size));
}

// Blob parts let the browser spool large recordings to temporary storage.
// Keep only peaks for the timeline and never flatten the parts into an array.
function trackWriter(name) {
  const parts = [], peaks = [];
  let channels = 1;
  return {
    async append(sides) {
      // The sides were the same until now. Give the part already written its second side.
      while (channels < sides.length) {
        for (let k = 0; k < parts.length; k++) {
          const one = new Int16Array(await parts[k].arrayBuffer()), two = new Int16Array(one.length * 2);
          for (let i = 0; i < one.length; i++) two[2 * i] = two[2 * i + 1] = one[i];
          parts[k] = new Blob([two]);
        }
        channels = 2;
      }
      const length = sides[0].length, pcm = new Int16Array(length * channels);
      const from = peaks.length;
      sides.forEach((samples, c) => {
        let peak = 0, bin = from;
        for (let i = 0; i < length; i++) {
          const v = samples[i];
          pcm[i * channels + c] = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
          peak = Math.max(peak, Math.abs(v));
          if (i % PEAK === PEAK - 1 || i === length - 1) {
            peaks[bin] = Math.max(peaks[bin] ?? 0, peak);
            bin++;
            peak = 0;
          }
        }
      });
      parts.push(new Blob([pcm]));
    },
    finish: () => wavTrack(name, parts, peaks, channels),
  };
}

function wavTrack(name, parts, peaks, channels) {
  const file = new File([encodeWav(parts, RATE, channels)], name + ".wav", { type: "audio/wav" });
  const frames = (file.size - 44) / (2 * channels);
  return { file, peaks, channels, frames, seconds: frames / RATE };
}
// Whole frames of a stored track, without reading them yet.
const cut = ({ file, channels }, from, to) => file.slice(44 + 2 * channels * from, 44 + 2 * channels * to);

// One side of a recording through its own RNNoise state. The model answers two frames
// late. Carry those original samples in `tail` and flush it once, at the end.
function cleaner(model) {
  const state = model.createDenoiseState(), size = model.frameSize, delay = 2 * size;
  const frame = new Float32Array(size);
  const side = {
    tail: new Float32Array(),
    mix: {},
    destroy: () => state.destroy(),
    async clean(pcm, flush, pause, step) {
      const { tail } = side;
      const source = new Float32Array(tail.length + pcm.length);
      source.set(tail);
      source.set(pcm, tail.length);
      const length = flush ? source.length : Math.max(0, source.length - delay);
      const out = new Float32Array(length), voice = new Float32Array(Math.ceil(length / size));
      let slice = performance.now();
      for (let i = 0; i < pcm.length + (flush ? delay : 0); i += size) {
        for (let j = 0; j < size; j++) {
          // One infinite sample in a damaged file would silence the model for the rest of it.
          const sample = pcm[i + j] || 0;
          frame[j] = Number.isFinite(sample) ? sample * 32768 : 0;
        }
        const heard = state.processFrame(frame);
        const at = i + tail.length - delay;
        if (at >= 0 && at < length) {
          voice[at / size] = heard || 0;
          for (let j = 0; j < size && at + j < length; j++) out[at + j] = frame[j] / 32768;
        }
        if (i % (size * 300) === 0) step?.(i);
        if (performance.now() - slice > 8) {
          await pause();
          slice = performance.now();
        }
      }
      side.tail = source.slice(length);
      const raw = source.subarray(0, length);
      keepVoice(out, raw, voice, size, side.mix);
      return { out, raw, voice };
    },
  };
  return side;
}

export async function fitsInMemory(file, limit) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    return !!track && await track.computeDuration() <= limit;
  } catch {
    return false;
  } finally {
    input.dispose();
  }
}

// decoded: a short stereo recording that is already in memory. Without it, read the file in blocks.
export async function longClean(ctx, file, model, limit, nextTask, markFirst, compareGain, decoded) {
  const { signal } = ctx;
  const problem = !decoded && await wavFileProblem(file, signal);
  if (problem) throw new DOMException(problem, "EncodingError");
  const input = decoded ? null : new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const cleaners = [];
  try {
    let seconds = decoded && decoded.length / RATE, source = decoded && decodedBlocks(decoded);
    if (!decoded) {
      const track = await input.getPrimaryAudioTrack().catch(() => null);
      if (!track) throw new DOMException("No readable audio track. Try WAV, MP3 or a video with AAC audio.", "EncodingError");
      seconds = (await track.computeDuration()) - Math.max(0, await track.getFirstTimestamp());
      // AAC and MP3 may include a final padded packet. Trim at most 100 ms
      // of codec padding at the two-hour boundary, never a longer recording.
      const padding = ["aac", "mp3"].includes(await track.getCodec()) ? 0.1 : 0;
      if (seconds > limit + padding) throw tooLong();
      if (!await track.canDecode()) throw new DOMException("This browser can't decode this recording in chunks. Try a WAV copy.", "EncodingError");
      source = blocks(track, signal, limit, padding, nextTask);
    }
    signal.throwIfAborted();
    const pause = async () => { await nextTask(); signal.throwIfAborted(); };
    const message = (typeof __SITE_BUILD__ !== "undefined" ? "Reducing noise" : "Quieting background noise…") +
      (decoded ? "" : typeof __SITE_BUILD__ !== "undefined" ? "\nKeep this tab open" : " Keep this tab open.");
    const original = trackWriter("original"), clean = trackWriter("clean");
    const pauses = pauseMeter(RATE), ears = sideMeter(), power = {};
    let processed = 0, silent = true, before;
    cleaners.push(cleaner(model));
    async function process(sides, flush) {
      const done = [];
      for (let c = 0; c < cleaners.length; c++) {
        const pcm = sides[c] ?? sides[0];
        const side = await cleaners[c].clean(pcm, flush, pause, i => {
          if (markFirst) { markFirst(); markFirst = null; }
          ctx.status(message, Math.min(1, (processed + (c * pcm.length + i) / cleaners.length) / (seconds * RATE || 1)));
        });
        // One loudness for both sides, so a comparison never moves a voice across.
        compareGain(side.out, side.raw, side.voice, model.frameSize, power);
        silent &&= !side.out.some(v => Math.abs(v) > 1e-4);
        done.push(side);
      }
      processed += sides[0].length;
      const [left, right] = done.map(side => side.out);
      // A pause is quiet on both sides. Measure the louder one at each instant.
      pauses.push(right ? left.map((v, i) => Math.abs(v) >= Math.abs(right[i]) ? v : right[i]) : left);
      if (right) ears.push(left, right);
      await original.append(done.map(side => side.raw));
      await clean.append(done.map(side => side.out));
    }
    for await (const sides of source) {
      // Many stereo files hold the same sound twice. Clean it once until the sides differ.
      if (sides[1] && !cleaners[1]) {
        if (sidesDiffer(...sides)) {
          const right = cleaner(model), [left] = cleaners;
          cleaners.push(right);
          if (before) {
            // Let the new side hear the last block first, then carry on where the other one is.
            await right.clean(before, false, pause);
            right.tail = left.tail;
            right.mix = { ...left.mix };
            before = null;
          }
        } else before = sides[0].slice();
      }
      // Only the final block can be shorter than 20 seconds.
      await process(sides, sides[0].length < SECONDS * RATE);
    }
    if (cleaners[0].tail.length) await process([new Float32Array()], true);
    const result = { clean: clean.finish(), original: original.finish(), silent, gain: power.gain ?? 1 };
    // A browser can exhaust its Blob quota without throwing on construction.
    // Verify both backing stores before offering playback or download.
    try {
      for (const { file } of [result.clean, result.original]) await file.slice(-2).arrayBuffer();
    } catch {
      throw new Error("Not enough temporary space. Try a shorter recording or a regular browser window.");
    }
    result.stream = streamComparison(result);
    result.shorten = async signal => {
      // Leftover hiss on a nearly silent side would hide every pause in the voice.
      const only = ears.side();
      return shorten(result, only < 0 ? pauses.plan() : await sidePlan(result.clean, only, signal), signal);
    };
    result.speech = name => speech(result[name], ears.side());
    return result;
  } finally {
    cleaners.forEach(side => side.destroy());
    input?.dispose();
  }
}

async function sidePlan(clean, side, signal) {
  const meter = pauseMeter(RATE), { frames } = clean, step = SECONDS * RATE;
  for (let from = 0; from < frames; from += step) {
    const pcm = new Int16Array(await cut(clean, from, Math.min(frames, from + step)).arrayBuffer());
    signal.throwIfAborted();
    meter.push(Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm[2 * i + side] / 32767));
  }
  return meter.plan();
}

// The shortened WAV is slices of the stored clean one. Only the few milliseconds
// around each cut are new, so a long talk takes no second copy.
async function shorten(result, { pieces, length, cuts }, signal) {
  if (!cuts) return { cuts };
  const { clean } = result, { channels } = clean, parts = [], peaks = [];
  const read = async (from, to) => new Int16Array(await cut(clean, from, to).arrayBuffer());
  let at = 0;
  for (const piece of pieces) {
    const { from, to, into, fade } = piece, n = to - from;
    for (let k; (k = peaks.length * PEAK - at) < n;) peaks.push(clean.peaks[Math.floor((from + k) / PEAK)] ?? 0);
    at += n;
    if (!fade && !into) {
      parts.push(cut(clean, from, to));
      continue;
    }
    const [samples, other] = await Promise.all([read(from, to), into && read(into, into + n)]);
    signal.throwIfAborted();
    const joined = new Int16Array(n * channels);
    for (let c = 0; c < channels; c++) {
      const side = pcm => Float32Array.from({ length: n }, (_, i) => pcm[i * channels + c]);
      joinPiece(piece, side(samples), other && side(other)).forEach((v, i) => { joined[i * channels + c] = Math.round(v); });
    }
    parts.push(new Blob([joined]));
  }
  result.shortened = wavTrack("shortened", parts, peaks, channels);
  return { audio: peaks, cuts, removedSeconds: (clean.frames - length) / RATE };
}

// Speech to Text averages the two sides, which halves a voice that is on one of them. Hand
// it that side alone. It also takes a WAV up to its own limit, and stereo gets there at half
// the length, so a longer recording goes over as one channel too.
async function speech(stored, only) {
  const { file, channels, frames } = stored;
  if (channels === 1 || (only < 0 && file.size <= MAX_FILE_MB * 2 ** 20)) return file;
  const parts = [], step = SECONDS * RATE;
  for (let from = 0; from < frames; from += step) {
    const pcm = new Int16Array(await cut(stored, from, Math.min(frames, from + step)).arrayBuffer());
    parts.push(new Blob([Int16Array.from({ length: pcm.length / 2 }, (_, i) =>
      only < 0 ? (pcm[2 * i] + pcm[2 * i + 1]) / 2 : pcm[2 * i + only])]));
  }
  return wavTrack(file.name, parts, [], 1).file;
}

// When a chat host blocks blob media, schedule two windows at a time. Cleaned and
// Original play together, each into its own gain, and share one clock across seeks
// and switches. Shortened has another timeline and plays alone.
function streamComparison(result) {
  return (audio, gains, mode, offset, ended, failed, speed = 1) => {
    const tracks = mode === "shortened" ? [result.shortened] : [result.clean, result.original];
    const pending = new Set(), { frames: length } = tracks[0];
    let stopped = false, cursor = Math.floor(offset * RATE), when = audio.currentTime;
    let origin = when, through = offset;
    async function enqueue() {
      if (stopped || cursor >= length) return;
      const start = cursor, end = cursor = Math.min(length, start + RATE * 5);
      const parts = await Promise.all(tracks.map(stored => cut(stored, start, end).arrayBuffer()));
      if (stopped) return;
      const now = audio.currentTime;
      if (now > when) {
        offset = through;
        origin = when = now;
      }
      parts.forEach((part, k) => {
        const { channels } = tracks[k], pcm = new Int16Array(part);
        const buf = audio.createBuffer(channels, end - start, RATE), scale = (k ? result.gain : 1) / 32768;
        for (let c = 0; c < channels; c++) {
          const out = buf.getChannelData(c);
          for (let i = 0; i < out.length; i++) out[i] = pcm[i * channels + c] * scale;
        }
        const node = audio.createBufferSource();
        node.buffer = buf;
        if (node.playbackRate) node.playbackRate.value = speed;
        node.connect(gains[k]);
        pending.add(node);
        node.onended = () => {
          pending.delete(node);
          node.disconnect();
          if (stopped || k) return;
          if (end === length) ended();
          else queue = queue.then(enqueue).catch(failed);
        };
        node.start(when);
      });
      through = end / RATE;
      when += (end - start) / (RATE * speed);
    }
    let queue = enqueue().then(enqueue).catch(failed);
    return {
      get currentTime() {
        const now = audio.currentTime;
        return now < when ? offset + (now - origin) * speed : through;
      },
      stop() {
        stopped = true;
        for (const node of pending) { node.stop(); node.disconnect(); }
        pending.clear();
      },
    };
  };
}
