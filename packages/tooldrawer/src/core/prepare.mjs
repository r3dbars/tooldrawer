import { join } from "node:path";
import { fetchAsset, ensureTesseractLangDir, getCacheDir } from "./assets.mjs";
import { inputError } from "./errors.mjs";
import { atomicWriteFile } from "./io.mjs";
import { resolveVoice } from "../tools/voices.mjs";

// Model files each tool needs, by manifest key. `tooldrawer doctor` checks the same list.
export const PREPARE_TARGETS = {
  speak: ["Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx", "tokenizer.json"],
  transcribe: ["moonshine-tiny-ONNX", "config.json", "tokenizer.json",
    "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"],
  cutout: ["ormbg-ONNX", "onnx/model_quantized.onnx"],
  upscale: ["super-resolution-10", "super-resolution-10.onnx"],
};

// Only explicit preparation copies verified fallback assets into the shared
// cache. Process one at a time to limit peak memory. No user input is cached.
export async function prepareCache(tool, { voice, compact = true, offline, onProgress, signal } = {}) {
  const cacheDir = getCacheDir();
  const options = { offline, onProgress, signal };
  if (voice !== undefined && tool !== "speak") throw inputError("--voice requires speak.");
  if (tool === "ocr" || tool === "redact") {
    const lang = await ensureTesseractLangDir(options);
    return { tool, cacheDir, hashes: [lang.sha256] };
  }
  // Bundled runtimes: nothing to download.
  if (["clean-audio", "convert-image", "image-info"].includes(tool)) return { tool, cacheDir, hashes: [] };
  if (!Object.hasOwn(PREPARE_TARGETS, tool)) {
    throw inputError("Choose speak, transcribe, cutout, upscale, clean-audio, ocr or redact. convert-image and image-info need no download.");
  }
  const [key, ...files] = PREPARE_TARGETS[tool];
  const voiceId = tool === "speak" ? resolveVoice(voice) : undefined;
  if (voiceId) files.push(`voices/${voiceId}.bin`);
  const hashes = [];
  for (const file of files) {
    const asset = await fetchAsset(key, file, { ...options, preferCompact: tool === "speak" && compact });
    signal?.throwIfAborted();
    const path = join(cacheDir, asset.sha256 + ".bin");
    if (asset.path !== path) await atomicWriteFile(path, asset.bytes);
    hashes.push(asset.sha256);
  }
  return { tool, cacheDir, hashes, voice: voiceId };
}
