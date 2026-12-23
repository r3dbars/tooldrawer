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
  fetchAsset,
  findCachedAsset,
  getCacheDir,
  saveModel,
} from "./assets.mjs";
import { ToolError, inputError } from "./errors.mjs";
import { prepareOriginModels } from "./origin-assets.mjs";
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

// The video tools' files are no use without a Chrome that can save the result.
// Ask Chrome first, but only when something would download.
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
    try {
      const { files } = await prepareOriginModels(folder, title, pins, options);
      return { tool, cacheDir, hashes: files.map(file => file.sha256) };
    } catch (err) {
      if (err?.errCode === "offline" && typeof err.hint === "string" && !err.hint.includes(`tooldrawer cache prepare ${tool}`)) {
        err.hint = `While online, run \`tooldrawer cache prepare ${tool}\`, then try again offline.`;
      }
      throw err;
    }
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
  const [key, ...names] = video ? [] : PREPARE_TARGETS[tool];
  const files = tool === "add-captions" ? CAPTION_FILES : video ? VIDEO_FILES : names.map(name => [key, name]);
  const voiceId = tool === "speak" ? resolveVoice(voice) : undefined;
  if (voiceId) files.push([key, `voices/${voiceId}.bin`]);
  if (video) await checkBeforeDownload(tool, checkVideo, options);
  const hashes = [];
  for (const [model, file] of files) {
    const asset = await (video ? fetchVideoFile : fetchAsset)(model, file, { ...options, tool, voiceId, preferCompact: tool === "speak" && compact });
    signal?.throwIfAborted();
    if (asset.path !== join(cacheDir, asset.sha256 + ".bin")) await saveModel(cacheDir, asset.sha256, asset.bytes);
    hashes.push(asset.sha256);
  }
  return { tool, cacheDir, hashes, voice: voiceId };
}
