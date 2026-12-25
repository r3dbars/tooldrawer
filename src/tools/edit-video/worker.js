// The Edit Video analysis worker. It is bundled to /edit-video-runtime/worker.js,
// next to the libraries it loads, and does one job: the page ends it afterwards.
import { fetchVideoAsset, VIDEO_ASSETS, VIDEO_CACHE } from "./assets.js";
import { describeFailure } from "./failure.js";
import { analyzeSpeech } from "./precise.js";

const base = new URL("./", import.meta.url).href;

// Keep hashing and allocation of the large speech files off the UI thread.
// Skip existing entries here. Analysis verifies them again before use.
async function preloadSpeech(signal) {
  const held = new Map();
  let cache, saved = new Set();
  try {
    cache = await caches.open(VIDEO_CACHE);
    saved = new Set((await cache.keys()).map(key => key.url));
  } catch { /* Private browsing can deny storage. */ }
  const files = VIDEO_ASSETS.filter(f => f.path.startsWith("nano/") && !f.optional && !saved.has(f.url));
  const total = files.reduce((sum, f) => sum + f.bytes, 0);
  const note = stage => self.postMessage({ load: { model: "speech", stage } });
  note("fetch_start");
  note(files.length ? "cache_miss" : "cache_hit");
  let done = 0;
  for (const file of files) {
    const bytes = await fetchVideoAsset(file.path, signal, share => {
      const received = done + Math.round(share * file.bytes);
      self.postMessage({ message: { type: "progress", transfer: { received, total } } });
    }, ({ kind, stage, err }) => {
      if (kind === "error") self.postMessage({ load: { model: "speech", warning: stage, code: err?.code } });
    });
    // Some browsers reject a single 423 MB cache entry even with space left.
    // Hand those verified bytes to the next job without copying or fetching again.
    if (!cache || !(await cache.keys(file.url).catch(() => [])).length) held.set(file.path, bytes);
    done += file.bytes;
  }
  note("fetch_done");
  return held;
}

self.onmessage = async ({ data }) => {
  // Cancelling ends this worker, so nothing ever aborts this signal.
  const { signal } = new AbortController();
  try {
    if (data.preloadOnly) {
      const held = await preloadSpeech(signal);
      return self.postMessage({ result: { held } }, Array.from(held.values(), bytes => bytes.buffer));
    }
    const fetchAsset = (path, ...args) => data.held?.get(path) ?? fetchVideoAsset(path, ...args);
    const result = await analyzeSpeech(data.pcm, (message) => self.postMessage({ message }), signal, {
      base, wordsOnly: data.wordsOnly, fetchAsset, note: (load) => self.postMessage({ load }),
    });
    self.postMessage({ result });
  } catch (error) {
    const failure = data.preloadOnly ? { stage: "model_fetch", message: error.message, code: error.code } : error;
    self.postMessage({ failure: describeFailure(failure) });
  }
};
