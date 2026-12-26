import { BLOCK_BYTES, isMirrored, wireBytesOf } from "./delivery-policy.js";
import { requiresPermission } from "./model-storage.js";
import { softwareGpu } from "./reframe-video/accelerate.js";

const count = n => Number.isSafeInteger(n) && n >= 0;
const validPart = hash => typeof hash === "string" && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(hash);
function invalid() {
  throw new TypeError("Invalid local model download manifest");
}

// Accept one trusted revision entry from a model lock. Snapshot only the original
// pins. Gzip can reduce the first transfer. Compact weights have different pins.
export function localModel(entry, { mirrored = false } = {}) {
  const { revision, files } = entry ?? {};
  if (typeof revision !== "string" || !/^[a-f0-9]{40}$/.test(revision) ||
      !files || typeof files !== "object" || Array.isArray(files)) invalid();
  const pins = Object.create(null);
  const useMirror = isMirrored(entry, mirrored);
  let storageBytes = 0, wireBytes = 0;
  for (const [name, file] of Object.entries(files)) {
    const { bytes, sha256, parts, gzip } = file ?? {};
    if (!name.split("/").every(s => /^[\w.-]+$/.test(s) && s !== "." && s !== "..") ||
        !count(bytes) || !bytes || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
        !Array.isArray(parts) || parts.length !== Math.ceil(bytes / BLOCK_BYTES) ||
        (gzip !== undefined && (!count(gzip) || !gzip || gzip >= bytes))) invalid();
    for (const hash of parts) if (!validPart(hash)) invalid();
    pins[name] = Object.freeze({ bytes, sha256, parts: Object.freeze([...parts]) });
    storageBytes += bytes;
    wireBytes += wireBytesOf(file, { mirrored: useMirror });
  }
  if (!storageBytes || !count(storageBytes)) invalid();
  return Object.freeze({
    execution: "device", cost: "free", revision, files: Object.freeze(pins),
    storageBytes, wireBytes, requiresPermission: requiresPermission(wireBytes / 1e6),
  });
}

// Block offsets can exceed 32 bits. The reader still has to verify every digest.
export function localModelPart(model, name, index) {
  if (typeof name !== "string" || !Object.hasOwn(model.files, name)) invalid();
  const file = model.files[name];
  if (!count(index) || index >= file.parts.length) invalid();
  const at = index * BLOCK_BYTES;
  return { at, bytes: Math.min(BLOCK_BYTES, file.bytes - at), sha256Base64: file.parts[index] };
}

// Pass pageGpuAllowed = !cpuPolicyReason(navigator) from the page (only the
// page sees iPad touch points). Pass the worker scope, resolved adapter and
// storage estimate separately. No device requests, transfers or writes here.
// A successful check cannot establish available VRAM or the integrity of OPFS.
export function checkLocalWebGPU(model, requiredLimits, {
  pageGpuAllowed, worker, adapter, estimate, storedBytes = 0, approvedRevision,
}) {
  const nav = worker?.navigator;
  const blocked = reason => ({ status: "blocked", reason, allowDownload: false });
  if (pageGpuAllowed !== true) return blocked("device_policy");
  if (typeof worker?.crypto?.subtle?.digest !== "function") return blocked("web_crypto");
  if (typeof nav?.storage?.getDirectory !== "function" ||
      typeof worker.FileSystemFileHandle?.prototype?.createSyncAccessHandle !== "function")
    return blocked("opfs");
  if (typeof nav.locks?.request !== "function") return blocked("web_locks");
  if (typeof adapter?.requestDevice !== "function" || softwareGpu(adapter)) return blocked("hardware_gpu");
  for (const [key, bytes] of Object.entries(requiredLimits)) {
    const value = adapter.limits?.[key];
    if (!count(bytes) || !bytes || !count(value) || value < bytes) return blocked("gpu_limit");
  }
  if (!count(storedBytes) || storedBytes > model.storageBytes) return blocked("cache_size");
  const additionalBytes = model.storageBytes - storedBytes;
  if (additionalBytes) {
    if (!count(estimate?.quota) || !count(estimate?.usage)) return blocked("quota_unknown");
    if (estimate.quota - estimate.usage < additionalBytes) return blocked("quota");
  }
  // A full-sized cache may still need repair. Verify it first and ask before
  // fetching any damaged blocks if the person hasn't approved this revision.
  const allowDownload = !model.requiresPermission || approvedRevision === model.revision;
  const status = additionalBytes && !allowDownload ? "confirm_download" : "verify";
  return { status, additionalBytes, allowDownload, requiredLimits };
}
