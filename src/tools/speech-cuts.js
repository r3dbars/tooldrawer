// Shared with packages/tooldrawer (scripts/sync-cli-shared.mjs), so every
// surface hands the recognizer the same chunks. speechCuts is also serialized
// into the bench page: keep it self-contained.

// Cut near pauses so the recognizer rarely gets half a word. Keep at least
// two seconds for the final segment and prefer the latest equally quiet gap.
// Chunks run to 25 seconds by default and end within the last 4 (or the last
// half of a chunk under 8 seconds).
export function speechCuts(pcm, rate, seconds = 25) {
  const cuts = [0];
  const most = Math.round(seconds * rate), least = most - Math.round(Math.min(4, seconds / 2) * rate);
  let start = 0;
  while (pcm.length - start > most) {
    const limit = Math.min(start + most, pcm.length - 2 * rate);
    let best = Infinity;
    let cut = limit;
    for (let at = limit; at >= start + least; at -= rate / 50) {
      let energy = 0;
      for (let j = at - rate * .08; j < at + rate * .08; j += 4) {
        energy += pcm[j] * pcm[j];
      }
      if (energy < best) {
        best = energy;
        cut = at;
      }
    }
    cuts.push(cut);
    start = cut;
  }
  if (pcm.length) cuts.push(pcm.length);
  return cuts;
}

// An empty answer over silence is expected. Use the same level as the CLI's
// silence trim when deciding whether a missing part needs a second listen.
export function hasSound(samples, start, end) {
  let sum = 0;
  for (let i = start; i < end; i++) {
    const sample = samples[i];
    if (Number.isFinite(sample)) sum += sample * sample;
  }
  return end > start && Math.sqrt(sum / (end - start)) >= 1e-4;
}

// The recognizer can answer nothing when a chunk opens with about two seconds
// of room noise. This is the part of a chunk that stands out from its own noise,
// for another try. Returns [from, to] in samples, or null when there is nothing
// to leave out or no sound that stands out. `part` is how far above the quiet
// the sound must rise. Ask again with more when the first span has no words:
// faint music before the voice, with a click at the edge, passes for sound.
export function speechSpan(pcm, rate, part = .35) {
  const hop = Math.round(rate * .02), frames = Math.ceil(pcm.length / hop), pad = Math.round(rate * .3);
  const level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const end = Math.min(pcm.length, (f + 1) * hop);
    let sum = 0;
    for (let i = f * hop; i < end; i++) sum += pcm[i] * pcm[i];
    level[f] = 10 * Math.log10(sum / (end - f * hop) + 1e-12);
  }
  const sorted = level.slice().sort(), floor = sorted[Math.floor(frames * .1)], peak = sorted[Math.floor(frames * .99)];
  if (!(peak > -80 && peak - floor >= 12)) return null;
  const quiet = Math.max(-80, peak - 40, Math.min(peak - 12, floor + part * (peak - floor)));
  const padded = (first, last) => {
    const from = Math.max(0, first * hop - pad), to = Math.min(pcm.length, (last + 1) * hop + pad);
    return from || to < pcm.length ? [from, to] : null;
  };
  const loud = db => db > quiet;
  const span = part < .4 && padded(level.findIndex(loud), level.findLastIndex(loud));
  if (span) return span;

  // Clicks can pin both edges, leaving nothing to trim. Only then look
  // for three active frames in 120 ms (one click can touch two). Listen
  // down to 3 dB above the room so a quiet first speaker stays in range.
  const audible = part < .4 ? Math.min(quiet, Math.max(-80, floor + 3)) : quiet;
  const active = [];
  level.forEach((db, f) => { if (db > audible) active.push(f); });
  const first = active.find((f, i) => active[i + 2] - f < 6);
  if (first === undefined) return null;
  return padded(first, active.findLast((f, i) => f - active[i - 2] < 6));
}
