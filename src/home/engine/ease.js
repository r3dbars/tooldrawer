// Small maths used everywhere. Everything that moves on this site is built from these.
export const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
export const mix = (a, b, t) => a + (b - a) * t;
// 0 before `from`, 1 after `to`, straight line in between.
export const span = (v, from, to) => clamp((v - from) / (to - from));

// Eases. All of them clamp, so they are safe on any number.
export const smooth = t => { t = clamp(t); return t * t * t * (t * (t * 6 - 15) + 10); };
export const easeOut = (t, n = 3) => 1 - (1 - clamp(t)) ** n;
export const easeIn = (t, n = 2.4) => clamp(t) ** n;
export const easeInOut = t => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; };
// Goes a little past the end and settles. `s` is how far past.
export const back = (t, s = 1.4) => { t = clamp(t) - 1; return 1 + (s + 1) * t ** 3 + s * t * t; };
// 0, up to 1 in the middle, back to 0.
export const hump = t => Math.sin(Math.PI * clamp(t));

// Moves a toward b, at the same speed on every frame rate. rate 4 is lazy, 10 is quick.
export const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));

// A real spring for things people can push. x is where it is, to() is one step.
export class Spring {
  constructor(x = 0, stiffness = 120, damping = 14) { this.x = x; this.v = 0; this.k = stiffness; this.c = damping; }
  to(target, dt) { const n = Math.max(1, Math.ceil(dt / .008)), h = dt / n; for (let i = 0; i < n; i++) { this.v += ((target - this.x) * this.k - this.v * this.c) * h; this.x += this.v * h; } return this.x; }
}

// Repeatable random numbers: the same i always gives the same value from 0 to 1.
export const hash = i => { const v = Math.sin(i * 127.1 + 3.7) * 43758.5453; return v - Math.floor(v); };
