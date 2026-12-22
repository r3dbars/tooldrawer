import { join } from "node:path";
import { fetchAsset, findCachedAsset, getCacheDir, saveModel } from "./assets.mjs";
import { ToolError, inputError } from "./errors.mjs";
import { VIDEO_FILES, fetchVideoFile } from "./video-assets.mjs";
import { resolveVoice } from "../tools/voices.mjs";

// Model files each tool needs, by manifest key. `tooldrawer doctor` checks the same list.
// edit-video uses several models, so its files are listed in video-assets.mjs.
export const PREPARE_TARGETS = {
  speak: ["Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx", "tokenizer.json"],
  transcribe: ["moonshine-tiny-ONNX", "config.json", "tokenizer.json",
    "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"],
  cutout: ["ormbg-ONNX", "onnx/model_quantized.onnx"],
  upscale: ["super-resolution-10", "super-resolution-10.onnx"],
};

// Edit Video's files are a large download that is no use without a Chrome that
// can save the result. Ask Chrome first, but only when something would download.
async function checkBeforeDownload(checkVideo, { offline, signal }) {
  if (!checkVideo || offline) return;
  const found = await Promise.all(VIDEO_FILES.map(([model, file]) => findCachedAsset(model, file, { sizeOnly: true })));
  if (found.every(Boolean)) return;
  const { error } = await checkVideo({ signal });
  if (!error) return;
  throw new ToolError(`${error.message} Nothing was downloaded.`, {
    code: error.code, exitCode: error.exitCode, cause: error,
    hint: `${error.hint} To save the model files anyway, for example to copy them to another computer, add --skip-check.`,
  });
}

// `checkVideo` is checkVideoSupport from video-support.mjs. The command passes it;
// without it nothing is checked and the files are always saved.
// Only explicit preparation copies verified fallback assets into the shared
// cache. Process one at a time to limit peak memory. No user input is cached.
export async function prepareCache(tool, { voice, compact = true, offline, onProgress, signal, checkVideo } = {}) {
  const cacheDir = getCacheDir();
  const options = { offline, onProgress, signal };
  if (voice !== undefined && tool !== "speak") throw inputError("--voice requires speak.");
  // Bundled runtimes: nothing to download.
  if (tool === "clean-audio") return { tool, cacheDir, hashes: [] };
  const video = tool === "edit-video";
  if (!video && !Object.hasOwn(PREPARE_TARGETS, tool)) {
    throw inputError("Choose speak, transcribe, cutout, upscale, clean-audio or edit-video.");
  }
  const [key, ...names] = video ? [] : PREPARE_TARGETS[tool];
  const files = video ? VIDEO_FILES : names.map(name => [key, name]);
  const voiceId = tool === "speak" ? resolveVoice(voice) : undefined;
  if (voiceId) files.push([key, `voices/${voiceId}.bin`]);
  if (video) await checkBeforeDownload(checkVideo, options);
  const hashes = [];
  for (const [model, file] of files) {
    const asset = await (video ? fetchVideoFile : fetchAsset)(model, file, { ...options, preferCompact: tool === "speak" && compact });
    signal?.throwIfAborted();
    if (asset.path !== join(cacheDir, asset.sha256 + ".bin")) await saveModel(cacheDir, asset.sha256, asset.bytes);
    hashes.push(asset.sha256);
  }
  return { tool, cacheDir, hashes, voice: voiceId };
}
