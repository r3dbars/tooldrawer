import { Input, BlobSource, ALL_FORMATS, AudioBufferSink, EncodedPacketSink } from "mediabunny";
import { mixMono, resampleMono } from "./mono.js";
import { audibleMicSample, invertedStereo } from "./stereo-pair.js";
import { encodeWav } from "./encode-wav.js";
import { wavFileProblem } from "./wav-input.js";
import { keepVoice } from "./voice-mix.js";
import { MAX_CLEAN_AUDIO_HOURS } from "./limits.js";

const RATE = 48000, SECONDS = 20;
const tooLong = () => Object.assign(new Error(`Choose a recording up to ${MAX_CLEAN_AUDIO_HOURS} hours long to clean.`), { code: "too_large" });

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

// Ordinary recordings go straight through. If the first audible packet
// cancels, check the rest before choosing a channel. Replay only that rare
// case so we never hold a long recording in memory or switch mid-sentence.
async function* recordingBuffers(track, signal, pause) {
  const packets = timedBuffers(track);
  let checking = false, useLeft = false, lastYield = performance.now();
  for await (const packet of packets) {
    signal.throwIfAborted();
    const { buffer } = packet;
    if (buffer.numberOfChannels === 2) {
      const pair = [buffer.getChannelData(0), buffer.getChannelData(1)];
      if (!checking && !pair[0].some(Boolean) && !pair[1].some(Boolean)) {
        yield packet;
        continue;
      }
      // A packet of low-level mic noise can precede the first spoken word.
      // Check polarity per packet, but require audible signal somewhere.
      if (await invertedStereo(buffer.length, (i, c) => pair[c][i], pause, true)) {
        checking = true;
        useLeft ||= pair[0].some(audibleMicSample);
        if (performance.now() - lastYield > 8) {
          await pause();
          lastYield = performance.now();
        }
        continue;
      }
    }
    if (!checking) {
      yield packet;
      yield* packets;
      return;
    }
    useLeft = false;
    break;
  }
  if (checking) {
    // The timestamp overlap check below skips any leading silence already sent.
    for await (const packet of timedBuffers(track)) yield { ...packet, useLeft };
  }
}

// Group packets before resampling. Whole-second blocks avoid accumulating
// fractional sample errors, even for a two-hour 44.1 kHz recording.
async function* blocks(track, signal, limit, padding, nextTask) {
  let block, rate, origin, used = 0, total = 0;
  async function convert() {
    if (rate === RATE) return block.subarray(0, used);
    return (await resampleMono(block.subarray(0, used), rate, RATE)).getChannelData(0);
  }
  const pause = async () => { await nextTask(); signal.throwIfAborted(); };
  for await (const { buffer, timestamp, useLeft } of recordingBuffers(track, signal, pause)) {
    signal.throwIfAborted();
    if (!block) {
      rate = buffer.sampleRate;
      origin = Math.max(0, timestamp);
      block = new Float32Array(rate * SECONDS);
    }
    if (buffer.sampleRate !== rate) throw Object.assign(new Error("The sample rate changed. Try a WAV copy."), { code: "unsupported_format" });
    // Missing packets leave gaps in a recording. Preserve their silence
    // and trim overlapping samples (including negative encoder preroll).
    const start = Math.round((timestamp - origin) * rate);
    const end = start + buffer.length;
    if (end > (limit + padding) * rate) throw tooLong();
    const mono = useLeft ? buffer.getChannelData(0) : mixMono(buffer);
    while (total < Math.min(end, limit * rate)) {
      signal.throwIfAborted();
      const gap = total < start;
      const n = Math.min(block.length - used, (gap ? start : end) - total, limit * rate - total);
      if (gap) block.fill(0, used, used + n);
      else block.set(mono.subarray(total - start, total - start + n), used);
      total += n;
      used += n;
      if (used === block.length) {
        yield await convert();
        used = 0;
      }
    }
  }
  if (used) yield await convert();
  if (!total) throw Object.assign(new Error("No readable audio. Try a WAV copy."), { code: "unsupported_format" });
}

// Blob parts let the browser spool large recordings to temporary storage.
// Keep only peaks for the timeline and never flatten the parts into an array.
function trackWriter(name) {
  const parts = [], peaks = [];
  return {
    append(samples) {
      const pcm = new Int16Array(samples.length);
      let peak = 0;
      for (let i = 0; i < samples.length; i++) {
        const v = samples[i];
        pcm[i] = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
        peak = Math.max(peak, Math.abs(v));
        if (i % 4800 === 4799 || i === samples.length - 1) {
          peaks.push(peak);
          peak = 0;
        }
      }
      parts.push(new Blob([pcm]));
    },
    finish() {
      const file = new File([encodeWav(parts, RATE)], name + ".wav", { type: "audio/wav" });
      return { file, peaks };
    },
  };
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

export async function longClean(ctx, file, model, limit, nextTask, markFirst, compareGain) {
  const problem = await wavFileProblem(file, ctx.signal);
  if (problem) throw new DOMException(problem, "EncodingError");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let state;
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    if (!track) throw new DOMException("No readable audio track. Try WAV, MP3 or a video with AAC audio.", "EncodingError");
    const seconds = (await track.computeDuration()) - Math.max(0, await track.getFirstTimestamp());
    // AAC and MP3 may include a final padded packet. Trim at most 100 ms
    // of codec padding at the two-hour boundary, never a longer recording.
    const padding = ["aac", "mp3"].includes(await track.getCodec()) ? 0.1 : 0;
    if (seconds > limit + padding) throw tooLong();
    if (!await track.canDecode()) throw new DOMException("This browser can't decode this recording in chunks. Try a WAV copy.", "EncodingError");
    ctx.signal.throwIfAborted();
    state = model.createDenoiseState();
    const size = model.frameSize, delay = 2 * size, frame = new Float32Array(size);
    const original = trackWriter("original"), clean = trackWriter("clean");
    const mix = {}, power = {};
    let tail = new Float32Array(), processed = 0, silent = true;
    // RNNoise emits audio two frames late. Carry those original samples
    // forward and flush the model only once, at the end of the recording.
    async function process(pcm, flush) {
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
        if (markFirst) { markFirst(); markFirst = null; }
        const at = i + tail.length - delay;
        if (at >= 0 && at < length) {
          voice[at / size] = heard || 0;
          for (let j = 0; j < size && at + j < length; j++) out[at + j] = frame[j] / 32768;
        }
        if (i % (size * 300) === 0) {
          const fraction = Math.min(1, (processed + i) / (seconds * RATE || 1));
          ctx.status(typeof __SITE_BUILD__ !== "undefined" ? "Reducing noise\nKeep this tab open" : "Quieting background noise… Keep this tab open.", fraction);
        }
        if (performance.now() - slice > 8) {
          await nextTask();
          ctx.signal.throwIfAborted();
          slice = performance.now();
        }
      }
      processed += pcm.length;
      tail = source.slice(length);
      const raw = source.subarray(0, length);
      keepVoice(out, raw, voice, size, mix);
      compareGain(out, raw, voice, size, power);
      silent &&= !out.some(v => Math.abs(v) > 1e-4);
      original.append(raw);
      clean.append(out);
    }
    for await (const block of blocks(track, ctx.signal, limit, padding, nextTask)) {
      // Only the final block can be shorter than 20 seconds.
      await process(block, block.length < SECONDS * RATE);
    }
    if (tail.length) await process(new Float32Array(), true);
    const result = { clean: clean.finish(), original: original.finish(), silent, gain: power.gain ?? 1 };
    // A browser can exhaust its Blob quota without throwing on construction.
    // Verify both backing stores before offering playback or download.
    try {
      for (const { file } of [result.clean, result.original]) await file.slice(-2).arrayBuffer();
    } catch {
      throw new Error("Not enough temporary space. Try a shorter recording or a regular browser window.");
    }
    result.stream = streamComparison(result);
    return result;
  } finally {
    state?.destroy();
    input.dispose();
  }
}

// When a chat host blocks blob media, schedule two stereo windows at a
// time. Both versions share one clock, including across seeks and switches.
function streamComparison({ clean, original, gain }) {
  return (audio, splitter, offset, ended, failed) => {
    const pending = new Set();
    let stopped = false, cursor = Math.floor(offset * RATE), when = audio.currentTime;
    const length = (clean.file.size - 44) / 2;
    async function enqueue() {
      if (stopped || cursor >= length) return;
      const start = cursor, end = cursor = Math.min(length, start + RATE * 5);
      const parts = await Promise.all([clean, original].map(({ file }) =>
        file.slice(44 + 2 * start, 44 + 2 * end).arrayBuffer()));
      if (stopped) return;
      const buf = audio.createBuffer(2, end - start, RATE);
      parts.forEach((part, channel) => {
        const pcm = new Int16Array(part), out = buf.getChannelData(channel);
        const scale = (channel ? gain : 1) / 32768;
        for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * scale;
      });
      const node = audio.createBufferSource();
      node.buffer = buf;
      node.connect(splitter);
      pending.add(node);
      node.onended = () => {
        pending.delete(node);
        node.disconnect();
        if (stopped) return;
        if (end === length) ended();
        else enqueue().catch(failed);
      };
      when = Math.max(when, audio.currentTime);
      node.start(when);
      when += buf.duration;
    }
    enqueue().then(enqueue).catch(failed);
    return {
      stop() {
        stopped = true;
        for (const node of pending) { node.stop(); node.disconnect(); }
        pending.clear();
      },
    };
  };
}
