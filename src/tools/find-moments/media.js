// Media, frame-capture, audio-RMS, clip-trim, and worker-client helpers for
// Find Video Moments. Bundled alongside find-moments.js in /media-tools-local.
// No default exports.
import {
  Input,
  BlobSource,
  Output,
  BufferTarget,
  Mp4OutputFormat,
  WebMOutputFormat,
  Conversion,
  EncodedPacketSink,
  VideoSample,
} from "mediabunny";
import { assetBase } from "../asset-base.js";
import { openHeic } from "../heic-lazy.js";
import { videoWorker } from "../video-worker.js";
import { CLIP_SIZE, rgbToClipTensor } from "./core.js";
import { FORMATS, readPictures } from "./pictures.js";
import { cutBetween } from "./scene.js";

import { loadVideoMetadata, shownTime } from "./scan.js";
export { fileSpan, pictureSince, pictureAt } from "./pictures.js";
export { loadVideoMetadata, seekVideo, tryDecodeAudioRms } from "./scan.js";

const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);

export function resolveOrigin() {
  return assetBase || globalThis.location?.origin || "";
}

export function isAbortError(err, signal) {
  return Boolean(signal?.aborted || err?.name === "AbortError" || err?.code === "aborted");
}

export function createWorkerClient(signal, onProgress) {
  signal?.throwIfAborted();
  const worker = videoWorker(resolveOrigin() + "/edit-video-runtime/moments-worker.js" + build);
  let nextId = 1;
  let closed = false;
  const pending = new Map();

  const rejectAll = (err) => {
    for (const { reject } of pending.values()) reject(err);
    pending.clear();
  };

  worker.onmessage = ({ data }) => {
    if (closed || !data) return;
    if (data.type === "progress") {
      onProgress?.(data);
      return;
    }
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.failure) {
      const err = Object.assign(new Error(data.failure.message || "Video search failed."), data.failure);
      entry.reject(err);
    } else {
      entry.resolve(data.result);
    }
  };

  worker.onerror = (event) => {
    const err = Object.assign(new Error(event?.message || "Video analysis worker stopped."), {
      code: "worker_failed",
      stage: "worker",
    });
    rejectAll(err);
  };

  const terminate = () => {
    if (closed) return;
    closed = true;
    rejectAll(Object.assign(new Error("Cancelled"), { name: "AbortError", code: "aborted" }));
    worker.terminate();
  };

  signal?.addEventListener("abort", terminate, { once: true });

  function call(type, payload = {}, transfer = [], reqSignal = signal) {
    if (closed) return Promise.reject(Object.assign(new Error("Worker is closed."), { code: "aborted" }));
    reqSignal?.throwIfAborted();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        pending.delete(id);
        reject(reqSignal.reason || Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      };
      reqSignal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, {
        resolve: (val) => {
          reqSignal?.removeEventListener("abort", onAbort);
          resolve(val);
        },
        reject: (err) => {
          reqSignal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      });
      worker.postMessage({ id, type, ...payload }, transfer);
    });
  }

  return { call, terminate };
}

export async function rasterReferenceImage(file, signal) {
  signal?.throwIfAborted();
  let source;
  let revokeUrl, abort;
  const canvas = document.createElement("canvas");
  try {
    if (typeof createImageBitmap === "function") {
      try {
        source = await createImageBitmap(file);
      } catch (err) {
        signal?.throwIfAborted();
        // Chrome cannot open an iPhone photo by itself.
        source = await openHeic(file, { maxSide: 1024 });
        if (!source) throw err;
      }
    } else {
      revokeUrl = URL.createObjectURL(file);
      source = document.createElement("img");
      await new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        source.onload = resolve;
        source.onerror = () => reject(new Error("Could not read this image."));
        source.src = revokeUrl;
      });
    }
    signal?.throwIfAborted();
    canvas.width = CLIP_SIZE;
    canvas.height = CLIP_SIZE;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    // Full-frame high-quality resize to 224x224 (fit: fill), never center-crop.
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, CLIP_SIZE, CLIP_SIZE);
    const { data } = g.getImageData(0, 0, CLIP_SIZE, CLIP_SIZE);
    const pixels = rgbToClipTensor(data, CLIP_SIZE, CLIP_SIZE);
    // Only the model gets a square stretch. Show the original proportions.
    if (source.width !== source.height) {
      const scale = CLIP_SIZE / Math.max(source.width, source.height);
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      g.drawImage(source, 0, 0, canvas.width, canvas.height);
    }
    const preview = canvas.toDataURL("image/jpeg", 0.78);
    return { pixels, preview };
  } finally {
    source?.close?.();
    if (revokeUrl) {
      signal?.removeEventListener("abort", abort);
      source?.removeAttribute?.("src");
      URL.revokeObjectURL(revokeUrl);
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}

// An AVC file can omit some or all of its color tags. The player and
// WebCodecs may then pick different matrices for the very same YUV planes.
async function playbackColors(file, player, signal) {
  if (typeof VideoFrame !== "function") return;
  let url, frame;
  try {
    if (!player) {
      player = document.createElement("video");
      url = URL.createObjectURL(file);
      await loadVideoMetadata(player, url, signal);
    }
    frame = new VideoFrame(player);
    const { matrix, transfer, primaries, fullRange } = frame.colorSpace;
    if (matrix && transfer && primaries) return { matrix, transfer, primaries, fullRange };
  } catch {
    // The preview may be between frames during a seek.
    signal?.throwIfAborted();
  } finally {
    frame?.close();
    if (url) {
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(url);
    }
  }
}

async function clipVideoOptions(track, file, player, signal) {
  if (await track.getCodec() !== "avc" || await track.getRotation()) return;
  const { matrix, transfer, primaries } = await track.getColorSpace();
  if (transfer || primaries) return;
  const preview = await playbackColors(file, player, signal);
  // Without a readable preview only correct untagged SD software decodes.
  if (!preview && (matrix || await track.getCodedWidth() > 720 || await track.getCodedHeight() > 576)) return;
  return { async process(sample) {
    const { format, colorSpace, codedWidth, codedHeight, timestamp, duration } = sample;
    if (codedWidth !== sample.displayWidth || codedHeight !== sample.displayHeight) return sample;
    if (preview) {
      if (colorSpace.matrix === preview.matrix || (format !== "I420" && format !== "NV12")) return sample;
    } else if (format !== "I420" || colorSpace.matrix !== "bt709") return sample;
    const data = new Uint8Array(sample.allocationSize());
    const layout = await sample.copyTo(data);
    return new VideoSample(data, {
      format, codedWidth, codedHeight, timestamp, duration, layout,
      colorSpace: preview ?? { matrix: "smpte170m", primaries: "smpte170m", transfer: colorSpace.transfer, fullRange: colorSpace.fullRange },
    });
  } };
}

// A picture that stays on longer than this is written again, at an even pace, until the next one.
const HOLD = 0.25;

/** The picture again, evenly spread over the time until the next one. */
function repeats(picture, until) {
  const from = picture.timestamp, count = Math.ceil((until - from) / HOLD - 0.01), step = (until - from) / count;
  return Array.from({ length: Math.max(0, count - 1) }, (_, i) => {
    const again = picture.clone();
    again.setTimestamp(from + (i + 1) * step);
    again.setDuration(step);
    return again;
  });
}

/** Whether a picture stays on for long anywhere from `first` to `end`. */
async function hasHolds(sink, first, start, end) {
  const times = [];
  let past = 0;
  // Packets come in decoding order, where one from after the end can be ahead of some from before it.
  for await (const { timestamp } of sink.packets(first, undefined, { metadataOnly: true })) {
    if (timestamp < end) times.push(Math.max(start, timestamp));
    else if (++past > 16) break;
  }
  times.sort((a, b) => a - b);
  return times.some((time, i) => (times[i + 1] ?? end) - time > HOLD);
}

/**
 * A picture can stay on screen for longer than the file says. When the one at a clip's start or end
 * does, this gives the options that keep it on: the clip then reads from where its first picture
 * begins, moves that picture to zero and leaves out the sound up to the clip's own start.
 *
 * Pictures that stay on are also written again every quarter second. After a long wait Chrome can miss
 * the next picture while it plays, or show it seconds early, and leave the one before it on to the end.
 */
async function keepHeldPictures(input, track, start, clipEnd) {
  const sink = new EncodedPacketSink(track), at = time => sink.getPacket(time, { metadataOnly: true });
  const end = Math.min(clipEnd, await input.computeDuration()), first = await at(start), last = await at(end - 0.001);
  // Just inside the first picture. A hair before it lets in the picture before that one too, and with
  // two pictures at zero Safari starts the clip at the third.
  const from = first && first.timestamp + first.duration < start - 0.001 ? first.timestamp + Math.min(0.0005, first.duration / 2) : start;
  const late = start - from;
  if (!late && !(last && end - last.timestamp - last.duration > 0.1) && !await hasHolds(sink, first ?? undefined, start, end)) return;
  const move = sample => { if (late) sample.setTimestamp(Math.max(0, sample.timestamp - late)); };
  let before;
  const done = () => {
    before?.close();
    before = null;
  };
  return {
    done,
    trim: { start: from, end },
    pictures(sample) {
      const ends = sample.timestamp + from > last.timestamp - 0.002;
      move(sample);
      const out = before ? repeats(before, sample.timestamp) : [];
      done();
      if (!ends) {
        before = sample.clone();
        return [...out, sample];
      }
      const more = repeats(sample, end - start);
      sample.setDuration((more[0]?.timestamp ?? end - start) - sample.timestamp);
      return [...out, sample, ...more];
    },
    sound: late ? sample => {
      const skip = Math.max(0, Math.round((late - sample.timestamp) * sample.sampleRate));
      if (skip >= sample.numberOfFrames) return null;
      const kept = skip ? sample.trim(skip, sample.numberOfFrames) : sample;
      move(kept);
      return kept;
    } : undefined,
  };
}

// Re-encoding delayed AAC can add encoder padding beyond the cut. When the
// start needs no trimming and a complete packet ends within 1 ms of the cut,
// keep those packets unchanged. Never copy sound from beyond the cut.
async function canCopyDelayedAudio(audio, start, end) {
  if (await audio.getCodec() !== "aac" || await audio.getFirstTimestamp() < start) return false;
  const sink = new EncodedPacketSink(audio);
  const packet = await sink.getPacket(end - 0.001, { metadataOnly: true });
  if (!packet) return false;
  const gap = end - (packet.timestamp + packet.duration);
  return gap >= 0 && gap < 0.001;
}

export async function trimMomentClip(file, startSec, endSec, signal, player) {
  signal?.throwIfAborted();
  if (!(endSec > startSec)) return null;

  for (const useMp4 of [true, false]) {
    signal?.throwIfAborted();
    const input = new Input({ source: new BlobSource(file), formats: FORMATS });
    const output = new Output({
      format: useMp4 ? new Mp4OutputFormat() : new WebMOutputFormat(),
      target: new BufferTarget(),
    });
    let conversion = null, held = null;
    const onAbort = () => {
      conversion?.cancel?.().catch?.(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
      if (!video) return null;
      const tracks = audio ? [video, audio] : [video];
      const origin = Math.max(0, await input.getFirstTimestamp(tracks));
      const ticks = await video.getTimeResolution();
      // The decoder compares exact track ticks. Adding the origin can put
      // an exclusive end one floating-point step inside the next scene.
      const at = sec => {
        const t = origin + sec, tick = Math.round(t * ticks) / ticks;
        return Math.abs(tick - t) <= Number.EPSILON * Math.max(1, t) ? tick : t;
      };
      const start = at(Math.max(0, startSec)), end = at(endSec);
      // Even the whole visible recording can have hidden preroll from an
      // earlier edit. Copy packets only if every track fits inside the cut.
      const duration = startSec === 0 && start <= await input.getFirstTimestamp()
        ? await input.computeDuration() : null;
      const whole = duration !== null && end >= duration;
      // Padding can cover the entire recording even when the last picture ends
      // well before the sound. Extend that picture and still copy the audio.
      const holdTail = whole && audio && (await video.computeDuration().catch(() => Infinity)) + 0.1 < duration;
      if (!whole || holdTail) held = await keepHeldPictures(input, video, start, end).catch(() => null);
      const copyAudio = !whole && useMp4 && held && !held.sound && audio &&
        await canCopyDelayedAudio(audio, start, held.trim.end).catch(() => false);
      const colors = whole && !held ? undefined : await clipVideoOptions(video, file, player, signal);
      signal?.throwIfAborted();
      conversion = await Conversion.init({
        input,
        output,
        trim: held?.trim ?? { start, end },
        copy: whole ? {} : copyAudio ? { boundaryPolicy: "shrink" } : false,
        showWarnings: false,
        video: held ? { process: sample => !colors ? held.pictures(sample) : Promise.all(held.pictures(sample).map(async picture => {
          const shown = await colors.process(picture);
          if (shown !== picture && picture !== sample) picture.close();
          return shown;
        })) } : colors,
        audio: held?.sound && { process: held.sound },
      });
      signal?.throwIfAborted();
      // A conversion with just the soundtrack (or just the picture) is
      // considered valid too. Try the other container before losing a track.
      if (!conversion.isValid || conversion.discardedTracks.length ||
          !tracks.every(track => conversion.utilizedTracks.includes(track))) continue;
      await conversion.execute();
      signal?.throwIfAborted();
      const buffer = output.target.buffer;
      if (buffer && buffer.byteLength > 0) {
        return {
          blob: new Blob([buffer], { type: useMp4 ? "video/mp4" : "video/webm" }),
          ext: useMp4 ? "mp4" : "webm",
        };
      }
    } catch (err) {
      if (isAbortError(err, signal)) throw signal?.reason || err;
      // Try next container format.
    } finally {
      signal?.removeEventListener("abort", onAbort);
      held?.done();
      input.dispose();
    }
  }
  return null;
}

/**
 * The time of the first picture after the cut between two times, or null when there is none. Reads
 * the file itself, so playback goes on, and gives the exact pictures a trim keeps.
 */
export function findCut(file, fromSec, toSec, sceneLast, signal) {
  return readPictures(file, async (sink, origin) => {
    const g = smallCanvas(), pictures = [];
    for await (const sample of sink.samples(origin + fromSec, origin + toSec + 0.001)) {
      sample.draw(g, 0, 0, 32, 32);
      pictures.push({ t: sample.timestamp - origin, pixels: g.getImageData(0, 0, 32, 32).data });
      sample.close();
      signal?.throwIfAborted();
    }
    return cutBetween(pictures, sceneLast);
  });
}

function smallCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  return canvas.getContext("2d");
}

/** Moves a paused player, and gives a small copy of the picture it then shows, like findCut's. */
export async function showAt(video, time, signal) {
  video.currentTime = time;
  if (video.seeking) await seekEnd(video, signal);
  const g = smallCanvas();
  g.drawImage(video, 0, 0, 32, 32);
  return g.getImageData(0, 0, 32, 32).data;
}

/**
 * In a video that keeps a picture up for long, a jump in Safari's engine can leave the old picture up for
 * good. A second jump inside the new picture shows it. `since(t)` is that picture's start in player time,
 * or null for ordinary video. `time` is where the player is or is going back to.
 *
 * Chrome can show the next picture instead, seconds early, with no place that shows the right one. Then
 * `picture(t)` reads it from the file, as pictureAt does, and it covers the player until the player's own
 * picture is due. `cover` is that canvas, if there is one.
 */
export function watchJumps(player, since, signal, picture) {
  let going, busy, cover, due;
  const uncover = () => {
    cover?.remove();
    cover = null;
  };
  const untilDue = () => {
    if (!cover || player.paused) return;
    if (!player.seeking && player.currentTime >= due - 0.005) uncover();
    else requestAnimationFrame(untilDue);
  };
  // False when the player has moved on meanwhile.
  async function hide(t, shown) {
    const right = await picture?.(t);
    try {
      if (player.seeking) return true;
      if (!right) return uncover(), true;
      if (player.currentTime < right.from - 0.005 || player.currentTime >= shown - 0.005) return false;
      const next = document.createElement("canvas");
      next.className = "fm-cover";
      next.width = player.videoWidth;
      next.height = player.videoHeight;
      right.sample.draw(next.getContext("2d"), 0, 0, next.width, next.height);
      due = shown;
      uncover();
      player.after(cover = next);
      untilDue();
      return true;
    } finally {
      right?.sample.close();
    }
  }
  const near = t => Math.abs(player.currentTime - t) < (player.paused ? 0.001 : 0.25);
  const go = async t => {
    player.currentTime = t;
    if (player.seeking) await seekEnd(player, signal);
  };
  async function check() {
    for (let tries = 0; tries < 5; tries++) {
      let t = player.currentTime;
      going = undefined;
      const shown = shownTime(player);
      if (shown > t + 0.005) {
        if (await hide(t, shown)) return;
        continue;
      }
      uncover();
      let from = shown === null ? await since(t) : null;
      // pictureSince looks 1 ms ahead. A paused player just before a cut shows the picture before it.
      if (from > t && player.paused) from = await since(from - 0.002);
      if (player.seeking) return; // Its end starts a new check.
      if (!near(t)) continue;
      if (from == null || (player.paused && from > t)) return;
      going = t;
      await go(from + 0.001);
      // Someone may have moved the player meanwhile. Then that place is the one to check.
      if (!near(from + 0.001)) continue;
      t = Math.max(t, from + 0.002);
      await go(t);
      if (near(t)) return;
    }
  }
  player.addEventListener("seeked", () => {
    busy ??= check().catch(() => {}).finally(() => { going = busy = undefined; });
  }, { signal });
  player.addEventListener("play", untilDue, { signal });
  return {
    get time() { return going ?? player.currentTime; },
    get cover() { return cover; },
    async done() {
      if (player.seeking) await seekEnd(player, signal);
      await busy;
    },
  };
}

/**
 * Saves the picture the player shows, or its cover, and says when in the file it is. Drawing
 * leaves playback alone. A hidden second copy of the video would too, but in
 * Safari's engine the first picture drawn from one is blank.
 */
export async function captureFramePng(video, signal, cover) {
  signal?.throwIfAborted();
  if (video.seeking) await seekEnd(video, signal);
  if (!(video.readyState >= 2 && video.videoWidth > 0)) throw new Error("No picture to save yet.");
  const time = video.currentTime;
  const canvas = document.createElement("canvas");
  let encoded;
  try {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(cover ?? video, 0, 0, canvas.width, canvas.height);
    // toBlob takes its snapshot synchronously, so the canvas can go now.
    encoded = new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  } finally {
    canvas.width = canvas.height = 0;
  }
  const blob = await encoded;
  signal?.throwIfAborted();
  if (!blob) throw new Error("No frame to save");
  return { blob, time };
}

/** Until a seek lands, the player still holds the picture from before it. */
function seekEnd(video, signal) {
  return new Promise((resolve, reject) => {
    const settled = new AbortController();
    const finish = (done, value) => {
      clearTimeout(timer);
      settled.abort();
      done(value);
    };
    const timer = setTimeout(finish, 5000, reject, new Error("The seek did not finish."));
    const once = { signal: settled.signal };
    video.addEventListener("seeked", () => { if (!video.seeking) finish(resolve); }, once);
    video.addEventListener("error", () => finish(reject, new Error("Could not decode this frame.")), once);
    signal?.addEventListener("abort", () => finish(reject, signal.reason), once);
  });
}
