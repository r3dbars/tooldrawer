import { assetLookup, download } from "./diagnostics.mjs";
import { constants, statSync } from "node:fs";
import { lstat, open, readdir, readFile, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { decodeKokoroCompact } from "../shared/kokoro-compact.js";
import {
  MODEL_ORIGIN,
  buildTargetPlan,
  hasGzipEncoding,
  isDecompressError,
  isGzipMagic,
  originUrlOf,
  resolveTransferAccounting,
} from "../shared/delivery-policy.js";
import originModels from "./origin-models.json" with { type: "json" };
import clarityOrigin from "../shared/edit-video-clarity-origin.json" with { type: "json" };
import videoOrigins from "../shared/edit-video-origins.json" with { type: "json" };
import reframeOrigins from "../shared/reframe-origins.json" with { type: "json" };
import findMomentsOrigins from "../shared/find-moments-origins.json" with { type: "json" };
import identifySpeakersOrigins from "../shared/identify-speakers-origins.json" with { type: "json" };
import removeMusicOrigins from "../shared/remove-music-origins.json" with { type: "json" };
import manifestFiles from "../shared/model-files.json" with { type: "json" };
import upscaleModels from "../shared/upscale-model.json" with { type: "json" };
import { getCacheDir, isInsideDir, sweepCacheDebris } from "./cache-dir.mjs";
import { ToolError, inputError, networkError } from "./errors.mjs";
import { coded, fallbackReasonOf, httpCode, nodeErrorCode } from "./reasons.mjs";
import { withModelLock } from "./model-lock.mjs";
import { atomicWriteFile, formatBytes, hashFile, sha256, stderrLog } from "./io.mjs";

export { getCacheDir, isInsideDir, sweepCacheDebris };

// Some browser models are pinned upstream and have no ToolDrawer mirror.
const videoModels = { ...videoOrigins, ...clarityOrigin };
const upstreamModel = key => originModels[key] ?? videoModels[key];
// Doctor compares the unmodified website manifest with the site's digest.
export const modelFor = key => upstreamModel(key) ?? manifestFiles[key] ?? upscaleModels[key];

// Model files each tool needs, by manifest key. `tooldrawer doctor` checks the same list.
// The video tools use several models, listed in video-assets.mjs and reframe-assets.mjs.
export const PREPARE_TARGETS = {
  speak: ["Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx", "tokenizer.json"],
  transcribe: ["moonshine-tiny-ONNX", "config.json", "tokenizer.json",
    "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"],
  cutout: ["ormbg-ONNX", "onnx/model_quantized.onnx"],
  upscale: ["realesr-general-x4v3-onnx", "realesr-general-x4v3.onnx"],
};

// Where a model's publisher keeps one pinned file. Null for a file pinned by npm version.
export function originUrl(modelKey, fileName) {
  const entry = modelFor(modelKey);
  if (!entry || entry.npm) return null;
  return originUrlOf(modelKey, entry, fileName);
}

export { MODEL_ORIGIN };
// Reframe Video keeps its models in this folder of the cache (reframe-assets.mjs).
export const REFRAME_FOLDER = "reframe-video";
// Derived speech and speaker analyses are cleared with the rest of the cache.
export const CAPTION_FOLDER = "caption-analysis";
export const REFRAME_ANALYSIS_FOLDER = "reframe-analysis";
export const FIND_MOMENTS_FOLDER = "find-moments";
export const FIND_MOMENTS_INDEX_FOLDER = "find-moments-index";
export const IDENTIFY_SPEAKERS_FOLDER = "identify-speakers";
export const REMOVE_MUSIC_FOLDER = "remove-music";

const INACTIVITY_TIMEOUT_MS = 30_000;
// Smaller files are quicker to fetch again than to continue.
const RESUME_BYTES = 2 ** 20;
const REPO_QA_MODELS_DIR = fileURLToPath(new URL("../../../../dist/qa-models", import.meta.url));

function isCacheCandidate(dirPath) {
  try {
    return statSync(dirPath).isDirectory();
  } catch (err) {
    // Let lookups distinguish a blocked fallback from an absent file.
    return nodeErrorCode(err) === "permission_denied";
  }
}

// Why the cache could not be used, with what to do about it.
export function cacheError(err, dir, bytes) {
  const code = err?.code === "hash_mismatch" ? "cache_unavailable" : nodeErrorCode(err);
  const [message, hint] = code === "quota_exceeded"
    ? [`There is not enough disk space for this model in ${dir}.`, `Free up at least ${formatBytes(bytes)}, or set TOOLDRAWER_CACHE_DIR to a folder on another disk.`]
    : code === "permission_denied"
      ? [`Cannot write to the model cache: ${dir}`, "Set TOOLDRAWER_CACHE_DIR to a folder you can write to."]
      : err?.code === "hash_mismatch"
        ? [`Could not save a verified model copy in ${dir}.`, "Free some space, or set TOOLDRAWER_CACHE_DIR to a folder you can write to."]
        : [`The model cache is not a folder: ${dir}`, "Set TOOLDRAWER_CACHE_DIR to a folder you can write to."];
  return coded(new ToolError(message, { code: "cache_error", hint, details: { cacheDir: dir }, cause: err }), code);
}

// A full disk or a locked folder: the verified bytes in memory still work.
const canRunFromMemory = err => ["quota_exceeded", "permission_denied"].includes(nodeErrorCode(err));
let warned = false;
function warnUnsaved(err, dir, bytes) {
  if (warned) return;
  warned = true;
  const { message, hint } = cacheError(err, dir, bytes);
  stderrLog(`Warning: ${message} The model is used for this run only and downloads again next time. ${hint}`);
}

export async function saveModel(dir, digest, bytes) {
  try {
    return await atomicWriteFile(join(dir, `${digest}.bin`), bytes, { digest, sync: true });
  } catch (err) {
    if (err?.code === "hash_mismatch") {
      warnUnsaved(err, dir, bytes.length);
      return null;
    }
    throw canRunFromMemory(err) ? cacheError(err, dir, bytes.length) : err;
  }
}

// The path of the saved file, or null when this run has to use its bytes.
async function keepModel(dir, digest, bytes) {
  if (!dir) return null;
  try {
    return await saveModel(dir, digest, bytes);
  } catch (err) {
    if (!canRunFromMemory(err.cause)) throw err;
    warnUnsaved(err.cause, dir, bytes.length);
    return null;
  }
}

export function getFallbackCacheDirs() {
  const qaDir = process.env.QA_MODEL_DIR?.trim();
  // An explicit QA directory replaces the automatic fallbacks. Otherwise
  // an intentionally empty cache can pick up a previous browser run's files.
  const candidates = qaDir ? [resolve(qaDir)] : [resolve(REPO_QA_MODELS_DIR)];
  if (!qaDir) {
    // A long-lived MCP server can outlive its original project folder.
    // Its optional browser cache must not prevent jobs with absolute paths.
    try {
      candidates.push(resolve(process.cwd(), "dist/qa-models"));
    } catch (err) {
      if (err?.code !== "ENOENT" && err?.code !== "EACCES") throw err;
    }
  }

  const seen = new Set();
  const existing = [];
  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    if (isCacheCandidate(dir)) existing.push(dir);
  }
  return existing;
}

function getSearchDirs() {
  const dirs = [getCacheDir(), ...getFallbackCacheDirs()];
  return [...new Set(dirs)];
}

// A damaged copy is a miss. A concurrent writer may already have repaired
// the path by the time we finish reading. Only replace it with verified bytes.
export async function readVerifiedCacheFile(filePath, { expectedBytes = null, expectedSha256, onDenied }) {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || (expectedBytes !== null && info.size !== expectedBytes)) return null;
    const bytes = await readFile(filePath);
    if (expectedBytes !== null && bytes.length !== expectedBytes) return null;
    return sha256(bytes) === expectedSha256 ? bytes : null;
  } catch (err) {
    if (onDenied && nodeErrorCode(err) === "permission_denied") onDenied(err);
    return null;
  }
}

const MAX_REDIRECTS = 5;

// Follow redirects only to the host that was asked for or the model mirror, over
// HTTPS. A Hugging Face download (originModels) may also move to its file CDN,
// a subdomain of hf.co. The bytes are SHA-256 checked anyway; this keeps
// downloads from being bounced to an unrelated server.
export async function fetchWithAllowedRedirects(url, init = {}, fetchFn = fetch) {
  const allowedHosts = new Set([new URL(MODEL_ORIGIN).host, new URL(url).host]);
  const fromHuggingFace = new URL(url).host === "huggingface.co";
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchFn(current, { ...init, redirect: "manual" });
    const location = response.status >= 300 && response.status < 400 ? response.headers?.get?.("location") : null;
    if (!location) return response;
    const next = new URL(location, current);
    const allowed = allowedHosts.has(next.host) || (fromHuggingFace && next.hostname.endsWith(".hf.co"));
    if (next.protocol !== "https:" || !allowed) {
      throw networkError(
        `Download redirected to an unexpected host (${next.host}).`,
        "Retry later. If it keeps happening, report it to ToolDrawer.",
        { url, redirect: next.origin },
      );
    }
    await response.body?.cancel?.().catch?.(() => {});
    current = next.href;
  }
  throw networkError("Download redirected too many times.", "Retry later.", { url });
}

// Download the bytes after `head`, the part already on this computer. Returns
// them with the offset they start at, which is 0 when the host sends the whole
// file anyway. Raw bytes are kept at `partial` as they arrive.
function downloadBuffer(...args) { return download(downloadBufferImpl, args); }
async function downloadBufferImpl(
  url,
  { expectedTotal = 0, modelKey, fileName, onProgress, signal, head = Buffer.alloc(0), partial = null, gzip = false } = {},
) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, INACTIVITY_TIMEOUT_MS);
  };

  const onCallerAbort = () => controller.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  let file = null;

  try {
    resetTimer();
    let response;
    try {
      response = await fetchWithAllowedRedirects(url, {
        signal: controller.signal,
        headers: head.length ? { Range: `bytes=${head.length}-` } : undefined,
      });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      if (err instanceof ToolError) throw err;
      if (timedOut) {
        throw coded(networkError(
          `Timed out while downloading ${modelKey}/${fileName}.`,
          "Check your network connection and retry.",
          { url, modelKey, fileName },
        ), "timeout");
      }
      throw coded(networkError(
        `Failed to download ${modelKey}/${fileName}: ${err?.message || err}`,
        "Check your network connection and retry.",
        { url, modelKey, fileName },
      ), nodeErrorCode(err));
    }

    if (!response.ok) {
      throw coded(networkError(
        `Download failed with HTTP ${response.status} for ${modelKey}/${fileName}.`,
        "Check your connection or retry later.",
        { url, status: response.status, modelKey, fileName },
      ), httpCode(response.status) ?? "fetch_failed", response.status);
    }

    const start = response.status === 206 ? head.length : 0;
    const range = response.headers.get("content-range");
    if (range && !range.startsWith(`bytes ${start}-`)) {
      await response.body?.cancel().catch(() => {});
      throw coded(networkError(
        `The download of ${modelKey}/${fileName} continued at the wrong place.`,
        "Retry the download.",
        { url, modelKey, fileName },
      ), "size_mismatch");
    }
    const contentLength = Number(response.headers.get("content-length"));
    const hasContentEncoding = hasGzipEncoding(response.headers);
    const total =
      gzip && !hasContentEncoding && Number.isFinite(contentLength) && contentLength > 0
        ? start + contentLength
        : expectedTotal;

    if (!response.body) {
      resetTimer();
      const buf = Buffer.from(await response.arrayBuffer());
      onProgress?.({ modelKey, fileName, loaded: start + buf.length, total: total || buf.length });
      const rawWireBytes = hasContentEncoding ? null : buf.length;
      const transfer = resolveTransferAccounting({
        requestedGzip: gzip,
        headers: response.headers,
        decodedBytes: buf.length,
        manifestBytes: expectedTotal || buf.length,
        rawWireBytes,
      });
      return { start, bytes: buf, transfer };
    }

    // fetch undoes the gzip encoding, so what arrives is the start of the raw file.
    if (partial && (!gzip || hasContentEncoding)) {
      // A full response replaces the old prefix even if this transfer also stops early.
      if (!start) await removeFile(partial);
      const flags = constants.O_WRONLY | constants.O_CREAT | (start ? 0 : constants.O_EXCL);
      file = await open(partial, flags, 0o600).catch(() => null);
    }

    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;

    try {
      for (;;) {
        resetTimer();
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.length) {
          // Fetch may already have expanded gzip. Headerless gzip objects
          // are also smaller than the original by manifest contract.
          if (start + loaded + value.length > expectedTotal) {
            throw coded(networkError(
              `The download of ${modelKey}/${fileName} is larger than expected.`,
              "Retry the download.",
              { modelKey, fileName },
            ), "size_mismatch");
          }
          chunks.push(value);
          // Finish short writes so the next chunk cannot leave a gap in the saved prefix.
          let offset = 0;
          while (file && offset < value.length) {
            signal?.throwIfAborted();
            try {
              const { bytesWritten } = await file.write(value, offset, value.length - offset, start + loaded + offset);
              if (bytesWritten === 0) throw new Error("Could not write the partial download.");
              offset += bytesWritten;
            } catch {
              // Discard the partial and continue the download in memory.
              await file.close().catch(() => {});
              file = null;
              await removeFile(partial);
            }
          }
          loaded += value.length;
          onProgress?.({ modelKey, fileName, loaded: start + loaded, total: total || loaded });
        }
      }
    } catch (err) {
      await reader.cancel(err).catch(() => {});
      if (signal?.aborted) throw signal.reason ?? err;
      if (err instanceof ToolError) throw err;
      if (timedOut) {
        throw coded(networkError(
          `Download stalled for ${modelKey}/${fileName}.`,
          "Check your network connection and retry.",
          { url, modelKey, fileName },
        ), "stalled");
      }
      if ((gzip || hasContentEncoding) && isDecompressError(err)) {
        throw coded(networkError(
          `Failed to decompress ${modelKey}/${fileName}: ${err?.message || err}`,
          "Retry the download.",
          { url, modelKey, fileName },
        ), "decompress_failed");
      }
      const code = nodeErrorCode(err);
      throw coded(networkError(
        `Interrupted download for ${modelKey}/${fileName}: ${err?.message || err}`,
        partial ? "Run it again to continue the download." : "Run it again.",
        { url, modelKey, fileName },
      ), code === "fetch_failed" ? "truncated" : code);
    }

    const bytes = Buffer.concat(chunks, loaded);
    const rawWireBytes = hasContentEncoding ? null : bytes.length;
    const transfer = resolveTransferAccounting({
      requestedGzip: gzip,
      headers: response.headers,
      decodedBytes: bytes.length,
      manifestBytes: expectedTotal || bytes.length,
      rawWireBytes,
    });
    return { start, bytes, transfer };
  } finally {
    clearTimeout(timer);
    await file?.close().catch(() => {});
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

const removeFile = path => unlink(path).catch(() => {});
const partialName = digest => `.download-${digest}.part`;
const BAD_BYTES = new Set(["size_mismatch", "hash_mismatch", "decompress_failed"]);

// Download one file and check it. `digest` and `size` are those of the bytes
// returned. A start kept from an interrupted download is used only as part of a
// file that passes the check. If it does not pass, the whole file is fetched.
async function downloadVerified({ url, digest, size, gzip = false }, cacheDir, { modelKey, fileName, onProgress, signal }) {
  const partial = cacheDir && size >= RESUME_BYTES ? join(cacheDir, partialName(digest)) : null;
  for (let retry = false; ; retry = true) {
    let head = Buffer.alloc(0);
    // The host cannot continue a gzip copy part way.
    if (partial && !gzip && !retry) head = await readFile(partial).catch(() => head);
    try {
      let data = head;
      let transfer = null;
      if (head.length < size) {
        const res = await downloadBuffer(url, { expectedTotal: size, modelKey, fileName, onProgress, signal, head, partial, gzip });
        data = res.start ? Buffer.concat([head, res.bytes]) : res.bytes;
        transfer = res.transfer;
      }
      const matches = () => data.length === size && sha256(data) === digest;
      if (gzip && isGzipMagic(data) && !matches()) {
        const rawLen = data.length;
        try {
          data = gunzipSync(data, { maxOutputLength: size });
          transfer = { wireBytes: rawLen, decodedBytes: data.length, measured: true, estimated: false, compressed: true };
        } catch (unzipErr) {
          throw coded(networkError(
            `Failed to decompress ${modelKey}/${fileName}: ${unzipErr?.message || unzipErr}`,
            "Retry the download.",
            { url, modelKey, fileName },
          ), "decompress_failed");
        }
      }
      if (!matches()) {
        throw coded(networkError(
          `Downloaded asset failed integrity check for ${modelKey}/${fileName}.`,
          "Check your connection and retry.",
          { url, expectedBytes: size, actualBytes: data.length, expectedSha256: digest },
        ), data.length !== size ? "size_mismatch" : "hash_mismatch");
      }
      if (partial) await removeFile(partial);
      return { bytes: data, transfer };
    } catch (err) {
      const bad = err.status === 416 || BAD_BYTES.has(err.errCode);
      if (partial && bad) await removeFile(partial);
      if (!bad || !head.length) throw err;
    }
  }
}

export async function lookupCached(file, preferCompact, searchDirs, { offline = false } = {}) {
  // A blocked copy must not hide a readable compact or fallback copy.
  let denied;
  const onDenied = offline ? err => { denied ??= err; } : undefined;
  for (const dir of searchDirs) {
    const standardPath = join(dir, `${file.sha256}.bin`);
    const standardBytes = await readVerifiedCacheFile(standardPath, {
      expectedBytes: file.bytes,
      expectedSha256: file.sha256,
      onDenied,
    });
    if (standardBytes) {
      return {
        bytes: standardBytes,
        path: standardPath,
        sha256: file.sha256,
        cached: true,
        source: "cache",
        fallbacks: [],
      };
    }

    if (preferCompact && file.compact?.decoded) {
      const compactPath = join(dir, `${file.compact.decoded}.bin`);
      const compactBytes = await readVerifiedCacheFile(compactPath, {
        expectedSha256: file.compact.decoded,
        onDenied,
      });
      if (compactBytes) {
        return {
          bytes: compactBytes,
          path: compactPath,
          sha256: file.compact.decoded,
          cached: true,
          source: "compact-cache",
          fallbacks: [],
        };
      }
    }
  }
  if (denied) {
    throw coded(new ToolError("ToolDrawer can't read the model cache.", {
      code: "cache_error", cause: denied,
      hint: "Check permissions on the model file and its parent folders, or set TOOLDRAWER_CACHE_DIR to a folder with a readable copy.",
    }), "permission_denied");
  }
  return null;
}

// Read-only check for `tooldrawer doctor`: is a verified copy of this file in
// the cache or a fallback cache? Never downloads, copies or writes. `sizeOnly`
// compares the file size and skips the hash, for models too large to read just
// to report on them. Loading a file always checks its hash.
export async function findCachedAsset(modelKey, fileName, { preferCompact = false, sizeOnly = false } = {}) {
  const file = modelFor(modelKey)?.files?.[fileName];
  if (!file) {
    throw inputError(
      `Unknown model asset: ${modelKey}/${fileName}`,
      "Verify the model key and file path in the asset manifest.",
      { modelKey, fileName },
    );
  }
  if (sizeOnly) {
    for (const dir of getSearchDirs()) {
      const path = join(dir, `${file.sha256}.bin`);
      const info = await stat(path).catch(() => null);
      if (info?.isFile() && info.size === file.bytes) return { path, sha256: file.sha256, source: "cache" };
    }
    return null;
  }
  const found = await lookupCached(file, preferCompact, getSearchDirs());
  return found ? { path: found.path, sha256: found.sha256, source: found.source } : null;
}

// Inspect without repairing a damaged copy or filling the primary cache from
// a fallback. Keep only a chunk of the file in memory, even for video models.
export async function inspectCachedCopies(copies, { sizeOnly = false, signal } = {}) {
  let reason;
  for (const { path, bytes, sha256 } of copies) {
    signal?.throwIfAborted();
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) continue;
    if (bytes !== undefined && info.size !== bytes) {
      reason = "size_mismatch";
      continue;
    }
    // A decoded compact file has a digest but no pinned size.
    if (sizeOnly && bytes !== undefined) return { status: "found" };
    const digest = await hashFile(path, signal).catch(() => null);
    signal?.throwIfAborted();
    if (digest?.sha256 === sha256) return { status: "verified" };
    reason = "hash_mismatch";
  }
  return reason ? { status: "corrupt", reason } : { status: "missing" };
}

// Only return the verdict. Cache paths and model filenames stay local.
export async function inspectCachedAsset(modelKey, fileName, { preferCompact = false, ...options } = {}) {
  const file = modelFor(modelKey)?.files?.[fileName];
  if (!file) {
    throw inputError(
      `Unknown model asset: ${modelKey}/${fileName}`,
      "Verify the model key and file path in the asset manifest.",
      { modelKey, fileName },
    );
  }
  const copies = [];
  for (const dir of getSearchDirs()) {
    const { sha256, bytes } = file;
    copies.push({ path: join(dir, `${sha256}.bin`), sha256, bytes });
    if (preferCompact && file.compact?.decoded) {
      copies.push({ path: join(dir, `${file.compact.decoded}.bin`), sha256: file.compact.decoded });
    }
  }
  return inspectCachedCopies(copies, options);
}

// Tell the progress line which files are about to be fetched, so it can show one
// total for the tool. Only sizes are compared here. Loading a file checks its hash.
export async function announceDownloads(files, { preferCompact = false, offline, onProgress, signal } = {}) {
  if (offline || !onProgress) return;
  const downloads = [];
  for (const [modelKey, fileName] of files) {
    const { status } = await inspectCachedAsset(modelKey, fileName, { preferCompact, sizeOnly: true, signal });
    const { bytes, compact } = modelFor(modelKey).files[fileName];
    if (status === "missing" || status === "corrupt") downloads.push({ modelKey, fileName, total: preferCompact && compact ? compact.bytes : bytes });
  }
  if (downloads.length) onProgress({ stage: "download", downloads });
}

// What every failed download says, whichever file or host it was. The original
// words, the file and the address stay in the details.
export function downloadFailure(err, { modelKey, fileName, canResume = true } = {}) {
  if (err?.code !== "network_error" || !err.errCode || err.errCode === "offline" || err.message === DOWNLOAD_FAILED) return err;
  err.details = { ...err.details, modelKey, fileName, cause: err.message };
  err.message = DOWNLOAD_FAILED;
  err.hint = BAD_BYTES.has(err.errCode) ? "The file arrived damaged. Run the same command again to fetch a fresh copy."
    : err.status ? "The download server is not answering as it should. Wait a few minutes and run the same command again."
    : `Check your internet connection and run the same command again.${canResume ? " It carries on where it stopped." : ""}`;
  return err;
}
const DOWNLOAD_FAILED = "The model for this tool could not be downloaded.";

export function fetchAsset(...args) { return assetLookup(fetchAssetImpl, args, { key: args[0], file: args[1] }); }
async function fetchAssetImpl(
  modelKey,
  fileName,
  { preferCompact = false, offline = false, onProgress, signal, allowFallbackCache = true, voiceId, tool: requestedTool } = {},
) {
  signal?.throwIfAborted();
  const file = modelFor(modelKey)?.files?.[fileName];
  if (!file) {
    throw inputError(
      `Unknown model asset: ${modelKey}/${fileName}`,
      "Verify the model key and file path in the asset manifest.",
      { modelKey, fileName },
    );
  }

  const cacheDir = getCacheDir();
  await sweepCacheDebris(cacheDir);
  // Fault probes must exercise the configured cache even when browser QA has a verified copy.
  const searchDirs = allowFallbackCache ? getSearchDirs() : [cacheDir];

  const lookup = () => lookupCached(file, preferCompact, searchDirs, { offline });
  const cached = await lookup();
  if (cached) return cached;

  if (offline) {
    const tool = requestedTool ?? (videoModels[modelKey] ? "edit-video" :
      Object.keys(PREPARE_TARGETS).find(name => PREPARE_TARGETS[name][0] === modelKey));
    // The caller resolves voice names and descriptions to a supported ID.
    const voice = tool === "speak" && voiceId ? ` --voice ${voiceId}` : "";
    const full = tool === "speak" && !preferCompact ? " --no-compact" : "";
    const fallback = tool === "cutout"
      ? " For artwork with a closed outline and matching solid corners, try cutout with --solid-background offline."
      : "";
    throw coded(networkError(
      "This tool's model is not on this computer yet, and offline mode is on.",
      tool ? `While online, run \`tooldrawer cache prepare ${tool}${voice}${full}\`, then try again offline.` + fallback
        : "Run it once with offline mode off.",
      { modelKey, fileName, sha256: file.sha256 },
    ), "offline");
  }

  let entered = false;
  try {
    return await withModelLock(cacheDir, file.sha256, signal, async () => {
      entered = true;
      return await lookup() ??
        await downloadAsset(file, modelKey, fileName, cacheDir, preferCompact, onProgress, signal);
    }, () => onProgress?.({ stage: "wait", message: "Waiting for another ToolDrawer download to finish" }));
  } catch (err) {
    if (entered || signal?.aborted) throw err;
    if (canRunFromMemory(err)) {
      warnUnsaved(err, cacheDir, file.bytes);
      return downloadAsset(file, modelKey, fileName, null, preferCompact, onProgress, signal);
    }
    throw nodeErrorCode(err) === "cache_unavailable" ? cacheError(err, cacheDir, file.bytes) : err;
  }
}

// Each fallback from one download path to the next keeps its fixed reason, so
// a run can say why it did not use the compact or gzip file. Earlier failures
// stay on the final error's details when every path fails.
async function downloadAsset(file, modelKey, fileName, cacheDir, preferCompact, onProgress, signal) {
  // Files fetched side by side are all named before the first byte arrives.
  onProgress?.({ stage: "download", downloads: [{ modelKey, fileName, total: preferCompact && file.compact ? file.compact.bytes : file.bytes }] });
  const fallbacks = [];
  const options = { modelKey, fileName, onProgress, signal };
  const entry = modelFor(modelKey);
  const mirrored = !upstreamModel(modelKey);
  // An interrupted download left the start of the raw file: continue that one.
  const started = cacheDir && await stat(join(cacheDir, partialName(file.sha256))).then(() => true, () => false);
  const plan = buildTargetPlan({
    key: modelKey,
    entry,
    fileName,
    file,
    mirrored,
    preferCompact,
    startedPartial: started,
  });
  const compactTarget = plan.find(t => t.kind === "compact");
  const candidates = plan
    .filter(t => t.kind !== "compact")
    .map(t => ({ from: t.kind, url: t.url, gzip: t.gzip }));
  if (compactTarget) {
    try {
      const { sha256: digest, bytes: size, decoded: expected, url } = compactTarget;
      const { bytes: compactBytes, transfer } = await downloadVerified({ url, digest, size }, cacheDir, options);
      let decodedRaw;
      try {
        decodedRaw = await decodeKokoroCompact(compactBytes);
      } catch (err) {
        throw coded(err instanceof Error ? err : new Error("Compact decode failed"),
          nodeErrorCode(err) === "out_of_memory" ? "out_of_memory" : "decode_failed");
      }
      const decoded = Buffer.from(
        decodedRaw.buffer,
        decodedRaw.byteOffset,
        decodedRaw.byteLength,
      );
      if (sha256(decoded) !== expected) {
        throw coded(networkError(
          `Decoded compact asset checksum mismatch for ${modelKey}/${fileName}.`,
          "Falling back to standard model download.",
        ), "hash_mismatch");
      }
      return {
        bytes: decoded,
        path: await keepModel(cacheDir, expected, decoded),
        sha256: expected,
        cached: false,
        source: "compact",
        transfer: transfer ?? { wireBytes: compactBytes.length, decodedBytes: decoded.length, measured: true, estimated: false, compressed: true },
        fallbacks,
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall through to the standard download, and say why.
      if (candidates[0]) fallbacks.push({ from: "compact", to: candidates[0].from, reason: fallbackReasonOf(err) });
    }
  }

  let lastError = null;
  for (const [i, candidate] of candidates.entries()) {
    try {
      const { bytes: data, transfer } = await downloadVerified({ ...candidate, digest: file.sha256, size: file.bytes }, cacheDir, options);
      return {
        bytes: data,
        path: await keepModel(cacheDir, file.sha256, data),
        sha256: file.sha256,
        cached: false,
        source: "network",
        transfer,
        fallbacks,
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      const next = candidates[i + 1];
      if (next) fallbacks.push({ from: candidate.from, to: next.from, reason: fallbackReasonOf(err) });
    }
  }

  const failure = lastError ??
    networkError(
      `Failed to download ${modelKey}/${fileName}.`,
      "Check your network connection and retry.",
      { modelKey, fileName },
    );
  // Keep why the earlier paths failed: fixed labels only.
  if (fallbacks.length && failure && typeof failure === "object") {
    failure.fallbacks = fallbacks;
    if (failure.details && typeof failure.details === "object") failure.details = { ...failure.details, fallbacks };
  }
  // A writable cache alone does not mean a failed transfer saved any bytes.
  const hasPartial = async target => {
    if (!cacheDir || !target || target.bytes < RESUME_BYTES) return false;
    const info = await stat(join(cacheDir, partialName(target.sha256))).catch(() => null);
    return info?.isFile() && info.size > 0 && info.size < target.bytes;
  };
  const canResume = await hasPartial(file) || await hasPartial(compactTarget);
  throw downloadFailure(failure, { modelKey, fileName, canResume });
}

// A user-configured cache directory may also contain unrelated files.
// Inventory and remove only the precise model names in this release.
async function modelFiles(cacheDir, options) {
  const [files, reframe, findMoments, identifySpeakers, removeMusic] = await Promise.all([
    filesIn(cacheDir, [manifestFiles, upscaleModels, originModels, videoModels], options),
    filesIn(join(cacheDir, REFRAME_FOLDER), [reframeOrigins], options),
    filesIn(join(cacheDir, FIND_MOMENTS_FOLDER), [findMomentsOrigins], options),
    filesIn(join(cacheDir, IDENTIFY_SPEAKERS_FOLDER), [identifySpeakersOrigins], options),
    filesIn(join(cacheDir, REMOVE_MUSIC_FOLDER), [removeMusicOrigins], options),
  ]).catch((err) => { throw nodeErrorCode(err) === "cache_unavailable" ? cacheError(err, cacheDir) : err; });
  const prefix = (folder, list) => list.map(({ name, bytes }) => ({ name: `${folder}/${name}`, bytes }));
  return [
    ...files,
    ...prefix(REFRAME_FOLDER, reframe),
    ...prefix(FIND_MOMENTS_FOLDER, findMoments),
    ...prefix(IDENTIFY_SPEAKERS_FOLDER, identifySpeakers),
    ...prefix(REMOVE_MUSIC_FOLDER, removeMusic),
  ];
}

async function filesIn(cacheDir, manifests, { partial = false } = {}) {
  const names = new Set();
  for (const model of manifests.flatMap(Object.values)) {
    for (const file of Object.values(model.files)) {
      names.add(file.sha256 + ".bin");
      if (file.compact?.decoded) names.add(file.compact.decoded + ".bin");
      if (partial) for (const part of [file, file.compact]) if (part) names.add(partialName(part.sha256));
    }
  }
  const entries = await readdir(cacheDir, { withFileTypes: true }).catch(e => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const files = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!entry.isFile() || !names.has(name)) continue;
    try {
      const info = await lstat(join(cacheDir, name));
      if (info.isFile()) files.push({ name, bytes: info.size });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return files;
}

async function analysisFiles(cacheDir) {
  const groups = await Promise.all([REFRAME_ANALYSIS_FOLDER, CAPTION_FOLDER].map(folder => analysisIn(cacheDir, folder)));
  return groups.flat();
}

async function analysisIn(cacheDir, folder) {
  const analysisDir = join(cacheDir, folder);
  const analysisEntries = await readdir(analysisDir, { withFileTypes: true }).catch(e => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return [];
    throw e;
  });
  const files = [];
  for (const entry of analysisEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".json.gz")) continue;
    const fullPath = join(analysisDir, entry.name);
    try {
      const info = await lstat(fullPath);
      if (info.isFile()) files.push({ name: `${folder}/${entry.name}`, fullPath, bytes: info.size });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return files;
}

async function findMomentsIndexFiles(cacheDir) {
  const indexDir = join(cacheDir, FIND_MOMENTS_INDEX_FOLDER);
  const entries = await readdir(indexDir, { withFileTypes: true }).catch(e => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return [];
    throw e;
  });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const fullPath = join(indexDir, entry.name);
    try {
      const info = await lstat(fullPath);
      if (info.isFile()) files.push({ name: `${FIND_MOMENTS_INDEX_FOLDER}/${entry.name}`, fullPath, bytes: info.size });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return files;
}

export async function listCache() {
  const cacheDir = getCacheDir();
  const fallbackDirs = getFallbackCacheDirs();
  const [models, analysis, momentIndexes] = await Promise.all([
    modelFiles(cacheDir),
    analysisFiles(cacheDir),
    findMomentsIndexFiles(cacheDir),
  ]);
  const files = [
    ...models,
    ...analysis.map(({ name, bytes }) => ({ name, bytes })),
    ...momentIndexes.map(({ name, bytes }) => ({ name, bytes })),
  ];
  files.sort((a, b) => a.name.localeCompare(b.name));
  const totalBytes = files.reduce((sum, entry) => sum + entry.bytes, 0);
  return {
    cacheDir,
    fallbackDirs,
    fileCount: files.length,
    totalBytes,
    files,
  };
}

export async function clearCache() {
  const cacheDir = getCacheDir();
  let removedFiles = 0, freedBytes = 0;
  for (const file of await modelFiles(cacheDir, { partial: true })) {
    try {
      await unlink(join(cacheDir, file.name));
      removedFiles++;
      freedBytes += file.bytes;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  for (const file of [...await analysisFiles(cacheDir), ...await findMomentsIndexFiles(cacheDir)]) {
    try {
      await unlink(file.fullPath);
      removedFiles++;
      freedBytes += file.bytes;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  for (const folder of [cacheDir, join(cacheDir, REFRAME_FOLDER), join(cacheDir, FIND_MOMENTS_FOLDER),
    join(cacheDir, IDENTIFY_SPEAKERS_FOLDER), join(cacheDir, REMOVE_MUSIC_FOLDER)]) {
    // Current partials were already counted above. Keep other revisions resumable.
    await sweepCacheDebris(folder, { abandonedMs: 0, includeParts: false });
  }
  return { cacheDir, removedFiles, freedBytes };
}
