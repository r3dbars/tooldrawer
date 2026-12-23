// The white bars of the voice are like strings: each one swings for a moment when the bristles, or the orange line of what is being played, go over it.
const LONG = .7; // seconds
const HARD = .1; // how far it swings, counted in its length. More, and the longest ones hit the words above and below them.

export const makeWave = (c, g) => {
  const bars = c.$$('.wave i'), time = bars.map(() => LONG); // how long each one has been swinging
  const was = { bristles: null, line: null };
  // Everything between the place where `by` was in the frame before and where it is now. A bar under the noise can't be seen, so it needs no push.
  const push = (by, x, [from, to]) => {
    const a = was[by]; was[by] = x; if (a === null || x === null || a === x) return;
    const step = g.length / bars.length, first = Math.max(from, Math.min(a, x)), last = Math.min(to, Math.max(a, x));
    for (let i = 0; i < bars.length; i += g.every) { const at = g.from + (i + g.every / 2) * step; if (at > first && at <= last) time[i] = 0; }
  };
  // bristles and line: where they are, in px, or null. clean: which part of the voice can be seen, from and to.
  return (bristles, line, clean, dt) => {
    push('bristles', bristles, clean); push('line', line, clean);
    for (let i = 0; i < bars.length; i++) if (time[i] < LONG) {
      const t = time[i] += dt; bars[i].style.transform = t < LONG ? `scaleY(${(1 + HARD * Math.exp(-t * 6.5) * Math.sin(t * 30)).toFixed(3)})` : '';
    }
  };
};
