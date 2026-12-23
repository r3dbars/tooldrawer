// Decimal MB sent over the network for the whole first download, including the
// Upscaler's runtime. The transfer meter counts unpacked bytes, and says so.
// Unknown sizes always require permission. tests/tool-facts.test.mjs compares
// these with DOWNLOAD_SIZE in drawers.js.
export const downloadMB = {
  kokoro: 35, kitten08: 28, kitten: 24, phonon: 65,
  transcribe: 21, cutout: 30, "clean-audio": 3.2, upscale: 8,
  "add-captions": 547,
  "edit-video": 580,
  "reframe-video": 23,
};

export function requiresPermission(mb) {
  return !Number.isFinite(mb) || mb <= 0 || mb >= 1000;
}

// Keep preferences from the earlier voice-only setting.
const preference = key => (["kokoro", "kitten", "kitten08", "phonon"].includes(key)
  ? "td-manual-voice-" : "td-manual-model-") + key;
const manual = new Set(), approved = new Set();
export function deferModel(key) {
  manual.add(key);
  approved.delete(key);
  try { localStorage.setItem(preference(key), "1"); } catch {}
}

// Nothing loads by itself on these, not even a saved copy: its runtime may
// have left the browser's cache.
export const slow = connection => !!connection?.saveData || /^(slow-2g|2g|3g)$/.test(connection?.effectiveType);

// Too large or multi-file to fetch before someone has chosen a file, on any connection.
const onFirstUse = new Set(["edit-video", "reframe-video"]);

export function automatic(key, connection, online = true) {
  if (onFirstUse.has(key) || manual.has(key) || !online || requiresPermission(downloadMB[key]) || slow(connection)) return false;
  try { return localStorage.getItem(preference(key)) !== "1"; }
  catch { return true; }
}

// Ask at the first intentional use, never while browsing the directory.
export function allowDownload(key) {
  const mb = downloadMB[key];
  if (!requiresPermission(mb) || approved.has(key)) return true;
  const size = mb > 0 ? " (" + (mb / 1000).toLocaleString() + " GB)" : " (size unknown)";
  if (!window.confirm("Download this model" + size + " to this device?")) return false;
  approved.add(key);
  return true;
}

// Every Cache Storage bucket this app fills; Clear downloads empties them all.
// A function sent to a worker spells the name out: tests/shell.test.mjs finds those.
export const modelBucket = "transformers-cache"; // named by the model library
export const voiceBucket = "kokoro-voices";
export const sampleBucket = "tooldrawer-sample-v1";
export const compactBucket = "tooldrawer-compact-v1";
// Both video tools share the speech model in this bucket.
export const videoBucket = "td-edit-video-v1";
// The same for Reframe Video. src/tools/reframe-video/assets.js fills it.
export const reframeBucket = "td-reframe-video-v1";
export const ownedBuckets = [modelBucket, voiceBucket, sampleBucket, compactBucket, videoBucket, reframeBucket];
export const noisePath = "/models/rnnoise/";
export const noiseKey = hash => location.origin + noisePath + hash;
