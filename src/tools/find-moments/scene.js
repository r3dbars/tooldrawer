// "Exact" clips: the scene a moment is in, without any seconds around it.
import { cosineSim } from "./core.js";

// Neighbouring pictures of one shot score 0.87 and up. Across a cut they rarely pass 0.6.
const ALIKE = 0.8;
// A long shot has no cut near its best picture. Keep this much of it on each side.
const LONGEST_SIDE = 10;
// How far apart two small pictures are, 0 to 255, before a change between them counts as a cut.
const CUT = 12;

// For each exact moment, the two scanned pictures each end lies between.
const gaps = new WeakMap();

/**
 * Moves each moment, ranked without extra seconds, out to the middle between its scene and the
 * next one. `stretch` is for Best moments, where a moment is a single picture: it first takes
 * in the pictures beside it that look alike.
 */
export function exactMoments(frames, moments, duration, stretch) {
  return moments.map(moment => {
    const first = frames.findIndex(f => f.t >= moment.start - 0.01);
    const last = frames.findLastIndex(f => f.t <= moment.end + 0.01);
    const best = frames[moment.frameIndex];
    if (!best || first < 0 || last < first) return moment;
    function edge(i, step) {
      const within = side => ({ at: best.t + step * Math.min(LONGEST_SIDE, side) });
      for (;; i += step) {
        const { t } = frames[i], next = frames[i + step], far = Math.abs((next?.t ?? t) - best.t);
        const alike = next && stretch && cosineSim(next.embedding, best.embedding) >= ALIKE;
        // Two moments in one shot share it, so their clips never overlap.
        if (alike && moments.some(m => m.frameIndex === i + step)) return within(far / 2);
        if (alike) continue;
        if (stretch && Math.abs(t - best.t) > LONGEST_SIDE) return within(LONGEST_SIDE);
        if (!next) return { at: step < 0 ? 0 : duration };
        return { at: (t + next.t) / 2, gap: [Math.min(t, next.t), Math.max(t, next.t)] };
      }
    }
    const from = edge(first, -1), to = edge(last, 1);
    const exact = { ...moment, start: Math.max(0, from.at), end: Math.min(duration, to.at) };
    gaps.set(exact, { from: from.gap, to: to.gap });
    return exact;
  });
}

/**
 * Moves both ends of an exact moment onto the real cuts, once. `findCut(from, to, sceneLast)`
 * gives the pictures before and after the cut, or nothing.
 */
export function sharpen(moment, findCut) {
  const gap = gaps.get(moment);
  if (!gap) return;
  return gap.done ??= (async () => {
    // Without a cut, or a decoder, the middle between the two pictures stays.
    const cut = async (range, sceneLast) => range && findCut(...range, sceneLast).catch(() => null);
    const from = await cut(gap.from, true), to = await cut(gap.to, false);
    // Hundredths on the scene's side of the cut, so neither end shows a picture from next door.
    if (from) moment.start = Math.ceil(from.after.t * 100 - 1e-6) / 100;
    if (to) moment.end = Math.floor(to.after.t * 100 + 1e-6) / 100;
    gap.cut = to;
  })();
}

/**
 * Where a player can rest once a clip has played, best first. With an uneven frame rate a browser
 * can skip a picture that stays on for long and show the next scene, so there are earlier ones too,
 * and `best`, where it can show the clip's best picture.
 */
export function restTimes(moment, best = moment.peakSec) {
  const last = gaps.get(moment)?.cut?.before.t, times = [moment.end - 0.03];
  if (last != null) times.push(last - 0.001, last - 0.1, last - 0.5);
  return [...times.filter(t => t > moment.start), best];
}

/** Whether the small picture a player shows is from the clip's side of the cut at its end. */
export function beforeCut(moment, pixels) {
  const { before, after } = gaps.get(moment)?.cut ?? {};
  // In a fade the two are alike, and either will do.
  if (!before || difference(before.pixels, after.pixels) < CUT) return true;
  return difference(pixels, before.pixels) <= difference(pixels, after.pixels);
}

function difference(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  // The fourth value of each pixel is always 255.
  return sum / (a.length * 0.75);
}

/**
 * The pictures `before` and `after` the change to the scene (`sceneLast`: it is in the last
 * picture) or away from it (it is in the first). `pictures` are small and in order: `{ t, pixels }`.
 */
export function cutBetween(pictures, sceneLast) {
  const first = pictures[0], last = pictures.at(-1);
  if (pictures.length < 2) return null;
  const at = i => ({ before: pictures[i - 1], after: pictures[i] });
  const steps = pictures.slice(1).map((p, i) => difference(p.pixels, pictures[i].pixels));
  const biggest = Math.max(...steps), usual = [...steps].sort((a, b) => a - b)[steps.length >> 1];
  if (biggest >= CUT && (steps.length < 3 || biggest >= usual * 4)) {
    // With a short scene in between there are two cuts. The scene ends at the nearer one.
    const cut = step => step >= biggest * 0.4 && step >= CUT;
    return at((sceneLast ? steps.findLastIndex(cut) : steps.findIndex(cut)) + 1);
  }
  if (difference(first.pixels, last.pixels) < CUT) return null;
  // A fade or a turn of the camera: where the picture starts to look more like the other side.
  const near = p => difference(p.pixels, last.pixels) <= difference(p.pixels, first.pixels);
  return at(sceneLast ? pictures.findLastIndex(p => !near(p)) + 1 : pictures.findIndex(near));
}
