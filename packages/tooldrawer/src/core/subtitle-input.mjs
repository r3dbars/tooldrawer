import { inputError } from "./errors.mjs";

// Subtitle files have a clock per cue. Distribute the cue across its words
// for highlighting. Use word JSON when exact spoken boundaries matter.
export function subtitleWords(source) {
  const clock = value => {
    const match = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/.exec(value);
    if (!match || +match[2] >= 60 || +match[3] >= 60) throw inputError("Invalid subtitle time.");
    return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
  };
  const words = [];
  for (const block of source.trim().split(/\r?\n[ \t]*\r?\n/)) {
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(block)) continue;
    const rows = block.split(/\r?\n/);
    const i = rows[0].includes("-->") ? 0 : 1;
    const stamp = /^(\S+)\s+-->\s+(\S+)/.exec(rows[i]);
    if (!stamp) throw inputError("Expected SRT or WebVTT caption cues.");
    const start = clock(stamp[1]), end = clock(stamp[2]);
    const text = rows.slice(i + 1).join(" ").replace(/<[^>]*>/g, "").trim();
    if (!text || end <= start || start < (words.at(-1)?.end ?? 0)) throw inputError("Choose ordered, non-overlapping subtitles.");
    const tokens = text.split(/\s+/);
    const step = (end - start) / tokens.length;
    for (const [j, value] of tokens.entries()) {
      words.push({ text: value, start: start + j * step, end: j + 1 === tokens.length ? end : start + (j + 1) * step });
    }
  }
  return words;
}
