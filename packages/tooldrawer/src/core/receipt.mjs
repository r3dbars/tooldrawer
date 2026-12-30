// The short reply for a saved file. It says where the file is and gives the facts
// needed to check it. What the file says stays in the file. A longer input never
// makes a longer receipt.

import { INCOMPLETE_TRANSCRIPT, isNoSpeech, shortSpeechWarning } from "./speech-warning.mjs";

const SAVED = { inputPath: "string", bytes: "number", sha256: "string" };

// Only fields named here, holding the type named here, reach a receipt. A tool that
// starts returning something new stays short until the field is added on purpose.
const FIELDS = {
  speak: {
    takeId: "string", voice: "string", voiceName: "string", speed: "number", durationSec: "number",
    sampleRate: "number", characters: "number", cachedModel: "boolean",
    warmSession: "boolean", replay: "boolean", firstAudioMs: "number", wavMs: "number",
    generatedGroups: "number", reusedGroups: "number",
  },
  transcribe: {
    analysisCached: "boolean", model: "string", durationSec: "number", segmentCount: "number", wordCount: "number",
  },
  cutout: {
    width: "number", height: "number", originalWidth: "number", originalHeight: "number", background: "string",
    transparentRatio: "number", trimmed: "boolean", square: "number", cachedModel: "boolean",
    holesFound: "number", holesFilled: "number",
  },
  "clean-audio": {
    sampleRate: "number", originalDurationSec: "number", durationSec: "number", shortenedPauses: "boolean",
    pauseCuts: "number", removedSec: "number", inputRmsDb: "number", outputRmsDb: "number",
  },
  upscale: { width: "number", height: "number", detail: "number" },
  "add-captions": { width: "number", height: "number", engine: "string", analysisCached: "boolean", durationSec: "number", wordCount: "number" },
  "edit-video": {
    originalDurationSec: "number", durationSec: "number", removedSec: "number",
    fillerCuts: "number", pauseCuts: "number", chosenWords: "number", held: "number",
  },
  "reframe-video": {
    engine: "string",
    width: "number", height: "number", originalWidth: "number", originalHeight: "number",
    durationSec: "number", shots: "number", speakerCuts: "number", layout: "string",
    wholePictureScenes: "number", sceneCount: "number", analysisCached: "boolean", analysisPath: "string", warning: "string",
  },
  "find-moments": {
    mode: "string", query: "string", imagePath: "string", durationSec: "number", fps: "number",
    sampledFrames: "number", matchCount: "number", topScore: "number", indexCached: "boolean",
  },
  "identify-speakers": {
    format: "string", durationSec: "number", speakerCount: "number", turnCount: "number",
    overlapCount: "number", transcriptAligned: "boolean",
  },
  "remove-music": {
    musicPath: "string", stem: "string", videoCopied: "boolean", durationSec: "number",
    sampleRate: "number", channels: "number", musicRemovedDb: "number", voiceRatio: "number",
    lowVoiceWarning: "boolean", musicBytes: "number", musicSha256: "string",
  },
};

// Compact structured summary arrays kept in receipts for bounded-cardinality outputs.
const COMPACT_ARRAY_ITEMS = {
  // Only the ranges the caller sent, with a clipped excerpt to check them by.
  "edit-video": { chosenCuts: { from: "number", to: "number", text: "string" } },
  "find-moments": {
    moments: {
      rank: "number", start: "number", end: "number", peakSec: "number",
      score: "number", confidence: "string", reason: "string",
      clipPath: "string", thumbnailPath: "string", query: "string",
    },
    exportedClips: { rank: "number", path: "string", start: "number", end: "number", bytes: "number", sha256: "string" },
    thumbnails: { rank: "number", path: "string", peakSec: "number", bytes: "number", sha256: "string" },
  },
  "identify-speakers": {
    speakers: {
      id: "string", label: "string", speakingSec: "number",
      share: "number", turnCount: "number", sampleStartSec: "number", sampleEndSec: "number",
    },
  },
};

const OMIT_EMPTY_ARRAYS = new Set(["exportedClips", "thumbnails"]);

// Fixed labels for one file in a batch. Agents resume from these, never from messages.
export const BATCH_REASONS = Object.freeze([
  "ok",
  "already_done",
  "empty_input",
  "missing_input",
  "unreadable_input",
  "unsupported_type",
  "corrupt_input",
  "output_conflict",
  "input_changed",
  "incomplete_output",
  "step_failed",
  "fail_fast",
  "cancelled",
]);

const BATCH_STATUSES = new Set(["succeeded", "failed", "pending"]);
const STR = "string";
const BATCH_COUNTS = {
  ok: "boolean", total: "number", succeeded: "number", failed: "number", skipped: "number", pending: "number",
};
const ITEM_ERROR = { step: STR, code: STR, reason: STR, message: STR, hint: STR };
const ITEM_OUTPUT = { tool: STR, path: STR, bytes: "number", sha256: STR, warning: STR };
const FIRST_FAILURE = { file: STR, path: STR, step: STR, code: STR, reason: STR };

function pickTyped(source, schema) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return undefined;
  const picked = {};
  for (const [key, type] of Object.entries(schema)) {
    if (key === "reason" && !BATCH_REASONS.includes(source[key])) continue;
    if (typeof source[key] === type) picked[key] = source[key];
  }
  return Object.keys(picked).length ? picked : undefined;
}

function compactArray(items, schema) {
  if (!Array.isArray(items)) return undefined;
  return items
    .filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .map((item) => {
      const clean = {};
      for (const [k, type] of Object.entries(schema)) {
        if (typeof item[k] === type) clean[k] = item[k];
      }
      return clean;
    });
}

// Counts stand in for the transcript. Zero words tells the caller no speech was heard.
function counts({ segments, text }) {
  return {
    ...(Array.isArray(segments) && { segmentCount: segments.length }),
    ...(typeof text === "string" && { wordCount: text.match(/\S+/g)?.length ?? 0 }),
  };
}

/**
 * One file in a batch: status, a fixed reason, output paths and timing.
 * File contents never appear here.
 */
export function batchItemReceipt(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new TypeError("No batch item.");
  }
  const receipt = {
    skipped: item.skipped === true,
  };
  if (typeof item.inputPath === "string" && item.inputPath) receipt.inputPath = item.inputPath;
  if (BATCH_STATUSES.has(item.status)) receipt.status = item.status;
  if (BATCH_REASONS.includes(item.reason)) receipt.reason = item.reason;
  if (Number.isFinite(item.elapsedMs) && item.elapsedMs >= 0) receipt.elapsedMs = Math.round(item.elapsedMs);
  if (typeof item.startedAt === "string") receipt.startedAt = item.startedAt;
  if (typeof item.finishedAt === "string") receipt.finishedAt = item.finishedAt;
  if (Array.isArray(item.outputs)) {
    receipt.outputs = item.outputs
      .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
      .map((entry) => pickTyped(entry, ITEM_OUTPUT) ?? {})
      .filter((entry) => Object.keys(entry).length);
  }
  const error = pickTyped(item.error, ITEM_ERROR);
  if (error) receipt.error = error;
  return receipt;
}

/**
 * Counts, the manifest path, and a short receipt for every file. A longer
 * recording does not make a longer item. More files make a longer list.
 */
export function batchReceipt(rawResult) {
  const path = rawResult?.manifestPath ?? rawResult?.path ?? rawResult?.outputPath;
  if (typeof path !== "string" || !path) throw new TypeError("No saved file in the batch result.");
  const receipt = { tool: "batch", path, outputPath: path };
  if (typeof rawResult.outputDir === "string" && rawResult.outputDir) receipt.outputDir = rawResult.outputDir;
  if (typeof rawResult.manifestPath === "string" && rawResult.manifestPath) receipt.manifestPath = rawResult.manifestPath;
  for (const [key, type] of Object.entries(BATCH_COUNTS)) {
    if (typeof rawResult[key] === type) receipt[key] = rawResult[key];
  }
  const firstFailure = pickTyped(rawResult.firstFailure, FIRST_FAILURE);
  if (firstFailure) receipt.firstFailure = firstFailure;
  const omitted = pickTyped(rawResult.omitted, { files: "number", folders: "number" });
  if (omitted) receipt.omitted = omitted;
  if (typeof rawResult.warning === "string") receipt.warning = rawResult.warning;
  if (Array.isArray(rawResult.items)) receipt.items = rawResult.items.map(batchItemReceipt);
  return receipt;
}

/**
 * The receipt for a file a tool has saved. The caller handles results
 * that were not saved and requests for the full result.
 * @param {string} cliName The tool's command name, e.g. "clean-audio".
 * @param {object} rawResult What the tool returned. It is not changed.
 */
export function receiptFor(cliName, rawResult) {
  if (cliName === "batch") return batchReceipt(rawResult);
  if (!Object.hasOwn(FIELDS, cliName)) throw new TypeError(`No receipt for tool: ${cliName}`);
  const path = rawResult?.path ?? rawResult?.outputPath;
  if (typeof path !== "string" || !path) throw new TypeError(`No saved file in the ${cliName} result.`);

  const facts = cliName === "transcribe" ? { ...rawResult, ...counts(rawResult) }
    : cliName === "reframe-video" && Array.isArray(rawResult.scenes) ? { ...rawResult, sceneCount: rawResult.scenes.length }
    : cliName === "identify-speakers" && Array.isArray(rawResult.turns)
      ? { ...rawResult, turnCount: rawResult.turnCount ?? rawResult.turns.length }
    : rawResult;
  // outputPath is the same file, kept for older scripts.
  const receipt = { tool: cliName, path, outputPath: path };
  for (const [key, type] of Object.entries({ ...FIELDS[cliName], ...SAVED })) {
    if (typeof facts[key] === type) receipt[key] = facts[key];
  }
  if (Object.hasOwn(COMPACT_ARRAY_ITEMS, cliName)) {
    for (const [key, schema] of Object.entries(COMPACT_ARRAY_ITEMS[cliName])) {
      const cleaned = compactArray(facts[key], schema);
      if (cleaned !== undefined && (!OMIT_EMPTY_ARRAYS.has(key) || cleaned.length > 0)) {
        receipt[key] = cleaned;
      }
    }
  }
  if (cliName === "transcribe" && (isNoSpeech(rawResult.warning) || rawResult.warning === INCOMPLETE_TRANSCRIPT)) {
    receipt.warning = shortSpeechWarning(rawResult.warning);
  }
  if (cliName === "speak" && rawResult.warning) receipt.warning = shortSpeechWarning(rawResult.warning);
  return receipt;
}

/** A complete result, less what a JSON reply cannot carry: a picture's or a sound's raw bytes. */
export function withoutBytes(value) {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
  if (typeof value !== "object" || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined;
  const kept = Object.entries(value).map(([key, item]) => [key, withoutBytes(item)]).filter(([, item]) => item !== undefined);
  return Array.isArray(value) ? kept.map(([, item]) => item) : Object.fromEntries(kept);
}
