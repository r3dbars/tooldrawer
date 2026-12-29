// Website only. Load this module on demand, since it includes the model manifests.
import {
  compactBucket, modelBucket, noisePath, videoBucket, reframeBucket,
  momentsBucket, speakersBucket, musicBucket,
} from "./model-storage.js";
import { models } from "./model-manifest.js";
import { webUpscaler } from "./upscale-pin.js";
import { kittenRuntime } from "./kitten.js";
import { phononRuntime } from "./phonon.js";
import { VIDEO_ASSETS } from "./edit-video/assets.js";
import { REFRAME_ASSETS } from "./reframe-video/assets.js";
import { FIND_MOMENTS_ASSETS } from "./find-moments/assets.js";
import { IDENTIFY_SPEAKERS_ASSETS } from "./identify-speakers/assets.js";
import { REMOVE_MUSIC_ASSETS } from "./remove-music/assets.js";
import { websiteApps } from "../website.js";
import { DRAWERS } from "./drawers.js";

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
export async function inspectModelEntry(storage, bucket, url, parts) {
  if (!url || !storage) return { state: "unknown" };
  try {
    const hit = await storage.match(url, { cacheName: bucket });
    if (!hit) return { state: "missing" };
    const length = hit.headers.get("content-length");
    const bytes = /^\d+$/.test(length) ? Number(length) : NaN;
    const split = parts?.split(hit);
    if (!Number.isSafeInteger(bytes)) return { state: "unchecked", split };
    return { state: hit.status === 200 ? "present" : "unchecked", bytes, split };
  } catch {
    return { state: "unknown" };
  }
}

// Each scoped match resolves to the same hit object for every consumer of
// that file. The same URL in two different buckets is two saved copies.
// Attribute bytes to the first row in catalog order, never completion order.
function describeStorage(rows, snapshots) {
  const users = new Map();
  for (const row of rows) {
    row.model = DRAWERS.find(tool => tool.id === row.id)?.model ?? row.label;
    const voice = ["kokoro", "kitten08", "kitten", "phonon"].includes(row.id);
    row.usedBy = [websiteApps[voice ? "voice" : row.id]];
    row.countedBytes = row.otherCopy?.stored ?? 0;
    row.sharedBytes = 0;
    for (const hit of snapshots.get(row.id).hits.values()) {
      if (hit.state === "missing" || hit.state === "unknown") continue;
      if (!users.has(hit)) users.set(hit, []);
      users.get(hit).push(row);
    }
  }
  for (const [hit, owners] of users) {
    owners[0].countedBytes += hit.bytes ?? 0;
    if (owners.length < 2) continue;
    for (const row of owners) {
      row.sharedBytes += hit.bytes ?? 0;
      for (const other of owners) {
        const tool = other.usedBy[0];
        if (!row.usedBy.includes(tool)) row.usedBy.push(tool);
      }
    }
  }
}

// Sum countedBytes across the full inventory. stored includes shared files
// in each tool that uses them. Zero total means no pinned size (Kitten).
// Ready means all expected lengths match, not a checksum or a guarantee
// that the runtime is available offline. Loaders still verify.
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
    function read({ url, cacheParts }) {
      const key = bucket + "\n" + url;
      if (!reads.has(key)) reads.set(key, inspectModelEntry(storage, bucket, url, cacheParts));
      return reads.get(key);
    }
    // Snapshot physical keys so removal rechecks the same entries. An
    // interrupted save may have written only the tail, without the first key.
    const pins = [...new Map(files.map(file => [file.url, file])).values()];
    const unique = (await Promise.all(pins.map(async file => {
      const parts = file.cacheParts;
      if (!parts) return file;
      const hit = await read(file);
      if (!hit.split && hit.state !== "missing") return file;
      return parts.urls.map((url, i) => ({ url, bytes: parts.sizes[i] }));
    }))).flat();
    const hits = await Promise.all(unique.map(read));
    const total = unique.every(file => file.bytes) ? unique.reduce((sum, file) => sum + file.bytes, 0) : 0;
    const stored = hits.reduce((sum, hit) => sum + (hit.bytes ?? 0), 0);
    let state = "ready";
    if (hits.some(hit => hit.state === "unknown")) state = "unknown";
    else if (hits.every(hit => hit.state === "missing")) state = "missing";
    else if (hits.some(hit => hit.state === "missing")) state = "partial";
    else if (hits.some((hit, i) => hit.state !== "present" || hit.bytes !== unique[i].bytes)) state = "unchecked";
    const sizeUnknown = hits.some(hit => hit.state !== "missing" && hit.bytes === undefined);
    return { stored, total, state, sizeUnknown, hits: new Map(unique.map(({ url }, i) => [url, hits[i]])) };
  }
  const snapshots = new Map();
  const rows = await Promise.all(catalog(origin).map(async ([id, label, bucket, files, alternative]) => {
    let result = await summarize(bucket, files);
    if (alternative) {
      // Count both Kokoro precisions when saved. Keep the second copy out
      // of the removal snapshot, which covers only the selected version.
      let other = await summarize(bucket, alternative);
      if (result.state !== "ready" && (other.state === "ready" ||
          (result.state === "missing" && other.state !== "missing"))) {
        [result, other] = [other, result];
      }
      if (other.state !== "missing" && !(other.state === "unknown" && result.state === "unknown")) {
        result.otherCopy = { stored: other.stored, sizeUnknown: other.sizeUnknown, state: other.state };
      }
    }
    const { hits, ...summary } = result;
    snapshots.set(id, { bucket, hits });
    return { id, label, ...summary };
  }));
  describeStorage(rows, snapshots);
  if (fluxBeta === true && typeof inspectFlux === "function") {
    const row = await inspectFlux();
    rows.push({ ...row, model: row.label, countedBytes: row.stored, sharedBytes: 0, sizeUnknown: row.state === "unknown" });
  }
  return { rows, storage, snapshots };
}
