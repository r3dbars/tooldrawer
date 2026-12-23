// Small ways to get from here to there.
import { hump, mix } from '../../engine/ease.js';

// Moves a toward b by no more than `by`. Like damp() in the engine, but at one steady speed, so it is there after a known time.
export const toward = (a, b, by) => a < b ? Math.min(b, a + by) : Math.max(b, a - by);
// Everything that b says about the brush, part of the way from a to b.
export const between = (a, b, k, to) => { for (const key in b) to[key] = mix(a[key], b[key], k); return to; };
// The same where words are close by. When the brush has to turn on the way, its handle comes toward the reader instead of swinging over them, but never so far that it
// falls over on the other side.
export const turn = (a, b, k, to) => { const far = Math.abs(b.aim - a.aim); between(a, b, k, to); to.lift += hump(k) * Math.min(1.1, far * .7); return to; };
