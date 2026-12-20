import { reportError } from "../ui/metrics.js";

export const MAX_PASTED_CHARS = 500000;
export const MAX_PASTED_CUES = 15000;

// An over-limit paste returns no cues and names the limit it passed, so the
// panel can say which one. Telemetry gets a fixed code, never the pasted text
// or its exact size.
const tooLarge = (limit, message) => {
  reportError("input_read", { name: "CaptionError", code: "too_large", message }, { tool: "youtube" });
  return { cues: [], limit };
};

// The cues alone, empty for both an empty and an over-limit paste.
export function pastedCaptions(source) {
  return readPastedCaptions(source).cues;
}

// YouTube copies timestamps either on a separate line or beside the words.
// Keep untimed text searchable without inventing jump targets.
// `limit` is null, "characters" or "captions".
export function readPastedCaptions(source) {
  if (source.length > MAX_PASTED_CHARS) return tooLarge("characters", "Pasted transcript over character limit");
  const cues = [];
  let lines = [], ms = null;
  function flush() {
    if (lines.length) cues.push({ ms, text: lines.join(" ") });
    lines = [];
  }
  const input = source.trim().split(/\r\n?|\n/);
  const subtitles = input.some(line => /\d\d:\d\d[.,]\d+\s+-->/.test(line));
  for (let i = 0; i < input.length; i++) {
    const line = input[i].trim();
    if (!line) continue;
    if (subtitles && (/^WEBVTT\b/.test(line) || (/^\d+$/.test(line) && input[i+1]?.includes("-->")))) continue;
    const stamp = line.match(/^\[?(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?\]?(?:\s+|$)(.*)$/);
    if (stamp) {
      flush();
      const [, hours, minutes, seconds, fraction = "", words] = stamp;
      ms = ((Number(hours || 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, "0"));
      if (words && !words.startsWith("-->")) lines.push(words);
    } else if (ms !== null) lines.push(line);
    else if (!subtitles) cues.push({ ms, text: line });
    if (cues.length >= MAX_PASTED_CUES) return tooLarge("captions", "Pasted transcript over caption limit");
  }
  flush();
  return { cues, limit: null };
}
