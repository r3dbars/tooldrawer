// Shared by the panel and local browser indexer. Keep seeks, resampling and
// batch boundaries identical: TinyCLIP quantization depends on the whole batch.
import { AUDIO_RMS_RATE, CLIP_SIZE, audioRmsSampleWindows, rgbToClipTensor } from "./core.js";
import { MAX_VIDEO_MINUTES } from "../limits.js";
const SEEK_TIMEOUT_MS = 5000;
const MAX_VIDEO_SECONDS = MAX_VIDEO_MINUTES * 60;
const MAX_AUDIO_DECODE_BYTES = 180 * 1024 * 1024;
const BATCH_SIZE = 8;

// Some MP4s start partway into the file clock. At loadedmetadata Chrome
// still shows zero. Its first decoded picture tells us where zero really is.
const starts = new WeakMap();

export async function loadVideoMetadata(video, url, signal) {
  starts.delete(video);
  const meta = await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason || Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(Object.assign(new Error("Could not open this video. Try an MP4, MOV or WebM file."), { code: "unsupported_format" }));
    }, 15000);
    video.onloadedmetadata = () => {
      cleanup();
      const duration = video.duration;
      if (!(Number.isFinite(duration) && duration > 0)) {
        reject(Object.assign(new Error("Could not read this video's duration. Try an MP4 copy."), { code: "unsupported_format" }));
        return;
      }
      if (duration > MAX_VIDEO_SECONDS) {
        reject(Object.assign(
          new Error(`Choose a video up to ${MAX_VIDEO_MINUTES} minutes long to search in this browser.`),
          { code: "too_large" },
        ));
        return;
      }
      if (!(video.videoWidth > 0 && video.videoHeight > 0)) {
        reject(Object.assign(
          new Error("There is no picture in this file. Choose a video."),
          { code: "unsupported_format" },
        ));
        return;
      }
      resolve({
        duration,
        width: video.videoWidth,
        height: video.videoHeight,
      });
    };
    video.onerror = () => {
      cleanup();
      reject(Object.assign(new Error("This browser cannot play this video. Try an MP4, MOV or WebM file."), { code: "unsupported_format" }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    video.src = url;
    video.load();
  });
  if (video.readyState < 2) await seekVideo(video, 0.001, signal);
  const start = video.currentTime > 0.001 ? video.currentTime : 0;
  if (start) starts.set(video, start);
  return { ...meta, start };
}

export async function seekVideo(video, timeSec, signal) {
  const target = Math.max(0, timeSec) + (starts.get(video) || 0);
  // Chrome can initially report the length instead of the last timestamp.
  // Seeking near that limit makes the remaining pictures accessible.
  if (target > video.duration && starts.has(video)) await seekFrame(video, video.duration, signal);
  await seekFrame(video, target, signal);
}

function seekFrame(video, timeSec, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    // Back off only at EOF. A 20 ms guard skips the last picture at 60 fps.
    const end = video.duration || 0;
    const target = Math.max(0, timeSec < end ? timeSec : end - 0.001);
    if (!video.seeking && video.currentTime === target && video.readyState >= 2) {
      resolve();
      return;
    }
    const cleanup = () => {
      clearTimeout(timer);
      video.onseeked = null;
      video.onerror = null;
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason || Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    };
    // A timeout or a rejected seek leaves the old frame on the canvas. Never
    // index it at the requested time or offer it as a matching picture.
    const failed = () => {
      cleanup();
      reject(Object.assign(new Error("Could not decode frames from this video."), { code: "decode_failed" }));
    };
    const timer = setTimeout(failed, SEEK_TIMEOUT_MS);
    video.onseeked = () => {
      cleanup();
      resolve();
    };
    video.onerror = failed;
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      video.currentTime = target;
    } catch {
      failed();
    }
  });
}

export async function tryDecodeAudioRms(file, timestamps, stepSec, signal) {
  if (!file || file.size > MAX_AUDIO_DECODE_BYTES) return null;
  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const LiveCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!OfflineCtx && !LiveCtx) return null;
  let audioCtx;
  try {
    const buf = await file.arrayBuffer();
    signal?.throwIfAborted();
    audioCtx = OfflineCtx ? new OfflineCtx(1, 1, AUDIO_RMS_RATE) : new LiveCtx();
    const decoded = await audioCtx.decodeAudioData(buf);
    signal?.throwIfAborted();
    const rate = decoded.sampleRate;
    const chCount = decoded.numberOfChannels;
    const channels = Array.from({ length: chCount }, (_, c) => decoded.getChannelData(c));
    const len = decoded.length;
    const windows = audioRmsSampleWindows(timestamps, stepSec, rate, { maxSamples: len });

    return windows.map(([s0, s1]) => {
      if (!(s1 > s0) || !(chCount > 0)) return 0;
      let sumSq = 0;
      let counted = 0;
      for (let i = s0; i < s1; i++) {
        let mono = 0;
        let ok = 0;
        for (let c = 0; c < chCount; c++) {
          const sample = channels[c][i];
          if (!Number.isFinite(sample)) continue;
          mono += sample;
          ok++;
        }
        if (!ok) continue;
        mono /= ok;
        sumSq += mono * mono;
        counted++;
      }
      if (!counted || !Number.isFinite(sumSq)) return 0;
      const rms = Math.sqrt(sumSq / counted);
      return Number.isFinite(rms) ? rms : 0;
    });
  } catch {
    // Gracefully degrade to visual-only highlights when audio decode fails or track is absent.
    return null;
  } finally {
    audioCtx?.close?.().catch?.(() => {});
  }
}

/**
 * Whether a player shows a picture from after the time it was sent to. While one picture stays on
 * screen for long, Chrome can skip to the next one. Safari's engine shows the right picture.
 */
function skippedAhead(video) {
  let shown;
  try {
    shown = new VideoFrame(video);
    return shown.timestamp / 1e6 > video.currentTime + 0.005;
  } catch {
    return false; // Not every browser can say.
  } finally {
    shown?.close();
  }
}

/**
 * `pictureAt(t)` reads from the file the picture that belongs at a time, `{ sample, from }`, for the
 * times the player skips. Those frames also have `at`, where the player can show that picture.
 */
export async function scanFrames(file, video, timestamps, stepSec, { signal, ready, encode, thumbnail, pictureAt, onBatch, onFrame }) {
  const clipCanvas = document.createElement("canvas");
  clipCanvas.width = CLIP_SIZE;
  clipCanvas.height = CLIP_SIZE;
  const clipCtx = clipCanvas.getContext("2d", { willReadFrequently: true });
  clipCtx.imageSmoothingEnabled = true;
  clipCtx.imageSmoothingQuality = "high";

  const frames = [];
  let held;
  // Keep the full file read and audio decode out of session startup. Only
  // the browser panel may supply a pending init. CLI callers are ready.
  const decode = () => signal?.aborted ? null : tryDecodeAudioRms(file, timestamps, stepSec, signal);
  const audio = ready ? ready.then(decode, () => null) : decode();
  const stride = 3 * CLIP_SIZE * CLIP_SIZE;
  try {
    for (let start = 0; start < timestamps.length; start += BATCH_SIZE) {
      const count = Math.min(BATCH_SIZE, timestamps.length - start);
      const pixels = new Float32Array(count * stride);
      for (let i = 0; i < count; i++) {
        const t = timestamps[start + i];
        await seekVideo(video, t, signal);
        const read = skippedAhead(video) && await pictureAt?.(t);
        try {
          if (read && read.from !== held?.from) {
            await seekVideo(video, read.from + 0.001, signal);
            held = { from: read.from, at: Math.max(0, read.from + (skippedAhead(video) ? -0.001 : 0.001)) };
          }
          signal?.throwIfAborted();
          const draw = (g, width, height) => read ? read.sample.draw(g, 0, 0, width, height) : g.drawImage(video, 0, 0, width, height);
          draw(clipCtx, CLIP_SIZE, CLIP_SIZE);
          const rgba = clipCtx.getImageData(0, 0, CLIP_SIZE, CLIP_SIZE).data;
          pixels.set(rgbToClipTensor(rgba, CLIP_SIZE, CLIP_SIZE), i * stride);
          frames.push({ t, thumb: thumbnail?.(draw), audioRms: null, ...(read && { at: held.at }) });
        } finally {
          if (read) read.sample.close();
        }
        if (i + 1 < count) await onFrame?.(frames.length / timestamps.length);
      }
      if (start === 0 && ready) {
        await ready;
        signal?.throwIfAborted();
      }
      const { embeddings, dim } = await encode(pixels, count);
      signal?.throwIfAborted();
      onBatch?.();
      for (let i = 0; i < count; i++) {
        frames[start + i].embedding = embeddings.slice(i * dim, (i + 1) * dim);
      }
      await onFrame?.(frames.length / timestamps.length);
    }
    const rms = await audio;
    if (rms?.length === frames.length) frames.forEach((f, i) => { f.audioRms = rms[i]; });
    return frames;
  } finally {
    clipCanvas.width = clipCanvas.height = 0;
  }
}
