// Automatic local cache for Reframe Video ML analysis, plus optional CLI
// --analysis-in / --analysis-out file helpers.
//
// Cache files live under <cacheDir>/reframe-analysis/<sha256>.json.gz (0700 dir,
// 0600 atomic files). They store only shot timestamps, bounding-box tracks and
// float VAD/ASD arrays — zero video frames, audio PCM, filenames or paths.
import { chmod, lstat, mkdir, open, readdir, readFile, stat, unlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { REFRAME_ANALYSIS_FOLDER, getCacheDir } from "./assets.mjs";
import { inputError } from "./errors.mjs";
import { atomicWriteFile, ensureReadableFile, sha256, writeOutputFile } from "./io.mjs";
import { reframeModels } from "./reframe-assets.mjs";

export const ANALYZER_VERSION = "reframe-analysis-v1";
export const DEFAULT_MAX_ENTRY_BYTES = 16 * 2 ** 20;
export const DEFAULT_MAX_ENTRIES = 20;
export const DEFAULT_MAX_TOTAL_BYTES = 64 * 2 ** 20;
export const DEFAULT_TTL_MS = 7 * 86_400_000;

const FINGERPRINT_BYTES = 65_536;
const UNWRITABLE_CODES = new Set(["EACCES", "EPERM", "EROFS", "ENOSPC", "EDQUOT", "ENOTDIR"]);

export const reframeAnalysisCacheDir = () => join(getCacheDir(), REFRAME_ANALYSIS_FOLDER);

function isGzip(buf) {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

export function validateAnalysisObject(analysis) {
  if (!analysis || typeof analysis !== "object" || Array.isArray(analysis)) return false;
  if (!Number.isFinite(analysis.width) || analysis.width <= 0) return false;
  if (!Number.isFinite(analysis.height) || analysis.height <= 0) return false;
  if (!Array.isArray(analysis.shots) || !Array.isArray(analysis.tracks)) return false;
  const duration = analysis.duration ?? analysis.length ?? analysis.shots.at(-1)?.end;
  if (!Number.isFinite(duration) || duration <= 0) return false;
  return true;
}

/**
 * Fast (<2 ms) fingerprint key: analyzer version + model pin hash + file size +
 * mtime + SHA-256 of first 64 KiB and last 64 KiB. Never reads the full video.
 */
export async function computeAnalysisKey(absInput, origins) {
  const info = await stat(absInput);
  const size = info.size;
  const mtimeMs = Math.trunc(info.mtimeMs);

  const headLen = Math.min(size, FINGERPRINT_BYTES);
  const tailLen = Math.min(size, FINGERPRINT_BYTES);
  const tailOffset = Math.max(0, size - tailLen);
  const headBuf = Buffer.alloc(headLen);
  const tailBuf = Buffer.alloc(tailLen);

  const fh = await open(absInput, "r");
  try {
    if (headLen > 0) await fh.read(headBuf, 0, headLen, 0);
    if (tailLen > 0) await fh.read(tailBuf, 0, tailLen, tailOffset);
  } finally {
    await fh.close();
  }

  const headHash = sha256(headBuf);
  const tailHash = sha256(tailBuf);
  const modelPinHash = sha256(Buffer.from(JSON.stringify(await reframeModels(origins)), "utf8"));
  const key = sha256(Buffer.from(
    `${ANALYZER_VERSION}\0${modelPinHash}\0${size}\0${mtimeMs}\0${headHash}\0${tailHash}`,
    "utf8",
  ));
  return { key, modelPinHash, analyzerVersion: ANALYZER_VERSION };
}

/** Encode a validated analysis object into a gzipped cache envelope Buffer. */
export function encodeCacheEnvelope(analysis, { modelPinHash, analyzerVersion = ANALYZER_VERSION, createdAt = Date.now() }) {
  const envelope = { v: 1, analyzerVersion, modelPinHash, createdAt, analysis };
  return gzipSync(Buffer.from(JSON.stringify(envelope), "utf8"));
}

/**
 * Read and validate a cached analysis entry. Returns the analysis object on hit,
 * or `null` on miss/expiry/corruption (corrupt or expired files are deleted).
 */
export async function readCachedAnalysis(key, { expectedPinHash, ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}) {
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) return null;
  const filePath = join(reframeAnalysisCacheDir(), `${key}.json.gz`);
  const drop = () => unlink(filePath).catch(() => {});

  let info;
  try {
    info = await lstat(filePath);
    if (!info.isFile()) return null;
  } catch {
    return null;
  }

  if (now - info.mtimeMs > ttlMs) {
    await drop();
    return null;
  }

  try {
    const gzBytes = await readFile(filePath);
    const jsonBytes = isGzip(gzBytes) ? gunzipSync(gzBytes) : gzBytes;
    const envelope = JSON.parse(jsonBytes.toString("utf8"));
    const valid = envelope &&
      typeof envelope === "object" &&
      envelope.v === 1 &&
      envelope.analyzerVersion === ANALYZER_VERSION &&
      (!expectedPinHash || envelope.modelPinHash === expectedPinHash) &&
      validateAnalysisObject(envelope.analysis);
    if (!valid) {
      await drop();
      return null;
    }
    const stamp = new Date(now);
    await utimes(filePath, stamp, stamp).catch(() => {});
    return envelope.analysis;
  } catch {
    await drop();
    return null;
  }
}

/**
 * Atomically write a gzipped envelope to `<cacheDir>/reframe-analysis/<key>.json.gz`
 * (`0700` dir, `0600` file) and enforce TTL + LRU entry/byte caps. Silently skips
 * entries over `maxEntryBytes` or unwritable/full caches.
 */
export async function writeCachedAnalysis(key, gzBytes, {
  maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  ttlMs = DEFAULT_TTL_MS,
  now = Date.now(),
} = {}) {
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) return false;
  const bytes = Buffer.isBuffer(gzBytes) ? gzBytes : Buffer.from(gzBytes);
  if (bytes.length > maxEntryBytes) return false;

  const dir = reframeAnalysisCacheDir();
  const fileName = `${key}.json.gz`;
  const filePath = join(dir, fileName);

  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => {});
    await atomicWriteFile(filePath, bytes, { mode: 0o600, preserveMode: true });
    const stamp = new Date(now);
    await utimes(filePath, stamp, stamp).catch(() => {});
  } catch (err) {
    if (UNWRITABLE_CODES.has(err?.code)) return false;
    return false;
  }

  // Prune expired and excess entries (LRU by mtimeMs).
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json.gz")) continue;
      const full = join(dir, entry.name);
      const info = await lstat(full).catch(() => null);
      if (!info?.isFile()) continue;
      if (entry.name !== fileName && now - info.mtimeMs > ttlMs) {
        await unlink(full).catch(() => {});
        continue;
      }
      items.push({ name: entry.name, full, size: info.size, mtimeMs: info.mtimeMs });
    }
    items.sort((a, b) => {
      if (a.name === fileName) return -1;
      if (b.name === fileName) return 1;
      return b.mtimeMs - a.mtimeMs;
    });
    let count = 0;
    let totalBytes = 0;
    for (const item of items) {
      if (item.name !== fileName && (count >= maxEntries || totalBytes + item.size > maxTotalBytes)) {
        await unlink(item.full).catch(() => {});
        continue;
      }
      count++;
      totalBytes += item.size;
    }
  } catch {
    // Cleanup errors never fail the user's job.
  }

  return true;
}

/** Read and validate an external JSON (or gzipped JSON) analysis file for CLI `--analysis-in`. */
export async function readExternalAnalysis(filePath) {
  const absPath = await ensureReadableFile(filePath);
  let raw;
  try {
    raw = await readFile(absPath);
  } catch (err) {
    throw inputError(`Could not read analysis file: ${filePath}`, "Check file permissions and try again.", { cause: err });
  }
  let parsed;
  try {
    const jsonText = (isGzip(raw) ? gunzipSync(raw) : raw).toString("utf8");
    parsed = JSON.parse(jsonText);
  } catch {
    throw inputError(
      `Analysis file is not valid JSON: ${filePath}`,
      "Pass a JSON file written by `tooldrawer reframe-video --analysis-out`.",
    );
  }
  const analysis = parsed && typeof parsed === "object" && parsed.v === 1 && parsed.analysis ? parsed.analysis : parsed;
  if (!validateAnalysisObject(analysis)) {
    throw inputError(
      `Analysis file is missing required fields: ${filePath}`,
      "Pass a JSON file written by `tooldrawer reframe-video --analysis-out`.",
    );
  }
  return { path: absPath, analysis };
}

/** Write an analysis JSON file for CLI `--analysis-out` with standard overwrite/input guards. */
export async function writeExternalAnalysis(filePath, analysis, { overwrite = false, inputPaths = [], signal } = {}) {
  const data = Buffer.from(JSON.stringify(analysis), "utf8");
  return writeOutputFile(filePath, data, { overwrite, inputPaths, mode: 0o600, signal });
}
