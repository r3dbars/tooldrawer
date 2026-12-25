// One card at a time fills the screen, under a picture that moves with the scroll and that you can play with. Justin stands beside it all the way.
// The words are real text all along. Here they only come and go, and the picture keeps to the space they leave.
import { clamp, damp, smooth } from '../../engine/ease.js';
import { dissolve } from '../../engine/dither.js';
import { drawScene, Paper } from './scenes.js';

const GESTURES = ['smile', 'fans', 'smile', 'wave', 'heart'];

export function mountCards(root, mascot, sound) {
  const $ = q => root.querySelector(q), frame = $('.frame'), scene = $('.scene'), him = $('#mascot'), asked = $('.asked'), go = $('.try'), cards = [...root.querySelectorAll('.card')], n = cards.length;
  const cell = () => innerWidth < 1100 ? 2 : 3;
  // Lays the real button over the drawn one.
  const label = (el, b, c) => { el.style.transform = `translate(${b.x * c}px,${b.y * c}px)`; el.style.width = b.w * c + 'px'; el.style.height = b.h * c + 'px'; el.style.fontSize = b.h * c * .42 + 'px'; };

  // Without movement every card is simply there, under a still picture.
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) {
    root.classList.add('calm');
    const papers = cards.map((card, i) => { const c = scene.cloneNode(); card.prepend(c); if (i === n - 1) card.append(go); return new Paper(c); });
    const paint = () => papers.forEach((p, i) => { const c = cell(), w = Math.round(p.canvas.clientWidth / c), h = Math.round(p.canvas.clientHeight / c); if (!w || !h) return; p.size(w, h); drawScene(p, i, { s: {}, t: 2.45, dt: 0, p: .9, area: [0, h * .06, w, h * .88] }); p.show(); if (p.button) label(go, p.button, p.canvas.clientWidth / w); });
    paint(); addEventListener('resize', paint); return;
  }

  const paper = new Paper(scene), shown = cards.map(() => 0), states = cards.map(() => ({}));
  let now = 0, was = -1, drawn = 0, level = 0, floor = 0, at = null, held = null, tap = null, hit = -9, last = 0, raf = 0, leaving = false;
  const at_ = e => { const c = cell(), r = frame.getBoundingClientRect(); return { x: (e.clientX - r.left) / c, y: (e.clientY - r.top) / c, px: e.clientX, py: e.clientY }; };
  const under = p => paper.things.findLast(b => p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h) ?? null;

  /* Playing with the picture. A sideways swipe on a phone moves things, and an upright one still scrolls the page. */
  frame.addEventListener('pointerdown', e => {
    if (e.button || e.target.closest('a,button')) return; at = at_(e); tap = { x: at.x, y: at.y, t: performance.now() / 1000 };
    const thing = under(at); if (!thing) return; if (e.pointerType !== 'touch') e.preventDefault();
    held = { id: thing.id, x: at.x, y: at.y, t: tap.t }; frame.setPointerCapture(e.pointerId); sound.ui('tok', { v: .4 });
  });
  frame.addEventListener('pointermove', e => { if (e.pointerType !== 'touch' || held) at = at_(e); });
  const drop = e => { held = null; if (e.pointerType === 'touch') at = null; };
  frame.addEventListener('pointerup', drop); frame.addEventListener('pointercancel', drop); frame.addEventListener('pointerleave', () => { if (!held) at = null; });

  // The last button bursts first, and then takes you to the tools.
  go.addEventListener('click', e => {
    if (leaving || e.metaKey || e.ctrlKey || e.shiftKey) { leaving = false; return; }
    e.preventDefault(); e.stopPropagation(); hit = performance.now() / 1000; mascot?.heart(); sound.ui('note', { n: 12, v: .45 });
    setTimeout(() => { leaving = true; go.click(); }, 620);
  });
  // Somebody who gets to a button or a link with the Tab key is taken to the card it belongs to.
  root.addEventListener('focusin', e => { const i = e.target === go ? n - 1 : cards.findIndex(g => g.contains(e.target)); if (i >= 0 && i !== now) scrollTo({ top: scrollY + root.getBoundingClientRect().top + (i + .5) / n * (root.offsetHeight - frame.offsetHeight), behavior: 'instant' }); });

  [...cards, asked, go].forEach(g => g.classList.add('off'));
  const tick = ms => {
    raf = requestAnimationFrame(tick); if (ms - last < 30) return;
    const dt = Math.min(.1, (ms - last) / 1000), t = ms / 1000, r = root.getBoundingClientRect(), f = clamp(-r.top / (r.height - frame.offsetHeight)) * n, on = r.top < innerHeight * .5; last = ms;
    now = Math.min(n - 1, Math.floor(f));
    if (on && now !== was) { if (was >= 0) sound.ui('tok', { v: .3 }); was = now; frame.classList.toggle('hello', !now); mascot?.[GESTURES[now]](); }
    // The old card leaves before the new one arrives, so two never share the screen.
    const old = shown.findIndex((k, i) => i !== now && k > 0);
    const show = (el, k) => { el.classList.toggle('off', !k); if (k) dissolve(el, Math.max(k, .04)); };
    cards.forEach((g, j) => show(g, shown[j] = clamp(shown[j] + (j !== now ? -5 : old < 0 && on ? 2.6 : 0) * dt))); show(asked, shown[0]);
    // The picture does the same.
    if (drawn !== now) { level = clamp(level - 5 * dt); if (!level) { drawn = now; held = null; floor = 0; } } else level = clamp(level + 2.6 * dt);

    const c = cell(), box = frame.getBoundingClientRect();
    const top = ((drawn ? 78 : asked.offsetTop + asked.offsetHeight) + 14) / c, end = (cards[drawn].offsetTop - 18) / c, side = paper.w * (innerWidth < 850 ? .04 : .12) || 0; floor = floor ? damp(floor, end, 9, dt) : end;
    paper.size(Math.round(box.width / c), Math.round(box.height / c));
    // On a wide window the devices and the pages stay to the left of him, so his hair never covers one.
    const h = him.getBoundingClientRect(), right = innerWidth >= 850 && (drawn === 1 || drawn === 3) ? (h.left - box.left) / c : paper.w - side, left = right < paper.w - side ? side / 2 : side;
    drawScene(paper, drawn, { s: states[drawn], t, dt, p: clamp(f - drawn), hit, at, held, tap, say: (name, o) => sound.ui(name, o), area: [left, top, right - left, Math.max(20, floor - top)] });
    paper.fade(top * .8, floor, paper.h * (drawn === 2 ? .02 : .1)); paper.clearing((h.left - box.left + h.width * .46) / c, (h.top - box.top + h.height * .36) / c, h.width * .36 / c); paper.show(smooth(level));
    const b = drawn === now && paper.button; go.classList.toggle('off', !b || level < .9); if (b) label(go, b, c);
    const over = !held && at && under(at); frame.style.cursor = held?.id >= 0 && paper.drags ? 'grabbing' : over ? paper.drags ? 'grab' : 'pointer' : '';
    // He looks at the pointer, or else up at the picture.
    mascot?.look(at ? (at.px - h.left - h.width * .45) / innerWidth * 2.4 : -.55, at ? (at.py - h.top - h.height * .35) / innerHeight * 2.4 : now ? -.6 : 0);
  };
  new IntersectionObserver(([e]) => { cancelAnimationFrame(raf); if (e.isIntersecting) { last = performance.now(); raf = requestAnimationFrame(tick); } }).observe(root);
}
