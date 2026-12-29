// Scissors cut round the headphones in a photo. The background comes off in one piece, with a headphone-shaped hole in it, and falls off the page.
// The headphones stay behind, hanging on the headline.
import { easeIn, mix, smooth, span } from '../../engine/ease.js';
import { makeCutter } from './cutter.js';
import { makeHand } from './hand.js';
import { makeLine } from './line.js';
import { isOn, readPicture } from './outline.js';
import { makeMarks, makePath } from './path.js';
import { LOW, TALL, WIDE } from './posters.js';
import { makePrint } from './print.js';
import { makeSheet, pullAt } from './sheet.js';
import { makeSwing } from './swing.js';
import { ASIDE, BACK, CLEAR, COLOUR, CUT, DROP, LAND, OPEN, READY } from './timeline.js';
import url from './assets/headphones.webp';

const DASH_WIDTH = .8;                                    // half of it, in pixels of the pattern

export default (S, c) => {
  const hang = c.$('.hang'), img = c.$('img'), small = c.$('.foot .small'), link = c.$('.go'), button = c.$('.push'), sound = S.sound;
  const all = new S.THREE.Group(), print = makePrint(url), cutter = makeCutter(), moveSheet = makeSheet(S, print), dial = print.dial;
  all.add(print.g, cutter.slivers, cutter.o);
  c.group.add(all);
  S.toFront(all);

  /* ---------- the picture, and the path through it ---------- */
  const upright = matchMedia('(max-aspect-ratio: 1/1)'), low = matchMedia('(max-height: 519px) and (min-aspect-ratio: 3/2)');  // the same questions style.css asks
  let picture = null, line = null, poster = null, path = null, marks = null;
  // A phone starts the cut somewhere else, so turning the screen makes a new path.
  const prepare = () => {
    const want = upright.matches ? TALL : low.matches ? LOW : WIDE;
    if (!picture || poster === want) return;
    path = makePath(picture.round, want.way);
    marks = makeMarks(picture, path);
    print.setMarks(marks);
    print.setHook(...want.hook);
    hang.style.transformOrigin = want.hook.map(v => v * 100 + '%').join(' ');
    poster = want;
  };
  // The finished picture stays out of sight until there is a photo to cut it from. If that can't be made, it is simply there.
  // The first half-visible thing on a page costs time, because the pattern for it has to be made. That happens here, and not in the middle of the show.
  if (!S.still) { S.dissolve(img, 0); S.dissolve(small, .5); S.dissolve(small, 1); }
  Promise.all([readPicture(img), document.fonts.ready]).then(([found]) => {
    line = makeLine(c.$('h2'));
    picture = found;
    prepare();
    S.redraw?.();
  }).catch(e => {
    picture = null;
    S.dissolve(img, 1);
    console.warn('cutout', e);
  });

  /* ---------- the toy ---------- */
  let now = 0, before = 0;                                // f.s in this frame, and in the one before it
  let pushed = false, off = false, css = '', front = true;
  const ready = () => now >= READY && !!poster;
  const swing = makeSwing({ still: S.still, onHook: () => sound.ui('tok', { v: .5 }), onPull: () => sound.ui('tick', { v: .5 }) });
  const { hand, letGo } = makeHand({
    el: hang, swing, ready, redraw: () => S.redraw?.(),
    at: e => {
      const b = c.f.box(hang), [x, y] = poster.hook;
      return { x: e.clientX - c.x - b.x - x * b.w, y: e.clientY + scrollY - c.y0 - b.y - y * b.w };
    },
    on: (p, slack) => {
      const w = c.f.box(hang).w, [hx, hy] = poster.hook, { x, y, a } = swing.at, dx = p.x - x, dy = p.y - y;
      return isOn(picture, hx + (dx * Math.cos(a) + dy * Math.sin(a)) / w, hy + (dy * Math.cos(a) - dx * Math.sin(a)) / w, slack / w);
    },
  });
  // Before the end there is nothing to push, so the keyboard takes you there.
  const toEnd = () => { if (!ready()) scrollTo({ top: c.top + c.run * .92, behavior: 'instant' }); };
  button.addEventListener('focus', () => { if (button.matches(':focus-visible')) toEnd(); });
  button.addEventListener('keydown', e => { if (e.repeat) e.preventDefault(); });
  button.addEventListener('click', () => { pushed = true; toEnd(); S.tell('They swing.'); });

  /* ---------- the things that move ---------- */
  // True once, when scrolling down goes past a place. Not when somebody jumps over it.
  const crossed = place => before < place && now >= place && now - before < .12;

  // The headphones: the toy, the line of type it hangs on, and the change from ink to photo. `pull` is what else pulls that line down.
  // Returns whether there is any ink left.
  const moveHeadphones = (f, b, tall, pull) => {
    if (!ready()) letGo();
    else if (pushed) { swing.push(swing.way * 1.8); pushed = false; }
    if (crossed(LAND[1])) { swing.land(); sound.ui('tok', { v: .4 }); }

    // They hang a little askew while the page is moving, and when it leaves.
    const w = b.w, [hx, hy] = poster.hook, landed = span(now, ...LAND), loaded = landed === 1;
    const lean = f.lean * (tall ? -.2 : -.1) - .16 * smooth(span(f.leave, 0, .3));
    const pose = swing.step(f.dt, w, poster.low, hand.x, hand.y, lean, loaded);
    // Until they have come down on the line they are part of the photo and can't swing, however fast somebody scrolls back.
    const x = pose.x * landed, y = pose.y * landed, a = pose.a * landed;
    const move = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${a.toFixed(4)}rad)`;
    if (move !== css) hang.style.transform = css = move;
    if (swing.off !== off) { off = swing.off; c.pin.classList.toggle('off', off); }
    line.bend(f, tall, [{ x: b.x + hx * w, down: swing.sag }, pull]);

    // On a wide screen the finished picture waits under the ink until the ink lets go of it. On a phone the words are in front of the headphones,
    // so once the sheet is off them their ink goes behind the page, and the picture appears over it.
    const gone = span(now, ...COLOUR), behind = tall && now >= CLEAR[0];
    S.dissolve(img, tall ? gone : +(gone > 0));
    if (front === behind) { front = !behind; S.toFront(print.hook, front); }
    dial.gone.value = tall ? 0 : gone;
    print.hook.position.set(hx - .5 + x / w, .5 - hy - poster.lift * easeIn(landed, 2) - y / w, 0);
    print.hook.rotation.z = -a;
    return gone < 1;
  };

  // The words round the picture. On a phone the sheet hangs in front of the small print, so that goes away for a moment. A link somebody has tabbed to stays.
  // Until then the headline stands a little higher, or the headphones would cut the tail off its g.
  const title = c.$('h2'); let raised = 0;
  const moveWords = tall => {
    const up = tall && !S.still ? Math.round((c.f.phone ? 25 : 28) * (1 - smooth(span(now, ...CLEAR)))) : 0;
    if (up !== raised) title.style.translate = (raised = up) ? `0 ${-up}px` : '';
    const there = tall ? 1 - span(now, ...ASIDE[0]) + span(now, ...ASIDE[1]) : 1;
    S.dissolve(small, there);
    S.dissolve(link, document.activeElement === link ? 1 : there);
  };

  // The scissors. They open, cut, lie down again, and go home while the page is still held. Returns where they cut.
  const goingHome = Object.create(c.f);                   // the same chapter, but it leaves early
  const moveScissors = (f, photo, tall) => {
    const k = span(now, ...CUT), idle = 1 - smooth(span(now, ...OPEN)) + smooth(span(now, ...BACK));
    // Their handles stay clear of the small print. On a phone that is under them all the time, on a wide screen only while they rest.
    const clear = tall ? !f.phone : 1 - idle, floor = f.box(small).y - (tall ? 12 : 24) + clear * photo.w;
    const tip = cutter.at(photo, path, poster, floor, k, idle);
    goingHome.enter = f.enter;
    goingHome.leave = Math.max(f.leave, span(now, ...poster.home));
    S.carry(goingHome, cutter.o, tip.pose, { from: .76, away: 0, gone: 1 }); // they leave the T when the words of the chapter before are nearly gone
    cutter.outline(f.cell);
    cutter.litter(photo, path, poster, (now - CUT[0]) / (CUT[1] - CUT[0]));
    // The last of the cut runs on by itself while they lie down.
    dial.done.value = tip.done + (marks.end - path.length) * span(now, ...BACK);
    dial.line.value = DASH_WIDTH * f.cell / photo.w;
    dial.ahead.value = poster.ahead * (1 - smooth(span(k, .9, 1)));
    if (crossed(CUT[0]) || crossed(CUT[1])) sound.ui('snip', { v: .5 });
    return tip;
  };

  // One lamp, from the upper left. It travels with the scissors, and shines on the headphones when the cutting is over.
  // While the sheet hangs there, it goes half way over to that and gets brighter.
  const moveLight = (f, b, cut, sheet) => {
    const w = b.w, mine = smooth(span(f.enter, .05, .35)), over = smooth(span(now, ...BACK)), look = sheet.shown / 2;
    if (!mine) return;                                    // the chapter before still needs its own light
    const x = mix(cut.x - w * .1, b.x + w * .2, over), y = mix(cut.y - w * .15, b.y + w * .12, over);
    S.lampTo(mix(x, sheet.x, look), f.y0 + mix(y, sheet.y, look), w * mix(.42, .5, over), mine, 1.1 + look);
    S.ambient(mix(.32, .9, mine));
    S.sky(1 - mine);
    S.sunlight(.5 * mine, -.5, .8, 1);
  };

  return f => {
    prepare();
    if (!poster) return;
    before = now;
    now = f.s;
    const b = f.box(hang), photo = { x: b.x, y: b.y - poster.lift * b.w, w: b.w }, tall = poster === TALL;
    // On a wide screen the sheet hangs on a letter of the headline for a moment, and pulls that down with it.
    const letter = line.tip(f), pull = { x: letter.x, down: tall ? 0 : pullAt(now) * b.w };
    letter.y += pull.down;
    moveWords(tall);
    all.visible = moveHeadphones(f, b, tall, pull) && !f.still;
    if (!all.visible) return;
    print.g.position.set(b.cx, -b.cy + poster.lift * b.w, 0);
    print.g.scale.setScalar(b.w);
    const cut = moveScissors(f, photo, tall), sheet = moveSheet(f, now, photo, poster.show, tall ? null : letter);
    if (crossed(DROP[0])) sound.ui('paper', { v: .5 });
    moveLight(f, b, cut, sheet);
  };
};
