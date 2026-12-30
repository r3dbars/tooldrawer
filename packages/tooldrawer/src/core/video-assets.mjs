// The model files Edit Video needs. Each comes from its publisher at a pinned
// revision, never from the ToolDrawer mirror. The pins are the website's own:
// src/tools/edit-video/{origins,clarity-origin}.json, copied into src/shared by
// scripts/sync-cli-shared.mjs.
import { setTimeout as delay } from "node:timers/promises";
import { announceDownloads, fetchAsset, originUrl } from "./assets.mjs";
import { inputError } from "./errors.mjs";
import { step } from "./stage.mjs";
import clarityOrigin from "../shared/edit-video-clarity-origin.json" with { type: "json" };
import origins from "../shared/edit-video-origins.json" with { type: "json" };

const FILES = Object.entries({ ...origins, ...clarityOrigin }).flatMap(([key, { files }]) =>
  Object.entries(files).map(([name, { sha256, bytes }]) => ({ key, name, model: { url: originUrl(key, name), sha256, bytes } })));

// [model key, file name], for `cache prepare` and `doctor`.
export const VIDEO_FILES = FILES.map(({ key, name }) => [key, name]);
export const CAPTION_FILES = VIDEO_FILES.filter(([key]) => key === "cohere-transcribe-2.0-nano-ONNX");

// Tell the progress line every file this tool still has to fetch.
export const announceVideoModels = ({ tool, ...options }) => announceDownloads(tool === "add-captions" ? CAPTION_FILES : VIDEO_FILES, options);

// { url, sha256, bytes }, in the same order. `url` is the exact address the
// browser worker asks for.
export const VIDEO_MODELS = FILES.map(({ model }) => model);

// There is no second host to fall back on, so wait and ask the same one again.
// A large file continues where it stopped. Offline, HTTP 4xx and cache errors
// would only repeat.
const WAITS_MS = [500, 2000, 5000];
const mayPass = err => err?.code === "network_error" && err.errCode && err.errCode !== "offline" && !(err.status < 500);

export function fetchVideoFile(key, name, { waits = WAITS_MS, ...options } = {}) {
  // One step around every try, so a try that failed is not left as the stage.
  return step("model_fetch", async () => {
    for (let tries = 0; ; tries++) {
      try {
        return await fetchAsset(key, name, options);
      } catch (err) {
        if (options.signal?.aborted || tries >= waits.length || !mayPass(err)) throw err;
        await delay(waits[tries], undefined, { signal: options.signal });
      }
    }
  });
}

// One entry of VIDEO_MODELS as a file whose size and SHA-256 were just checked,
// downloaded first if needed. Returns { path, sha256, cached, source }. The
// largest file is over 400 MB, so stream it from `path`. When the cache cannot
// be written, `path` is null and `bytes` holds the file for this run.
export async function videoModel(asset, options) {
  const file = FILES.find(({ model }) => model.url === asset?.url && model.sha256 === asset?.sha256);
  if (!file) throw inputError("Unknown Remove Fillers & Pauses model.", "Pass one entry of VIDEO_MODELS.");
  const { path, bytes, sha256, cached, source } = await fetchVideoFile(file.key, file.name, options);
  return { path, sha256, cached, source, ...(!path && { bytes }) };
}
