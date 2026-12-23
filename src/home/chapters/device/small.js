// Small helpers for this chapter, next to the shared ones.
import { clamp } from '../../engine/ease.js';
export { clamp, damp, easeIn, hump, mix, smooth, span, Spring } from '../../engine/ease.js';

// Starts and stops gently, and keeps one even speed in between.
export const glide = (t, soft = .22) => {
  t = clamp(t);
  const speed = 1 / (1 - soft);
  if (t < soft) return speed * t * t / (2 * soft);
  if (t > 1 - soft) return 1 - speed * (1 - t) ** 2 / (2 * soft);
  return speed * (t - soft / 2);
};

// Runs `set` only when the value is a new one. The page is slow to write to and quick to leave alone.
export const once = set => {
  let was;
  return v => { if (v !== was) { was = v; set(v); } };
};

// A point on a curve from a to d that leaves toward b and arrives from c.
export const curve = (a, b, c, d, t) => {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};
