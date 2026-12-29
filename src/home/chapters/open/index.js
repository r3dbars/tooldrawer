// The opening. The name fills the screen and its T is a drawer. Scroll, and eight tools fall out of it and land beside what they do.
import { kit } from '../../engine/kit/index.js';
import { makeWord, OX, OY } from '../../engine/word.js';
import { Spring, clamp, damp, easeIn, easeOut, hump, mix, smooth, span } from '../../engine/ease.js';
import { V3 } from '../../engine/forms.js';
import { SHOW, show } from './show.js';
import { createIntro } from './intro.js';

export default (S, c) => {
  const { group: g } = c, name = c.$('.name'), logos = [...name.querySelectorAll('svg')], rows = c.$$('.rows li'), spots = rows.map(r => r.querySelector('.obj'));
  const word = makeWord(S.letters).layout(S.two), cast = kit(g, ['voice', 'transcribe', 'cutout', 'upscale', 'clean']), falling = kit(g); g.add(word.g);
  // The page starts at rest, with the finished name. A click plays the show.
  const st = S.name = { t: 99, hover: 0, over: false, hot: -1, flat: false, again: false, replay() { if (S.still || st.t < SHOW.flat) return false; st.t = SHOW.knock; st.hover = 0; st.again = true; S.wake(); return true; } };
  const heat = rows.map(() => 0), spin = rows.map((_, i) => i), lit = rows.map(() => false), press = rows.map(() => new Spring(0, 300, 17)), m = new V3();
  // The page often appears under a pointer that isn't moving (right after the film, say), and the name lies on the way to the header.
  // So it rests until a pointer really moves on it, and stays a moment.
  let soon = 0;
  const point = e => { if (e.pointerType !== 'mouse' || st.over || soon) return; soon = setTimeout(() => { soon = 0; st.over = true; S.wake(); if (st.t >= SHOW.flat) S.sound.ui('open', { pan: -.4, v: .5 }); }, 150); };
  name.addEventListener('pointermove', point);
  name.addEventListener('pointerleave', () => { clearTimeout(soon); soon = 0; if (st.over && st.t >= SHOW.flat) S.sound.ui('shut', { pan: -.4, v: .5 }); st.over = false; });
  name.addEventListener('click', () => { if (S.scroll > S.vh * .3) return; if (st.replay()) S.sound.score('show'); });
  rows.forEach((r, i) => { r.addEventListener('pointerenter', e => { if (e.pointerType !== 'mouse') return; st.hot = i; S.sound.ui('note', { n: 7 + i, v: .07, pan: i % 2 ? -.4 : .4 }); }); r.addEventListener('pointerleave', () => { st.hot = -1; }); });

  // Tools wait their turn in the empty column between the words, so nothing ever crosses a sentence: not the opening words, and not the titles
  // on either side of it. Where the opening words take the full width there is no such column yet, so the tools come once those have gone past.
  const h1 = c.$('h1'), more = c.$('.more'), h2 = c.$('h2'), titles = rows.map(r => r.querySelector('strong')), notes = rows.map(r => r.querySelector('em')), QUEUE = [0, .165, .3, .405, .49];  // how far up the line each place is, as a share of the screen
  const column = f => {
    const a = f.box(h1), b = f.box(more), d = f.box(h2), beside = b.y < a.y + a.h, ends = titles.filter((_, i) => i % 2 === 0).map(e => f.box(e)), starts = titles.filter((_, i) => i % 2).map(e => f.box(e));
    const left = Math.max(d.x + d.w, beside ? a.x + a.w : 0, ...ends.map(e => e.x + e.w)), right = Math.min(beside ? b.x : f.vw, ...starts.map(e => e.x)) - (beside ? 60 : 0);
    return { x: (left + right) / 2, w: Math.max(80, right - left), beside, margin: f.vw - (a.x + a.w), clear: b.y + b.h - 70 };
  };
  // Where tools float around the name during the show, as a share of its width.
  const around = () => S.two ? [[-.35, .37], [-.1, .47], [.15, .39], [.4, .49], [.38, .2]] : [[-.38, .178], [-.19, .19], [0, .178], [.19, .19], [.38, .178]];
  const put = (o, x, y, z, s, rx, ry, rz) => { o.visible = true; o.position.set(x, -y, z); o.scale.setScalar(s); o.rotation.set(rx, ry, rz); };

  const pose = (p, b, lean) => {
    // A phone has the sentence right under the name, so the name leans in less there.
    const un = b.w / word.wide, aim = p.aim, zoom = S.phone ? 1 + (p.zoom - 1) * .42 : p.zoom, wide = (zoom - 1) * (1 - aim), dx = b.x + OX * un, dy = b.y + (OY + 2) * un, s = un * zoom, w = word.g;
    w.position.set(mix(dx, S.vw * (S.phone ? .42 : .34), aim) - wide * b.w * .3, -mix(dy, b.y + b.h * .5 - (S.phone ? .16 : .1) * b.w, aim), 0); w.rotation.set(p.rx + lean.rx, p.ry + lean.ry, p.rz); w.scale.set(s, s, s);
    word.open(p.open); word.spelling.forEach((l, i) => { l.position.y = p.hop(i); l.rotation.x = p.hop(i) * -.004; }); word.T.position.y = p.bump * -3;
    word.flat(p.flat * (1 - smooth(span(lean.k, 0, .3))), Math.max(1 - p.flat, lean.k));
  };

  const update = f => {
    const { u, vh, t: T, dt } = f, y = S.scroll; if (word.two !== S.two) word.layout(S.two); const b = f.box(name), far = y / vh, p = show(st.t);
    if (st.t < SHOW.flat && !S.still) st.t += dt * (far > .04 && st.t > .1 ? 5 : 1);
    st.hover = damp(st.hover, st.over && p.still ? 1 : 0, 7, dt); if (st.hover < .004) st.hover = 0; const h = st.hover;
    const pull = S.still ? 0 : smooth(span(far, .02, .18)), turn = S.still ? 0 : smooth(span(far, 0, .24)), mx = clamp((f.mouse.x - b.cx) / b.w * 2, -1.2, 1.2), my = clamp((f.mouse.y - b.cy) / b.h, -1, 1);
    p.open = Math.max(p.open, pull, h * (.42 + .03 * Math.sin(T * 7)));
    const flat = st.flat = S.still || p.still && !turn && !h && far < .001, left = SHOW.flat - st.t;
    if (far < 1.25) { word.g.visible = !flat; pose(p, b, { rx: Math.max(0, .42 * turn - p.rx) + h * (.36 + my * .1), ry: Math.max(0, .34 * turn - p.ry) + h * (.16 + mx * .2), k: Math.max(turn, h) }); } else word.g.visible = false;
    logos.forEach(l => { l.style.opacity = flat ? 1 : 0; }); if (!S.still && !turn && left < .45 && left > 0) S.resolve(left < .13 ? 1 : left < .26 ? 2 : 0, smooth(1 - left / .45));

    // Tools that perform around the name.
    word.mouthAt(m); m.sub(g.position); const size = b.w * (S.phone ? .098 : S.two ? .09 : .058);
    cast.forEach((o, i) => {
      // On a phone two tools look out of the big T, so that it doesn't open for nothing.
      const q = p.tool(i), peek = S.phone && p.still && !S.still && (i === 0 || i === 2) ? hump(span(far, i * .02 + .04, .27)) : 0;
      if (peek > .01) { put(o, m.x + (i ? 13 : -13), -m.y - peek * 34, m.z + 20, size * mix(.3, .62, peek), .1, i ? -.4 : .4, (i ? -.2 : .2) * peek); o.userData.act(.2, T); return; }
      if (!q.on || S.still) { o.visible = false; return; } const [sx, sy] = around()[i], k = q.k, lift = Math.sin(Math.PI * clamp(k)) * b.w * .05, bob = Math.sin(T * 1.7 + i * 1.3) * b.w * .008 * clamp(k);
      put(o, mix(m.x, b.cx + sx * b.w, k), mix(-m.y, b.cy - sy * b.w, k) - lift - bob, mix(m.z, 90 * u, k), size * mix(.2, 1, clamp(k) ** .8), .25 + Math.sin(T * .8 + i) * .18 + q.spin * .25, Math.sin(T * .9 + i * 2) * .5 + q.spin, q.spin * .12); o.userData.act(1, T);
    });

    // Tools that fall out as you scroll. They wait in a tidy line, and each one lands beside its own row and lights it up.
    // They come out of the big T while it is on screen, and out of the little one in the header after that.
    const boxes = spots.map(e => f.box(e)), rowH = boxes[1].y - boxes[0].y, line = S.phone ? .6 : .62, turn_ = (y + line * vh - boxes[0].cy) / rowH, col = column(f), upright = !S.phone && !col.beside, passed = -m.y < y + S.home.y, ox = passed ? S.home.x : m.x, oy = passed ? y + S.home.y : -m.y;
    // The scroll position at which tool i leaves the T: early enough for its row, and not before the opening words are out of its way.
    const alone = upright && col.margin > 100; // On an upright tablet the first one has the margin beside the opening words to itself.
    const leaves = i => Math.max(boxes[0].cy - line * vh + (i - (S.phone ? 1.5 : 1.7)) * rowH, col.clear + (i - alone) * rowH * .5);
    falling.forEach((o, i) => {
      const r = boxes[i], from = leaves(i), born = S.still ? 1 : S.phone || upright && !(alone && !i) ? span(y, from, from + rowH * (S.phone ? (i ? 1.05 : .7) : .8)) : i < 5 ? span(far, .07 + i * .1, .32 + i * .1) : span(turn_ - i, -4.9, -4), q = S.still ? 0 : Math.max(0, i - Math.max(0, turn_)), size = r.h * .36;
      const q0 = Math.floor(q), up = S.phone ? 0 : mix(QUEUE[Math.min(4, q0)], QUEUE[Math.min(4, q0 + 1)], q - q0), wait = S.still ? r.cy : Math.min(r.cy, y + vh * (line - up)), near = S.still ? 1 : S.phone ? smooth(1 - (r.cy - mix(oy, wait, easeIn(born, 2.6))) / (rowH * .6)) : smooth(1 - (r.cy - wait) / (rowH * .8)), landed = S.still ? 1 : smooth(span(r.cy - wait, rowH * .42, 0)) * near, go = smooth(born), air = 1 - near;
      S.dissolve(titles[i], mix(.3, 1, landed)); S.dissolve(notes[i], span(landed, .3, 1)); if (landed > .5 !== lit[i]) { lit[i] = landed > .5; if (lit[i]) press[i].v = 190; if (lit[i] && f.vel > 0) S.sound.ui('tok', { v: .3, pan: r.cx / f.vw * 1.2 - .6, k: 1.1 + i * .06 }); }
      if (born <= 0) { o.visible = false; return; }
      heat[i] = damp(heat[i], st.hot === i ? 1 : 0, 6, dt); const turnNow = clamp(1.15 - q); if (!S.still) spin[i] += dt * (.35 * turnNow + heat[i] * 1.6); // the ones that wait hang still
      // Once a row has gone past, its tool is put away in the little T.
      const tidy = S.still ? 0 : smooth(span(r.cy - y, rowH * .5 + 64, 74)), hx = S.home.x, hy = y + S.home.y, small = Math.min(size * .5, col.w * .32) * (1 - .06 * Math.min(4, q)), s = (S.phone ? size * mix(.28, 1, near) : mix(small, size, near)) * mix(.12, 1, easeOut(born * 1.5)) * (1 + .1 * heat[i]);
      // On a phone they fall small, in the gap between the words and the pictures, and move over only beside their own row.
      const lane = S.phone ? r.x - 14 : alone && !i ? f.vw - col.margin / 2 : col.x + (i ? (i % 2 ? -1 : 1) * Math.min(col.w * .17, 62 * u) : 0), quick = S.phone || upright, across = quick ? easeOut(born, 3.5) : go, down = quick ? easeIn(born, 2.6) : go;
      // The heading over the rows is wider than the words in them, so on a phone they go round the end of it.
      const head = f.box(h2), round = S.phone ? mix(Math.min(f.vw - 18, Math.max(lane, head.x + head.w + 16)), lane, smooth(span(mix(oy, wait, down), head.y + head.h, head.y + head.h + 44))) : lane;
      const px = mix(mix(ox, mix(round, r.cx, near), across) + Math.sin(T * .9 + i * 2) * 7 * u * air, hx, easeIn(tidy, 2.6)), py = mix(mix(oy, wait, down) - hump(born) * (quick ? 0 : 70) * u, hy, easeOut(tidy, 1.6));
      if (passed) S.homeOpen = Math.max(S.homeOpen, hump(span(born, 0, .3)));
      if (tidy > .985) { o.visible = false; return; } S.homeOpen = Math.max(S.homeOpen, hump(span(tidy, .72, 1)));
      put(o, px, py + press[i].to(0, dt), mix(m.z, 40, go) + (S.phone ? -90 * hump(born) : 320 * smooth(span(born, .06, .3)) * (1 - smooth(span(born, .55, 1)))) * u, s * mix(1, .06, tidy), .18 + air * (Math.sin(q * 1.3) * .4 + (1 - go) * 4) + (S.still ? 0 : Math.sin(T * .7 + i) * .1) + tidy * 1.2, Math.sin(spin[i]) * mix(.62, .4, air) + air * Math.sin(q * 1.1) * .4 + tidy * 2.6, air * q * (i % 2 ? 1.2 : -1.2) - tidy * .8);
      o.userData.act(Math.max(heat[i], air * .5 * turnNow, .12), T);
    });
  };
  S.intro = createIntro(S, c, { word, cast, falling, logos, name, done: () => { st.t = 99; } });
  return update;
};
