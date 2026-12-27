// Pinned-origin browser asset wrapper for Remove Background Music (SCNet).
// Verifies 4 MiB chunks and full SHA-256 against origins.json and caches in
// Cache Storage.
import { fetchOriginAsset, listOriginAssets } from "../origin-assets.js";
import { modelLabels } from "../../telemetry/vocab.js";
import origins from "./origins.json" with { type: "json" };
// The website repairs saved files from the same pins.
export { origins as musicOrigins };

export const REMOVE_MUSIC_MODEL_LABELS = modelLabels("rostrumstudios/scnet", "fp32", "onnxruntime-web@1.31.1");

export const REMOVE_MUSIC_CACHE = "td-remove-music-v1";
export const REMOVE_MUSIC_ASSETS = listOriginAssets(origins);
export const REMOVE_MUSIC_TOTAL_BYTES = REMOVE_MUSIC_ASSETS.reduce((sum, asset) => sum + asset.bytes, 0);

export async function fetchRemoveMusicAsset(file = "scnet.onnx", signal, progress, note) {
  const cleanFile = String(file).replace(/^scnet\//, "");
  return fetchOriginAsset(origins, "scnet", cleanFile, REMOVE_MUSIC_CACHE, { signal, progress, note, allowDownload: true });
}
