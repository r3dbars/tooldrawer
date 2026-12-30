// The model files the Edit Video worker needs. Each one comes from its pinned
// public release, is checked against origins.json and is kept in Cache Storage.
// Pin files with: npm run add-model -- <repo> ... --manifest src/tools/edit-video/origins.json
import { cachedModel } from "../cached-model.js";
import { modelCacheParts } from "../model-cache-parts.js";
import { originUrlOf } from "../delivery-policy.js";
import { CLARITY_BYTES, CLARITY_URL, loadClarity } from "./clarity.js";
import { download, fault } from "./download.js";
import { tidyBlocks } from "../kept-parts.js";
import { borrowedAsset, targetsFor } from "../origin-assets.js";
import { reframeBucket } from "../model-storage.js";
import origins from "./origins.json" with { type: "json" };
export { default as clarityOrigin } from "./clarity-origin.json" with { type: "json" };
// The website repairs saved files from the same pins.
export { origins as videoOrigins };

export const VIDEO_CACHE = "td-edit-video-v1";

const NANO = "cohere-transcribe-2.0-nano-ONNX";
// The two sound preprocessors are published only inside this Python package,
// which is a zip file. They share one download.
const WHEEL = "onnx_asr-0.13.0-py3-none-any.whl";
const INSIDE = "onnx_asr/preprocessors/data/";

// The name the worker asks for: [origins.json key, file, file inside the zip].
const SOURCES = {
  ...Object.fromEntries(Object.keys(origins[NANO].files).map(file => ["nano/" + file, [NANO, file]])),
  "silero.onnx": ["silero-vad-onnx", "silero_vad.onnx"],
  "marble.onnx": ["marblenet-vad-onnx", "model.onnx"],
  "fire.onnx": ["firered-vad-onnx", "model.onnx"],
  "speakers.onnx": ["pyannote-segmentation-3.0", "onnx/model.onnx"],
  "sounds.onnx": ["ced-tiny", "model.onnx"],
  "firered_conv.onnx": ["onnx-asr", WHEEL, INSIDE + "firered_conv.onnx"],
  "nemo80_vad_conv.onnx": ["onnx-asr", WHEEL, INSIDE + "nemo80_vad_conv.onnx"],
};

function locate([key, name, member]) {
  const entry = origins[key];
  const file = entry.files[name];
  return {
    key,
    name,
    entry,
    url: originUrlOf(key, entry, name),
    targets: targetsFor(key, entry, name),
    file,
    member,
  };
}

// Path, download address (also the Cache Storage key) and download size of
// every file. The two preprocessors list the same package, so count each
// address once when adding up sizes. Clarity's size is its download, which is
// smaller than the file loadClarity() returns. The transcriber may look for the
// two optional files but today never does, so a job is ready without them.
const OPTIONAL = ["nano/special_tokens_map.json", "nano/chat_template.jinja"];
export const VIDEO_ASSETS = [
  ...Object.entries(SOURCES).map(([path, source]) => {
    const { url, file } = locate(source);
    const cacheParts = modelCacheParts(url, file.bytes);
    return { path, url, bytes: file.bytes, ...cacheParts && { cacheParts }, ...OPTIONAL.includes(path) && { optional: true } };
  }),
  { path: "clarity.onnx", url: CLARITY_URL, bytes: CLARITY_BYTES },
];

// Resolves to one file's checked bytes, which the caller may keep, change or
// transfer. progress receives a fraction from 0 to 1 that never goes back, and
// 1 only once the file is ready. note is cachedModel's optional telemetry callback.
export async function fetchVideoAsset(path, signal, progress, note) {
  if (path === "clarity.onnx") return loadClarity(signal, progress, note);
  signal?.throwIfAborted();
  if (!Object.hasOwn(SOURCES, path)) throw fault("Unknown model download", "bad_format");
  // Never fetch bytes that cannot be checked.
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const { url, targets, file, member } = locate(SOURCES[path]);
  tidyBlocks(VIDEO_CACHE, VIDEO_ASSETS.map(asset => asset.url));
  let shown = -1;
  // Large files arrive in thousands of pieces. Half a percent is a visible step.
  const report = fraction => { if (fraction >= 1 || fraction - shown >= 0.005) progress?.(shown = fraction); };
  report(0);
  const integrity = "sha256-" + btoa(String.fromCharCode(...file.sha256.match(/../g).map(x => parseInt(x, 16))));
  // Checks a saved copy, and deletes and replaces a damaged one.
  const bytes = await cachedModel(url, integrity, file.bytes, signal,
    async () => (path === "silero.onnx" && await borrowedAsset(reframeBucket, url, file)) ||
      download(targets, file, signal, fraction => report(fraction * 0.99), { bucket: VIDEO_CACHE, url }), VIDEO_CACHE, note,
    VIDEO_ASSETS.find(asset => asset.path === path).cacheParts);
  signal?.throwIfAborted();
  const result = member ? await unzip(bytes, member) : bytes;
  signal?.throwIfAborted();
  report(1);
  return result;
}

// Reads one file from a zip whose hash already matched its pin.
export async function unzip(bytes, name) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw fault("Unreadable model download", "bad_format");
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
    const nameEnd = at + 46 + view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    if (text.decode(bytes.subarray(at + 46, nameEnd)) !== name) {
      at = nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      continue;
    }
    // The local header repeats the name and may carry different extra fields.
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const body = bytes.slice(from, from + packed);
    const result = method === 0 ? body : method === 8 ? new Uint8Array(await new Response(
      new Blob([body]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()) : null;
    if (result?.length !== size) throw fault("Unreadable model download", "bad_format");
    return result;
  }
  throw fault("Unreadable model download", "bad_format");
}
