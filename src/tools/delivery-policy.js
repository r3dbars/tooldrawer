// Shared, manifest-driven model delivery policy for browser, Worker and CLI.
// Synced byte-for-byte into packages/tooldrawer/src/shared/delivery-policy.js
// via scripts/sync-cli-shared.mjs, so keep it dependency-free and Node 20.12+ safe.

export const MODEL_ORIGIN = "https://models.tooldrawer.app";
export const MIRROR_PREFIX = MODEL_ORIGIN + "/v1/";
export const BLOCK_BYTES = 4 * 1024 * 1024;

// Whether a manifest model entry has verified objects uploaded to the ToolDrawer mirror.
// Explicit `mirror: true|false` always wins; otherwise callers supply the manifest default
// (true for model-files.json / upscale-model.json, false for */origins.json).
export function isMirrored(entry, defaultMirrored = false) {
  return typeof entry?.mirror === "boolean" ? entry.mirror : Boolean(defaultMirrored);
}

// Where a pinned file lives upstream: npm/jsDelivr, fixed base URL, or pinned Hugging Face commit.
export function originUrlOf(key, entry, fileName) {
  if (!entry) return null;
  if (entry.npm) return "https://cdn.jsdelivr.net/npm/" + entry.npm + "/" + fileName;
  if (entry.base) return entry.base + fileName;
  if (!entry.revision) return null;
  const repo = entry.repo || "onnx-community/" + key;
  return "https://huggingface.co/" + repo + "/resolve/" + entry.revision + "/" + fileName;
}

export function mirrorUrlOf(sha256, gzip = false) {
  return MIRROR_PREFIX + sha256 + (gzip ? ".bin.gz" : ".bin");
}

// Honest bytes expected on the wire for one pinned file.
// Never assumes gzip from file.gzip metadata unless the entry is actually mirrored.
export function wireBytesOf(file, { mirrored = false, preferCompact = false } = {}) {
  if (!file) return 0;
  if (mirrored && preferCompact && Number.isSafeInteger(file.compact?.bytes) && file.compact.bytes > 0) {
    return file.compact.bytes;
  }
  if (mirrored && Number.isSafeInteger(file.gzip) && file.gzip > 0) {
    return file.gzip;
  }
  return Number.isSafeInteger(file.bytes) ? file.bytes : 0;
}

// Total unique wire bytes across a manifest (deduplicating shared URLs).
export function manifestWireBytes(manifest, { mirrored = false, preferCompact = false, filter } = {}) {
  const seen = new Map();
  for (const [key, entry] of Object.entries(manifest || {})) {
    const entryMirrored = isMirrored(entry, mirrored);
    for (const [fileName, file] of Object.entries(entry?.files || {})) {
      if (filter && !filter(key, fileName, file, entry)) continue;
      const id = originUrlOf(key, entry, fileName) || file.sha256 || `${key}/${fileName}`;
      if (!seen.has(id)) seen.set(id, wireBytesOf(file, { mirrored: entryMirrored, preferCompact }));
    }
  }
  let sum = 0;
  for (const bytes of seen.values()) sum += bytes;
  return sum;
}

// Ordered candidate plan for one pinned file:
//   compact (when mirrored & preferred) -> mirror_gzip (when mirrored & gzip & not resuming raw)
//   -> mirror (.bin, when mirrored) -> origin (pinned HF / base / jsDelivr).
// When `backup` is true, origin is promoted ahead of mirror_gzip and mirror.
export function buildTargetPlan({
  key,
  entry,
  fileName,
  file,
  mirrored = false,
  preferCompact = false,
  backup = false,
  startedPartial = false,
}) {
  const useMirror = isMirrored(entry, mirrored);
  const origin = originUrlOf(key, entry, fileName);
  const targets = [];
  if (useMirror && preferCompact && file?.compact) {
    targets.push({
      kind: "compact",
      url: mirrorUrlOf(file.compact.sha256, false),
      gzip: false,
      bytes: file.compact.bytes,
      sha256: file.compact.sha256,
      parts: file.compact.parts,
      decoded: file.compact.decoded,
    });
  }
  const regular = [];
  if (useMirror && file?.gzip && !startedPartial) {
    regular.push({
      kind: "mirror_gzip",
      url: mirrorUrlOf(file.sha256, true),
      gzip: true,
      bytes: file.bytes,
      gzipBytes: file.gzip,
      sha256: file.sha256,
      parts: file.parts,
    });
  }
  if (useMirror) {
    regular.push({
      kind: "mirror",
      url: mirrorUrlOf(file.sha256, false),
      gzip: false,
      bytes: file.bytes,
      sha256: file.sha256,
      parts: file.parts,
    });
  }
  if (origin) {
    const originTarget = {
      kind: "origin",
      url: origin,
      gzip: false,
      bytes: file.bytes,
      sha256: file.sha256,
      parts: file.parts,
    };
    if (backup) regular.unshift(originTarget);
    else regular.push(originTarget);
  }
  targets.push(...regular);
  return targets;
}

// True when a Headers-like object reports gzip in Content-Encoding.
export function hasGzipEncoding(headers) {
  const value = typeof headers?.get === "function" ? headers.get("content-encoding") : headers?.["content-encoding"];
  if (!value) return false;
  return String(value).split(",").some(part => {
    const token = part.trim().toLowerCase();
    return token === "gzip" || token === "x-gzip";
  });
}

// True when the buffer starts with the RFC 1952 gzip magic header (0x1f 0x8b).
export function isGzipMagic(bytes) {
  return Boolean(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
}

// True when a thrown stream/decode error came from corrupt compressed bytes rather than a network cut.
export function isDecompressError(error) {
  for (const e of [error, error?.cause]) {
    if (!e) continue;
    const code = typeof e.code === "string" ? e.code : "";
    if (code === "decompress_failed" || code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR" || code === "Z_NEED_DICT") return true;
    const msg = String(e.message ?? "");
    if (/decompress|gzip|inflate|zlib|incorrect header check|invalid block type|invalid distance|invalid stored block|unexpected end of file|corrupt.*gzip/i.test(msg)) {
      return true;
    }
  }
  return false;
}

// Honest wire-byte accounting that separates measured transfers from estimates and
// never overclaims gzip savings when the server delivered uncompressed raw bytes.
export function resolveTransferAccounting({
  requestedGzip = false,
  headers = null,
  decodedBytes = 0,
  manifestBytes = 0,
  manifestGzipBytes = 0,
  rawWireBytes = null,
  resourceEncodedBytes = 0,
} = {}) {
  // 1. We directly read raw wire bytes before manual decompression (or non-gzip identity stream).
  if (Number.isFinite(rawWireBytes) && rawWireBytes >= 0) {
    return {
      wireBytes: rawWireBytes,
      decodedBytes,
      measured: true,
      estimated: false,
      compressed: requestedGzip && rawWireBytes < decodedBytes,
    };
  }
  // 2. Resource Timing exposed exact encodedBodySize.
  if (Number.isFinite(resourceEncodedBytes) && resourceEncodedBytes > 0) {
    return {
      wireBytes: resourceEncodedBytes,
      decodedBytes,
      measured: true,
      estimated: false,
      compressed: resourceEncodedBytes < decodedBytes,
    };
  }
  const gzipHeader = hasGzipEncoding(headers);
  const clRaw = typeof headers?.get === "function" ? headers.get("content-length") : headers?.["content-length"];
  const contentLength = clRaw !== null && clRaw !== undefined && /^\d+$/.test(String(clRaw).trim()) ? Number(clRaw) : null;
  // 3. Server confirmed Content-Encoding: gzip (Fetch transparently decoded the body).
  if (gzipHeader) {
    if (contentLength !== null && contentLength > 0) {
      return {
        wireBytes: contentLength,
        decodedBytes,
        measured: true,
        estimated: false,
        compressed: true,
      };
    }
    const ratio = manifestBytes > 0 && manifestGzipBytes > 0 ? manifestGzipBytes / manifestBytes : 1;
    return {
      wireBytes: Math.round(decodedBytes * ratio),
      decodedBytes,
      measured: false,
      estimated: true,
      compressed: true,
    };
  }
  // 4. No Content-Encoding: gzip header and no raw gzip magic bytes:
  // never assume gzip from metadata; report the actual decoded/raw bytes received.
  return {
    wireBytes: decodedBytes,
    decodedBytes,
    measured: true,
    estimated: false,
    compressed: false,
  };
}
