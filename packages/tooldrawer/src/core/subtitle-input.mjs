import { inputError } from "./errors.mjs";
import { isWebVtt, subtitleBlocks, subtitleText } from "../shared/formats.js";

export const timingError = (message = "Choose ordered timed words that fit this video.") =>
  inputError(message, "Give each word text, start and end in seconds on this cut of the video, or omit the file to transcribe speech.");
export const layoutError = (message) =>
  inputError(message, "Use the scene list from Reframe Video for this cut, or leave the layout file out.");
const cueError = message =>
  inputError(message, "Put a time range such as 00:00:01,000 --> 00:00:02,000 on its own line above each caption.");

// Subtitle files have a clock per cue. Distribute the cue across its words
// for highlighting. Use word JSON when exact spoken boundaries matter.
export function subtitleWords(source) {
  const clock = value => {
    const match = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(String(value ?? "").replace(/^\uFEFF/, "").trim());
    if (!match || +match[2] >= 60 || +match[3] >= 60) throw cueError("Invalid subtitle time.");
    const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    const ms = seconds * 1000 + Number(match[4].padEnd(3, "0"));
    if (!Number.isSafeInteger(ms)) throw cueError("Invalid subtitle time.");
    return ms / 1000;
  };
  const words = [];
  const vtt = isWebVtt(source);
  for (const rows of subtitleBlocks(source)) {
    const i = rows[0].includes("-->") ? 0 : 1;
    const stamp = /^(\S+)\s+-->\s+(\S+)/.exec(rows[i]);
    if (!stamp) throw cueError("Expected SRT or WebVTT caption cues.");
    const start = clock(stamp[1]), end = clock(stamp[2]);
    const text = subtitleText(rows.slice(i + 1), vtt);
    if (!text) continue;
    if (end <= start || start < (words.at(-1)?.end ?? 0)) throw inputError("Choose ordered, non-overlapping subtitles.",
      "Give every caption a positive duration and end it before or when the next one starts.");
    const tokens = text.split(/\s+/);
    const step = (end - start) / tokens.length;
    for (const [j, value] of tokens.entries()) {
      words.push({ text: value, start: start + j * step, end: j + 1 === tokens.length ? end : start + (j + 1) * step });
    }
  }
  return words;
}
