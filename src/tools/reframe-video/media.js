// Reading a wide video for analysis and writing the vertical copy, through
// WebCodecs. Nothing here needs the whole file in memory.
import {
  Input, BlobSource, MP4, QTFF, MATROSKA, WEBM, AudioSampleSink, VideoSampleSink, EncodedPacketSink, AudioSample, AudioSampleSource,
  VideoSample, VideoSampleSource, EncodedAudioPacketSource, Output, Mp4OutputFormat, WebMOutputFormat, StreamTarget, BufferTarget,
  canEncodeAudio, canEncodeVideo,
} from "mediabunny";
import { speech } from "../edit-video/media.js";
import { checkWhole } from "../edit-video/cut-short.js";
import { createScratch, drawRegion, paintFrame } from "./compositor.js";
import { MAX_REFRAME_MINUTES } from "./support.js";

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
  return ctx;
};

/** Reads one picture at a time, for a browser that would play the file the wrong way round. */
export const stillsOf = video => new VideoSampleSink(video);

// ---- Opening ----

// `audio` is sound this browser can hear, for finding who speaks. `sound` is
// sound that can be saved, which includes kinds that can only be copied. Either
// may be null. Sizes are upright.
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
    const length = Math.max(videoEnd, audioEnd), sound = audioEnd > 0 ? track : null;
    if (!(length > 0 && length < Infinity)) throw new Error("No length");
    if (length > MAX_REFRAME_MINUTES * 60) throw plain(`This video is over ${MAX_REFRAME_MINUTES} minutes. Choose a shorter one.`, "too_large");
    if (width / height <= 9 / 16 + 0.01) throw plain("This video is already vertical. Choose a wide one.", "unsupported_format");
    const audio = sound && await sound.canDecode() ? sound : null;
    const info = { input, video, audio, sound, width, height, fps: stats.averagePacketRate, hdr, first, length, codec, bitrate: stats.averageBitrate };
    return { ...info, format: await saveFormat(info, size) };
  } catch (error) {
    input.dispose();
    throw error?.plain ? error : plain("This file could not be opened. Try an MP4, MOV or WebM video.", "unsupported_format", error);
  }
}

// 1080 or 720 wide, and how many bits a second that needs. Never far above what
// the original had, since an enlarged crop gains nothing from more.
export function outputSize({ width, height, fps, codec, bitrate }, size = Math.min(width, height) >= 1000 ? 1080 : 720) {
  const want = size * size * 16 / 9 * 3.9 * (fps > 35 ? 1.5 : 1), room = (bitrate || Infinity) * (codec === "avc" ? 1.5 : 2.5);
  return { width: size, height: size * 16 / 9, bitrate: Math.round(Math.max(want * 0.4, Math.min(want, room))) };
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
    const sample = await new AudioSampleSink(sound).getSample(Math.max(0, await sound.getFirstTimestamp())).catch(() => null);
    if (sample) {
      const rate = sample.sampleRate, channels = Math.min(2, sample.numberOfChannels), bitrate = soundRate(channels), to = mp4 ? "aac" : "opus";
      sample.close();
      for (const saveRate of mp4 ? new Set([rate, 48000]) : [48000])
        if (await canEncodeAudio(to, { numberOfChannels: channels, sampleRate: saveRate, bitrate })) return { kind: "encode", codec: to, rate, saveRate, channels, bitrate };
    }
  }
  return last && codec && codec !== "mp3" && new Mp4OutputFormat().getSupportedAudioCodecs().includes(codec) ? copy : null;
}

// H.264 in MP4 where possible, WebM where only that can hold the sound.
export async function saveFormat(info, size) {
  const frameRate = Math.min(60, info.fps || 30), best = outputSize(info, size);
  for (const [video, mp4, last] of [["avc", true], ["vp9", false], ["vp8", false], ["avc", true, true]]) {
    const audio = await soundPlan(info.sound, mp4, last);
    if (!audio) continue;
    for (const shape of best.width > 720 ? [best, outputSize(info, 720)] : [best])
      if (await canEncodeVideo(video, { ...shape, frameRate })) return { mp4, video, ...shape, audio };
  }
  throw plain("This browser cannot save video. Use Chrome on a computer.", "not_supported");
}

// ---- Reading for analysis ----

// Decoded frames in order. Each is closed as soon as the loop moves on, stops or
// fails, so clone one to keep it. Only errors from the decoder become
// "decode_failed"; a model failing inside the loop keeps its own error.
async function* pictures(video, signal, from = 0, to) {
  try {
    for await (const sample of new VideoSampleSink(video).samples(from, to)) {
      try {
        signal?.throwIfAborted();
        yield sample;
      } finally {
        sample.close();
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw plain("The picture in this video could not be read. Try an MP4 copy.", "decode_failed", error);
  }
  signal?.throwIfAborted();
}
// Frames before zero are hidden by the file. The one showing at zero may start earlier.
const timeOf = sample => Math.max(0, sample.timestamp);

// True for the first frame at or past each tick, so any frame rate works and a
// slow file is never padded.
export function ticker(fps) {
  let last = -1;
  return at => {
    const tick = Math.floor(at * fps + 0.01);
    if (tick <= last) return false;
    last = tick;
    return true;
  };
}

// The whole soundtrack as 16 kHz mono, on the 16-bit scale the speaker model
// expects. Sample 0 is the video's zero point. Null when there is nothing to hear.
export async function readAudioPcm(audioTrack, length, signal, onProgress = () => {}) {
  if (!audioTrack) return null;
  const pcm = new Int16Array(Math.ceil(length * RATE));
  let at = 0;
  try {
    for await (const block of speech(audioTrack, signal)) {
      const count = Math.min(block.length, pcm.length - at);
      for (let i = 0; i < count; i++) pcm[at + i] = Math.max(-32768, Math.min(32767, Math.round(block[i] * 32768)));
      at += count;
      onProgress(at / pcm.length);
      if (at === pcm.length) break;
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === "empty_input") return null;
    throw error.plain ? error : plain("The sound in this video could not be read. Try an MP4 copy.", "decode_failed", error);
  }
  return { pcm, sampleRate: RATE };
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
// Times are the frames' own, never counted from an index.
export async function readPass1(video, { width, height, length, signal, onSceneBatch, onDetectFrame, onProgress = () => {}, cells = false }) {
  const full = { x: 0, y: 0, w: width, h: height }, atlas = canvas(SCENE * BATCH, SCENE), [lookW, lookH] = LOOK, look = canvas(lookW, lookH);
  const sceneDue = ticker(30), lookDue = ticker(5);
  let times = [], stats, seen = false;
  const flush = async () => {
    if (!times.length) return;
    const batch = times;
    times = [];
    await onSceneBatch(atlas.getImageData(0, 0, SCENE * BATCH, SCENE).data, batch, batch.length);
  };
  for await (const sample of pictures(video, signal)) {
    const at = timeOf(sample);
    seen = true;
    if (onSceneBatch && sceneDue(at)) {
      drawRegion(atlas, sample, full, { x: SCENE * times.length, y: 0, w: SCENE, h: SCENE }, width, height);
      if (times.push(at) === BATCH) await flush();
    }
    if (onDetectFrame && lookDue(at)) {
      drawRegion(look, sample, full, { x: 0, y: 0, w: lookW, h: lookH }, width, height);
      const { data } = look.getImageData(0, 0, lookW, lookH);
      if (cells) stats = cellStats(data, stats?.luma);
      await onDetectFrame(data, lookW, lookH, at, stats);
    }
    onProgress(Math.min(1, at / length));
  }
  if (!seen) throw plain("The picture in this video could not be read. Try an MP4 copy.", "decode_failed");
  await flush();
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
export async function readFaceCrops(video, ranges, { width, height, cropSpec = TALKSET, signal, onWindow, onProgress = () => {} }) {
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
    const { data } = atlas.getImageData(0, 0, CROP * BATCH, CROP * tracks.length);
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

  for (const run of joinRanges(jobs)) {
    let n = 0;
    for await (const sample of pictures(video, signal, run.start, run.end)) {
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
  signal?.throwIfAborted();
  onProgress(1);
}

// Some browsers turn a flipped phone video the wrong way in a <video>, though the
// saved file is right. False means they disagree: preview decoded stills instead. A
// video that will not seek proves nothing, and reports its own error later.
export async function checkPreviewOrientation(video, videoEl) {
  const unit = { x: 0, y: 0, w: 1, h: 1 }, place = { x: 0, y: 0, w: 32, h: 32 }, before = videoEl.currentTime;
  const pixels = source => {
    const ctx = canvas(32, 32);
    drawRegion(ctx, source, unit, place, 1, 1);
    return ctx.getImageData(0, 0, 32, 32).data;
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
  const length = await video.computeDuration(), sink = new VideoSampleSink(video);
  try {
    // An almost flat picture looks the same either way up, so look a second time.
    for (const time of [Math.min(1, length / 3), length * 0.6]) {
      if (!await seek(time)) return true;
      const sample = await sink.getSample(time);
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
const FOLDER = "reframed-videos", DAY = 864e5, IN_MEMORY = 300e6, holds = new Map();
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
    if (expected > IN_MEMORY) throw plain("This browser has no room to save a video this long. Try a shorter one, or a normal window instead of a private one.", "too_large");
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

// ---- Sound that has to be encoded again ----
// planesOf, mixTo and timedSamples are the same as in edit-video/media.js, which
// does not export them. Change both together.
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
async function* timedSamples(track) {
  const samples = new AudioSampleSink(track).samples(0);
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

// ---- Saving ----
// TIGHTEST thins anything above 60 frames a second. A frame held for long is drawn
// again SMOOTH times a second while the camera moves, so a pan over a still slide glides.
const TIGHTEST = 1 / 75, SMOOTH = 24, AHEAD = 2, JITTER = 0.005;

// `planAtFn(seconds)` is cameraAt() for this plan. `movesFn(from, to)` says whether
// the camera changes in that span. `scratch` names the stored file behind the blob,
// or is null when the blob is in memory.
export async function exportReframed(file, planAtFn, { size, movesFn, onProgress = () => {}, signal } = {}) {
  signal?.throwIfAborted();
  const { input, video, sound, length, fps, format } = await openVideo(file, { size }), { mp4, width, height, audio } = format;
  const stop = new AbortController();
  let output, store, tasks = [], seen = 0, told = -1, wake = () => {};
  // One track failing, or a cancel, stops the other. Closing the input wakes a loop
  // waiting for its next frame, and `wake` one waiting for the picture.
  const halt = reason => {
    stop.abort(reason);
    wake();
    input.dispose();
  };
  const cancel = () => halt(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    await clearSaved();
    store = await scratchFile((format.bitrate + 2e5) * length / 8);
    stop.signal.throwIfAborted();
    const audioEnd = sound ? await sound.computeDuration() : 0;
    // Declaring the rate is what gets H.264 a level fit for 60 frames a second. It
    // also snaps every time to that rate, so only a steady rate is declared.
    const steady = mp4 && fps > 31 ? (await video.computeFrameRateMetrics()).underlyingFrameRate : null;
    output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(), target: store.target });
    const picture = new VideoSampleSource({ codec: format.video, bitrate: format.bitrate, keyFrameInterval: 2 });
    output.addVideoTrack(picture, steady > 31 && steady <= 60 ? { frameRate: steady } : {});
    const tone = audio.kind === "copy" ? new EncodedAudioPacketSource(audio.codec) : audio.kind === "encode"
      ? new AudioSampleSource({ codec: audio.codec, bitrate: audio.bitrate, ...audio.saveRate !== audio.rate && { transform: { sampleRate: audio.saveRate } } }) : null;
    if (tone) output.addAudioTrack(tone);
    await output.start();

    async function draw() {
      const ctx = new OffscreenCanvas(width, height).getContext("2d", { alpha: false }), scratch = createScratch();
      const show = async (sample, from, to) => {
        const count = movesFn?.(from, to) ? Math.max(1, Math.round((to - from) * SMOOTH)) : 1, duration = (to - from) / count;
        for (let i = 0; i < count; i++) {
          stop.signal.throwIfAborted();
          const timestamp = from + i * duration;
          paintFrame(ctx, sample, planAtFn(timestamp), width, height, scratch);
          const frame = new VideoSample(ctx.canvas, { timestamp, duration });
          try {
            await picture.add(frame);
          } finally {
            frame.close();
          }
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
        for await (const sample of pictures(video, stop.signal)) {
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
    };
    async function copySound() {
      const sink = new EncodedPacketSink(sound), lead = await sound.getPreRollDuration() ?? 0;
      // Keeps the hidden packet the decoder warms up on, and drops any before it.
      const first = await sink.getPacket(-lead) ?? await sink.getFirstPacket();
      let meta = { decoderConfig: await sound.getDecoderConfig() };
      for await (const packet of sink.packets(first ?? undefined)) {
        if (packet.timestamp >= length) break;
        await pace(packet.timestamp);
        await tone.add(packet, meta);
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
          await tone.add(sample);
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
          start = Math.round(sample.timestamp * rate);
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
    await Promise.all(tasks);
    stop.signal.throwIfAborted();
    await output.finalize();
    const blob = await store.result(mp4 ? "video/mp4" : "video/webm");
    await checkSaved(blob, length, { width, height, hasAudio: !!tone, audioEnd: Math.min(audioEnd, length) });
    stop.signal.throwIfAborted();
    onProgress(1);
    return { blob, mp4, width, height, length, scratch: store.name, audioCopied: audio.kind === "copy" };
  } catch (error) {
    halt(error);
    if (output && output.state !== "finalized") await output.cancel().catch(() => {});
    await Promise.allSettled(tasks);
    await store?.discard();
    signal?.throwIfAborted();
    if (error?.name === "QuotaExceededError") throw plain("There is not enough free space to save this video. Free some space and try again.", "quota_exceeded", error);
    throw error?.plain ? error : plain("The new video could not be saved. Try again.", "encode_failed", error);
  } finally {
    signal?.removeEventListener("abort", cancel);
    input.dispose();
  }
}
