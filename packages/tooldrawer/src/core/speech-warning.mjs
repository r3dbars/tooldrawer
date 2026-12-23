import { ENGLISH_ONLY, unreadableNote } from "../shared/voice-sentences.js";

export const SPELLING_NOTE = "The voice read some words letter by letter. Try writing them the way they sound.";
const SKIPPED_NOTE = `${ENGLISH_ONLY} Some words were left out.`;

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
  if (typeof warning !== "string" || !warning.includes(SPELLING_NOTE)) return SKIPPED_NOTE;
  return warning.startsWith(SPELLING_NOTE) ? SPELLING_NOTE : `${SKIPPED_NOTE} ${SPELLING_NOTE}`;
}
