// Website only. Load this module on demand, since it includes the model manifests.
import {
  compactBucket, modelBucket, noisePath, videoBucket, reframeBucket,
  momentsBucket, speakersBucket, musicBucket,
} from "./model-storage.js";
import { models } from "./model-manifest.js";
import { webUpscaler } from "./real-upscale.js";
import { kittenRuntime } from "./kitten.js";
import { phononRuntime } from "./phonon.js";
import { VIDEO_ASSETS } from "./edit-video/assets.js";
import { REFRAME_ASSETS } from "./reframe-video/assets.js";
import { FIND_MOMENTS_ASSETS } from "./find-moments/assets.js";
import { IDENTIFY_SPEAKERS_ASSETS } from "./identify-speakers/assets.js";
import { REMOVE_MUSIC_ASSETS } from "./remove-music/assets.js";

// Match the website's startup files. Optional voices, samples and runtime code
// are outside this inventory. The library uses main even for pinned downloads.
function library(name, ...paths) {
  return paths.map(path => ({
    url: "https://huggingface.co/onnx-community/" + name + "/resolve/main/" + path,
    bytes: models[name].files[path].bytes,
  }));
}

function catalog(origin) {
  const { kittenAssets } = kittenRuntime();
  const kitten = version => kittenAssets(version).map(([url]) => ({ url }));
  const { weights, tokenizer, config } = phononRuntime().phononAssets();
  const noise = models.rnnoise.files["dist/rnnoise.js"];
  const video = VIDEO_ASSETS.filter(file => !file.optional);
  return [
    ["kokoro", "Kokoro 82M", modelBucket,
      library("Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx"),
      library("Kokoro-82M-v1.0-ONNX", "onnx/model.onnx")],
    ["kitten08", "KittenTTS Nano 0.8", compactBucket, kitten(true)],
    ["kitten", "KittenTTS Nano 0.2", compactBucket, kitten(false)],
    ["phonon", "Phonon 31M", compactBucket, [weights, tokenizer, config]],
    ["transcribe", "Moonshine Tiny", modelBucket, library("moonshine-tiny-ONNX",
      "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx", "tokenizer.json")],
    ["cutout", "OR-MBG", modelBucket, library("ormbg-ONNX", "onnx/model_quantized.onnx")],
    ["clean-audio", "RNNoise", compactBucket, [{ url: origin && origin + noisePath + noise.sha256, bytes: noise.bytes }]],
    ["upscale", "Real-ESRGAN General x4v3", compactBucket, [webUpscaler]],
    ["add-captions", "Add Captions", videoBucket, video.filter(file => file.path.startsWith("nano/"))],
    ["edit-video", "Remove Fillers & Pauses", videoBucket, video],
    ["reframe-video", "Reframe Video", reframeBucket, REFRAME_ASSETS],
    ["find-moments", "Find Video Moments", momentsBucket, FIND_MOMENTS_ASSETS],
    ["identify-speakers", "Identify Speakers", speakersBucket, IDENTIFY_SPEAKERS_ASSETS],
    ["remove-music", "Remove Background Music", musicBucket, REMOVE_MUSIC_ASSETS],
  ];
}

// CacheStorage.match with an explicit bucket never creates a cache. Don't
// enumerate unrelated keys, read bodies, repair stale copies or forward errors.
export async function inspectModelEntry(storage, bucket, url) {
  if (!url || !storage) return { state: "unknown" };
  try {
    const hit = await storage.match(url, { cacheName: bucket });
    if (!hit) return { state: "missing" };
    const length = hit.headers.get("content-length");
    const bytes = /^\d+$/.test(length) ? Number(length) : NaN;
    if (!Number.isSafeInteger(bytes)) return { state: "unchecked" };
    return { state: hit.status === 200 ? "present" : "unchecked", bytes };
  } catch {
    return { state: "unknown" };
  }
}

// Per-tool bytes, not additive across tools. Count a shared package only once
// within a row. Zero total means no pinned size (Kitten). Stored counts only
// reported sizes. Ready means all expected lengths match, not a checksum or
// a guarantee that the runtime is available offline. Loaders still verify.
export async function listLocalModels(options) {
  return (await readModelInventory(options)).rows;
}

// The adapter needs exact keys. Two different partial downloads can have
// identical aggregate sizes. Keep this detail out of the displayed rows.
export async function readModelInventory({
  storage, origin = globalThis.location?.origin, fluxBeta = false, inspectFlux,
} = {}) {
  if (storage === undefined) {
    try { storage = globalThis.caches; } catch { /* Storage may be blocked. */ }
  }
  const reads = new Map();
  async function summarize(bucket, files) {
    const unique = [...new Map(files.map(file => [file.url, file])).values()];
    const hits = await Promise.all(unique.map(({ url }) => {
      const key = bucket + "\n" + url;
      if (!reads.has(key)) reads.set(key, inspectModelEntry(storage, bucket, url));
      return reads.get(key);
    }));
    const total = unique.every(file => file.bytes) ? unique.reduce((sum, file) => sum + file.bytes, 0) : 0;
    const stored = hits.reduce((sum, hit) => sum + (hit.bytes ?? 0), 0);
    let state = "ready";
    if (hits.some(hit => hit.state === "unknown")) state = "unknown";
    else if (hits.every(hit => hit.state === "missing")) state = "missing";
    else if (hits.some(hit => hit.state === "missing")) state = "partial";
    else if (hits.some((hit, i) => hit.state !== "present" || hit.bytes !== unique[i].bytes)) state = "unchecked";
    return { stored, total, state, hits: new Map(unique.map(({ url }, i) => [url, hits[i]])) };
  }
  const snapshots = new Map();
  const rows = await Promise.all(catalog(origin).map(async ([id, label, bucket, files, alternative]) => {
    let result = await summarize(bucket, files);
    if (alternative && result.state !== "ready") {
      const other = await summarize(bucket, alternative);
      if (other.state === "ready" || (result.state === "missing" && other.state !== "missing")) result = other;
    }
    const { hits, ...summary } = result;
    snapshots.set(id, { bucket, hits });
    return { id, label, ...summary };
  }));
  if (fluxBeta === true && typeof inspectFlux === "function") rows.push(await inspectFlux());
  return { rows, storage, snapshots };
}
