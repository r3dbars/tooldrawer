// Reading a wide video for analysis and writing the vertical copy, through
// WebCodecs. Nothing here needs the whole file in memory.
import {
  Input, BlobSource, MP4, QTFF, MATROSKA, WEBM, AudioSampleSink, VideoSampleSink, EncodedPacketSink, AudioSample, AudioSampleSource,
  VideoSample, VideoSampleSource, EncodedAudioPacketSource, Output, Mp4OutputFormat, WebMOutputFormat, StreamTarget, BufferTarget,
  Quality, canEncodeAudio, canEncodeVideo,
} from "mediabunny";
import { speech } from "../edit-video/media.js";
import { DECODE_INTERRUPTED } from "../check-text.js";
import { checkWhole } from "../edit-video/cut-short.js";
import { createScratch, drawRegion, paintFrame } from "./compositor.js";
import { MAX_REFRAME_MINUTES, previewLead } from "./support.js";

const FORMATS = [MP4, QTFF, MATROSKA, WEBM], RATE = 16000, FPS = 25, BATCH = 25;
const SCENE = 100, LOOK = [640, 360], CROP = 112;
// The square around a face that the speaker model was trained on: `scale` times
// the longer side of the face box, moved down by `drop` of it. `pad` is the gray
// outside the picture.
const TALKSET = { scale: 0.7, drop: 0.2, pad: 110 };
// `code` is one of the fixed labels in src/telemetry/vocab.js.
const plain = (message, code, cause) => Object.assign(new Error(message, { cause }), { code, plain: true });
const canvas = (w, h) => {
  // Reading rarely from a canvas on the graphics card beats a CPU canvas, which
  // would pull every full frame back first. Hence the batches below.
  const ctx = new OffscreenCanvas(w, h).getContext("2d", { alpha: false, willReadFrequently: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.canvas.addEventListener?.("contextlost", () => lost.add(ctx));
  return ctx;
};
// When the browser's graphics process crashes, every canvas goes black, and reading one
// gives black pictures without an error. Nobody can tell those from real ones, so the
// whole analysis has to start again. The browser may hand a canvas back before anyone
// looks at it, so a loss is remembered here.
const lost = new WeakSet();
const whole = ctx => {
  if (lost.has(ctx) || ctx.isContextLost?.()) throw plain("The graphics on this device stopped partway. Close other tabs and try again.", "canvas_lost");
};
function read(ctx, w, h) {
  whole(ctx);
  let image;
  try { image = ctx.getImageData(0, 0, w, h); } catch (error) { whole(ctx); throw error; }
  whole(ctx);
  return image.data;
}
// The news can come a moment after the first black picture. So wait for it before
// trusting the last ones.
const NEWS_MS = 100;
const wholeStill = async ctx => { await new Promise(go => setTimeout(go, NEWS_MS)); whole(ctx); };
// Lets go of the pixels now, not when the browser next tidies up.
const letGo = (...all) => { for (const { canvas: used } of all) used.width = used.height = 0; };
// Waits for `work`, but never longer than this. A stuck codec does not answer at all.
const SILENCE = new Error("No answer");
const within = (ms, work) => {
  let timer;
  return Promise.race([work, new Promise((_, fail) => { timer = setTimeout(fail, ms, SILENCE); })]).finally(() => clearTimeout(timer));
};

/** Reads one picture at a time, for a browser that would play the file the wrong way round. */
export const stillsOf = video => new VideoSampleSink(video);

// ---- Opening ----

// `audio` is sound this browser can hear, for finding who speaks. `sound` is
// sound that can be saved, which includes kinds that can only be copied. Either
// may be null. Sizes are upright.
// Some files start late: a piece cut from a stream can have its first picture at 1.5 s.
// `start` is where the first picture or sound is, and `length` counts from there. So
// does everything else that leaves this file. A real gap between the two is kept.
export async function openVideo(file, { size } = {}) {
  await checkWhole(file);
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  try {
    const [video, track] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!video) throw plain("There is no picture in this file. Choose a video.", "unsupported_format");
    if (!await video.canDecode()) throw plain("This browser cannot read the picture in this video. Try an MP4 copy.", "unsupported_format");
    const [width, height, stats, codec, hdr, first, videoEnd, audioEnd] = await Promise.all([
      video.getDisplayWidth(), video.getDisplayHeight(), video.computePacketStats(200), video.getCodec(), video.hasHighDynamicRange(),
      video.getFirstTimestamp(), video.computeDuration(), track?.computeDuration() ?? 0,
    ]);
    const sound = audioEnd > 0 ? track : null, start = Math.max(0, Math.min(first, sound ? await sound.getFirstTimestamp() : first));
    const length = Math.max(videoEnd, audioEnd) - start;
    if (!(length > 0 && length < Infinity)) throw new Error("No length");
    // Never say how long it is: reports carry our own messages, and a length is the person's business.
    if (length > MAX_REFRAME_MINUTES * 60) throw plain(`This video is over ${MAX_REFRAME_MINUTES} minutes. Trim it, or choose a shorter one.`, "too_large");
    if (width / height <= 9 / 16 + 0.01) throw plain("This video is already vertical. Choose a wide one.", "unsupported_format");
    const audio = sound && await sound.canDecode() ? sound : null;
    // The whole file, not its opening: a title card or a still start says little about the rest.
    const heard = sound ? (await sound.computePacketStats(200)).averageBitrate : 0, bitrate = Math.max(1, file.size * 8 / length - heard);
    const info = { input, video, audio, sound, width, height, fps: stats.averagePacketRate, hdr, start, length, codec, bitrate };
    const format = await saveFormat(info, size);
    // Asked early, since the first answer takes over a second. Saving comes much later.
    if (format.mp4) followsQuality(format);
    return { ...info, format };
  } catch (error) {
    input.dispose();
    throw error?.plain ? error : plain("This file could not be opened. Try an MP4, MOV or WebM video.", "unsupported_format", error);
  }
}

// 1080 or 720 wide, and the bits a second for a browser that has to be given a
// number. An enlarged crop shows nothing the original did not have, so follow the
// original between what looks clean at this size and what is plenty.
const enough = (width, fps) => width * width * 16 / 9 * (fps > 35 ? 1.5 : 1), PLENTY = 3;
export function outputSize({ width, height, fps, codec, bitrate }, size = Math.min(width, height) >= 1000 ? 1080 : 720) {
  const least = enough(size, fps), room = (bitrate || Infinity) * (codec === "avc" ? 1 : 2);
  return { width: size, height: size * 16 / 9, bitrate: Math.round(Math.max(least, Math.min(least * PLENTY, room))) };
}
// Frames closer together than TIGHTEST are thinned, so 120 and 240 a second are both
// saved as 60, and 90 as 45. Encoders share their bits out by this number.
const TIGHTEST = 1 / 75;
export const savedRate = fps => fps / Math.max(1, Math.ceil(fps * TIGHTEST - 0.01));
// How coarse H.264 may be where the browser takes a quality instead of a number: 22
// for 4K shown smaller, 24 for a 1080p or 720p crop, 28 for 360p. The more a crop
// is enlarged, the softer it is, and the less there is to lose.
export const fineness = (source, height) => Math.round(Math.max(22, Math.min(30, 20 + 2.25 * height / source.height)));
// Whether H.264 here really follows a chosen quality. Firefox says it can, then makes
// the same large file at any setting. So save one busy picture fine and coarse, and compare.
// That takes over a second, so each kind of H.264 is asked about once in a tab.
const follows = new Map();
function followsQuality({ width, height }, codec = "avc1.640028") {
  if (!follows.has(codec)) follows.set(codec, tryQuality(codec, width, height).catch(() => {
    // It failed or was too busy to answer, which settles nothing. Ask again next time.
    follows.delete(codec);
    return false;
  }));
  return follows.get(codec);
}
async function tryQuality(codec, width, height) {
  const ctx = canvas(width, height), noise = new Uint32Array(width * height).map(() => 0xff000000 | Math.random() * 0xffffff), sizes = [];
  try {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(noise.buffer), width, height), 0, 0);
    for (const quantizer of [20, 44]) {
      let bytes = 0;
      const encoder = new VideoEncoder({ output: chunk => { bytes += chunk.byteLength; }, error() {} });
      try {
        const frame = new VideoFrame(ctx.canvas, { timestamp: 0 });
        try {
          encoder.configure({ codec, width, height, framerate: 30, bitrateMode: "quantizer" });
          encoder.encode(frame, { keyFrame: true, avc: { quantizer } });
        } finally {
          frame.close();
        }
        await within(5000, encoder.flush());
      } finally {
        if (encoder.state !== "closed") encoder.close();
      }
      if (!bytes) throw new Error("The encoder gave nothing");
      sizes.push(bytes);
    }
  } finally {
    letGo(ctx);
  }
  return sizes[1] < sizes[0] * 0.7;
}

const soundRate = channels => channels > 1 ? 192e3 : 128e3;
// AAC is copied packet for packet: nothing is lost, and browsers that cannot make
// AAC still save it. MP3 is never copied, because Apple players show no sound for
// MP3 inside MP4. `last` also copies what nothing here can decode, such as AC-3.
async function soundPlan(sound, mp4, last) {
  if (!sound) return { kind: "none" };
  const codec = await sound.getCodec(), copy = { kind: "copy", codec };
  if (mp4 ? codec === "aac" && /^mp4a\.40\.(2|5|29)$/.test(await sound.getCodecParameterString()) : codec === "opus" || codec === "vorbis") return copy;
  if (await sound.canDecode()) {
    // What the decoder really hands over. The header can name half the rate.
    // Opus's first decoded sample often lands a few ms after the first packet, so
    // getSample(from) can return null when a track starts after zero; pull the first
    // decoded sample from the stream as fallback.
    const sink = new AudioSampleSink(sound), first = await sound.getFirstTimestamp(), from = Math.max(0, first);
    let sample = await sink.getSample(from).catch(() => null);
    if (!sample) {
      const stream = sink.samples(first);
      try { sample = (await stream.next()).value ?? null; } catch {} finally { await stream.return?.().catch(() => {}); }
    }
    if (sample) {
      const { sampleRate: rate, numberOfChannels } = sample, channels = Math.min(2, numberOfChannels), bitrate = soundRate(channels), to = mp4 ? "aac" : "opus";
      sample.close();
      for (const saveRate of mp4 ? new Set([rate, 48000]) : [48000])
        if (await canEncodeAudio(to, { numberOfChannels: channels, sampleRate: saveRate, bitrate })) return { kind: "encode", codec: to, rate, saveRate, channels, bitrate };
    }
  }
  return last && codec && codec !== "mp3" && new Mp4OutputFormat().getSupportedAudioCodecs().includes(codec) ? copy : null;
}

// H.264 in MP4 where possible, WebM where only that can hold the sound.
export async function saveFormat(info, size) {
  const frameRate = Math.min(60, savedRate(info.fps || 30)), best = outputSize(info, size);
  for (const [video, mp4, last] of [["avc", true], ["vp9", false], ["vp8", false], ["avc", true, true]]) {
    const audio = await soundPlan(info.sound, mp4, last);
    if (!audio) continue;
    for (const shape of best.width > 720 ? [best, outputSize(info, 720)] : [best])
      if (await canEncodeVideo(video, { ...shape, frameRate })) return { mp4, video, ...shape, audio };
  }
  if (info.sound && await canEncodeVideo("avc", { ...best, frameRate })) throw plain("This browser cannot read the sound in this video. Try an MP4 copy.", "not_supported");
  throw plain("This browser cannot save video. Use Chrome on a computer.", "not_supported");
}

// ---- Reading for analysis ----

// Decoded frames in order. Each is closed as soon as the loop moves on, stops or
// fails, so clone one to keep it. Only errors from the decoder become
// "decode_failed"; a model failing inside the loop keeps its own error.
// Players step over a damaged frame, but a decoder here stops for good. Try once more
// from the same place, then go on from the next key frame. The last good picture
// stands until then, for 3 seconds or a twentieth of the video in all. Past that,
// refuse: a video that froze unseen is worse than one that was not made.
// A browser may also take back a decoder that sat idle while a model worked or the
// tab was frozen. Nothing is damaged then, so nothing is skipped.
// `zero` is the `start` of openVideo(). `from`, `to` and the frames handed over count
// from there. Everything inside runs on the file's own clock.
const DAMAGED = 40, RESTARTS = 3;
const reclaimed = error => error?.name === "QuotaExceededError" && /reclaim/i.test(error.message);
async function* pictures(video, signal, { from = 0, to = Infinity, zero = 0, onFrozen = () => {} } = {}) {
  from += zero;
  to += zero;
  // `last` is the newest frame handed over, and it shows until `shown`. `cause` is the
  // damage not yet stepped over, and `failed` what `last` was at the damage before it.
  let start = from, last = -Infinity, shown = from, cause = null, failed = NaN, frozen = 0, tries = 0, restarts = 0;
  const refuse = error => plain("The picture in this video could not be read. Try an MP4 copy.", "decode_failed", error);
  const freeze = async until => {
    const error = cause, gap = until - shown;
    cause = null;
    if (gap < 0.001) return;
    frozen += gap;
    if (frozen > Math.max(3, (await video.computeDuration() - zero) / 20)) throw refuse(error);
    onFrozen(frozen);
  };
  for (;;) {
    try {
      for await (const sample of new VideoSampleSink(video).samples(start, to)) {
        try {
          signal?.throwIfAborted();
          if (sample.timestamp <= last) continue;
          if (cause) await freeze(sample.timestamp);
          last = sample.timestamp;
          shown = last + sample.duration;
          restarts = 0;
          if (zero) sample.setTimestamp(last - zero);
          yield sample;
        } finally {
          sample.close();
        }
      }
      break;
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.plain) throw error;
      const again = Math.max(start, last);
      if (reclaimed(error)) {
        if (++restarts > RESTARTS) throw plain(DECODE_INTERRUPTED, "decode_failed", error);
        start = again;
        continue;
      }
      cause = error ?? new Error("Damaged");
      if (++tries > DAMAGED) throw refuse(error);
      if (last !== failed) {
        failed = last;
        start = again;
        continue;
      }
      const next = await keyAfter(video, again).catch(() => null);
      if (next && next.timestamp < to) start = next.timestamp;
      else if (last === -Infinity) throw refuse(error);
      else {
        await freeze(Math.min(to, await video.computeDuration()));
        break;
      }
    }
  }
  signal?.throwIfAborted();
}
async function keyAfter(video, time) {
  const sink = new EncodedPacketSink(video), at = await sink.getPacket(time) ?? await sink.getFirstPacket();
  return at && sink.getNextKeyPacket(at, { verifyKeyPackets: true });
}
// Frames before zero are hidden by the file. The one showing at zero may start earlier.
const timeOf = sample => Math.max(0, sample.timestamp);

// True about `fps` times a second, at any frame rate and without padding a slow file.
// A frame may come `early` seconds too soon. For the scene pictures that is a few
// milliseconds: phone and WebM times wobble, and a frame passed over there can be the
// first one after a cut. The looks for faces take only rounding. With more, a 29.97 a
// second file is looked at on other frames, and the framing was tuned on these.
const WOBBLE = 0.007, ROUNDING = 0.002;
export function ticker(fps, early = WOBBLE) {
  const step = 1 / fps;
  let next = 0;
  return at => {
    if (at < next - early) return false;
    next = Math.max(next + step, at + step / 2);
    return true;
  };
}

// The whole soundtrack as 16 kHz mono, on the 16-bit scale the speaker model
// expects. Sample 0 is `zero`, the `start` of openVideo(). Null when there is nothing to hear.
const to16 = value => Math.max(-32768, Math.min(32767, Math.round(value * 32768)));
export async function readAudioPcm(audioTrack, length, signal, onProgress = () => {}, zero = 0) {
  if (!audioTrack) return null;
  const pcm = new Int16Array(Math.ceil(length * RATE));
  // speech() starts at the file's own zero, so what comes before ours is left out.
  let at = -Math.round(zero * RATE);
  try {
    for await (const block of speech(audioTrack, signal)) {
      const count = Math.min(block.length, pcm.length - at);
      for (let i = Math.max(0, -at); i < count; i++) pcm[at + i] = to16(block[i]);
      at += count;
      onProgress(Math.max(0, at) / pcm.length);
      if (at === pcm.length) break;
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === "empty_input") return null;
    if (error.plain) throw error;
    // One damaged packet ends that reader. Without this, a whole video would lose its speakers.
    await hearAround(audioTrack, pcm, signal, onProgress, zero).catch(again => {
      signal?.throwIfAborted();
      throw plain("The sound in this video could not be read. Try an MP4 copy.", "decode_failed", again);
    });
  }
  return { pcm, sampleRate: RATE };
}
// The same sound from a damaged file, silent where the damage is. Each sample is the
// mean of the ones it covers: rougher than speech(), and plenty to tell who talks.
async function hearAround(track, pcm, signal, onProgress, zero) {
  pcm.fill(0);
  for await (const sample of timedSamples(track)) {
    let mono, start, rate;
    try {
      signal?.throwIfAborted();
      ({ timestamp: start, sampleRate: rate } = sample);
      start -= zero;
      [mono] = mixTo(1, planesOf(sample));
    } finally {
      sample.close();
    }
    for (let i = Math.max(0, Math.ceil(start * RATE - 0.01)); i < pcm.length; i++) {
      const first = Math.max(0, Math.floor((i / RATE - start) * rate + 1e-6)), end = Math.min(mono.length, first + Math.max(1, Math.round(rate / RATE)));
      if (first >= mono.length) break;
      let sum = 0;
      for (let k = first; k < end; k++) sum += mono[k];
      pcm[i] = to16(sum / (end - first));
    }
    onProgress(Math.min(1, Math.max(0, start * RATE / pcm.length)));
  }
}

// Cheap measures for telling slides and screens from camera pictures. The picture
// is halved to 320x180 gray and split into 16x9 cells of 20 pixels. `change` is
// the mean step from the `before` gray, `spread` the deviation inside the cell and
// `edges` the share of pixels with a steep step to the right or below.
export function cellStats(rgba, before) {
  const W = 320, H = 180, luma = new Uint8Array(W * H), change = new Float32Array(144), spread = new Float32Array(144), edges = new Float32Array(144);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    let sum = 0;
    for (const p of [(y * 2 * 640 + x * 2) * 4, ((y * 2 + 1) * 640 + x * 2) * 4]) sum += 77 * (rgba[p] + rgba[p + 4]) + 150 * (rgba[p + 1] + rgba[p + 5]) + 29 * (rgba[p + 2] + rgba[p + 6]);
    luma[i] = sum >> 10;
  }
  for (let cell = 0; cell < 144; cell++) {
    const left = cell % 16 * 20, top = (cell >> 4) * 20;
    let sum = 0, squares = 0, moved = 0, steep = 0;
    for (let y = top; y < top + 20; y++) for (let x = left; x < left + 20; x++) {
      const i = y * W + x, v = luma[i];
      sum += v;
      squares += v * v;
      if (before) moved += Math.abs(v - before[i]);
      if (Math.max(x + 1 < W ? Math.abs(luma[i + 1] - v) : 0, y + 1 < H ? Math.abs(luma[i + W] - v) : 0) > 24) steep++;
    }
    change[cell] = moved / 400;
    spread[cell] = Math.sqrt(Math.max(0, squares / 400 - (sum / 400) ** 2));
    edges[cell] = steep / 400;
  }
  return { luma, change, spread, edges };
}

// Pass 1 reads every frame once.
// - onSceneBatch(rgba, times, count): up to 25 pictures of 100x100, side by side
//   in one 2500x100 image, so picture i starts at x = 100 * i. About 25 a second.
// - onDetectFrame(rgba, 640, 360, time, cells): about 5 a second. The picture is
//   stretched to fit, so scale x by width / 640 and y by height / 360. `cells` is
//   cellStats() when asked for.
// Times are the frames' own, counted from `start`, never from an index.
export async function readPass1(video, { width, height, length, start = 0, signal, onSceneBatch, onDetectFrame, onProgress = () => {}, cells = false }) {
  const full = { x: 0, y: 0, w: width, h: height }, atlas = canvas(SCENE * BATCH, SCENE), [lookW, lookH] = LOOK, look = canvas(lookW, lookH);
  const sceneDue = ticker(30), lookDue = ticker(5, ROUNDING);
  let times = [], stats, seen = false;
  const flush = async () => {
    if (!times.length) return;
    const batch = times;
    times = [];
    await onSceneBatch(read(atlas, SCENE * BATCH, SCENE), batch, batch.length);
  };
  try {
    for await (const sample of pictures(video, signal, { zero: start })) {
      const at = timeOf(sample);
      seen = true;
      if (onSceneBatch && sceneDue(at)) {
        drawRegion(atlas, sample, full, { x: SCENE * times.length, y: 0, w: SCENE, h: SCENE }, width, height);
        if (times.push(at) === BATCH) await flush();
      }
      if (onDetectFrame && lookDue(at)) {
        drawRegion(look, sample, full, { x: 0, y: 0, w: lookW, h: lookH }, width, height);
        const data = read(look, lookW, lookH);
        if (cells) stats = cellStats(data, stats?.luma);
        await onDetectFrame(data, lookW, lookH, at, stats);
      }
      onProgress(Math.min(1, at / length));
    }
    if (!seen) throw plain("The picture in this video could not be read. Try an MP4 copy.", "decode_failed");
    await flush();
    await wholeStill(atlas);
    whole(look);
  } finally {
    letGo(atlas, look);
  }
  signal?.throwIfAborted();
  onProgress(1);
}

// Shots less than two seconds apart are decoded in one go: seeking costs more.
export function joinRanges(ranges, nearby = 2) {
  const runs = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = runs.at(-1);
    if (last && range.start - last.end < nearby) {
      last.ranges.push(range);
      last.end = Math.max(last.end, range.end);
    } else runs.push({ start: range.start, end: range.end, ranges: [range] });
  }
  return runs;
}

// Pass 2 cuts gray 112x112 faces for the speaker model from the shots in `ranges`:
//   [{ shotId, start, end, tracks: [{ trackId, boxAt(seconds) => box or null }] }]
// Frames sit on an even 25 a second for the whole video: frame f is the picture
// showing at f / 25 seconds, whatever the file's own rate. onWindow gets
//   { shotId, startFrame, frames, trackCrops: [{ trackId, crops, present }] }
// with `frames` pictures one after another in `crops`. present[i] is 0 where the
// track had no box, and that picture is plain gray. A window is at most 20 s, less
// with more than four faces, which keeps it under 26 MB.
export async function readFaceCrops(video, ranges, { width, height, start = 0, cropSpec = TALKSET, signal, onWindow, onProgress = () => {} }) {
  const { scale, drop, pad } = { ...TALKSET, ...cropSpec }, AREA = CROP * CROP;
  const jobs = ranges.filter(range => range.tracks.length).map(range => ({
    ...range, next: Math.max(0, Math.ceil(range.start * FPS - 0.01)), stop: Math.ceil(range.end * FPS - 0.01),
  })).filter(job => job.stop > job.next);
  if (!jobs.length) return;
  const total = jobs.reduce((sum, job) => sum + job.stop - job.next, 0), rows = Math.max(...jobs.map(job => job.tracks.length));
  const atlas = canvas(CROP * BATCH, CROP * rows);
  let part = null, column = 0, done = 0;

  // Moves the drawn columns from the atlas into the current window.
  const collect = tracks => {
    if (!column) return;
    const data = read(atlas, CROP * BATCH, CROP * tracks.length);
    tracks.forEach((_, row) => {
      const { crops } = part.trackCrops[row];
      for (let c = 0; c < column; c++) for (let y = 0; y < CROP; y++) {
        let from = ((row * CROP + y) * BATCH + c) * CROP * 4, to = (part.frames + c) * AREA + y * CROP;
        for (let x = 0; x < CROP; x++, from += 4) crops[to++] = Math.round(0.299 * data[from] + 0.587 * data[from + 1] + 0.114 * data[from + 2]);
      }
    });
    part.frames += column;
    column = 0;
  };
  const send = async tracks => {
    collect(tracks);
    if (!part?.frames) return;
    const { room, ...ready } = part;
    part = null;
    if (ready.frames < room) for (const track of ready.trackCrops) {
      track.crops = track.crops.subarray(0, ready.frames * AREA);
      track.present = track.present.subarray(0, ready.frames);
    }
    await onWindow(ready);
    signal?.throwIfAborted();
  };
  const take = async (job, sample) => {
    const { tracks } = job, frame = job.next++;
    if (!part) {
      const room = Math.min(job.stop - frame, Math.floor(20 * FPS * Math.min(1, 4 / tracks.length)));
      part = {
        shotId: job.shotId, startFrame: frame, frames: 0, room,
        trackCrops: tracks.map(({ trackId }) => ({ trackId, crops: new Uint8Array(room * AREA), present: new Uint8Array(room) })),
      };
    }
    atlas.fillStyle = `rgb(${pad},${pad},${pad})`;
    atlas.fillRect(CROP * column, 0, CROP, CROP * tracks.length);
    tracks.forEach((track, row) => {
      const box = track.boxAt(frame / FPS);
      if (!box) return;
      const m = Math.max(box.w, box.h), side = m * scale;
      const square = { x: box.x + box.w / 2 - side / 2, y: box.y + box.h / 2 + m * drop - side / 2, w: side, h: side };
      drawRegion(atlas, sample, square, { x: CROP * column, y: CROP * row, w: CROP, h: CROP }, width, height);
      part.trackCrops[row].present[part.frames + column] = 1;
    });
    column++;
    onProgress(++done / total);
    if (part.frames + column === part.room) await send(tracks);
    else if (column === BATCH) collect(tracks);
  };

  try {
    for (const run of joinRanges(jobs)) {
      let n = 0;
      for await (const sample of pictures(video, signal, { from: run.start, to: run.end, zero: start })) {
        // A frame shows until its duration ends. If the file claims too little, the
        // next frame fills the ticks that were missed.
        const until = timeOf(sample) + (sample.duration || 1 / FPS);
        for (; n < run.ranges.length; n++) {
          const job = run.ranges[n];
          while (job.next < job.stop && job.next / FPS < until - 1e-4) await take(job, sample);
          if (job.next < job.stop) break;
        }
        if (n === run.ranges.length) break;
      }
      // The sound can outlast the picture. Send what there was.
      if (part) await send(run.ranges[n].tracks);
    }
    await wholeStill(atlas);
  } finally {
    letGo(atlas);
  }
  signal?.throwIfAborted();
  onProgress(1);
}

// Some browsers turn a flipped phone video the wrong way in a <video>, though the
// saved file is right. False means they disagree: preview decoded stills instead. A
// video that will not seek proves nothing, and reports its own error later.
// `start` and `length` are openVideo()'s, for a file whose first picture comes late.
export async function checkPreviewOrientation(video, videoEl, { start = 0, length: total = 0 } = {}) {
  const unit = { x: 0, y: 0, w: 1, h: 1 }, place = { x: 0, y: 0, w: 32, h: 32 }, before = videoEl.currentTime;
  const pixels = source => {
    const ctx = canvas(32, 32);
    try {
      drawRegion(ctx, source, unit, place, 1, 1);
      return read(ctx, 32, 32);
    } finally {
      letGo(ctx);
    }
  };
  const seek = time => new Promise(done => {
    const end = ok => {
      clearTimeout(timer);
      videoEl.removeEventListener("seeked", good);
      videoEl.removeEventListener("error", bad);
      done(ok);
    };
    const good = () => end(true), bad = () => end(false), timer = setTimeout(bad, 8000);
    videoEl.addEventListener("seeked", good);
    videoEl.addEventListener("error", bad);
    videoEl.currentTime = time;
  });
  const length = await video.computeDuration() - start, sink = new VideoSampleSink(video), lead = previewLead({ first: before, duration: videoEl.duration }, start, total);
  try {
    // An almost flat picture looks the same either way up, so look a second time.
    for (const time of [Math.min(1, length / 3), length * 0.6]) {
      if (!await seek(time + lead)) return true;
      const sample = await sink.getSample(time + start);
      if (!sample) continue;
      let right;
      try {
        right = pixels(sample);
      } finally {
        sample.close();
      }
      const shown = pixels(videoEl);
      let off = 0, low = 255, high = 0;
      for (let i = 0; i < right.length; i++) if (i % 4 < 3) {
        off += Math.abs(right[i] - shown[i]) / 3072;
        low = Math.min(low, right[i]);
        high = Math.max(high, right[i]);
      }
      if (off > 20) return false;
      if (high - low > 40) return true;
    }
    return true;
  } finally {
    videoEl.currentTime = before;
  }
}

// ---- Where the new file is written ----
// A file in the browser's private storage, so a long export never sits in memory.
// Each has its own name and a lock held while the file is still wanted. A worker's
// locks end with the worker, so keep the worker alive until the download is done.
const FOLDER = "reframed-videos", DAY = 864e5, holds = new Map();
// How much can wait in memory where there is no private storage. A phone closes the page sooner.
const inMemory = () => globalThis.matchMedia?.("(pointer: coarse)").matches ? 120e6 : 300e6;
const folder = async create => (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create });
const lockName = name => FOLDER + "/" + name;
const hold = name => new Promise(ready => {
  if (!navigator.locks) return ready();
  navigator.locks.request(lockName(name), () => {
    ready();
    return new Promise(free => holds.set(name, free));
  }).catch(ready);
});

// With the `scratch` name of a finished export, deletes that file. Without one,
// deletes what closed or crashed pages left behind.
export async function clearSaved(name) {
  try {
    const place = await folder(false);
    if (name) {
      holds.get(name)?.();
      holds.delete(name);
      return await place.removeEntry(name);
    }
    for await (const [old, handle] of place.entries()) {
      // The lock is taken before the file is made, so ask after seeing the file.
      const wanted = navigator.locks
        ? (await navigator.locks.query()).held.some(lock => lock.name === lockName(old))
        : Date.now() - (await handle.getFile()).lastModified < DAY;
      if (!wanted) await place.removeEntry(old).catch(() => {});
    }
  } catch { /* No storage here, or nothing in it. */ }
}

// One way to write at a position, for a worker and for a page.
async function writerFor(handle) {
  if (!handle.createSyncAccessHandle) {
    const writer = await handle.createWritable();
    return { write: ({ data, position }) => writer.write({ type: "write", data, position }), close: () => writer.close(), abort: () => writer.abort().catch(() => {}) };
  }
  const access = await handle.createSyncAccessHandle();
  let open = true;
  const close = () => {
    if (open) access.close();
    open = false;
  };
  return {
    // It may store less than it was given, and stores nothing when the disk is full.
    write({ data, position }) {
      for (let done = 0; done < data.length;) {
        const stored = access.write(data.subarray(done), { at: position + done });
        if (!stored) throw new DOMException("Storage is full", "QuotaExceededError");
        done += stored;
      }
    },
    close() {
      access.flush();
      close();
    },
    abort: close,
  };
}
async function scratchFile(expected) {
  let name;
  try {
    const place = await folder(true);
    name = crypto.randomUUID();
    await hold(name);
    const handle = await place.getFileHandle(name, { create: true }), writer = await writerFor(handle);
    return {
      name,
      target: new StreamTarget(new WritableStream({ write: chunk => writer.write(chunk), close: () => writer.close(), abort: () => writer.abort() }), { chunked: true, chunkSize: 4 << 20 }),
      result: async type => new Blob([await handle.getFile()], { type }),
      async discard() {
        await writer.abort();
        await clearSaved(name);
      },
    };
  } catch {
    if (name) await clearSaved(name);
    if (expected > inMemory()) throw plain("This browser has no room to save a video this long. Try a shorter one, or a normal window instead of a private one.", "too_large");
    const target = new BufferTarget();
    return { name: null, target, result: async type => new Blob([target.buffer], { type }), async discard() {} };
  }
}

// Reopens the finished file. Sound may rightly end before the picture, so it is
// held to its own end.
export async function checkSaved(blob, length, { width, height, hasAudio, audioEnd }) {
  const input = new Input({ source: new BlobSource(blob), formats: FORMATS });
  let cause;
  try {
    const [picture, sound] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    const [w, h, start, end, heard] = await Promise.all([
      picture.getDisplayWidth(), picture.getDisplayHeight(), picture.getFirstTimestamp(), picture.computeDuration(), sound?.computeDuration(),
    ]);
    if (w === width && h === height && start <= 0.05 && Math.abs(end - length) < 0.15 && !!sound === hasAudio && (!hasAudio || Math.abs(heard - audioEnd) < 0.15)) return;
    cause = new Error(`Saved ${w}x${h}, ${start} to ${end} of ${length} s, sound to ${heard} of ${audioEnd} s`);
  } catch (error) {
    cause = error;
  } finally {
    input.dispose();
  }
  throw plain("The new video did not come out right. Try saving again.", "encode_failed", cause);
}

// ---- Sound that has to be decoded and encoded again ----
// planesOf and mixTo are the same as in edit-video/media.js, which does not export
// them. Change both together.
function planesOf(sample) {
  return Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
    const plane = new Float32Array(sample.numberOfFrames);
    sample.copyTo(plane, { planeIndex, format: "f32-planar" });
    return plane;
  });
}
// Surround sound keeps its center channel, which is where the voice usually is.
function mixTo(channels, planes) {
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
// Browsers may close small gaps in AAC, which adds up to seconds over a long
// recording. Each packet decodes to one block, so take the time from the packet.
async function* steadySamples(track, from) {
  const samples = new AudioSampleSink(track).samples(from);
  if (await track.getCodec() !== "aac") return yield* samples;
  const sink = new EncodedPacketSink(track), options = { metadataOnly: true };
  let packets, shift = 0;
  try {
    for await (const sample of samples) {
      try {
        packets ??= sink.packets(await sink.getPacket(sample.timestamp + sample.duration / 2, options) ?? undefined, undefined, options);
        const { value: packet } = await packets.next();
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
// A damaged packet ends the decoder for good. Try again from the packet after the last
// good one, then CLEAR seconds further each time, and leave a short silence. Stopping
// closer would lose less, but Safari and Firefox swallow a broken packet or two without
// a word, and then everything after them comes early. A file broken in more places than
// this is refused. Whoever takes a sample closes it.
const CLEAR = 0.2;
async function* timedSamples(track) {
  let from = 0, start = 0, last = -Infinity, failed = NaN;
  for (let tries = 0; ;) {
    try {
      for await (const sample of steadySamples(track, from)) {
        if (sample.timestamp <= last) {
          sample.close();
          continue;
        }
        last = sample.timestamp;
        yield sample;
      }
      return;
    } catch (error) {
      if (++tries > DAMAGED) throw error;
      const again = last === failed, sink = new EncodedPacketSink(track);
      const next = await sink.getPacket(Math.max(start, last) + (again ? CLEAR : 0)).then(packet => packet ? sink.getNextPacket(packet) : sink.getFirstPacket()).catch(() => null);
      if (!next || next.timestamp <= start) {
        if (last === -Infinity) throw error;
        return;
      }
      // A new decoder warms up on up to 0.4 seconds before the sound it is asked for.
      // Ask for late enough that this stays clear of the damage too.
      start = next.timestamp;
      from = again ? start + (await track.getPreRollDuration() ?? 0) : start;
      failed = last;
    }
  }
}

// ---- Saving ----
// A frame held for long is drawn again SMOOTH times a second while the camera moves,
// so a pan over a still slide glides.
const SMOOTH = 24, AHEAD = 2, JITTER = 0.005;
// An encoder counts as stuck after STUCK seconds without taking a frame. Counted in
// beats, so a computer that slept does not count. COARSEST is as far as grain can push the picture.
const STUCK = 30, BEAT = 5, COARSEST = 44;

// `planAtFn(seconds)` is cameraAt() for this plan. `movesFn(from, to)` says whether
// the camera changes in that span. `scratch` names the stored file behind the blob,
// or is null when the blob is in memory. `frozenSeconds` is how long the picture
// stands still because the original is damaged there, and is almost always 0.
export async function exportReframed(file, planAtFn, { onProgress = () => {}, ...options } = {}) {
  let told = -1;
  const work = { ...options, onProgress: fraction => { if (fraction > told) onProgress(told = fraction); } };
  try {
    return await exportOnce(file, planAtFn, work);
  } catch (error) {
    // Graphics encoders can fail, stall or drop frames. The slow one in software rarely does.
    if (error?.code !== "encode_failed" || options.signal?.aborted) throw error;
    return exportOnce(file, planAtFn, work, true).catch(again => { throw options.signal?.aborted || again?.code !== "encode_failed" ? again : error; });
  }
}
async function exportOnce(file, planAtFn, { size, movesFn, onProgress, signal }, software = false) {
  signal?.throwIfAborted();
  const opened = await openVideo(file, { size }), { input, video, sound, start: zero, length, fps, format } = opened, { mp4, width, height, audio } = format;
  const stop = new AbortController();
  let output, store, tasks = [], seen = 0, told = -1, wake = () => {}, quiet = 0, frozen = 0;
  // Waits for the encoder, but not past a stop. A stuck one never answers, and would
  // keep the frame it was given and the file on disk.
  const orStop = work => new Promise((resolve, reject) => {
    const give = () => reject(stop.signal.reason);
    if (stop.signal.aborted) give();
    stop.signal.addEventListener("abort", give, { once: true });
    work.then(resolve, reject).finally(() => stop.signal.removeEventListener("abort", give));
  });
  // One track failing, or a cancel, stops the other. Closing the input wakes a loop
  // waiting for its next frame, and `wake` one waiting for the picture.
  const halt = reason => {
    stop.abort(reason);
    wake();
    input.dispose();
  };
  const cancel = () => halt(signal.reason);
  const watch = setInterval(() => {
    if (++quiet * BEAT >= STUCK) halt(plain("The new video could not be saved. Try again.", "encode_failed", new Error("The encoder stalled")));
  }, BEAT * 1000);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    await clearSaved();
    store = await scratchFile((format.bitrate + 2e5) * length / 8);
    stop.signal.throwIfAborted();
    const audioEnd = sound ? await sound.computeDuration() - zero : 0;
    output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(), target: store.target });
    // `debt` is bits spent past the ceiling. Every quarter second's worth makes the
    // picture one step coarser, so grain cannot swell the file.
    const perSecond = savedRate(fps || 30), fine = fineness(opened, height), ceiling = enough(width, fps) * PLENTY;
    const byQuality = mp4 && !software && await orStop(followsQuality(format));
    let constant = false, debt = 0;
    const picture = new VideoSampleSource({
      codec: format.video, keyFrameInterval: 2, quality: new Quality({ bitrate: format.bitrate, ...byQuality && { quantizer: fine } }),
      ...software && { hardwareAcceleration: "prefer-software" },
      onEncodedPacket: packet => { debt += packet.byteLength * 8; },
      // Called for each setup before it is tried. Without the frame rate Chrome budgets
      // for 30 a second and marks 60 with a level too low for it. Naming the rate on the
      // track would do the same, but moves every frame onto that beat.
      onEncoderConfig(config) {
        config.framerate = Math.min(60, Math.max(SMOOTH, perSecond));
        if (config.framerate > 31) config.codec = config.codec.replace(/^(avc1\.....)1f$/, "$120").replace(/^(avc1\.....)28$/, "$12a");
        constant = config.bitrateMode === "quantizer";
      },
    });
    output.addVideoTrack(picture);
    const tone = audio.kind === "copy" ? new EncodedAudioPacketSource(audio.codec) : audio.kind === "encode"
      ? new AudioSampleSource({ codec: audio.codec, bitrate: audio.bitrate, ...audio.saveRate !== audio.rate && { transform: { sampleRate: audio.saveRate } } }) : null;
    if (tone) output.addAudioTrack(tone);
    await output.start();

    async function draw() {
      const ctx = new OffscreenCanvas(width, height).getContext("2d", { alpha: false }), scratch = createScratch();
      const show = async (sample, from, to) => {
        const count = movesFn?.(from, to) ? Math.max(1, Math.round((to - from) * SMOOTH)) : 1, step = (to - from) / count;
        for (let i = 0, n; i < count; i += n) {
          stop.signal.throwIfAborted();
          const timestamp = from + i * step;
          // One frame covers a stretch where nothing moves.
          for (n = 1; i + n < count && !movesFn(timestamp, timestamp + (n + 1) * step);) n++;
          const duration = n * step;
          paintFrame(ctx, sample, planAtFn(timestamp), width, height, scratch);
          const frame = new VideoSample(ctx.canvas, { timestamp, duration });
          try {
            await orStop(picture.add(frame, constant ? { avc: { quantizer: Math.min(COARSEST, fine + Math.floor(debt / ceiling * 4)) } } : undefined));
          } finally {
            frame.close();
          }
          debt = Math.max(0, debt - ceiling * duration);
          quiet = 0;
        }
        seen = to;
        wake();
        const fraction = Math.min(1, to / length);
        if (fraction - told < 0.002) return;
        told = fraction;
        onProgress(fraction);
      };
      // A frame lasts until the next one starts, whatever length the file claims.
      let last = null, start = 0;
      try {
        for await (const sample of pictures(video, stop.signal, { zero, onFrozen: seconds => { frozen = seconds; } })) {
          const at = timeOf(sample);
          if (last) {
            if (at - start < TIGHTEST) continue;
            await show(last, start, at);
            last.close();
            start = at;
          }
          last = sample.clone();
        }
        if (!last) throw plain("The picture in this video could not be read. Try an MP4 copy.", "decode_failed");
        await show(last, start, Math.max(length, start + 0.001));
      } finally {
        last?.close();
      }
      seen = Infinity;
      wake();
      picture.close();
    }

    // Sound stays close to the picture, so it never piles up in memory.
    const pace = async at => {
      while (seen < at - AHEAD && !stop.signal.aborted) await new Promise(go => { wake = go; });
      stop.signal.throwIfAborted();
      quiet = 0;
    };
    async function copySound() {
      const sink = new EncodedPacketSink(sound), lead = await sound.getPreRollDuration() ?? 0;
      // Keeps the hidden packet the decoder warms up on, and drops any before it.
      const first = await sink.getPacket(zero - lead) ?? await sink.getFirstPacket();
      let meta = { decoderConfig: await sound.getDecoderConfig() };
      for await (const packet of sink.packets(first ?? undefined)) {
        const timestamp = packet.timestamp - zero;
        if (timestamp >= length) break;
        await pace(timestamp);
        await orStop(tone.add(zero ? packet.clone({ timestamp }) : packet, meta));
        meta = undefined;
      }
      tone.close();
    }
    async function encodeSound() {
      const { rate, channels } = audio, block = Math.round(rate / 10), total = Math.round(Math.min(audioEnd, length) * rate);
      const planes = Array.from({ length: channels }, () => new Float32Array(block));
      let written = 0, filled = 0, next = null;
      const push = async () => {
        if (!filled) return;
        await pace(written / rate);
        const data = new Float32Array(filled * channels);
        planes.forEach((plane, c) => data.set(plane.subarray(0, filled), c * filled));
        const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: channels, sampleRate: rate, timestamp: written / rate });
        written += filled;
        filled = 0;
        try {
          await orStop(tone.add(sample));
        } finally {
          sample.close();
        }
      };
      // `source` null writes silence. Whole samples from zero, so times never drift.
      const put = async (source, offset, count) => {
        while (count > 0) {
          const n = Math.min(count, block - filled);
          planes.forEach((plane, c) => source ? plane.set(source[c].subarray(offset, offset + n), filled) : plane.fill(0, filled, filled + n));
          offset += n;
          count -= n;
          if ((filled += n) === block) await push();
        }
      };
      const at = () => written + filled;
      for await (const sample of timedSamples(sound)) {
        let source, start;
        try {
          stop.signal.throwIfAborted();
          if (sample.sampleRate !== rate) throw plain("The sound changes format partway through. Try an MP4 copy.", "unsupported_format");
          source = mixTo(channels, planesOf(sample));
          start = Math.round((sample.timestamp - zero) * rate);
        } finally {
          sample.close();
        }
        // Rounded timestamps wobble by a few samples. Following them would crackle.
        if (next !== null && Math.abs(start - next) <= rate * JITTER) start = next;
        next = start + source[0].length;
        if (start > at()) await put(null, 0, Math.min(start, total) - at());
        const skip = Math.max(0, at() - start);
        await put(source, skip, Math.min(source[0].length - skip, total - at()));
        if (at() >= total) break;
      }
      stop.signal.throwIfAborted();
      await put(null, 0, total - at());
      await push();
      tone.close();
    }

    tasks = [draw(), audio.kind === "copy" ? copySound() : audio.kind === "encode" && encodeSound()];
    await orStop(Promise.all(tasks));
    await orStop(output.finalize());
    clearInterval(watch);
    const blob = await store.result(mp4 ? "video/mp4" : "video/webm");
    await checkSaved(blob, length, { width, height, hasAudio: !!tone, audioEnd: Math.min(audioEnd, length) });
    stop.signal.throwIfAborted();
    onProgress(1);
    return { blob, mp4, width, height, length, scratch: store.name, audioCopied: audio.kind === "copy", frozenSeconds: Math.round(frozen * 100) / 100 };
  } catch (error) {
    halt(error);
    // Everything is let go here, except by an encoder stuck on its very last frames.
    await within(1000, (async () => {
      if (output && output.state !== "finalized") await output.cancel().catch(() => {});
      await Promise.allSettled(tasks);
    })()).catch(() => {});
    await store?.discard();
    signal?.throwIfAborted();
    if (error?.name === "QuotaExceededError" && !reclaimed(error)) throw plain("There is not enough free space to save this video. Free some space and try again.", "quota_exceeded", error);
    throw error?.plain ? error : plain("The new video could not be saved. Try again.", "encode_failed", error);
  } finally {
    clearInterval(watch);
    signal?.removeEventListener("abort", cancel);
    input.dispose();
  }
}
