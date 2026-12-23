// The same pattern the stage uses, for HTML. Text and photos appear one dither step at a time instead of fading.
import { clamp } from './ease.js';

const STEPS = 32, still = matchMedia('(prefers-reduced-motion:reduce)').matches;
const b2 = (x, y) => { const v = Math.floor(x) / 2 + Math.floor(y) * Math.floor(y) * .75; return v - Math.floor(v); };
const bayer = (x, y) => b2(x / 4, y / 4) * .0625 + b2(x / 2, y / 2) * .25 + b2(x, y);

// 33 little tiles, from empty to full, with whole screen pixels per cell so they stay sharp.
let tiles = null, size = 0;
const makeTiles = () => {
  const d = window.devicePixelRatio || 1, cell = Math.max(1, Math.round((innerWidth < 1100 ? 2 : 3) * d)), c = document.createElement('canvas'), n = 8 * cell; c.width = c.height = n; size = n / d;
  const g = c.getContext('2d', { willReadFrequently: true }); tiles = Array.from({ length: STEPS + 1 }, (_, i) => { g.clearRect(0, 0, n, n); g.fillStyle = '#000'; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (bayer(x, y) < i / STEPS) g.fillRect(x * cell, y * cell, cell, cell); return `url(${c.toDataURL()})`; });
  tiles.forEach(t => { new Image().src = t.slice(4, -1); });
};

// k = 0 hides the element, 1 shows it whole, anything between shows that share of its pixels.
export const dissolve = (el, k) => {
  const i = still ? (k > .5 ? STEPS : 0) : Math.round(clamp(k) * STEPS); if (el.__dither === i) return; el.__dither = i;
  if (i === 0) { el.style.visibility = 'hidden'; return; }
  el.style.visibility = ''; if (i === STEPS) { el.style.maskImage = el.style.webkitMaskImage = ''; return; }
  if (!tiles) makeTiles();
  el.style.webkitMaskImage = el.style.maskImage = tiles[i]; el.style.webkitMaskSize = el.style.maskSize = size + 'px ' + size + 'px';
};

// Runs a dissolve over time. Returns a promise.
export const appear = (el, { from = 0, to = 1, ms = 420, delay = 0 } = {}) => new Promise(done => {
  if (still) { dissolve(el, to); return done(); }
  dissolve(el, from); const t0 = performance.now() + delay;
  const go = n => { const k = clamp((n - t0) / ms); dissolve(el, from + (to - from) * k); k < 1 ? requestAnimationFrame(go) : done(); }; requestAnimationFrame(go);
});

// Every element with data-in appears this way the first time it is scrolled into view. data-in="120" waits 120ms.
export const watchIn = (root = document) => {
  const els = [...root.querySelectorAll('[data-in]')]; if (still || !('IntersectionObserver' in window)) return;
  els.forEach(e => dissolve(e, 0));
  const io = new IntersectionObserver(list => { for (const e of list) if (e.isIntersecting) { io.unobserve(e.target); appear(e.target, { delay: +e.target.dataset.in || 0 }); } }, { rootMargin: '0px 0px -9% 0px', threshold: .01 });
  els.forEach(e => io.observe(e));
};

// Covers the screen in dither, runs `during`, and uncovers it. Used for long jumps, so nobody is dragged past ten chapters.
export const wipe = async during => {
  if (still) return during();
  const c = document.createElement('div'); c.className = 'wipe'; document.body.append(c); dissolve(c, 0);
  await appear(c, { ms: 230 }); during(); await new Promise(r => setTimeout(r, 60)); await appear(c, { from: 1, to: 0, ms: 360 }); c.remove();
};
