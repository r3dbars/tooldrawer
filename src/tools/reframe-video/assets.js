// The model files Reframe Video (reframe-video) needs. Each one comes from its pinned
// public release, is checked against origins.json and is kept in Cache Storage.
// Pin files with: npm run add-model -- <repo> ... --manifest src/tools/reframe-video/origins.json
import { cachedModel } from "../cached-model.js";
import { download, fault } from "../edit-video/download.js";
import { LR_ASD_CACHE, loadLrAsd, sha256 } from "./lr-asd.js";
import origins from "./origins.json" with { type: "json" };

export const REFRAME_CACHE = LR_ASD_CACHE;

// The name the worker asks for: [origins.json key, file].
const SOURCES = {
  "leanscene-features.onnx": ["LeanScene", "onnx/features.onnx"],
  "leanscene-head.onnx": ["LeanScene", "onnx/head.onnx"],
  "yunet.onnx": ["face_detection_yunet_2026may", "face_detection_yunet_2026may.onnx"],
  "dfine-nano.onnx": ["dfine-nano-coco-ONNX", "onnx/model.onnx"],
  "silero.onnx": ["silero-vad-onnx", "silero_vad.onnx"],
  "lr-asd.model": ["lr-asd-talkset", "finetuning_TalkSet.model"],
};

function locate([key, name]) {
  const { repo = "onnx-community/" + key, revision, files } = origins[key];
  return { url: `https://huggingface.co/${repo}/resolve/${revision}/` + name, file: files[name] };
}

// Path, download address (also the Cache Storage key) and download size of
// every file. The two speaker graphs have no entry, because they are rebuilt
// from lr-asd.model.
export const REFRAME_ASSETS = Object.entries(SOURCES).map(([path, source]) => {
  const { url, file } = locate(source);
  return { path, url, bytes: file.bytes };
});

// Each address counts once.
export const REFRAME_TOTAL_BYTES = [...new Map(REFRAME_ASSETS.map(a => [a.url, a.bytes])).values()].reduce((sum, bytes) => sum + bytes, 0);

// Edit Video pins the same speech detector at the same address.
const VIDEO_CACHE = "td-edit-video-v1";
const SHARED = "silero.onnx";

// A checked copy that Edit Video saved, or nothing. Leaves its storage alone.
async function borrowed(url, file) {
  try {
    const hit = await globalThis.caches?.match(url, { cacheName: VIDEO_CACHE });
    const bytes = hit?.ok && new Uint8Array(await hit.arrayBuffer());
    if (bytes?.length === file.bytes && await sha256(bytes) === file.sha256) return bytes;
  } catch { /* Storage that cannot be read must not stop the download. */ }
}

// Resolves to one file's checked bytes, which the caller may keep, change or
// transfer. "lr-asd-front.onnx" and "lr-asd-back.onnx" are rebuilt on the
// device, and "lr-asd" resolves to both as { front, back } for one rebuild.
// progress receives a fraction from 0 to 1 that never goes back, and 1 only
// once the file is ready. note is cachedModel's optional telemetry callback.
export async function fetchReframeAsset(path, signal, progress, note) {
  if (path === "lr-asd") return loadLrAsd(signal, progress, note);
  if (path === "lr-asd-front.onnx") return (await loadLrAsd(signal, progress, note)).front;
  if (path === "lr-asd-back.onnx") return (await loadLrAsd(signal, progress, note)).back;
  signal?.throwIfAborted();
  if (!Object.hasOwn(SOURCES, path)) throw fault("Unknown model download", "bad_format");
  // Never fetch bytes that cannot be checked.
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const { url, file } = locate(SOURCES[path]);
  let shown = -1;
  // Large files arrive in thousands of pieces. Half a percent is a visible step.
  const report = fraction => { if (fraction >= 1 || fraction - shown >= 0.005) progress?.(shown = fraction); };
  report(0);
  const integrity = "sha256-" + btoa(String.fromCharCode(...file.sha256.match(/../g).map(x => parseInt(x, 16))));
  // Checks a saved copy, and deletes and replaces a damaged one.
  const bytes = await cachedModel(url, integrity, file.bytes, signal,
    async () => (path === SHARED && await borrowed(url, file)) ||
      download(url, file, signal, fraction => report(fraction * 0.99)), REFRAME_CACHE, note);
  signal?.throwIfAborted();
  report(1);
  return bytes;
}
