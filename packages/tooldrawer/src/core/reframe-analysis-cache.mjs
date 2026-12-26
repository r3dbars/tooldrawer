// Automatic local cache for Reframe Video ML analysis, plus optional CLI
// --analysis-in / --analysis-out file helpers.
//
// Cache files live under <cacheDir>/reframe-analysis/<sha256>.json.gz (0700 dir,
// 0600 atomic files). They store only numbers: when each shot starts and ends, boxes
// around faces, bodies and things, where the eyes are, and how sure the models were
// that someone speaks. No pictures, sound, file names or paths.
//
// A cache entry is tied to its video by its key. A saved --analysis-out file can be
// moved anywhere, so it carries `source`, the size and SHA-256 of the whole video,
// and --analysis-in refuses any other video.
import { chmod, lstat, mkdir, open, readdir, readFile, stat, unlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { REFRAME_ANALYSIS_FOLDER, getCacheDir } from "./assets.mjs";
import { inputError } from "./errors.mjs";
import { atomicWriteFile, ensureReadableFile, hashFile, sha256, writeOutputFile } from "./io.mjs";
import { reframeModels } from "./reframe-assets.mjs";
import { step } from "./stage.mjs";

// v2: the packed form, and nothing whose speaker check failed. v3: times count from the
// first picture or sound, and nothing seen while the graphics were failing. The version
// is part of the key, so older entries are never read again and age out.
// v4: native speaker matching keeps silence before a delayed audio stream.
// v5: native frame times and duration include speech before the first picture.
// v6: a delayed variable-rate MP4 or offset WebM could cache an inflated duration before export failed.
export const ANALYZER_VERSION = "reframe-analysis-v6";
export const DEFAULT_MAX_ENTRY_BYTES = 16 * 2 ** 20;
export const DEFAULT_MAX_ENTRIES = 20;
export const DEFAULT_MAX_TOTAL_BYTES = 64 * 2 ** 20;
export const DEFAULT_TTL_MS = 7 * 86_400_000;

// A damaged or hostile file must not fill the memory. Six faces for half an hour
// are 95 MB as plain JSON.
export const MAX_JSON_BYTES = 256 * 2 ** 20;
// Half an hour at 25 a second is 45,000 frames for each person. Cap both one
// track and the whole analysis so a crafted multi-track file cannot fill memory.
const MAX_FRAMES = 200_000;
const MAX_TRACKS = 5_000;
const MAX_TOTAL_FRAMES = 500_000;
const FINGERPRINT_BYTES = 65_536;
const UNWRITABLE_CODES = new Set(["EACCES", "EPERM", "EROFS", "ENOSPC", "EDQUOT", "ENOTDIR"]);

export const reframeAnalysisCacheDir = () => join(getCacheDir(), REFRAME_ANALYSIS_FOLDER);

function isGzip(buf) {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isId = (v) => Number.isFinite(v) || (typeof v === "string" && v !== "");
const isPoint = (v) => isObject(v) && Number.isFinite(v.x) && Number.isFinite(v.y);
const isBox = (v) => isPoint(v) && Number.isFinite(v.w) && Number.isFinite(v.h);
// JSON has no NaN or undefined, so an unknown value is null or left out.
const unknownOr = (check) => (v) => v === undefined || v === null || check(v);
const maybeNumber = unknownOr(Number.isFinite);
const maybeBox = unknownOr(isBox);
const maybeEyes = unknownOr((v) => Array.isArray(v) && v.length === 2 && v.every(isPoint));
const maybeContent = unknownOr((v) => isObject(v) &&
  unknownOr((screen) => isObject(screen) && maybeBox(screen.rect))(v.screen) &&
  unknownOr((webcam) => isObject(webcam) && isId(webcam.trackId) && isBox(webcam.rect))(v.webcam));

const EDGE_SEC = 0.05;
// Far past the 30 minute limit. It only keeps a damaged number from filling the memory.
const MAX_SEC = 86_400;

/** True when `analysis` holds everything planner.js reads, in the shape it expects. */
export function validateAnalysisObject(analysis) {
  if (!isObject(analysis)) return false;
  const { width, height, shots, tracks, audio } = analysis;
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return false;
  if (!Array.isArray(shots) || !shots.length || !Array.isArray(tracks) || tracks.length > MAX_TRACKS) return false;
  const duration = analysis.duration ?? analysis.length ?? shots.at(-1)?.end;
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_SEC) return false;
  if (!maybeBox(analysis.active)) return false;

  // Shots follow each other from the first frame to the last.
  const shotIds = new Set();
  let at = 0;
  for (const shot of shots) {
    if (!isObject(shot) || !isId(shot.id) || shotIds.has(shot.id)) return false;
    if (!Number.isFinite(shot.start) || !Number.isFinite(shot.end) || shot.end <= shot.start) return false;
    if (Math.abs(shot.start - at) > EDGE_SEC) return false;
    if (!maybeNumber(shot.cleanFrom) || !maybeNumber(shot.cleanTo) || !maybeContent(shot.content)) return false;
    shotIds.add(shot.id);
    at = shot.end;
  }
  if (Math.abs(at - duration) > EDGE_SEC) return false;

  let total = 0;
  const trackIds = new Set();
  for (const track of tracks) {
    if (!isObject(track) || typeof track.id !== "string" || !track.id || trackIds.has(track.id)) return false;
    if (!shotIds.has(track.shot) || !maybeNumber(track.score) || !Array.isArray(track.frames)) return false;
    if (track.frames.length > MAX_FRAMES || (total += track.frames.length) > MAX_TOTAL_FRAMES) return false;
    let last = -Infinity;
    for (const frame of track.frames) {
      if (!isObject(frame) || !Number.isFinite(frame.t) || frame.t < last) return false;
      if (!maybeBox(frame.faceBox) || !maybeBox(frame.personBox)) return false;
      if (!maybeEyes(frame.eyes) || !maybeNumber(frame.asdScore)) return false;
      last = frame.t;
    }
    trackIds.add(track.id);
  }

  if (audio === undefined || audio === null) return true;
  if (!isObject(audio)) return false;
  if (audio.vad !== undefined && !(Array.isArray(audio.vad) && audio.vad.every(maybeNumber))) return false;
  if (audio.vad?.length && !(audio.hop > 0 && Number.isFinite(audio.hop))) return false;
  return unknownOr((list) => Array.isArray(list) && list.every((s) => isObject(s) &&
    Number.isFinite(s.start) && Number.isFinite(s.end) && Array.isArray(s.trackIds)))(audio.speakerSegments);
}

// Neither kept nor used again.
const unfit = (analysis) => analysis?.speakerChecked === false || Boolean(analysis?.doubtful);

/** Two people shared the picture, there was sound, and nobody found out who spoke. */
export const speakerCheckFailed = (analysis) => analysis?.speakerChecked === false && analysis.hasAudio !== false;

// ---- The packed form ----
// Half an hour of two people is 32 MB of plain JSON, nearly all of it the same few
// numbers for every tracked frame. Here each of those numbers is a column of whole
// steps from the value before. The page rounds what it saves (settle() in the
// website's src/tools/reframe-video/settle.js), which keeps the steps short.
// Nothing is rounded here: what does not fit is kept as it is.
const UNITS = [1, 10, 100, 1e3, 1e4, 1e5, 1e6];

// [unit, step, step, ...], or [0, value, value, ...] when no unit is exact.
function packColumn(values) {
  for (const unit of UNITS) {
    let last = 0;
    const column = [unit];
    for (const value of values) {
      if (value === null) { column.push(null); continue; }
      const now = Math.round(value * unit);
      if (now / unit !== value) break;
      column.push(now - last);
      last = now;
    }
    if (column.length > values.length) return column;
  }
  return [0, ...values];
}

function unpackColumn([unit, ...steps]) {
  if (unit === 0) return steps;
  if (!UNITS.includes(unit)) throw new RangeError("Damaged analysis");
  let last = 0;
  return steps.map((step) => step === null ? null : (last += step) / unit);
}

// What one frame can hold, as a row of numbers and back.
const SHAPES = {
  number: { size: 1, read: (value) => [value], make: ([value]) => value },
  box: { size: 4, read: ({ x, y, w, h }) => [x, y, w, h], make: ([x, y, w, h]) => ({ x, y, w, h }) },
  points: { size: 4, read: ([a, b]) => [a.x, a.y, b.x, b.y], make: ([ax, ay, bx, by]) => [{ x: ax, y: ay }, { x: bx, y: by }] },
};
const shapeOf = (value) => Array.isArray(value) ? "points" : typeof value === "object" ? "box" : "number";

function unpackFrames({ count, fields }) {
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_FRAMES || !fields.length) throw new RangeError("Damaged analysis");
  const frames = Array.from({ length: count }, () => ({}));
  for (const [key, shape, ...columns] of fields) {
    const { size, make } = SHAPES[shape], rows = columns.map(unpackColumn);
    if (rows.length !== size || rows.some((row) => row.length !== count)) throw new RangeError("Damaged analysis");
    frames.forEach((frame, i) => { frame[key] = rows[0][i] === null ? null : make(rows.map((row) => row[i])); });
  }
  return frames;
}

function packFrames(frames) {
  try {
    const fields = Object.keys(frames[0]).map((key) => {
      const shape = shapeOf(frames.find((frame) => frame[key] !== null)?.[key] ?? 0), { size, read } = SHAPES[shape];
      const rows = frames.map((frame) => frame[key] === null ? Array(size).fill(null) : read(frame[key]));
      return [key, shape, ...Array.from({ length: size }, (_, i) => packColumn(rows.map((row) => row[i])))];
    });
    const packed = { count: frames.length, fields };
    if (isDeepStrictEqual(unpackFrames(packed), frames)) return packed;
  } catch { /* A shape this version does not know. */ }
  return frames;
}

/** A plain analysis in its packed form. Unpacking gives back exactly the same one. */
export function packAnalysis(analysis) {
  if (analysis.packed) return analysis;
  const { audio, tracks } = analysis;
  return {
    ...analysis, packed: 1,
    ...(Array.isArray(audio?.vad) && { audio: { ...audio, vad: packColumn(audio.vad) } }),
    tracks: tracks.map((track) => ({ ...track, frames: packFrames(track.frames) })),
  };
}

/** The plain analysis again. A plain one passes through. Throws on a damaged file. */
export function unpackAnalysis(saved) {
  if (saved?.packed !== 1) return saved;
  const { packed, ...analysis } = saved, { audio, tracks } = analysis;
  if (!Array.isArray(tracks) || tracks.length > MAX_TRACKS) throw new RangeError("Damaged analysis");
  let total = 0;
  for (const track of tracks) {
    const count = Array.isArray(track?.frames) ? track.frames.length : track?.frames?.count;
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_FRAMES || (total += count) > MAX_TOTAL_FRAMES) throw new RangeError("Damaged analysis");
  }
  return {
    ...analysis,
    ...(Array.isArray(audio?.vad) && { audio: { ...audio, vad: unpackColumn(audio.vad) } }),
    tracks: tracks.map((track) => ({ ...track, frames: Array.isArray(track.frames) ? track.frames : unpackFrames(track.frames) })),
  };
}

/**
 * The automatic cache reads only the first and last 64 KiB. Include the file
 * identity and change time in case exports share the same intro, credits,
 * size and modification time. Only the digest is kept.
 */
export async function computeAnalysisKey(absInput, origins) {
  const info = await stat(absInput);
  const size = info.size;
  const identity = [info.dev, info.ino, info.ctimeMs, info.mtimeMs].join(":");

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
    `${ANALYZER_VERSION}\0${modelPinHash}\0${size}\0${identity}\0${headHash}\0${tailHash}`,
    "utf8",
  ));
  return { key, modelPinHash, analyzerVersion: ANALYZER_VERSION };
}

/**
 * Encode a validated analysis object into a gzipped cache envelope Buffer.
 * `null` when the check of who is speaking did not finish, or when the graphics failed
 * during the analysis (`doubtful`). That analysis is good enough for the video at hand,
 * but saved it would spoil every later run.
 */
export function encodeCacheEnvelope(analysis, { modelPinHash, analyzerVersion = ANALYZER_VERSION, createdAt = Date.now() }) {
  if (unfit(analysis)) return null;
  const envelope = { v: 1, analyzerVersion, modelPinHash, createdAt, analysis: packAnalysis(analysis) };
  return gzipSync(Buffer.from(JSON.stringify(envelope), "utf8"));
}

/**
 * Read and validate a cached analysis entry. Returns the analysis object on hit,
 * or `null` on miss/expiry/corruption (corrupt, oversized or expired files are deleted).
 */
export async function readCachedAnalysis(key, { expectedPinHash, ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}) {
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) return null;
  const filePath = join(reframeAnalysisCacheDir(), `${key}.json.gz`);
  const drop = () => dropCachedAnalysis(key);

  let info;
  try {
    info = await lstat(filePath);
    if (!info.isFile()) return null;
  } catch {
    return null;
  }

  // Nothing this large was written here, so do not load it to find out.
  if (now - info.mtimeMs > ttlMs || info.size > DEFAULT_MAX_ENTRY_BYTES) {
    await drop();
    return null;
  }

  try {
    const gzBytes = await readFile(filePath);
    const jsonBytes = isGzip(gzBytes) ? gunzipSync(gzBytes, { maxOutputLength: MAX_JSON_BYTES }) : gzBytes;
    const envelope = JSON.parse(jsonBytes.toString("utf8"));
    if (envelope?.analysis) envelope.analysis = unpackAnalysis(envelope.analysis);
    const valid = envelope &&
      typeof envelope === "object" &&
      envelope.v === 1 &&
      envelope.analyzerVersion === ANALYZER_VERSION &&
      (!expectedPinHash || envelope.modelPinHash === expectedPinHash) &&
      validateAnalysisObject(envelope.analysis) &&
      !unfit(envelope.analysis);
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

/** Delete one entry, for a caller that found it unusable after all. */
export async function dropCachedAnalysis(key) {
  if (/^[0-9a-f]{64}$/.test(key)) await unlink(join(reframeAnalysisCacheDir(), `${key}.json.gz`)).catch(() => {});
}

/**
 * Atomically write a gzipped envelope to `<cacheDir>/reframe-analysis/<key>.json.gz`
 * (`0700` dir, `0600` file) and enforce TTL + LRU entry/byte caps. Silently skips
 * entries over `maxEntryBytes`, unwritable/full caches, and the `null` that
 * encodeCacheEnvelope gives for an unfinished analysis.
 */
export async function writeCachedAnalysis(key, gzBytes, {
  maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  ttlMs = DEFAULT_TTL_MS,
  now = Date.now(),
} = {}) {
  if (!gzBytes || typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) return false;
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

const NEW_ANALYSIS_HINT =
  "Run `tooldrawer reframe-video` on this video with --analyze-only --analysis-out to make a new file, or leave out --analysis-in.";

/** What ties a saved analysis to its video, whatever the video is called and wherever it is. */
export function videoSource(absInput, signal) {
  return step("input_read", async () => {
    try {
      return await hashFile(absInput, signal);
    } catch (err) {
      signal?.throwIfAborted();
      throw inputError("Could not read the whole video.", "Check that the file is complete and still there, then try again.", { cause: err });
    }
  });
}

const validSource = (source) => isObject(source) &&
  Number.isSafeInteger(source.bytes) && source.bytes > 0 && typeof source.sha256 === "string" && /^[0-9a-f]{64}$/.test(source.sha256);

/**
 * Read an analysis file (JSON or gzipped JSON) for CLI `--analysis-in` and check that it
 * was made from the video at `absInput`. Returns `{ path, analysis, source }`.
 */
export async function readExternalAnalysis(filePath, absInput, { signal } = {}) {
  const absPath = await ensureReadableFile(filePath);
  let raw;
  try {
    raw = await readFile(absPath);
  } catch (err) {
    throw inputError(`Could not read analysis file: ${filePath}`, "Check file permissions and try again.", { cause: err });
  }
  let parsed;
  try {
    const jsonText = (isGzip(raw) ? gunzipSync(raw, { maxOutputLength: MAX_JSON_BYTES }) : raw).toString("utf8");
    parsed = JSON.parse(jsonText);
    // A copy of a cache entry works too.
    if (parsed?.v === 1 && parsed.analysis) parsed = parsed.analysis;
    parsed = unpackAnalysis(parsed);
  } catch {
    throw inputError(`Analysis file is not valid JSON: ${filePath}`, NEW_ANALYSIS_HINT);
  }
  if (!validateAnalysisObject(parsed)) {
    throw inputError(`Not a valid analysis file: ${filePath}`, NEW_ANALYSIS_HINT);
  }
  const { source: madeFrom, ...analysis } = parsed;
  if (!validSource(madeFrom)) {
    throw inputError(`This analysis file does not say which video it was made from: ${filePath}`, NEW_ANALYSIS_HINT);
  }
  const source = await videoSource(absInput, signal);
  if (madeFrom.bytes !== source.bytes || madeFrom.sha256 !== source.sha256) {
    throw inputError(`This analysis file was made from a different video: ${filePath}`, NEW_ANALYSIS_HINT);
  }
  return { path: absPath, analysis, source };
}

/**
 * Write an analysis JSON file for CLI `--analysis-out` with standard overwrite/input guards.
 * `source` is videoSource() of the video, read before the analysis started.
 */
export async function writeExternalAnalysis(filePath, analysis, source, { overwrite = false, inputPaths = [], signal, stage } = {}) {
  const data = Buffer.from(JSON.stringify({ ...analysis, source }), "utf8");
  return writeOutputFile(filePath, data, { overwrite, inputPaths, mode: 0o600, signal, stage });
}
