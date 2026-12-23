// The short reply for a saved file. It says where the file is and gives the facts
// needed to check it. What the file says stays in the file. A longer input never
// makes a longer receipt.

import { shortSpeechWarning } from "./speech-warning.mjs";

const SAVED = { inputPath: "string", bytes: "number", sha256: "string" };

// Only fields named here, holding the type named here, reach a receipt. A tool that
// starts returning something new stays short until the field is added on purpose.
const FIELDS = {
  speak: {
    takeId: "string", voice: "string", voiceName: "string", speed: "number", durationSec: "number",
    sampleRate: "number", characters: "number", cachedModel: "boolean",
  },
  transcribe: {
    model: "string", durationSec: "number", segmentCount: "number", wordCount: "number",
  },
  cutout: {
    width: "number", height: "number", originalWidth: "number", originalHeight: "number", background: "string",
    transparentRatio: "number", trimmed: "boolean", square: "number", cachedModel: "boolean",
  },
  "clean-audio": {
    sampleRate: "number", originalDurationSec: "number", durationSec: "number", shortenedPauses: "boolean",
    pauseCuts: "number", removedSec: "number", inputRmsDb: "number", outputRmsDb: "number",
  },
  upscale: { width: "number", height: "number", detail: "number" },
  "add-captions": { durationSec: "number", wordCount: "number" },
  "edit-video": {
    originalDurationSec: "number", durationSec: "number", removedSec: "number",
    fillerCuts: "number", pauseCuts: "number", held: "number",
  },
  "reframe-video": {
    width: "number", height: "number", originalWidth: "number", originalHeight: "number",
    durationSec: "number", shots: "number", speakerCuts: "number", layout: "string",
    wholePictureScenes: "number", sceneCount: "number", analysisCached: "boolean", analysisPath: "string", warning: "string",
  },
};

// Counts stand in for the transcript. Zero words tells the caller no speech was heard.
function counts({ segments, text }) {
  return {
    ...(Array.isArray(segments) && { segmentCount: segments.length }),
    ...(typeof text === "string" && { wordCount: text.match(/\S+/g)?.length ?? 0 }),
  };
}

/**
 * The receipt for a file a tool has saved. The caller handles results
 * that were not saved and requests for the full result.
 * @param {string} cliName The tool's command name, e.g. "clean-audio".
 * @param {object} rawResult What the tool returned. It is not changed.
 */
export function receiptFor(cliName, rawResult) {
  if (!Object.hasOwn(FIELDS, cliName)) throw new TypeError(`No receipt for tool: ${cliName}`);
  const path = rawResult?.path ?? rawResult?.outputPath;
  if (typeof path !== "string" || !path) throw new TypeError(`No saved file in the ${cliName} result.`);

  const facts = cliName === "transcribe" ? { ...rawResult, ...counts(rawResult) }
    : cliName === "reframe-video" && Array.isArray(rawResult.scenes) ? { ...rawResult, sceneCount: rawResult.scenes.length }
    : rawResult;
  // outputPath is the same file, kept for older scripts.
  const receipt = { tool: cliName, path, outputPath: path };
  for (const [key, type] of Object.entries({ ...FIELDS[cliName], ...SAVED })) {
    if (typeof facts[key] === type) receipt[key] = facts[key];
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
