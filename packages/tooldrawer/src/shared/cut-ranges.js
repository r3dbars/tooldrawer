// Kept stretches of a recording, and the clock of the video they become.
// Browser export, the local FFmpeg cutter and caption remapping all use this
// so overlapping, unsorted or out-of-bounds cuts cannot change meaning.

// Subtracting two timestamps can round a gap just below its exact length.
// Allow one rounding error at the scale of the later timestamp.
export const lasts = (from, to, seconds) => to - from + Number.EPSILON * to >= seconds;

const finite = value => Number.isFinite(value);
// Subtitle files are millisecond clocks. Snap so a stack of cuts cannot drift.
const stamp = time => Math.round(time * 1000) / 1000;

function pair(range) {
  if (Array.isArray(range)) return range;
  return [range?.start, range?.end];
}

// Ranges that are safe to hand to an export: in order, inside the recording,
// never overlapping and never empty. Inverted endpoints swap instead of vanishing.
export function tidyRanges(kept, length) {
  const cap = finite(length) ? length : undefined;
  if (cap !== undefined && cap <= 0) return [];
  const real = [];
  for (const range of kept ?? []) {
    let [from, to] = pair(range);
    // Infinity clamps to the recording. NaN cannot.
    if (Number.isNaN(from) || Number.isNaN(to)) continue;
    if (from > to) [from, to] = [to, from];
    from = Math.max(0, from);
    if (cap !== undefined) to = Math.min(cap, to);
    if (!finite(from) || !finite(to) || !lasts(from, to, 0.001)) continue;
    real.push([from, to]);
  }
  real.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const tidy = [];
  for (const [from, to] of real) {
    const last = tidy.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else tidy.push([from, to]);
  }
  return tidy;
}

export const keptLength = kept => (kept ?? []).reduce((sum, [a, b]) => sum + (b - a), 0);

// Cuts as removed intervals, inverted into the stretches that remain.
export function keptFromCuts(cuts, length) {
  const removed = tidyRanges(cuts, length);
  const kept = [];
  let at = 0;
  for (const [from, to] of removed) {
    if (from > at) kept.push([at, from]);
    at = to;
  }
  if (length > at) kept.push([at, length]);
  return kept.filter(([from, to]) => lasts(from, to, 0.001));
}

// Source seconds to seconds in the finished video, and back. `kept` must already
// be tidy: in order, inside the recording, never overlapping.
export function toEdited(kept, time) {
  if (!finite(time) || !kept?.length) return 0;
  let before = 0;
  for (const [a, b] of kept) {
    if (time < a) break;
    if (time < b) return before + (time - a);
    before += b - a;
  }
  return before;
}
export function toSource(kept, time) {
  if (!finite(time) || !kept?.length) return 0;
  let before = 0;
  for (const [a, b] of kept) {
    const end = before + (b - a);
    // Scaling the slider by the total can round a join just below its time.
    if (end - time > Number.EPSILON * end) return a + Math.max(0, time - before);
    before = end;
  }
  return kept.at(-1)?.[1] ?? 0;
}

// Move timed words from the original recording onto the edited clock. A cue
// that only lived inside a cut disappears. One that straddles a cut keeps the
// remaining slice. Start and end map independently so a hole in the middle of
// a word collapses to the join instead of inventing inverted times.
export function remapWords(words, kept, length) {
  const ranges = tidyRanges(kept, length);
  const out = [];
  for (const word of words ?? []) {
    const text = typeof word?.text === "string" ? word.text.trim() : "";
    if (!text || !finite(word.start) || !finite(word.end) || word.end <= word.start) continue;
    let start = stamp(toEdited(ranges, word.start));
    const end = stamp(toEdited(ranges, word.end));
    if (!(end > start)) continue;
    const last = out.at(-1);
    if (last && start <= last.start) {
      start = stamp(last.start + 0.001);
      if (!(end > start)) continue;
    }
    out.push({ ...word, text, start, end });
  }
  return out;
}
