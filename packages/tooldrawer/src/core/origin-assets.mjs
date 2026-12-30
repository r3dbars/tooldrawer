// Shared manifest-driven, mirror-optional model downloader for Node CLI/MCP tools
// whose pins live in tool-local origins.json manifests (reframe-video, find-moments,
// identify-speakers, remove-music, and all future generated tools).
//
// Uses delivery-policy.js: default `mirror: false` downloads directly from the
// pinned origin with `accept-encoding: identity` and verified 4 MiB Range resume.
// Flipping `mirror: true` on a manifest entry automatically activates verified
// mirror_gzip (.bin.gz with Content-Encoding or gunzipSync fallback + gzip-drop
// Range resume) -> mirror (.bin) -> pinned origin with zero tool code changes.
import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import {
  BLOCK_BYTES,
  buildTargetPlan,
  hasGzipEncoding,
  isDecompressError,
  isGzipMagic,
  isMirrored,
  originUrlOf,
  resolveTransferAccounting,
} from "../shared/delivery-policy.js";
import { cacheError, downloadFailure, fetchWithAllowedRedirects, getCacheDir, getFallbackCacheDirs, inspectCachedCopies, lookupCached, saveModel, sweepCacheDebris } from "./assets.mjs";
import { assetLookup, download as measureDownload } from "./diagnostics.mjs";
import { networkError, ToolError } from "./errors.mjs";
import { atomicWriteFile, sha256, stderrLog } from "./io.mjs";
import { withModelLock } from "./model-lock.mjs";
import { coded, fallbackReasonOf, httpCode, nodeErrorCode } from "./reasons.mjs";

const BLOCK = BLOCK_BYTES;
const STALLED_MS = 30_000;
const WAITS_MS = [500, 2000, 5000];
const BUSY = [408, 425, 429];
const LONGEST_WAIT_MS = 30_000;

export const IN_CHECKOUT = !import.meta.url.includes("/node_modules/");

export function originCacheDir(folder) {
  return join(getCacheDir(), folder);
}

export async function readOriginPins(sharedName, checkoutRelPath, missingTitle = `Pinned model list (${sharedName})`) {
  const candidates = [`../shared/${sharedName}`, ...(IN_CHECKOUT && checkoutRelPath ? [checkoutRelPath] : [])];
  for (const rel of candidates) {
    try {
      return JSON.parse(await readFile(new URL(rel, import.meta.url), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw coded(new ToolError(`${missingTitle} is missing.`, {
    code: "runtime_missing",
    hint: "Reinstall the tooldrawer package.",
  }), "module_load_failed");
}

export function expandOriginModels(pins) {
  return Object.entries(pins).flatMap(([key, entry]) => {
    const mirrored = isMirrored(entry, false);
    return Object.entries(entry.files).map(([file, pin]) => ({
      key,
      file,
      name: `${key}/${file}`,
      url: originUrlOf(key, entry, file),
      bytes: pin.bytes,
      gzip: pin.gzip,
      mirrored,
      sha256: pin.sha256,
      parts: pin.parts,
      targets: buildTargetPlan({ key, entry, fileName: file, file: pin, mirrored: false }),
    }));
  });
}

const partHash = bytes => createHash("sha256").update(bytes).digest("base64");
const partialPath = (dir, model) => join(dir, `.download-${model.sha256}.part`);
const searchDirs = folder => [...new Set([originCacheDir(folder), getCacheDir(), ...getFallbackCacheDirs()])];
const places = (folder, model) => searchDirs(folder).map(dir => join(dir, model.sha256 + ".bin"));

async function findSaved(folder, model, options) {
  const saved = await lookupCached(model, false, searchDirs(folder), options);
  return saved && { path: saved.path, bytes: saved.bytes };
}

// QA inventory must leave damaged files in the original cache untouched.
export async function findCachedOrigin(folder, model) {
  const saved = await findSaved(folder, model);
  return saved && { path: saved.path, sha256: model.sha256 };
}

function askedWait(headers) {
  const text = headers.get("retry-after")?.trim();
  if (!text) return 0;
  const ms = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - Date.now();
  return ms > 0 ? Math.min(ms, LONGEST_WAIT_MS) : 0;
}

function keyAndFile(model) {
  if (model.key && model.file) return { modelKey: model.key, fileName: model.file };
  const slash = model.name.indexOf("/");
  return slash >= 0
    ? { modelKey: model.name.slice(0, slash), fileName: model.name.slice(slash + 1) }
    : { modelKey: model.name, fileName: model.name };
}

async function transferTarget(model, target, state, { onProgress, signal }, withoutRange) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  const fail = (message, code, status) => coded(networkError(message, "Check your connection and run the command again.", { model: model.name }), code, status);
  const { modelKey, fileName } = keyAndFile(model);
  let timer;
  const patient = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(fail(`The download of ${model.name} stalled.`, "stalled")), STALLED_MS);
  };
  try {
    signal?.throwIfAborted();
    patient();
    const requestedGzip = Boolean(target.gzip);
    const canResume = !requestedGzip && state.checked > 0;
    const headers = requestedGzip
      ? {}
      : { "accept-encoding": "identity", ...(canResume && !withoutRange && { range: `bytes=${state.checked}-` }) };
    const response = await fetchWithAllowedRedirects(target.url, {
      signal: controller.signal,
      headers,
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      state.wait = askedWait(response.headers);
      throw fail(`Download failed with HTTP ${response.status} for ${model.name}.`, httpCode(response.status) ?? "fetch_failed", response.status);
    }
    const gzipHeader = hasGzipEncoding(response.headers);
    // A host that ignores Range may drop out before reaching the saved offset.
    // Skip the replayed bytes without overwriting any verified blocks.
    let skip = 0;
    if (canResume && response.status === 200) skip = state.checked;
    else if (!canResume || response.status !== 206) state.checked = 0;
    else if (!response.headers.get("content-range")?.startsWith(`bytes ${state.checked}-`)) {
      await response.body.cancel().catch(() => {});
      throw fail(`The download of ${model.name} continued at the wrong place.`, "size_mismatch");
    }

    // Stripped-header raw .bin.gz (no Content-Encoding: gzip): buffer compressed
    // bytes, gunzipSync, then verify all 4 MiB blocks + full SHA-256.
    if (requestedGzip && !gzipHeader) {
      const chunks = [];
      let total = 0;
      for await (const piece of response.body) {
        patient();
        // A mirror may serve the original instead of a smaller gzip copy.
        if (total + piece.length > model.bytes) {
          throw fail(`The download of ${model.name} is larger than expected.`, "size_mismatch");
        }
        chunks.push(piece);
        total += piece.length;
        onProgress?.({ modelKey, fileName, loaded: Math.min(total, model.bytes), total: model.bytes });
      }
      const raw = Buffer.concat(chunks, total);
      let decoded = raw;
      let compressed = false;
      if (isGzipMagic(raw) && !(raw.length === model.bytes && sha256(raw) === model.sha256)) {
        try {
          decoded = gunzipSync(raw, { maxOutputLength: model.bytes });
          compressed = true;
        } catch {
          throw fail(`Failed to decompress ${model.name}.`, "decompress_failed");
        }
      }
      if (decoded.length !== model.bytes) {
        throw fail(`The download of ${model.name} has an unexpected size.`, decoded.length < model.bytes ? "truncated" : "size_mismatch");
      }
      for (let off = 0; off < decoded.length; off += BLOCK) {
        const end = Math.min(off + BLOCK, decoded.length);
        if (partHash(decoded.subarray(off, end)) !== model.parts[off / BLOCK]) {
          throw fail(`The download of ${model.name} failed its integrity check.`, "hash_mismatch");
        }
      }
      if (sha256(decoded) !== model.sha256) {
        throw fail(`The download of ${model.name} failed its integrity check.`, "hash_mismatch");
      }
      state.bytes.set(decoded, 0);
      state.checked = model.bytes;
      state.transfer = {
        wireBytes: raw.length,
        decodedBytes: decoded.length,
        measured: true,
        estimated: false,
        compressed,
      };
      return;
    }

    let used = state.checked;
    try {
      for await (let piece of response.body) {
        patient();
        if (skip) {
          const count = Math.min(skip, piece.length);
          skip -= count;
          if (count === piece.length) continue;
          piece = piece.subarray(count);
        }
        if (used + piece.length > model.bytes) {
          // Keep every verified block except the last, which needs a clean EOF.
          const lastBlock = (Math.ceil(model.bytes / BLOCK) - 1) * BLOCK;
          state.checked = Math.min(state.checked, Math.max(0, lastBlock));
          throw fail(`The download of ${model.name} is larger than expected.`, "size_mismatch");
        }
        state.bytes.set(piece, used);
        used += piece.length;
        for (let end; used >= (end = Math.min(state.checked + BLOCK, model.bytes)) && state.checked < model.bytes; state.checked = end) {
          if (partHash(state.bytes.subarray(state.checked, end)) !== model.parts[state.checked / BLOCK]) {
            throw fail(`The download of ${model.name} failed its integrity check.`, "hash_mismatch");
          }
        }
        onProgress?.({ modelKey, fileName, loaded: used, total: model.bytes });
      }
    } catch (streamErr) {
      // A bad gzip trailer can surface after the final block. There is
      // no remaining range to request, so retry from the beginning.
      if (state.checked === model.bytes) state.checked = 0;
      if ((requestedGzip || gzipHeader) && isDecompressError(streamErr)) {
        throw fail(`Failed to decompress ${model.name}.`, "decompress_failed");
      }
      throw streamErr;
    }
    if (used !== model.bytes) throw fail(`The download of ${model.name} ended early.`, "truncated");
    if (sha256(state.bytes) !== model.sha256) {
      state.checked = 0;
      throw fail(`The download of ${model.name} failed its integrity check.`, "hash_mismatch");
    }
    state.transfer = resolveTransferAccounting({
      requestedGzip,
      headers: response.headers,
      decodedBytes: model.bytes,
      manifestBytes: model.bytes,
      manifestGzipBytes: model.gzip || 0,
      rawWireBytes: gzipHeader ? null : model.bytes,
    });
  } catch (error) {
    signal?.throwIfAborted();
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort();
    throw cause instanceof ToolError ? cause : fail(`Could not download ${model.name}.`, nodeErrorCode(cause));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

const mayPass = error => error?.code === "network_error" && error.errCode && (!(error.status < 500) || BUSY.includes(error.status));


async function download(model, dir, options) {
  const { signal, waits = WAITS_MS } = options;
  const state = { bytes: Buffer.alloc(model.bytes), checked: 0, wait: 0, transfer: null };
  const partial = dir && model.bytes > BLOCK ? partialPath(dir, model) : null;
  const kept = partial && await readFile(partial).catch(() => null);
  if (kept?.length < model.bytes) {
    for (let end = BLOCK; end <= kept.length && partHash(kept.subarray(end - BLOCK, end)) === model.parts[end / BLOCK - 1]; end += BLOCK) {
      state.checked = end;
    }
    state.bytes.set(kept.subarray(0, state.checked));
  }
  const targets = Array.isArray(model.targets) && model.targets.length
    ? model.targets
    : [{ kind: "origin", url: model.url, gzip: false }];
  const fallbacks = [];
  let lastError = null;
  try {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const isLast = i === targets.length - 1;
      // Skip mirror_gzip if we already have a verified raw prefix to resume.
      if (target.gzip && state.checked > 0) continue;
      let withoutRange = false;
      for (let failures = 0, furthest = state.checked; ;) {
        try {
          state.wait = 0;
          await transferTarget(model, target, state, options, withoutRange);
          if (partial) await unlink(partial).catch(() => {});
          if (dir) await sweepCacheDebris(dir);
          return { bytes: state.bytes, transfer: state.transfer, fallbacks };
        } catch (error) {
          lastError = error;
          if (signal?.aborted) throw error;
          // A host can reject Range but serve the full file. Keep the verified
          // prefix in case that response is interrupted too.
          if (error.status === 416 && state.checked && !withoutRange) {
            withoutRange = true;
            continue;
          }
          if (!isLast) {
            const next = targets[i + 1];
            if (next) fallbacks.push({ from: target.kind, to: next.kind, reason: fallbackReasonOf(error) });
            break;
          }
          failures = state.checked > furthest ? 1 : failures + 1;
          furthest = Math.max(furthest, state.checked);
          if (failures > waits.length || !mayPass(error)) throw error;
          await delay(Math.max(waits[failures - 1], state.wait), undefined, { signal });
        }
      }
    }
    throw lastError ?? coded(networkError(`Could not download ${model.name}.`, "Check your connection and retry.", { model: model.name }), "fetch_failed");
  } catch (error) {
    if (partial && state.checked) await atomicWriteFile(partial, state.bytes.subarray(0, state.checked)).catch(() => {});
    else if (partial) await unlink(partial).catch(() => {});
    if (fallbacks.length && error && typeof error === "object") {
      error.fallbacks = fallbacks;
      if (error.details && typeof error.details === "object") error.details = { ...error.details, fallbacks };
    }
    throw downloadFailure(error, { ...keyAndFile(model), canResume: Boolean(dir) });
  }
}

const unwritable = error => ["quota_exceeded", "permission_denied"].includes(error?.errCode ?? nodeErrorCode(error));
let warned = false;
function warnUnsaved(dir) {
  if (!warned) stderrLog(`Warning: cannot save models in ${dir}. They are used for this run only and download again next time. Free some space, or set TOOLDRAWER_CACHE_DIR to a folder you can write to.`);
  warned = true;
}

export function fetchOriginModel(folder, _toolTitle, model, options = {}) {
  const { offline = false, offlineHint, onProgress, signal } = options;
  const { modelKey, fileName } = keyAndFile(model);
  const get = async dir => await measureDownload(async () => await download(model, dir, options), []);
  return assetLookup(async () => {
    signal?.throwIfAborted();
    const dir = originCacheDir(folder);
    await sweepCacheDebris(dir);
    const done = (found, cached) => ({ ...found, sha256: model.sha256, cached, source: cached ? "cache" : "network" });
    const saved = await findSaved(folder, model, { offline });
    if (saved) return done(saved, true);
    if (offline) {
      // Each tool keeps its models in a folder with its command's name.
      throw coded(networkError("This tool's model is not on this computer yet, and offline mode is on.",
        offlineHint ?? `While online, run \`tooldrawer cache prepare ${folder}\`, then try again offline.`, { model: model.name }), "offline");
    }
    let entered = false;
    try {
      return await withModelLock(dir, model.sha256, signal, async () => {
        entered = true;
        const meanwhile = await findSaved(folder, model);
        if (meanwhile) return done(meanwhile, true);
        const { bytes, transfer, fallbacks } = await get(dir);
        const path = await saveModel(dir, model.sha256, bytes).catch(error => {
          if (options.requireSaved || !unwritable(error)) throw error;
          warnUnsaved(dir);
          return null;
        });
        return done({ path, bytes, transfer, fallbacks }, false);
      }, () => onProgress?.({ stage: "wait", message: "Waiting for another ToolDrawer download to finish" }));
    } catch (error) {
      if (entered || signal?.aborted) throw error;
      if (unwritable(error)) {
        if (options.requireSaved) throw cacheError(error, dir, model.bytes);
        warnUnsaved(dir);
        const { bytes, transfer, fallbacks } = await get(null);
        return done({ path: null, bytes, transfer, fallbacks }, false);
      }
      throw coded(new ToolError(`The model cache is not a folder: ${dir}`, {
        code: "cache_error", hint: "Set TOOLDRAWER_CACHE_DIR to a folder you can write to.", cause: error,
      }), nodeErrorCode(error));
    }
  }, [], { key: modelKey, file: fileName, engine: options.engine });
}

/** The files that still have to be fetched, for the progress line. Compares sizes only. */
export async function announceOriginDownloads(folder, models, { offline, onProgress, signal } = {}) {
  if (offline || !onProgress) return;
  const downloads = [];
  for (const model of models) {
    const copies = places(folder, model).map(path => ({ path, bytes: model.bytes, sha256: model.sha256 }));
    if ((await inspectCachedCopies(copies, { sizeOnly: true, signal })).status !== "found") downloads.push({ ...keyAndFile(model), total: model.bytes });
  }
  if (downloads.length) onProgress({ stage: "download", downloads });
}

export async function prepareOriginModels(folder, toolTitle, pins, options = {}) {
  const files = [];
  await announceOriginDownloads(folder, expandOriginModels(pins), options);
  for (const model of expandOriginModels(pins)) {
    const asset = await fetchOriginModel(folder, toolTitle, model, { ...options, requireSaved: true });
    const { cached } = asset, dir = originCacheDir(folder), name = model.sha256 + ".bin";
    let { path } = asset;
    // A fallback directory may disappear after preparation.
    if (cached && path !== join(dir, name) && path !== join(getCacheDir(), name)) {
      options.signal?.throwIfAborted();
      path = await saveModel(dir, model.sha256, asset.bytes);
    }
    // A model held only in memory can run now but cannot be used offline later.
    if (!path) throw new ToolError("Could not save the model for offline use.", {
      code: "cache_error",
      hint: "Free up disk space or set TOOLDRAWER_CACHE_DIR to a folder you can write to.",
    });
    files.push({ name: model.name, sha256: model.sha256, bytes: model.bytes, path, cached });
  }
  return { cacheDir: originCacheDir(folder), files };
}

export async function originCacheStatus(folder, pins, { signal } = {}) {
  const files = [];
  for (const model of expandOriginModels(pins)) {
    const copies = places(folder, model).map(path => ({ path, bytes: model.bytes, sha256: model.sha256 }));
    const { status } = await inspectCachedCopies(copies, { signal });
    files.push({ name: model.name, bytes: model.bytes, cached: status === "verified", ...(status === "corrupt" && { corrupt: true }) });
  }
  const missingBytes = files.reduce((sum, file) => sum + (file.cached ? 0 : file.bytes), 0);
  return { cacheDir: originCacheDir(folder), ready: !missingBytes, missingBytes, files };
}
