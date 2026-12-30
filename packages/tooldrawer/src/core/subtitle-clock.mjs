import { phrases, subtitleMilliseconds } from "../shared/formats.js";
import { captionLines } from "../shared/subtitle-cues.js";

export const SAMPLE_RATE = 16000;

// Round on the sample clock. Decimal seconds can put a half-millisecond tie
// just below the boundary. A nonempty clip needs at least one millisecond.
export function transcriptTime(samples) {
  return samples === 0 ? 0 : Math.max(1, Math.round(samples / (SAMPLE_RATE / 1000))) / 1000;
}

// Edited previews can be shorter than the word timeline. Never count a
// partial sample as usable time for the last word when re-importing.
export function captionCues(words) {
  const samples = Math.max(1, Math.floor(words.at(-1).end * SAMPLE_RATE));
  return roundedSubtitleCues(phrases(words), samples);
}

// A positive word interval can round to a single instant on the SRT and WebVTT clock.
export function roundedSubtitleCues(captions, samples) {
  const collapsed = ({ start, end }) => subtitleMilliseconds(start) === subtitleMilliseconds(end);
  const durationMs = subtitleMilliseconds(transcriptTime(samples));
  if (!captions.length || !durationMs) return captions;
  const cues = durationMs === 1 || captions.some(collapsed) ? fitSubtitleCues(captions, durationMs) : captions;
  // Add Captions divides the cue evenly. Compare the last word's share with
  // the rounded overhang in samples, since a word cannot start at EOF.
  const last = cues.at(-1), perMs = SAMPLE_RATE / 1000;
  const end = subtitleMilliseconds(last.end) * perMs;
  if (durationMs > 1 && end > samples) {
    const words = last.text.trim().split(/\s+/).length;
    const span = end - subtitleMilliseconds(last.start) * perMs;
    if (span <= (end - samples) * words) return fitSubtitleCues(captions, durationMs - 1);
  }
  return cues;
}

function fitSubtitleCues(captions, durationMs) {
  const count = Math.min(captions.length, durationMs);
  const cues = [];
  let previousEnd = 0;
  for (let i = 0; i < count; i++) {
    const cue = captions[i];
    // Reserve one millisecond per remaining cue so the last one still fits.
    const latestEnd = durationMs - (count - i - 1);
    const start = Math.min(latestEnd - 1, Math.max(previousEnd, subtitleMilliseconds(cue.start)));
    // End an overlapping phrase when the next one starts.
    const until = Math.min(cue.end, captions[i + 1]?.start ?? cue.end);
    const end = Math.min(latestEnd, Math.max(start + 1, subtitleMilliseconds(until)));
    cues.push({ start: start / 1000, end: end / 1000, text: cue.text });
    previousEnd = end;
  }
  // More cues than milliseconds. Rewrap the remaining words as one cue.
  if (count < captions.length) {
    const tail = captions.slice(count - 1).map(cue => cue.text).join(" ");
    cues.at(-1).text = captionLines(tail.replaceAll("\n", " "));
  }
  return cues;
}
