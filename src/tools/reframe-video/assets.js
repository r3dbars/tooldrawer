// The model files Auto-Reframe needs. Each one comes from its pinned public
// release, is checked against origins.json and is kept in Cache Storage.
// Pin files with: npm run add-model -- <repo> ... --manifest src/tools/reframe-video/origins.json
import { cachedModel } from "../cached-model.js";
import { originUrlOf } from "../delivery-policy.js";
import { tidyBlocks } from "../kept-parts.js";
import { borrowedAsset, targetsFor } from "../origin-assets.js";
import { videoBucket } from "../model-storage.js";
import { LR_ASD_CACHE, download, fault, loadLrAsd } from "./lr-asd.js";
import origins from "./origins.json" with { type: "json" };
// The website repairs saved files from the same pins.
export { origins as reframeOrigins };

export const REFRAME_CACHE = LR_ASD_CACHE;

// The name the worker asks for: [origins.json key, file].
export const SOURCES = {
  "leanscene-features.onnx": ["LeanScene", "onnx/features.onnx"],
  "leanscene-head.onnx": ["LeanScene", "onnx/head.onnx"],
  "yunet.onnx": ["face_detection_yunet_2026may", "face_detection_yunet_2026may.onnx"],
  "dfine-nano.onnx": ["dfine-nano-coco-ONNX", "onnx/model.onnx"],
  "silero.onnx": ["silero-vad-onnx", "silero_vad.onnx"],
  "lr-asd.model": ["lr-asd-talkset", "finetuning_TalkSet.model"],
};

function locate([key, name]) {
  const entry = origins[key];
  const file = entry.files[name];
  return {
    url: originUrlOf(key, entry, name),
    targets: targetsFor(key, entry, name),
    file,
  };
}

// Path, download address (also the Cache Storage key) and download size of
// every file. The two speaker graphs have no entry, because they are rebuilt
// from lr-asd.model.
export const REFRAME_ASSETS = Object.entries(SOURCES).map(([path, source]) => {
  const { url, file } = locate(source);
  return { path, url, bytes: file.bytes };
});

// Each address counts once.
export const REFRAME_TOTAL_BYTES = [...new Map(REFRAME_ASSETS.map(a => [a.url, a.bytes])).values()].reduce((sum, bytes) => sum + bytes, 0);

// download() in lr-asd.js goes on after a lost connection for 17.5 s. This adds two
// cases where a little more patience saves the job. A host that is busy says so at
// once, so it gets the same waits. A computer whose network is gone gets a minute to
// come back, once for each stretch of the file that arrives.
const BUSY = [408, 425, 429], WAITS = [500, 2000, 5000, 10000], OFFLINE_MS = 60_000;

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

const offline = () => globalThis.navigator?.onLine === false;
async function backOnline(signal) {
  for (let waited = 0; offline() && waited < OFFLINE_MS; waited += 1000) await pause(1000, signal);
  return !offline();
}

async function fetchFile(targets, file, signal, report, keep) {
  let most = 0, before = 0, busy = 0;
  for (;;) {
    try {
      return await download(targets, file, signal, fraction => { most = Math.max(most, fraction); report(fraction); }, keep);
    } catch (error) {
      signal?.throwIfAborted();
      if (BUSY.includes(error.status) && busy < WAITS.length) await pause(WAITS[busy++], signal);
      else if (most > before && offline() && await backOnline(signal)) before = most;
      else throw error;
    }
  }
}

// The speaker model's two graphs. The weights come the same way as every other file.
async function speakerGraphs(signal, progress, note) {
  let shown = -1;
  const report = fraction => { if (fraction > shown) progress?.(shown = fraction); };
  const weights = await fetchReframeAsset("lr-asd.model", signal, fraction => report(fraction * 0.9), note);
  return loadLrAsd(signal, report, undefined, weights);
}

// Resolves to one file's checked bytes, which the caller may keep, change or
// transfer. "lr-asd-front.onnx" and "lr-asd-back.onnx" are rebuilt on the
// device, and "lr-asd" resolves to both as { front, back } for one rebuild.
// progress receives a fraction from 0 to 1 that never goes back, and 1 only
// once the file is ready. note is cachedModel's optional telemetry callback. It also
// hears when storage is full or closed, as in some private windows. The file is then
// used from memory and downloaded again next time.
export async function fetchReframeAsset(path, signal, progress, note) {
  if (path === "lr-asd") return speakerGraphs(signal, progress, note);
  if (path === "lr-asd-front.onnx") return (await speakerGraphs(signal, progress, note)).front;
  if (path === "lr-asd-back.onnx") return (await speakerGraphs(signal, progress, note)).back;
  signal?.throwIfAborted();
  if (!Object.hasOwn(SOURCES, path)) throw fault("Unknown model download", "bad_format");
  // Never fetch bytes that cannot be checked.
  if (!globalThis.crypto?.subtle) throw fault("Model download cannot be verified without Web Crypto", "not_supported");
  const { url, targets, file } = locate(SOURCES[path]);
  tidyBlocks(REFRAME_CACHE, REFRAME_ASSETS.map(asset => asset.url));
  let shown = -1;
  // Large files arrive in thousands of pieces. Half a percent is a visible step.
  const report = fraction => { if (fraction >= 1 || fraction - shown >= 0.005) progress?.(shown = fraction); };
  report(0);
  const integrity = "sha256-" + btoa(String.fromCharCode(...file.sha256.match(/../g).map(x => parseInt(x, 16))));
  // Checks a saved copy, and deletes and replaces a damaged one.
  const bytes = await cachedModel(url, integrity, file.bytes, signal,
    async () => (path === "silero.onnx" && await borrowedAsset(videoBucket, url, file)) ||
      fetchFile(targets, file, signal, fraction => report(fraction * 0.99), { bucket: REFRAME_CACHE, url }), REFRAME_CACHE, note);
  signal?.throwIfAborted();
  report(1);
  return bytes;
}
