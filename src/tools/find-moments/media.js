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
  VideoSample,
} from "mediabunny";
import { assetBase } from "../asset-base.js";
import { openHeic } from "../heic-lazy.js";
import { videoWorker } from "../video-worker.js";
import { CLIP_SIZE, rgbToClipTensor } from "./core.js";

import { loadVideoMetadata, seekVideo } from "./scan.js";
export { loadVideoMetadata, seekVideo, tryDecodeAudioRms } from "./scan.js";

const FORMATS = [MP4, QTFF, MATROSKA, WEBM];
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
    let conversion = null;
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
      const whole = startSec === 0 && start <= await input.getFirstTimestamp() &&
        end >= await input.computeDuration();
      signal?.throwIfAborted();
      conversion = await Conversion.init({
        input,
        output,
        trim: { start, end },
        copy: whole ? {} : false,
        showWarnings: false,
        video: whole ? undefined : await clipVideoOptions(video, file, player, signal),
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
      input.dispose();
    }
  }
  return null;
}

export async function captureFramePng(url, timeSec, signal) {
  signal?.throwIfAborted();
  // Keep the player's position and playback independent of the export. A
  // second element can seek the same local file without copying its bytes.
  const video = document.createElement("video");
  video.muted = video.playsInline = true;
  video.preload = "auto";
  const canvas = document.createElement("canvas");
  let encoded;
  try {
    const { width, height } = await loadVideoMetadata(video, url, signal);
    await seekVideo(video, timeSec, signal);
    signal?.throwIfAborted();
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(video, 0, 0, width, height);
    // toBlob takes its snapshot synchronously. Release the decoder and
    // canvas now, even if the encoder takes a while to call back.
    encoded = new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  } finally {
    canvas.width = canvas.height = 0;
    video.removeAttribute("src");
    video.load();
  }
  const blob = await encoded;
  signal?.throwIfAborted();
  return blob;
}
