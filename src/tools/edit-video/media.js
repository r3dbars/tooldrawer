// Reading and writing the video itself, through WebCodecs. Nothing here needs
// the whole file in memory, so a long recording works on a small machine.
import {
  Input, BlobSource, MP4, QTFF, MATROSKA, WEBM, AudioSampleSink, VideoSampleSink, EncodedPacketSink, AudioSample, AudioSampleSource,
  VideoSample, VideoSampleSource, Output, Mp4OutputFormat, WebMOutputFormat, canEncodeAudio, canEncodeVideo,
} from "mediabunny";
import { keptLength, tidyRanges } from "./cuts.js";
import { checkWhole } from "./cut-short.js";
import { scratchFolder } from "./scratch.js";
import { splitScenes } from "./split-scenes.js";
import { VIDEO_FOLDER } from "./support.js";

// FADE hides the click at each join. JITTER is how far a timestamp may stray
// from the sample count before it means a real gap. Over a cut shorter than
// NEARBY it is cheaper to keep decoding than to seek.
const RATE = 16000, FADE = 0.006, JITTER = 0.005, NEARBY = 2;
// The formats browsers can also preview. Naming them leaves the other readers out of
// the download.
const FORMATS = [MP4, QTFF, MATROSKA, WEBM];
// `code` is one of the fixed labels in src/telemetry/vocab.js.
// The file itself could not be read, or there was no memory. Neither means it is damaged.
const UNREAD = /^(NotReadable|NotFound|NotAllowed|Security|Abort|Range)Error$/;
const plain = (message, code, cause) => Object.assign(new Error(message, { cause }), { code, plain: true });

async function open(file, { allowSilent = false } = {}) {
  await checkWhole(file);
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  const unreadable = cause => { throw plain("This file could not be opened. Try an MP4, MOV or WebM video.", "unsupported_format", cause); };
  try {
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]).catch(unreadable);
    if (!video) throw plain("There is no picture in this file. Choose a video.", "unsupported_format");
    if (!audio && !allowSilent) throw plain("This video has no sound, so there are no words to edit.", "empty_input");
    if (audio && !await audio.canDecode()) throw plain("This browser cannot read the sound in this video. Try an MP4 copy.", "unsupported_format");
    const length = await input.computeDuration().catch(unreadable);
    if (!(length > 0 && length < Infinity)) unreadable();
    return { input, video, audio, length };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

// Also checks that this browser can read the picture and save the result, so
// nobody waits through the analysis for a video that could never be saved.
export async function openVideo(file, options) {
  const opened = await open(file, options);
  try {
    if (!await opened.video.canDecode()) throw plain("This browser cannot read the picture in this video. Try an MP4 copy.", "unsupported_format");
    const shape = opened.audio ? await soundShape(opened.audio) : null;
    return { ...opened, shape, format: await saveFormat(opened.video, shape, options?.preferSoftware) };
  } catch (error) {
    opened.input.dispose();
    throw error;
  }
}

export function planesOf(sample) {
  return Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
    const plane = new Float32Array(sample.numberOfFrames);
    sample.copyTo(plane, { planeIndex, format: "f32-planar" });
    return plane;
  });
}
function monoOf(sample) {
  const planes = planesOf(sample), mono = new Float32Array(sample.numberOfFrames);
  for (const plane of planes) for (let i = 0; i < mono.length; i++) mono[i] += plane[i] / planes.length;
  return mono;
}
// Surround sound keeps its center channel, which is where the voice usually is.
// Order: left, right, center, bass, then the surrounds. Four channels have no center.
export function mixTo(channels, planes) {
  if (planes.length === channels) return planes;
  if (planes.length < channels) return [planes[0], planes[0]];
  if (channels === 1) return [planes[0].map((_, i) => planes.reduce((sum, plane) => sum + plane[i], 0) / planes.length)];
  const share = Math.SQRT1_2, extra = { 4: [[2], [3]], 5: [[2, 3], [2, 4]] }[planes.length] ?? [[2, 4, 6], [2, 5, 7]];
  return extra.map((list, side) => {
    const out = planes[side].slice();
    for (const c of list) if (planes[c]) for (let i = 0; i < out.length; i++) out[i] += planes[c][i] * share;
    return out;
  });
}

// Decoded sound carrying the file's own clock. Browsers may close small gaps in
// AAC, which adds up to seconds of drift over a long recording. Each packet
// decodes to one block, so take the time from the packet.
export async function* timedSamples(track, from, to) {
  const samples = new AudioSampleSink(track).samples(from, to);
  if (await track.getCodec() !== "aac") {
    yield* samples;
    return;
  }
  const sink = new EncodedPacketSink(track), options = { metadataOnly: true };
  let packets, shift = 0;
  try {
    for await (const sample of samples) {
      try {
        packets ??= sink.packets(await sink.getPacket(sample.timestamp + sample.duration / 2, options) ?? undefined, undefined, options);
        const { value: packet } = await packets.next();
        // The last packet of a file can be cut short. Any other mismatch keeps the last known offset.
        if (packet && Math.abs(packet.duration - sample.duration) < sample.duration / 2) shift = packet.timestamp - sample.timestamp;
        if (shift) sample.setTimestamp(sample.timestamp + shift);
      } catch (error) {
        sample.close();
        throw error;
      }
      yield sample;
    }
  } finally {
    await packets?.return();
  }
}

// Lowpass and pick samples at 16 kHz. Each output sample is placed by the clock
// of the file, so a gap in the recording stays a gap and times never drift.
function resampler(from) {
  if (from === RATE) return block => block;
  const ratio = from / RATE, cutoff = Math.min(1, 1 / ratio) * 0.94, half = Math.ceil(16 * Math.max(1, ratio)), steps = 256;
  const table = new Float32Array((2 * half + 1) * steps);
  for (let s = 0; s < steps; s++) {
    let sum = 0;
    for (let k = -half; k <= half; k++) {
      const x = k - s / steps, w = Math.abs(x) >= half + 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * x / (half + 1));
      sum += table[s * (2 * half + 1) + k + half] = w * (x ? Math.sin(Math.PI * cutoff * x) / (Math.PI * x) : cutoff);
    }
    for (let k = 0; k <= 2 * half; k++) table[s * (2 * half + 1) + k] /= sum;
  }
  let held = new Float32Array(half), base = -half, next = 0;
  return (block, last) => {
    const joined = new Float32Array(held.length + block.length + (last ? half : 0));
    joined.set(held);
    joined.set(block, held.length);
    const out = [];
    for (;; next++) {
      const at = next * ratio, whole = Math.floor(at);
      if (whole + half >= base + joined.length) break;
      const row = Math.min(steps - 1, Math.round((at - whole) * steps)) * (2 * half + 1), start = whole - half - base;
      let sum = 0;
      for (let k = 0; k <= 2 * half; k++) sum += table[row + k] * (joined[start + k] ?? 0);
      out.push(sum);
    }
    const drop = Math.max(0, Math.min(joined.length, Math.floor(next * ratio) - half - base));
    held = joined.slice(drop);
    base += drop;
    return Float32Array.from(out);
  };
}

// Yields 16 kHz mono blocks whose first sample is the video's zero point.
export async function* speech(audio, signal) {
  let convert, rate, written = 0;
  for await (const sample of timedSamples(audio)) {
    let mono, start;
    try {
      signal?.throwIfAborted();
      rate ??= sample.sampleRate;
      convert ??= resampler(rate);
      if (sample.sampleRate !== rate) throw plain("The sound changes format partway through. Try an MP4 copy.", "unsupported_format");
      mono = monoOf(sample);
      start = Math.round(sample.timestamp * rate);
    } finally {
      sample.close();
    }
    // A gap in the recording is silence. A second at a time, in case it is long.
    if (start - written > rate * JITTER) while (written < start) {
      signal?.throwIfAborted();
      const quiet = new Float32Array(Math.min(rate, start - written));
      written += quiet.length;
      yield convert(quiet);
    }
    // Encoder run-in sits before zero, and a repeated stretch was already heard.
    const early = written - start, skip = !written || early > rate * JITTER ? Math.min(mono.length, Math.max(0, early)) : 0;
    if (skip === mono.length) continue;
    written += mono.length - skip;
    yield convert(mono.subarray(skip));
  }
  signal?.throwIfAborted();
  if (!written) throw plain("The sound in this video is empty.", "empty_input");
  yield convert(new Float32Array(), true);
}

// What the decoder really hands over. The file's own header can name half the
// rate for some phone recordings.
async function soundShape(audio) {
  const sample = await new AudioSampleSink(audio).getSample(Math.max(0, await audio.getFirstTimestamp()));
  if (!sample) throw plain("The sound in this video is empty.", "empty_input");
  try {
    return { rate: sample.sampleRate, channels: Math.min(2, sample.numberOfChannels) };
  } finally {
    sample.close();
  }
}

// MP4 where the browser can make one, WebM where it cannot. H.264 needs even
// sides and browsers only make AAC at 44.1 or 48 kHz, so convert to fit. A
// picture too large for this device's encoder is made smaller, not refused.
async function saveFormat(video, shape, preferSoftware) {
  const { rate, channels } = shape ?? {};
  const [codedWidth, codedHeight, squareWidth, squareHeight, rotation, flip, codec, hdr, stats] = await Promise.all([
    video.getCodedWidth(), video.getCodedHeight(), video.getSquarePixelWidth(), video.getSquarePixelHeight(), video.getRotation(),
    video.getFlip(), video.getCodec(), video.hasHighDynamicRange(), video.computePacketStats(200),
  ]);
  // Match the original's quality. Older codecs need more room than newer ones.
  const room = (stats.averageBitrate || 0) * (codec === "avc" ? 1.1 : 1.5);
  const bitrateFor = (width, height, scale = 1) => Math.round(Math.min(60e6, Math.max(room * scale * scale, width * height * 2.2, 600e3)));
  const even = n => Math.max(2, Math.round(n / 2) * 2);
  const canHear = (codec, sampleRate) => canEncodeAudio(codec, { numberOfChannels: channels, sampleRate, bitrate: soundRate(channels) });
  const soundAt = sampleRate => sampleRate !== rate && { sound: { sampleRate } };

  let aac;
  if (shape) for (const sampleRate of new Set([rate, 48000])) if (!aac && await canHear("aac", sampleRate)) aac = sampleRate;
  if (!shape || aac) {
    const long = Math.max(squareWidth, squareHeight);
    for (const side of [long, 1920, 1280]) {
      if (side > long) continue;
      const scale = side / long, smaller = scale < 1;
      // HDR has to be drawn to become the ordinary color that H.264 players expect.
      const drawn = smaller || hdr || codedWidth % 2 || codedHeight % 2;
      const width = drawn ? even(squareWidth * scale) : codedWidth, height = drawn ? even(squareHeight * scale) : codedHeight;
      const bitrate = bitrateFor(width, height, scale);
      // Chrome's hardware H.264 encoder can quantize identical frames differently
      // between saves. Keep the same resolution if only the default encoder works.
      const config = { width, height, bitrate };
      const software = preferSoftware && await canEncodeVideo("avc", { ...config, hardwareAcceleration: "prefer-software" });
      if (software || await canEncodeVideo("avc", config)) return {
        ...software && { hardwareAcceleration: "prefer-software" },
        mp4: true, video: "avc", bitrate, turn: { rotation, flip },
        ...drawn && { picture: smaller ? { width, height } : { force: true } },
        ...shape && { audio: "aac", ...soundAt(aac) },
      };
    }
  }
  // Few players follow a rotation note in WebM, so turn the picture itself.
  const turned = rotation !== 0 || flip, drawn = turned || hdr, sideways = rotation % 180 !== 0;
  const size = drawn ? [even(squareWidth), even(squareHeight)] : [codedWidth, codedHeight], [width, height] = sideways ? size.reverse() : size;
  const bitrate = bitrateFor(width, height);
  for (const codec of ["vp9", "vp8"]) if (await canEncodeVideo(codec, { width, height, bitrate }) && (!shape || await canHear("opus", 48000)))
    return { mp4: false, video: codec, bitrate, ...drawn && { picture: { force: true } }, ...shape && { audio: "opus", ...soundAt(48000) } };
  throw plain("This browser cannot save video. Use Chrome on a computer.", "not_supported");
}
export const soundRate = channels => channels > 1 ? 192e3 : 128e3;

const files = scratchFolder(VIDEO_FOLDER);
export const clearSaved = files.clear;

// Reopens the finished file. A save only counts if it holds the original tracks at the
// length the cuts add up to.
async function checkSaved(blob, total, hasAudio, signal) {
  const input = new Input({ source: new BlobSource(blob), formats: FORMATS });
  let cause, cancel;
  const aborted = new Promise(resolve => { cancel = () => resolve(); });
  async function read(tasks) {
    const result = await Promise.race([aborted, Promise.all(tasks)]);
    signal.throwIfAborted();
    return result;
  }
  signal.addEventListener("abort", cancel);
  try {
    const tracks = await read([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!tracks[0] || Boolean(tracks[1]) !== hasAudio) throw new Error("Unexpected saved tracks");
    const lengths = await read(tracks.filter(Boolean).map(track => track.computeDuration()));
    if (lengths.every(length => Math.abs(length - total) < 0.15)) return;
    cause = new Error("Expected " + total + " s, saved " + lengths.join(" and "));
  } catch (error) {
    signal.throwIfAborted();
    cause = error;
  } finally {
    signal.removeEventListener("abort", cancel);
    input.dispose();
  }
  throw plain("The new video did not come out right. Try saving again.", "encode_failed", cause);
}

// Kept ranges with their place in the new video, grouped so that each group is
// decoded in one go.
export function planReads(ranges, nearby = NEARBY) {
  const runs = [];
  let before = 0;
  for (const [from, to] of ranges) {
    const last = runs.at(-1), piece = { from, to, before };
    if (last && from - last.to < nearby) {
      last.pieces.push(piece);
      last.to = to;
    } else runs.push({ from, to, pieces: [piece] });
    before += to - from;
  }
  return runs;
}

// Kept stretches of `file`, joined into one new video. `scratch` names the
// stored file behind the blob, or is null when the blob is in memory.
// Reads the same few seconds again on their own. Low memory can also stop a
// decoder, but then the second try works, because nothing else is running.
async function stillBroken(file, kind, at) {
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  try {
    const track = await (kind === "sound" ? input.getPrimaryAudioTrack() : input.getPrimaryVideoTrack());
    const samples = new (kind === "sound" ? AudioSampleSink : VideoSampleSink)(track).samples(at, at + 10);
    try {
      for await (const sample of samples) sample.close();
      return false;
    } catch (error) {
      return !UNREAD.test(error?.name);
    }
  } catch {
    return false;
  } finally {
    input.dispose();
  }
}

export async function exportVideo(file, kept, { onProgress = () => {}, signal, overlay } = {}) {
  signal?.throwIfAborted();
  const { input, video, audio, length, shape, format } = await openVideo(file, { allowSilent: Boolean(overlay), preferSoftware: !overlay });
  // One track failing, or a cancel, stops the other. Closing the input wakes a
  // loop that is waiting for its next frame.
  const stop = new AbortController(), halt = reason => {
    stop.abort(reason);
    input.dispose();
  };
  const cancel = () => halt(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  let output, store, tasks = [], broken;
  // Remembers where reading stopped, to tell a damaged file from a failed save.
  async function* reading(kind, samples, from) {
    let at = from;
    try {
      for await (const sample of samples) {
        at = Math.max(from, sample.timestamp);
        yield sample;
      }
    } catch (error) {
      if (!stop.signal.aborted && !error?.plain) broken ??= { error, kind, at };
      throw error;
    }
  }
  try {
    signal?.throwIfAborted();
    const ranges = tidyRanges(kept, length), total = keptLength(ranges), runs = planReads(ranges);
    if (!ranges.length) throw plain("Nothing is left to save. Put some words back.", "empty_input");
    await clearSaved();
    store = await files.create();
    stop.signal.throwIfAborted();
    output = new Output({ format: format.mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(), target: store.target });
    // An overlay sees the upright picture, including the source rotation and flip.
    // Encode that orientation directly, without a second turn in the container.
    let canvas;
    if (overlay) {
      const sideways = (await video.getRotation()) % 180 !== 0;
      const w = format.picture?.width ?? await video.getSquarePixelWidth();
      const h = format.picture?.height ?? await video.getSquarePixelHeight();
      const even = n => Math.max(2, Math.round(n / 2) * 2);
      // Every painted frame goes back to the encoder. Prefer a CPU canvas so
      // accelerated text rasterization cannot change the edges of the words.
      canvas = new OffscreenCanvas(even(sideways ? h : w), even(sideways ? w : h))
        .getContext("2d", { alpha: false, willReadFrequently: true });
      if (!canvas) throw plain("Could not draw the captions. Try a smaller video.", "encode_failed");
      format.turn = format.picture = undefined;
    }
    const picture = new VideoSampleSource({
      codec: format.video, bitrate: format.bitrate, keyFrameInterval: 2, hardwareAcceleration: format.hardwareAcceleration,
      // A screen or call recording can change size partway through.
      sizeChangeBehavior: format.picture ? "fill" : "contain", ...format.picture && { transform: format.picture },
    });
    const sound = audio && new AudioSampleSource({ codec: format.audio, bitrate: soundRate(shape.channels), ...format.sound && { transform: format.sound } });
    output.addVideoTrack(picture, format.turn);
    if (sound) output.addAudioTrack(sound);
    await output.start();

    // Two loops, one clock: both place everything by its time in the new video.
    let seen = 0, heard = sound ? 0 : total, told = -1;
    const report = () => {
      // The last frame can finish before the file has been written and checked.
      const fraction = Math.min(0.99, Math.min(seen, heard) / total);
      if (stop.signal.aborted || fraction - told < 0.002) return;
      told = fraction;
      onProgress(fraction);
    };
    async function pictures() {
      const sink = new VideoSampleSink(video);
      // A frame lasts until the next one starts, whatever length the file claims.
      // A sliver left by a cut would only flash, so the next frame covers it.
      let sliver = null, drawn = false;
      async function show(sample, start, end, pieces) {
        for (const { from, to, before } of pieces) {
          const a = Math.max(from, start), b = Math.min(to, end);
          if (b <= a) continue;
          const at = sliver ?? before + a - from, until = before + b - from;
          if (until - at < 0.002 && until < total - 1e-6) {
            sliver = at;
            continue;
          }
          sliver = null;
          if (canvas) {
            // Hold a sparse source frame while the words keep changing.
            const count = Math.max(1, Math.round((until - at) * 24)), duration = (until - at) / count;
            for (let i = 0; i < count; i++) {
              stop.signal.throwIfAborted();
              const timestamp = at + i * duration;
              sample.draw(canvas, 0, 0, canvas.canvas.width, canvas.canvas.height);
              overlay(canvas, timestamp);
              const painted = new VideoSample(canvas.canvas, { timestamp, duration });
              try { await picture.add(painted); } finally { painted.close(); }
            }
          } else {
            const frame = sample.clone();
            try {
              frame.setTimestamp(at);
              frame.setDuration(until - at);
              if (format.turn) {
                frame.setRotation(0);
                frame.setFlip(false);
              }
              await picture.add(frame);
            } finally {
              frame.close();
            }
          }
          drawn = true;
          seen = until;
          report();
        }
      }
      for (const { from, to, pieces } of runs) {
        let last = null, start = from;
        try {
          for await (const sample of reading("picture", sink.samples(from, to), from)) {
            const shown = last;
            last = sample;
            try {
              stop.signal.throwIfAborted();
              if (shown) await show(shown, start, sample.timestamp, pieces);
            } finally {
              shown?.close();
            }
            // The frame already showing at `from` started earlier. It opens the stretch.
            if (shown) start = sample.timestamp;
          }
          stop.signal.throwIfAborted();
          if (last) await show(last, start, to, pieces);
        } finally {
          last?.close();
        }
      }
      if (!drawn) throw plain("The picture in this video could not be read. Try an MP4 copy.", "decode_failed");
      seen = total;
      picture.close();
    }
    async function sounds() {
      const { rate, channels } = shape;
      const block = Math.round(rate / 10), planes = Array.from({ length: channels }, () => new Float32Array(block));
      let written = 0, filled = 0;
      const push = async () => {
        if (!filled) return;
        stop.signal.throwIfAborted();
        const data = new Float32Array(filled * channels);
        planes.forEach((plane, c) => data.set(plane.subarray(0, filled), c * filled));
        const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: channels, sampleRate: rate, timestamp: written / rate });
        written += filled;
        filled = 0;
        try {
          await sound.add(sample);
        } finally {
          sample.close();
        }
        heard = written / rate;
        report();
      };
      for (const run of runs) {
        // Whole samples per stretch, counted from the start of the new video, so
        // rounding never adds up and sound stays with the picture.
        const pieces = run.pieces.map(({ from, to, before }) => {
          const count = Math.round((before + (to - from)) * rate) - Math.round(before * rate);
          return { first: Math.round(from * rate), count, fade: Math.min(Math.round(FADE * rate), count >> 1), opens: from > 0, closes: to < length - 0.001 };
        });
        let n = 0, at = 0, next = null;
        // `source` null writes silence.
        const put = async (source, offset, frames) => {
          const { count, fade, opens, closes } = pieces[n];
          for (let i = 0; i < frames; i++, at++) {
            let gain = 1;
            if (opens && at < fade) gain = at / fade;
            if (closes && count - 1 - at < fade) gain = Math.min(gain, (count - 1 - at) / fade);
            for (let c = 0; c < channels; c++) planes[c][filled] = source ? source[c][offset + i] * gain : 0;
            if (++filled === block) await push();
          }
        };
        for await (const sample of reading("sound", timedSamples(audio, run.from, run.to), run.from)) {
          let source, start;
          try {
            stop.signal.throwIfAborted();
            if (sample.sampleRate !== rate) throw plain("The sound changes format partway through. Try an MP4 copy.", "unsupported_format");
            source = mixTo(channels, planesOf(sample));
            start = Math.round(sample.timestamp * rate);
          } finally {
            sample.close();
          }
          // Rounded timestamps wobble by a few samples. Following them would crackle.
          if (next !== null && Math.abs(start - next) <= rate * JITTER) start = next;
          const frames = source[0].length;
          next = start + frames;
          while (n < pieces.length) {
            const { first, count } = pieces[n];
            if (start > first + at) await put(null, 0, Math.min(count, start - first) - at);
            const skip = first + at - start;
            if (at < count && skip < frames) await put(source, skip, Math.min(frames - skip, count - at));
            if (at < count) break;
            n++;
            at = 0;
          }
          if (n === pieces.length) break;
        }
        // The picture can outlast the sound.
        for (; n < pieces.length; n++, at = 0) await put(null, 0, pieces[n].count - at);
      }
      await push();
      heard = total;
      sound.close();
    }
    tasks = [pictures()];
    if (sound) tasks.push(sounds());
    await Promise.all(tasks);
    stop.signal.throwIfAborted();
    await output.finalize();
    stop.signal.throwIfAborted();
    const blob = await store.result(format.mp4 ? "video/mp4" : "video/webm");
    stop.signal.throwIfAborted();
    await checkSaved(blob, total, Boolean(audio), stop.signal);
    stop.signal.throwIfAborted();
    onProgress(1);
    stop.signal.throwIfAborted();
    return {
      blob,
      mp4: format.mp4,
      length: total,
      scratch: store.name,
      ...(canvas && { width: canvas.canvas.width, height: canvas.canvas.height }),
    };
  } catch (error) {
    halt(error);
    if (output && output.state !== "finalized") await output.cancel().catch(() => {});
    await Promise.allSettled(tasks);
    await store?.discard();
    signal?.throwIfAborted();
    if (error?.name === "QuotaExceededError") throw plain("There is not enough free space to save this video. Free some space and try again.", "quota_exceeded", error);
    if (broken?.error === error && !UNREAD.test(error?.name) && await stillBroken(file, broken.kind, broken.at)) {
      signal?.throwIfAborted();
      throw plain("Part of this video is damaged, so it can't be saved. Try another copy.", "decode_failed", error);
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    input.dispose();
  }
}

// ---- Pauses that show something ----
const WIDTH = 48, HEIGHT = 27;
function difference(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return sum / (a.length * 0.75);
}
// Small RGBA frames in order, from just before a pause to just after it. A new
// shot changes most of the picture. A new line on a slide changes little, but
// slides and screens hold perfectly still in between and people never do.
export function sceneChanges(frames) {
  let calmest = Infinity, largest = 0;
  for (let i = 1; i < frames.length; i++) {
    const step = difference(frames[i - 1], frames[i]);
    calmest = Math.min(calmest, step);
    largest = Math.max(largest, step, difference(frames[0], frames[i]));
  }
  return largest > 30 || calmest < 0.25 && largest > 0.8;
}

// When to look: both sides of the pause and at least every 0.75 s inside it,
// up to a limit that keeps a very long silence quick to check.
export function lookTimes({ start, end }) {
  const count = Math.min(40, Math.max(3, Math.ceil((end - start) / 0.75)));
  return [start - 0.45, ...Array.from({ length: count }, (_, i) => start + (i + 0.5) / count * (end - start)), end + 0.45];
}

// A silent interview question or slide is still content. On longer gaps
// compare small frames with the surrounding shots, leaving uncertain gaps
// selectable in the transcript but out of the bulk action.
export async function protectScenes(file, pieces, signal) {
  const gaps = pieces.filter(p => p.pause && p.end - p.start >= 1);
  if (!gaps.length) return;
  signal?.throwIfAborted();
  // Kept until proven still, so a failure anywhere leaves the pause alone.
  for (const gap of gaps) gap.manual = true;
  let input;
  const wake = () => input?.dispose();
  signal?.addEventListener("abort", wake, { once: true });
  try {
    const opened = await open(file);
    input = opened.input;
    signal?.throwIfAborted();
    const { video, length } = opened;
    if (!await video.canDecode()) return;
    const first = Math.max(0, await video.getFirstTimestamp());
    const sink = new VideoSampleSink(video), ctx = new OffscreenCanvas(WIDTH, HEIGHT).getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    for (const gap of gaps) {
      signal?.throwIfAborted();
      try {
        const frames = [], times = lookTimes(gap).map(t => Math.max(first, Math.min(length - 0.01, t)));
        for await (const sample of sink.samplesAtTimestamps(times)) {
          if (!sample) throw new Error("No picture at pause");
          try {
            signal?.throwIfAborted();
            sample.draw(ctx, 0, 0, WIDTH, HEIGHT);
            frames.push(ctx.getImageData(0, 0, WIDTH, HEIGHT).data);
          } finally {
            sample.close();
          }
        }
        gap.manual = frames.length !== times.length || sceneChanges(frames);
      } catch { /* Stays manual. */ }
    }
  } catch { /* So do the rest. */ } finally {
    signal?.removeEventListener("abort", wake);
    input?.dispose();
  }
  signal?.throwIfAborted();
}

// Portrait videos from Reframe Video carry a dark horizontal divider between
// stacked speakers. Sample 10 center strips per second so auto captions can
// center on the seam instead of covering the lower speaker.
export async function detectSplitScenes(file, signal) {
  signal?.throwIfAborted();
  let input;
  const wake = () => input?.dispose();
  signal?.addEventListener("abort", wake, { once: true });
  try {
    const opened = await open(file, { allowSilent: true });
    input = opened.input;
    signal?.throwIfAborted();
    const { video, length } = opened;
    if (!await video.canDecode()) return [];
    const sideways = (await video.getRotation()) % 180 !== 0;
    const w = await video.getSquarePixelWidth(), h = await video.getSquarePixelHeight();
    const width = sideways ? h : w, height = sideways ? w : h;
    if (!(height > width && height >= 320)) return [];
    const count = Math.floor(length * 10 + 1e-6);
    if (count < 3) return [];
    const samples = new Uint8Array(count * 512);
    const ctx = new OffscreenCanvas(64, 8).getContext("2d", { willReadFrequently: true });
    if (!ctx) return [];
    ctx.imageSmoothingQuality = "high";
    const sink = new VideoSampleSink(video);
    const luma = new Uint8Array(512);
    let next = 0, last = null;
    const fill = (sample, until) => {
      if (next >= count || next / 10 >= until) return;
      const dh = sample.displayHeight, dw = sample.displayWidth;
      sample.draw(ctx, 0, Math.floor((dh - 8) / 2), dw, 8, 0, 0, 64, 8);
      const rgba = ctx.getImageData(0, 0, 64, 8).data;
      for (let i = 0, p = 0; i < 512; i++, p += 4) {
        luma[i] = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2] + 128) >> 8;
      }
      while (next < count && next / 10 < until) {
        samples.set(luma, next * 512);
        next++;
      }
    };
    try {
      for await (const sample of sink.samples()) {
        const shown = last;
        last = sample;
        try {
          signal?.throwIfAborted();
          if (shown) fill(shown, sample.timestamp);
        } finally {
          shown?.close();
        }
        if (next >= count) break;
      }
      signal?.throwIfAborted();
      if (last && next < count) fill(last, length + 1);
    } finally {
      last?.close();
    }
    return splitScenes(samples.subarray(0, next * 512), length);
  } catch {
    signal?.throwIfAborted();
    return [];
  } finally {
    signal?.removeEventListener("abort", wake);
    input?.dispose();
  }
}
