// Decimal MB, matching the transfer meter. Count the whole initial download,
// including extra runtime files. Unknown sizes always require permission.
export const downloadMB = {
  kokoro: 35, kitten08: 28, kitten: 24, phonon: 65,
  transcribe: 21, cutout: 30, "clean-audio": 3.2, upscale: 17,
  "edit-video": 580, "reframe-video": 23,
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

// Too large or multi-file to fetch before someone has chosen a file, on any connection.
const onFirstUse = new Set(["edit-video", "reframe-video"]);

export function automatic(key, connection, online = true) {
  if (onFirstUse.has(key) || manual.has(key) || !online || requiresPermission(downloadMB[key]) ||
      connection?.saveData || /^(slow-2g|2g|3g)$/.test(connection?.effectiveType)) return false;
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

export const compactBucket = "tooldrawer-compact-v1";
// Only Edit Video files live here, so removing its model deletes the bucket.
export const videoBucket = "td-edit-video-v1";
// The same for Reframe Video. src/tools/reframe-video/assets.js fills it.
export const reframeBucket = "td-reframe-video-v1";
export const noisePath = "/models/rnnoise/";
export const noiseKey = hash => location.origin + noisePath + hash;
