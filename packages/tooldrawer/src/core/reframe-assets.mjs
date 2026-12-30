// The model files Reframe Video needs, kept in the reframe-video folder of the
// model cache. Delegates download, verification, Range resume, optional mirror
// support and cache locking to the shared origin-assets.mjs module.
// `--mode fit` needs no model and must work without reading these pins.
import { REFRAME_FOLDER } from "./assets.mjs";
import {
  IN_CHECKOUT,
  announceOriginDownloads,
  expandOriginModels,
  fetchOriginModel,
  originCacheDir,
  originCacheStatus,
  prepareOriginModels,
  readOriginPins,
} from "./origin-assets.mjs";

export { IN_CHECKOUT };

const OFFLINE_HINT = "While online, run `tooldrawer cache prepare reframe-video`, then try again offline. To keep the whole picture without any model, use --mode fit.";

export const reframeCacheDir = () => originCacheDir(REFRAME_FOLDER);

let pinned;
async function readPins() {
  return readOriginPins("reframe-origins.json", "../../../../src/tools/reframe-video/origins.json", "Reframe Video's model list");
}

/**
 * Every pinned file as { key, file, name, url, bytes, sha256, parts, ... }.
 * `name` is "<model>/<file>", and `url` is the exact address the browser worker
 * asks for. `origins` replaces the pins in tests.
 */
export async function reframeModels(origins) {
  const pins = origins ?? await (pinned ??= readPins().catch(error => { pinned = undefined; throw error; }));
  return expandOriginModels(pins);
}

/**
 * One entry of reframeModels() as checked bytes, downloaded first if needed.
 * Returns { path, bytes, sha256, cached, source }. `path` is null when the cache
 * cannot be written, and `bytes` then holds the only copy.
 */
export function reframeModel(model, options = {}) {
  return fetchOriginModel(REFRAME_FOLDER, "Reframe Video", model, { offlineHint: OFFLINE_HINT, ...options });
}

/** Tell the progress line every file that still has to be fetched. */
export const announceReframeModels = (models, options) => announceOriginDownloads(REFRAME_FOLDER, models, options);

/** Puts every model in the cache, one at a time to limit memory. Offline, it only checks that they are there. */
export async function prepareReframeModels({ offline = false, signal, onProgress, origins, waits } = {}) {
  const pins = origins ?? await (pinned ??= readPins().catch(error => { pinned = undefined; throw error; }));
  return prepareOriginModels(REFRAME_FOLDER, "Reframe Video", pins, { offline, offlineHint: OFFLINE_HINT, signal, onProgress, waits });
}

/** Check cached copies against the pinned sizes and hashes without writing. */
export async function reframeCacheStatus({ origins, signal } = {}) {
  const pins = origins ?? await (pinned ??= readPins().catch(error => { pinned = undefined; throw error; }));
  return originCacheStatus(REFRAME_FOLDER, pins, { signal });
}
