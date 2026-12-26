// The edit itself, with no page or model in it. A recording becomes a row of
// pieces (words and long pauses) that together cover every moment exactly once.
// Deleting text removes those pieces' time; everything else follows from that.
import { lasts } from "./cut-ranges.js";
export { keptFromCuts, keptLength, remapWords, tidyRanges, toEdited, toSource } from "./cut-ranges.js";

// Loudness every 10 ms of 16 kHz sound, in dB, with treble lifted so a soft "s"
// still counts.
const HOP = 160;
function loudness(pcm) {
  const frames = Math.ceil(pcm.length / HOP), raw = new Float32Array(frames), level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const from = f * HOP, to = Math.min(pcm.length, from + HOP);
    let sum = 0;
    for (let i = from; i < to; i++) {
      const v = pcm[i] - 0.9 * (i ? pcm[i - 1] : 0);
      sum += v * v;
    }
    raw[f] = 10 * Math.log10(sum / (to - from) + 1e-10);
  }
  for (let f = 0; f < frames; f++) {
    const a = raw[Math.max(0, f - 1)], b = raw[f], c = raw[Math.min(frames - 1, f + 1)];
    level[f] = (a + 2 * b + c) / 4;
  }
  return level;
}

// The quietest moment within `reach` seconds of `guess`. `pull` is the penalty
// in dB for being 100 ms away, so a clear dip wins only when it is close.
export function quietest(level, guess, reach, pull) {
  const aim = guess * 100, last = level.length - 1;
  let best = aim, least = Infinity;
  for (let f = Math.max(0, Math.ceil(aim - reach * 100)); f <= Math.min(last, aim + reach * 100); f++) {
    const cost = level[f] + pull * ((f + 0.5 - aim) / 10) ** 2;
    if (cost < least) {
      least = cost;
      best = f + 0.5;
    }
  }
  return best / 100;
}

// Native word times can have gaps or tiny overlaps. Give the manual editor a
// continuous timeline, but keep exact acoustic cuts even beside another edit.
// With the 16 kHz sound at hand, a cut between two words lands on the quietest
// moment near the middle of the gap instead of the middle itself.
//
// Each piece's start and end only say which text is showing. What a deletion
// removes is cutStart to cutEnd. For an ordinary word that is the word and at
// most EDGE around it, so a laugh, music or a silent shot nobody transcribed
// stays in the video.
const EDGE = 0.1;
export function precisePieces(events, length, pcm) {
  const level = pcm?.length ? loudness(pcm) : null, locked = p => p.filler || p.pause;
  let start = 0;
  return events.map((piece, i) => {
    const next = events[i + 1];
    const between = () => {
      const guess = (piece.end + next.start) / 2;
      return level ? quietest(level, guess, 0.03, 200) : guess;
    };
    const boundary = !next ? length : locked(piece) ? piece.end : locked(next) ? next.start : between();
    // Every word keeps a little time of its own, so deleting it always does something.
    let end = Math.min(length, Math.max(start + 0.01, boundary));
    // A frame can swallow a whole short word, even the last one. Fall back
    // to its supplied onset when that still leaves room for both pieces.
    if (next && start < next.start && next.start < end && end >= Math.min(next.end, length)) end = next.start;
    const out = { ...piece, start, end, spokenAt: piece.start };
    if (locked(piece)) {
      out.cutStart = piece.start;
      out.cutEnd = piece.end;
    } else {
      const from = Math.max(start, piece.start - EDGE), to = Math.min(end, piece.end + EDGE);
      // Colliding times can push a word off its own sound. Then use its place.
      Object.assign(out, to > from ? { cutStart: from, cutEnd: to } : { cutStart: start, cutEnd: end }, { spoken: true });
    }
    start = end;
    return out;
  }).filter(piece => piece.end > piece.start);
}

// Only subtract explicit deletions. In particular, removing an opening "uh"
// must not remove the introduction, or a quiet beat between two adjacent cuts.
// A leftover shorter than a frame is no beat. It would only flash and click.
// Inside a deleted phrase, join the breath between a word and the next cut.
const SLIVER = 0.03, BREATH = 0.2;
export function keptRanges(pieces, length) {
  const kept = [];
  let at = 0, spared = false, last = null;
  for (const piece of pieces) {
    if (!piece.cut) {
      spared = true;
      continue;
    }
    const from = Math.max(0, Math.min(length, piece.cutStart ?? piece.start));
    const to = Math.max(0, Math.min(length, piece.cutEnd ?? piece.end));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    // The pause detector can reserve 550 ms on one side of a 400 ms
    // cut in a 1.05 s gap. Remove that margin only inside a selection
    // that deletes the pause and its neighbour together. Separate cleanup
    // actions keep their beat, and long untranscribed stretches survive.
    const selectedMargin = last && last.cut === piece.cut && (last.pause || piece.pause);
    const least = selectedMargin ? 0.55 + 1e-6 : last && (last.spoken || piece.spoken) ? BREATH + 1e-6 : SLIVER;
    if (lasts(at, from, least) || spared && from > at) kept.push([at, from]);
    at = Math.max(at, to);
    spared = false;
    last = piece;
  }
  if (lasts(at, length, SLIVER) || spared && at < length) kept.push([at, length]);
  return kept;
}
