import { ENGLISH_ONLY, unreadableNote } from "../shared/voice-sentences.js";

export const SPELLING_NOTE = "The voice read some words letter by letter. Try writing them the way they sound.";
export const INCOMPLETE_TRANSCRIPT = "Transcript may be incomplete. Check the recording for missing words.";
const SKIPPED_NOTE = `${ENGLISH_ONLY} Some words were left out.`;

// A recording can hold no words. Saving it still works, so the result says so.
const NO_SPEECH = "No speech was found, so this file ";
export const noSpeechWarning = (saved, format) =>
  !saved ? "No speech was found." : `${NO_SPEECH}${format === "json" ? "has no words" : "is empty"}.`;
export const isNoSpeech = (warning) => typeof warning === "string" && warning.startsWith("No speech was found");
// A batch counts them. The file names are in its items and manifest.
export const NO_SPEECH_COUNT = /No speech was found in \d+ files?\. The manifest says which\./;
export const noSpeechCount = (n) => `No speech was found in ${n} file${n === 1 ? "" : "s"}. The manifest says which.`;

// Only the full local result includes examples of the words to check.
export function speechWarning(text, spelled) {
  const skipped = unreadableNote(text);
  if (!spelled.size) return skipped;
  const words = [...spelled.values()].slice(0, 3).map(word => word.length > 20 ? word.slice(0, 20) + "…" : word);
  const more = spelled.size > 3 ? ` and ${spelled.size - 3} more` : "";
  return [skipped, SPELLING_NOTE, `Check ${words.join(", ")}${more}.`].filter(Boolean).join(" ");
}

// Receipts and batch manifests only retain fixed phrases. An older or
// unrecognized warning is treated as a possible omission, as before.
export function shortSpeechWarning(warning) {
  if (warning === INCOMPLETE_TRANSCRIPT) return warning;
  if (isNoSpeech(warning)) return warning.slice(0, 80);
  if (typeof warning !== "string" || !warning.includes(SPELLING_NOTE)) return SKIPPED_NOTE;
  return warning.startsWith(SPELLING_NOTE) ? SPELLING_NOTE : `${SKIPPED_NOTE} ${SPELLING_NOTE}`;
}
