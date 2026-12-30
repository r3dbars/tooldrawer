import { join } from "node:path";
import { LOCAL_TOOLS } from "../catalog.mjs";
import findMomentsOrigins from "../shared/find-moments-origins.json" with { type: "json" };
import identifySpeakersOrigins from "../shared/identify-speakers-origins.json" with { type: "json" };
import removeMusicOrigins from "../shared/remove-music-origins.json" with { type: "json" };
import {
  FIND_MOMENTS_FOLDER,
  IDENTIFY_SPEAKERS_FOLDER,
  PREPARE_TARGETS,
  REMOVE_MUSIC_FOLDER,
  announceDownloads,
  fetchAsset,
  findCachedAsset,
  inspectCachedAsset,
  modelFor,
  getCacheDir,
  saveModel,
} from "./assets.mjs";
import { ToolError, inputError } from "./errors.mjs";
import { originCacheStatus, prepareOriginModels } from "./origin-assets.mjs";
import { prepareReframeModels, reframeCacheStatus } from "./reframe-assets.mjs";
import { CAPTION_FILES, VIDEO_FILES, fetchVideoFile } from "./video-assets.mjs";
import { resolveVoice } from "../tools/voices.mjs";

export { PREPARE_TARGETS };

const ORIGIN_PREPARE_TARGETS = {
  "find-moments": [FIND_MOMENTS_FOLDER, "Find Video Moments", findMomentsOrigins],
  "identify-speakers": [IDENTIFY_SPEAKERS_FOLDER, "Identify Speakers", identifySpeakersOrigins],
  "remove-music": [REMOVE_MUSIC_FOLDER, "Remove Background Music", removeMusicOrigins],
};

const ALL_PREPARE_TOOLS = [
  "speak",
  "transcribe",
  "cutout",
  "upscale",
  "find-moments",
  "identify-speakers",
  "remove-music",
  "edit-video",
  "add-captions",
  "reframe-video",
];

const isSaved = {
  "add-captions": async () => (await Promise.all(CAPTION_FILES.map(([model, file]) => findCachedAsset(model, file, { sizeOnly: true })))).every(Boolean),
  "edit-video": async () => (await Promise.all(VIDEO_FILES.map(([model, file]) => findCachedAsset(model, file, { sizeOnly: true })))).every(Boolean),
  "reframe-video": async () => (await reframeCacheStatus()).ready,
};

function assetsFor(tool, voice) {
  const video = tool === "edit-video" || tool === "add-captions";
  const [key, ...names] = video ? [] : PREPARE_TARGETS[tool];
  const files = tool === "add-captions" ? CAPTION_FILES : video ? VIDEO_FILES : names.map(name => [key, name]);
  const voiceId = tool === "speak" ? resolveVoice(voice) : undefined;
  if (voiceId) files.push([key, `voices/${voiceId}.bin`]);
  return { files, voiceId };
}

async function inspectOrigin(tool, check, signal) {
  if (check) return check();
  if (tool === "reframe-video") return reframeCacheStatus({ signal });
  const [folder, , pins] = ORIGIN_PREPARE_TARGETS[tool];
  return originCacheStatus(folder, pins, { signal });
}

// Doctor and batch previews use the same pins as cache prepare. The full
// doctor can skip hashing large video files. A batch verifies every requested
// copy and checks just the selected speech preset.
async function inspectPins({ tool, voice, solidBackground }, { inspectAsset, inspected, statuses, sizeOnlyVideo, signal }) {
  if (tool === "clean-audio" || (tool === "cutout" && solidBackground)) return { files: [] };
  if (tool === "reframe-video" || Object.hasOwn(ORIGIN_PREPARE_TARGETS, tool)) {
    return inspectOrigin(tool, statuses[tool], signal);
  }
  const { files, voiceId } = assetsFor(tool, voice);
  const model = PREPARE_TARGETS[tool]?.[0] ?? null;
  const preferCompact = tool === "speak";
  const pins = [];
  for (const [key, name] of files) {
    signal?.throwIfAborted();
    const pin = modelFor(key).files[name];
    const shared = inspected.has(pin.sha256);
    if (!shared) {
      const verdict = await inspectAsset(key, name, { preferCompact, sizeOnly: !model && sizeOnlyVideo, signal });
      inspected.set(pin.sha256, verdict.status);
    }
    const status = inspected.get(pin.sha256);
    pins.push({
      bytes: pin.bytes, transfer: preferCompact && pin.compact ? pin.compact.bytes : pin.bytes,
      cached: status === "verified" || status === "found", corrupt: status === "corrupt", shared,
    });
  }
  return { files: pins, model, voiceId };
}

export async function inspectModels(steps, {
  inspectAsset = inspectCachedAsset, statuses = {}, sizeOnlyVideo = false, signal,
} = {}) {
  const size = list => list.reduce((n, file) => n + file.bytes, 0);
  const options = { inspectAsset, inspected: new Map(), statuses, sizeOnlyVideo, signal };
  const inventory = [], downloads = [];
  let missingBytes = 0, estimatedDownloadBytes = 0;
  for (const step of steps) {
    signal?.throwIfAborted();
    const { files, model = null, voiceId } = await inspectPins(step, options);
    const missing = files.filter(file => !file.cached);
    const found = files.length - missing.length;
    const corrupt = missing.filter(file => file.corrupt).length;
    const status = !files.length ? "bundled" : corrupt ? "corrupt" : missing.length ? "missing" : "ready";
    const row = {
      tool: step.tool, model, status, files: files.length,
      ...(model || !files.length || !sizeOnlyVideo ? { verified: found } : { verified: null, found }),
      ...(corrupt && { corrupt }),
    };
    inventory.push({ row, missingBytes: size(missing), totalBytes: size(files), voiceId });

    // Shared assets count toward each tool's requirements but only once in
    // the batch. Compact transfers can be smaller than the installed files.
    const unique = missing.filter(file => !file.shared);
    missingBytes += size(unique);
    const bytes = unique.reduce((n, file) => n + (file.transfer ?? file.bytes), 0);
    if (bytes) downloads.push({ tool: step.tool, bytes });
    estimatedDownloadBytes += bytes;
  }
  signal?.throwIfAborted();
  return { inventory, missingBytes, downloads, estimatedDownloadBytes };
}

// Check for a usable video engine before downloading models.
async function checkBeforeDownload(tool, checkVideo, { offline, signal }) {
  if (!checkVideo || offline || await isSaved[tool]()) return;
  const { error } = await checkVideo({ signal, tool });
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
  if (tool === "all") {
    const hashes = [];
    const seen = new Set();
    const tools = [];
    for (const name of ALL_PREPARE_TOOLS) {
      signal?.throwIfAborted();
      const info = await prepareCache(name, {
        compact,
        offline,
        onProgress,
        signal,
        checkVideo,
      });
      tools.push(name);
      for (const hash of info.hashes) {
        if (!seen.has(hash)) {
          seen.add(hash);
          hashes.push(hash);
        }
      }
    }
    return { tool: "all", cacheDir, hashes, tools };
  }
  if (Object.hasOwn(ORIGIN_PREPARE_TARGETS, tool)) {
    const [folder, title, pins] = ORIGIN_PREPARE_TARGETS[tool];
    const { files } = await prepareOriginModels(folder, title, pins, options);
    return { tool, cacheDir, hashes: files.map(file => file.sha256) };
  }
  if (tool === "reframe-video") {
    await checkBeforeDownload(tool, checkVideo, options);
    const { files } = await prepareReframeModels(options);
    return { tool, cacheDir, hashes: files.map(file => file.sha256) };
  }
  const video = tool === "edit-video" || tool === "add-captions";
  if (!video && !Object.hasOwn(PREPARE_TARGETS, tool)) {
    throw inputError(`Choose one of: ${LOCAL_TOOLS.map((item) => item.cliName).join(", ")}, or all.`);
  }
  const { files, voiceId } = assetsFor(tool, voice);
  if (video) await checkBeforeDownload(tool, checkVideo, options);
  const hashes = [];
  await announceDownloads(files, { ...options, preferCompact: tool === "speak" && compact });
  for (const [model, file] of files) {
    const asset = await (video ? fetchVideoFile : fetchAsset)(model, file, { ...options, tool, voiceId, preferCompact: tool === "speak" && compact });
    signal?.throwIfAborted();
    if (asset.path !== join(cacheDir, asset.sha256 + ".bin") && !await saveModel(cacheDir, asset.sha256, asset.bytes)) {
      throw new ToolError("Could not save the model for offline use.", {
        code: "cache_error",
        hint: "Free up disk space or set TOOLDRAWER_CACHE_DIR to a folder you can write to.",
      });
    }
    hashes.push(asset.sha256);
  }
  return { tool, cacheDir, hashes, voice: voiceId };
}
