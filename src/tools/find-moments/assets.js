// In-page pinned model asset wrapper for Find Video Moments.
// Checks every 4 MiB block and full SHA-256 against origins.json and caches in Cache Storage.
import { fetchOriginAsset, listOriginAssets } from "../origin-assets.js";
import { modelLabels } from "../../telemetry/vocab.js";
import origins from "./origins.json" with { type: "json" };
// The website repairs saved files from the same pins.
export { origins as momentsOrigins };

export const FIND_MOMENTS_MODEL_LABELS = modelLabels("onnx-community/TinyCLIP-ViT-40M-32-Text-19M-LAION400M-ONNX", "q8", "onnxruntime-web@1.31.1");

export const FIND_MOMENTS_CACHE = "td-find-moments-v1";
export const FIND_MOMENTS_MODEL_KEY = "TinyCLIP-ViT-40M-32-Text-19M-LAION400M-ONNX";
export const FIND_MOMENTS_FILES = Object.freeze({
  model: "onnx/model_quantized.onnx",
  tokenizer: "tokenizer.json",
});

export const FIND_MOMENTS_ASSETS = listOriginAssets(origins);
export const FIND_MOMENTS_TOTAL_BYTES = FIND_MOMENTS_ASSETS.reduce((sum, asset) => sum + asset.bytes, 0);

export async function fetchFindMomentsAsset(file, signal, progress, note) {
  return fetchOriginAsset(origins, FIND_MOMENTS_MODEL_KEY, file, FIND_MOMENTS_CACHE, { signal, progress, note, allowDownload: true });
}
