// Play speech faster at the same pitch (WSOLA). Asked for a fast rate, the
// voice model itself leaves out short sounds, so it always speaks at normal
// speed or slower and this shortens the finished sound.
//
// The result is built from 12 ms steps. Each step fades from what would have
// come next in the last piece to a piece further on, picked within 8 ms of its
// exact place so the two waves line up. Every output sample is a weighted
// average of two input samples, so the sound can't get louder or clip.
const STEP_SECONDS = 0.012;
const SEARCH_SECONDS = 0.008;

export function faster(pcm, rate, speed) {
  if (!(speed > 1)) return pcm;
  const step = Math.round(rate * STEP_SECONDS), reach = Math.round(rate * SEARCH_SECONDS);
  const length = Math.round(pcm.length / speed);
  const out = new Float32Array(length);
  out.set(pcm.subarray(0, Math.min(step, length)));
  if (length <= step) return out;

  const fade = Float32Array.from({ length: step }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / step));
  // Map complete output steps across the input, leaving room for the final fade.
  const last = pcm.length - step, scale = last / (length - step);
  let from = 0;
  for (let at = step; at < length; at += step) {
    const next = from + step;
    from = closest(pcm, next, Math.min(last, Math.round(at * scale)), step, reach, last);
    for (let i = 0; i < step && at + i < length; i++) {
      out[at + i] = (pcm[next + i] ?? 0) * (1 - fade[i]) + pcm[from + i] * fade[i];
    }
  }
  return out;
}

// The start near `target` whose next `step` samples best match those at `next`.
function closest(pcm, next, target, step, reach, last) {
  // Not scaled by loudness, so a piece holding a sharp consonant is kept over a quieter one.
  const match = (start) => {
    let sum = 0;
    for (let i = 0; i < step && next + i < pcm.length; i += 2) sum += pcm[next + i] * pcm[start + i];
    return sum;
  };
  let best = target, score = match(target);
  const tryAt = (start) => {
    if (start < 0 || start > last) return;
    const found = match(start);
    if (found > score) [best, score] = [start, found];
  };
  for (let shift = 4; shift <= reach; shift += 4) {
    tryAt(target - shift);
    tryAt(target + shift);
  }
  const coarse = best;
  for (let shift = 1; shift < 4; shift++) {
    tryAt(coarse - shift);
    tryAt(coarse + shift);
  }
  return best;
}
