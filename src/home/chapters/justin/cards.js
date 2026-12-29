// One card at a time fills the screen, under a picture that moves with the scroll and that you can play with. Justin stands beside it all the way.
// The words are real text all along. Here they only come and go, and the picture keeps to the space they leave.
import { clamp, damp, easeOut, hash, hump, mix, smooth, span } from '../../engine/ease.js';
import { dissolve } from '../../engine/dither.js';
import { drawScene, Paper } from './scenes.js';

// His entrance, in seconds: the question is typed out, he peeks over the edge to read it, and then he jumps up and knocks it away.
const PEEK = 1.15, JUMP = 2.15, HELLO = 2.4, DONE = 3.2;

export function mountCards(root, mascot, sound, still) {
  const $ = q => root.querySelector(q), frame = $('.frame'), scene = $('.scene'), him = $('#mascot'), asked = $('.asked'), letters = [...asked.querySelectorAll('i')], go = $('.try'), cards = [...root.querySelectorAll('.card')], n = cards.length;
  const cell = () => innerWidth < 1100 ? 2 : 3;
  // Lays the real button over the drawn one.
  const label = (el, b, c) => { el.style.transform = `translate(${b.x * c}px,${b.y * c}px)`; el.style.width = b.w * c + 'px'; el.style.height = b.h * c + 'px'; el.style.fontSize = b.h * c * .42 + 'px'; };

  // Without movement every card is simply there, under a still picture.
  if (still) {
    root.classList.add('calm');
    const papers = cards.map((card, i) => { const c = scene.cloneNode(); card.prepend(c); if (i === n - 1) card.append(go); return new Paper(c); });
    // Each static picture is independent. Leave offscreen canvases empty,
    // and skip paints when a phone's address bar changes only the viewport.
    const paint = (p, i) => {
      const c = cell(), width = p.canvas.clientWidth, w = Math.round(width / c), h = Math.round(p.canvas.clientHeight / c);
      if (!w || !h || (w === p.w && h === p.h)) return;
      p.size(w, h);
      drawScene(p, i, { s: {}, t: i === n - 1 ? 1 : 2.45, dt: 0, p: .9, area: [0, h * .06, w, h * .88] });
      p.show();
      if (p.button) label(go, p.button, width / w);
    };
    const visible = new Set();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const i = papers.findIndex(p => p.canvas === entry.target);
        if (entry.isIntersecting) { visible.add(i); paint(papers[i], i); }
        else visible.delete(i);
      }
    }, { rootMargin: '400px 0px' });
    for (const p of papers) observer.observe(p.canvas);
    addEventListener('resize', () => { for (const i of visible) paint(papers[i], i); });
    return;
  }

  const paper = new Paper(scene), shown = cards.map(() => 0), states = cards.map(() => ({}));
  let now = 0, was = -1, drawn = 0, level = 0, floor = 0, at = null, held = null, tap = null, hit = -9, moved = -9, last = 0, raf = 0, leaving = false;
  let intro = 0; him.style.setProperty('--down', '140%');
  // Returns how much light there is on the picture while he makes his entrance.
  const enter = dt => {
    const before = intro; intro = now ? DONE : Math.min(DONE, intro + dt); const passed = k => before < k && intro >= k;
    const typed = Math.ceil(span(intro, .15, 1) * letters.length), gone = span(intro, JUMP + .08, JUMP + .75), key = Math.floor(typed / 3);
    if (key !== enter.key) { enter.key = key; if (key && intro < JUMP) sound.ui('tok', { v: .22 }); }
    letters.forEach((el, i) => {
      const away = (i / (letters.length - 1) - .5) * 2, k = easeOut(gone); el.classList.toggle('on', i < typed); el.classList.toggle('last', i === typed - 1 && intro < JUMP);
      el.style.transform = k ? `translate(${(away * 1.6 + hash(i) - .5) * k * 1.8}em,${(-(1 + hash(i + 40) * 1.5) * k + 1.4 * k * k) * 1.3}em) rotate(${(hash(i + 9) - .5) * 260 * k}deg)` : ''; el.style.opacity = 1 - span(gone, .35, 1);
    });
    asked.classList.toggle('off', intro >= DONE);
    // How far down he is, as a part of his own height. The jump goes a little too far, and he lands.
    const peek = mix(1.4, .7, easeOut(span(intro, PEEK, PEEK + .35))), jump = span(intro, JUMP, JUMP + .4), down = peek * (1 - easeOut(jump)) - .09 * hump(span(intro, JUMP + .12, JUMP + .5));
    him.style.setProperty('--down', down * 100 + '%');
    if (passed(JUMP) && !now) { const c = cell(), h = him.getBoundingClientRect(), r = frame.getBoundingClientRect(); tap = { x: (h.left - r.left + h.width / 2) / c, y: paper.h * .8, t: last / 1000 }; mascot?.wave(); sound.ui('note', { n: 7, v: .4 }); }
    return mix(.3, 1, span(intro, JUMP, JUMP + .4));
  };
  const at_ = e => { const c = cell(), r = frame.getBoundingClientRect(); return { x: (e.clientX - r.left) / c, y: (e.clientY - r.top) / c, px: e.clientX, py: e.clientY }; };
  const under = p => paper.things.findLast(b => p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h) ?? null;

  /* Playing with the picture. A sideways swipe on a phone moves things, and an upright one still scrolls the page. */
  frame.addEventListener('pointerdown', e => {
    if (e.button || e.target.closest('a,button')) return; at = at_(e); tap = { x: at.x, y: at.y, t: performance.now() / 1000 };
    const thing = under(at); if (!thing) return; if (e.pointerType !== 'touch') e.preventDefault();
    held = { id: thing.id, x: at.x, y: at.y, t: tap.t }; frame.setPointerCapture(e.pointerId); sound.ui('tok', { v: .4 });
  });
  frame.addEventListener('pointermove', e => { if (e.pointerType !== 'touch' || held) { at = at_(e); moved = performance.now() / 1000; } });
  const drop = e => { held = null; if (e.pointerType === 'touch') at = null; };
  frame.addEventListener('pointerup', drop); frame.addEventListener('pointercancel', drop); frame.addEventListener('pointerleave', () => { if (!held) at = null; });

  // The last button bursts first, and then takes you to the tools.
  go.addEventListener('click', e => {
    if (leaving || e.metaKey || e.ctrlKey || e.shiftKey) { leaving = false; return; }
    e.preventDefault(); e.stopPropagation(); hit = performance.now() / 1000; mascot?.cheer(); mascot?.heart(); sound.ui('note', { n: 12, v: .45 });
    setTimeout(() => { leaving = true; go.click(); }, 800);
  });
  // Somebody who gets to a button or a link with the Tab key is taken to the card it belongs to.
  root.addEventListener('focusin', e => { const i = e.target === go ? n - 1 : cards.findIndex(g => g.contains(e.target)); if (i >= 0 && i !== now) scrollTo({ top: scrollY + root.getBoundingClientRect().top + (i + .5) / n * (root.offsetHeight - frame.offsetHeight), behavior: 'instant' }); });

  [...cards, go].forEach(g => g.classList.add('off'));
  const tick = ms => {
    raf = requestAnimationFrame(tick); if (ms - last < 30) return;
    const dt = Math.min(.1, (ms - last) / 1000), t = ms / 1000, r = root.getBoundingClientRect(), f = clamp(-r.top / (r.height - frame.offsetHeight)) * n, on = r.top < innerHeight * .5; last = ms;
    now = Math.min(n - 1, Math.floor(f));
    if (on && now !== was) { if (was >= 0) sound.ui('tok', { v: .3 }); was = now; frame.classList.toggle('hello', !now); if (now || intro >= DONE) mascot?.[now ? 'smile' : 'wave'](); }
    const light = intro < DONE && (on || now) ? enter(f > .4 ? dt * 3 : dt) : intro < DONE ? .3 : 1;
    // The old card leaves before the new one arrives, so two never share the screen.
    const old = shown.findIndex((k, i) => i !== now && k > 0);
    const show = (el, k) => { el.classList.toggle('off', !k); if (k) dissolve(el, Math.max(k, .04)); };
    cards.forEach((g, j) => show(g, shown[j] = clamp(shown[j] + (j !== now ? -5 : old < 0 && on && intro >= HELLO ? 2.6 : 0) * dt)));
    // The picture does the same.
    if (drawn !== now) { level = clamp(level - 5 * dt); if (!level) { drawn = now; held = null; floor = 0; } } else level = clamp(level + 2.6 * dt);

    const c = cell(), box = frame.getBoundingClientRect();
    const top = 92 / c, end = (cards[drawn].offsetTop - 18) / c, side = paper.w * (innerWidth < 850 ? .04 : .12) || 0; floor = floor ? damp(floor, end, 9, dt) : end;
    paper.size(Math.round(box.width / c), Math.round(box.height / c));
    // On a wide window the devices and the pages stay to the left of him, so his hair never covers one.
    const h = him.getBoundingClientRect(), right = innerWidth >= 850 && (drawn === 1 || drawn === 3) ? (h.left - box.left) / c : paper.w - side, left = right < paper.w - side ? side / 2 : side;
    // One of his own pixels, in cells, and the way from a spot in his picture to one in the big picture.
    const px = h.width / 240 / c, hx = (h.left - box.left) / c, hy = (h.top - box.top) / c, stand = { x: hx + 118 * px, y: hy + 139 * px, s: 13 * px, box: [hx, hy, hx + 240 * px, hy + 222 * px] };
    drawScene(paper, drawn, { s: states[drawn], t, dt, him: stand, p: clamp(f - drawn), hit, at, held, tap, say: (name, o) => sound.ui(name, o), area: [left, top, right - left, Math.max(20, floor - top)] });
    paper.fade(top * .8, floor, paper.h * (drawn === 1 || drawn === 2 ? .015 : .1)); paper.clearing((h.left - box.left + h.width * .46) / c, (h.top - box.top + h.height * .36) / c, h.width * .36 / c); paper.show(smooth(level) * light);
    const b = drawn === now && paper.button; go.classList.toggle('off', !b || level < .15); if (b) label(go, b, c);
    const over = !held && at && under(at); frame.style.cursor = held?.id >= 0 && paper.drags ? 'grabbing' : over ? paper.drags ? 'grab' : 'pointer' : '';
    // He does what the picture asks of him, and only while it is on.
    const { at: spot, aim, cube, caught, ...rest } = drawn === now && level > .5 ? paper.act : {}, eyes = [hx + 114 * px, hy + 80 * px];
    if (caught) mascot?.caught();
    mascot?.act({ ...rest, aim: aim ? clamp(Math.atan2(hx + 60 * px - aim[0], hy + 150 * px - aim[1]), .06, .24) : null, cube: cube ? { x: (cube.x - hx) / px - 14, y: (cube.y - hy) / px - 12, s: cube.s / px, light: level } : null });
    // He looks at a pointer that is moving, or else at whatever is going on in the picture.
    if (intro < JUMP) mascot?.look(innerWidth < 850 ? 0 : -.6, -.9);
    else if (spot && !(at && t - moved < 1)) { const dx = spot[0] - eyes[0], dy = spot[1] - eyes[1], far = Math.max(Math.hypot(dx, dy), 30 * px); mascot?.look(dx / far, dy / far); }
    else mascot?.look(at ? (at.px - h.left - h.width * .45) / innerWidth * 2.4 : -.55, at ? (at.py - h.top - h.height * .35) / innerHeight * 2.4 : now ? -.6 : 0);
  };
  new IntersectionObserver(([e]) => { cancelAnimationFrame(raf); if (e.isIntersecting) { last = performance.now(); raf = requestAnimationFrame(tick); } }).observe(root);
}
