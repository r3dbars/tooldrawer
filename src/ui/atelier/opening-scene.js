// Placeholder scene until Justin picks one of the opening directions: the T
// appears large in the middle, flies home, and the name is written out.
const scene = (() => {
  const clamp = v => Math.max(0, Math.min(1, v));
  const ease = v => v < .5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2;
  const span = (t, a, b) => clamp((t - a) / (b - a));
  const fly = [700, 1500];
  return {
    duration: 2500,
    frame(ctx, t, { w, h, home }) {
      const big = Math.min(h * .3, w * .4);
      const from = { x: w / 2 - big / 2, y: h * .42 - big / 2, h: big };
      const u = ease(span(t, ...fly));
      // Scale in log space so the shrink reads as even.
      const size = Math.exp(Math.log(from.h) + (Math.log(home.h) - Math.log(from.h)) * u);
      const arc = Math.sin(Math.PI * u) * Math.min(80, h * .08);
      const at = { x: from.x + (home.x - from.x) * u, y: from.y + (home.y - from.y) * u - arc, h: size };
      const appear = ease(span(t, 0, 500));
      return {
        t: appear <= 0 ? null : u >= 1 ? "home" : at,
        alpha: appear,
        letters: ease(span(t, 1450, 2000)),
        page: span(t, 1900, 2000),
      };
    },
  };
})();
