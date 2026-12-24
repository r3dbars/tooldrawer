// Media, frame-capture, audio-RMS, clip-trim, and worker-client helpers for
// Find Video Moments. Bundled alongside find-moments.js in /media-tools-local.
// No default exports.
import {
  Input,
  BlobSource,
  MP4,
  QTFF,
  MATROSKA,
  WEBM,
  Output,
  BufferTarget,
  Mp4OutputFormat,
  WebMOutputFormat,
  Conversion,
} from "mediabunny";
import { assetBase } from "../asset-base.js";
import { MAX_VIDEO_MINUTES } from "../limits.js";
import { videoWorker } from "../video-worker.js";
import { CLIP_SIZE, rgbToClipTensor } from "./core.js";

const FORMATS = [MP4, QTFF, MATROSKA, WEBM];
const SEEK_TIMEOUT_MS = 5000;
const MAX_VIDEO_SECONDS = MAX_VIDEO_MINUTES * 60;
const MAX_AUDIO_DECODE_BYTES = 180 * 1024 * 1024;
const build = typeof __APP_BUILD__ === "undefined" ? "" : "?v=" + encodeURIComponent(__APP_BUILD__);

export function resolveOrigin() {
  return assetBase || globalThis.location?.origin || "";
}

export function isAbortError(err, signal) {
  return Boolean(signal?.aborted || err?.name === "AbortError" || err?.code === "aborted");
}

export function createWorkerClient(signal, onProgress) {
  const worker = videoWorker(resolveOrigin() + "/edit-video-runtime/moments-worker.js" + build);
  let nextId = 1;
  let closed = false;
  const pending = new Map();

  const rejectAll = (err) => {
    for (const { reject } of pending.values()) reject(err);
    pending.clear();
  };

  worker.onmessage = ({ data }) => {
    if (!data) return;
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

export function loadVideoMetadata(video, url, signal) {
  return new Promise((resolve, reject) => {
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
      reject(Object.assign(new Error("Could not open this video. Try an MP4 or WebM file."), { code: "unsupported_format" }));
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
          new Error("This file has no video track. Choose a video file such as MP4 or WebM."),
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
      reject(Object.assign(new Error("This browser cannot play this video. Try an MP4 or WebM file."), { code: "unsupported_format" }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    video.src = url;
    video.load();
  });
}

export function seekVideo(video, timeSec, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const target = Math.max(0, Math.min(timeSec, Math.max(0, (video.duration || 0) - 0.02)));
    if (Math.abs(video.currentTime - target) < 0.02 && video.readyState >= 2) {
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
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, SEEK_TIMEOUT_MS);
    video.onseeked = () => {
      cleanup();
      resolve();
    };
    video.onerror = () => {
      cleanup();
      reject(Object.assign(new Error("Could not decode frames from this video."), { code: "decode_failed" }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      video.currentTime = target;
    } catch {
      cleanup();
      resolve();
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
    audioCtx = OfflineCtx ? new OfflineCtx(1, 1, 16000) : new LiveCtx();
    const decoded = await audioCtx.decodeAudioData(buf);
    signal?.throwIfAborted();
    const rate = decoded.sampleRate;
    const chCount = decoded.numberOfChannels;
    const channels = Array.from({ length: chCount }, (_, c) => decoded.getChannelData(c));
    const len = decoded.length;
    const half = Math.max(0.25, stepSec * 0.5);

    return timestamps.map((t) => {
      const s0 = Math.max(0, Math.floor((t - half) * rate));
      const s1 = Math.min(len, Math.ceil((t + half) * rate));
      if (s1 <= s0) return 0;
      const stride = Math.max(1, Math.floor((s1 - s0) / 4000));
      let sumSq = 0;
      let count = 0;
      for (let i = s0; i < s1; i += stride) {
        let mono = 0;
        for (let c = 0; c < chCount; c++) mono += channels[c][i];
        mono /= chCount;
        sumSq += mono * mono;
        count++;
      }
      return count ? Math.sqrt(sumSq / count) : 0;
    });
  } catch {
    // Gracefully degrade to visual-only highlights when audio decode fails or track is absent.
    return null;
  } finally {
    audioCtx?.close?.().catch?.(() => {});
  }
}

export async function rasterReferenceImage(file) {
  let source;
  let revokeUrl = null;
  if (typeof createImageBitmap === "function") {
    source = await createImageBitmap(file);
  } else {
    revokeUrl = URL.createObjectURL(file);
    source = await new Promise((resolve, reject) => {
      const img = document.createElement("img");
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not read this image."));
      img.src = revokeUrl;
    });
  }
  const canvas = document.createElement("canvas");
  canvas.width = CLIP_SIZE;
  canvas.height = CLIP_SIZE;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  try {
    // Full-frame resize to 224x224 (fit: fill), never center-crop.
    g.drawImage(source, 0, 0, CLIP_SIZE, CLIP_SIZE);
    const { data } = g.getImageData(0, 0, CLIP_SIZE, CLIP_SIZE);
    const pixels = rgbToClipTensor(data, CLIP_SIZE, CLIP_SIZE);
    const preview = canvas.toDataURL("image/jpeg", 0.78);
    return { pixels, preview };
  } finally {
    source?.close?.();
    if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function trimMomentClip(file, startSec, endSec, signal) {
  signal?.throwIfAborted();
  const start = Math.max(0, startSec);
  const end = Math.max(start + 0.5, endSec);

  for (const useMp4 of [true, false]) {
    signal?.throwIfAborted();
    const input = new Input({ source: new BlobSource(file), formats: FORMATS });
    const output = new Output({
      format: useMp4 ? new Mp4OutputFormat() : new WebMOutputFormat(),
      target: new BufferTarget(),
    });
    let conversion = null;
    const onAbort = () => {
      conversion?.cancel?.().catch?.(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      conversion = await Conversion.init({
        input,
        output,
        trim: { start, end },
      });
      signal?.throwIfAborted();
      if (!conversion.isValid) continue;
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
      input.dispose();
    }
  }
  return null;
}

export async function captureFramePng(video, timeSec, signal) {
  signal?.throwIfAborted();
  const wasPaused = video.paused;
  const prevTime = video.currentTime;
  if (!wasPaused) video.pause();
  await seekVideo(video, timeSec, signal);
  signal?.throwIfAborted();
  if (!(video.videoWidth > 0 && video.videoHeight > 0)) return null;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const g = canvas.getContext("2d");
  try {
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    signal?.throwIfAborted();
    return blob;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    if (!signal?.aborted && Math.abs(video.currentTime - prevTime) > 0.1) {
      try { video.currentTime = prevTime; } catch {}
    }
  }
}
