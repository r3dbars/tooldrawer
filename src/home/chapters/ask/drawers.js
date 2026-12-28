// The three drawers under the box: how to add ToolDrawer to an assistant. Press a front and it comes out toward you, press it again and it goes
// back in. While it moves, the page scrolls along, so that the front stays under the finger that pressed it. With a mouse you can also take a
// front and pull it out or push it in by hand. On a phone the same movement scrolls the page.
// While the page is held there are links in the picture instead of the real drawers. When that ends, the real ones have arrived in exactly the
// same place. pull.js draws both of them.
import { clamp, damp, easeOut, hump, mix, span, Spring } from '../../engine/ease.js';
import { makeMark } from './marks.js';
import { makePull } from './pull.js';

// In seconds: coming out, and going in. The sound of a drawer that shuts has its thud after a fifth of a second.
const OUT = .46, IN = .21;
// Two small knocks more: when it gets to the end of its runners, and when it has jumped back and shuts for good. [seconds, how it sounds]
const STOPS = { out: [.42, { v: .16, k: .8 }], in: [IN + .13, { v: .1 }] };
// In px: how far a front comes out when you point at it, how far it goes in under a finger, and how far it jumps back when it hits the chest.
const PEEK = 15, PRESS = 3, HOP = 9;
// By hand, also in px: how far the mouse has to move to count as pulling, and how far the drawer has to come before it does the rest by itself.
const PULLS = 5, ENOUGH = 60;
// When the chest arrives the three come out a little and go back in, one after the other, so that you see what they are. They do it again when
// the film is over and it's your turn.
const SHOW = { wait: .1, next: .17, secs: .62, px: 25 };
// How far the light on the fronts gets, as a share of their width, and how much further or less far that is when the pointer is at the edge of the screen.
const REACH = .98, SWAY = .4;

const out = t => easeOut(clamp(t / OUT) ** 1.35, 3.2); // heavy at first, then it runs
const hop = t => HOP * hump(span(t, IN, IN + .13)) + HOP * .35 * hump(span(t, IN + .13, IN + .21));

export const makeDrawers = (S, c) => {
  const add = document.getElementById('add'), links = c.$('.fronts'), page = document.documentElement;
  const all = [...add.querySelectorAll('.slot')].map((slot, i) => {
    const link = links.children[i], front = slot.querySelector('.front'), open = slot.classList.contains('open');
    return {
      slot, link, front, tray: slot.querySelector('.tray'), body: slot.querySelector('.body'), stand: slot.querySelector('.stand'), faces: [link.firstElementChild, front.firstElementChild],
      look: makePull(c.group, i), mark: makeMark(c.group, i < 2 ? link.querySelector('path').getAttribute('d') : undefined),
      // k: how far out it is, from 0 to 1. from: where it was when it started to move, t seconds ago. open: where it is going.
      // tall: how tall the inside is. high: how much of that has come out, in px. at: where the front is, in the held screen.
      k: +open, from: +open, t: 9, open, tall: 0, high: 0, at: 0, spot: { x: 0, y: 0, size: 0 },
      over: false, down: false, peek: new Spring(0, 300, 19), light: 0, aside: 0, moved: '',
    };
  });
  // hand: the front that has just been pressed, while the page scrolls with it. y, to: where it was on the screen, and where it will be.
  // held: the front that the mouse has taken. y: where it did that. high, open: how far out the drawer was then. by: how far the mouse has moved.
  // here: the real drawers are there. shown: seconds since the three began to show themselves. been: somebody has been down at the one that is out.
  let hand = null, held = null, here = null, shown = 9, arrived = false, been = false;
  const end = () => (S.still ? 0 : c.top + c.run); // where the page stops being held

  const arrive = on => { here = on; links.style.visibility = on ? 'hidden' : ''; add.classList.toggle('on', on); };
  const come = () => { scrollTo({ top: end(), behavior: 'instant' }); arrive(true); };
  const show = d => { d.high = Math.round(d.k * d.tall); d.tray.style.height = d.high + 'px'; d.slot.classList.toggle('out', d.high > 0); };
  // While the page scrolls along by itself, the browser must not try to hold it in place.
  const steer = d => { hand = { d, y: d.front.getBoundingClientRect().top, to: null }; page.style.overflowAnchor = 'none'; };
  const rest = () => { if (hand) { hand = null; page.style.overflowAnchor = ''; } };

  /* ---------- pressing one ---------- */
  links.addEventListener('click', e => {
    const d = all.find(d => d.link.contains(e.target)); if (!d || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault(); e.stopPropagation(); // The page doesn't have to go anywhere. It's the same drawer.
    come(); d.front.click(); if (e.detail === 0) d.front.focus({ preventScroll: true });
  });
  add.addEventListener('click', e => { const d = all.find(d => d.front.contains(e.target)); if (d && !held) steer(d); });
  // slots.js says which one opens, and which one shuts because of that. A page that holds still is drawn again once both have been told.
  add.addEventListener('slot', e => {
    const d = all.find(d => d.slot === e.target); d.open = e.detail.open; d.from = d.k; d.t = 0;
    if (S.still || !c.group.visible) { d.k = +d.open; d.t = 9; show(d); }
    if (S.redraw) requestAnimationFrame(S.redraw);
  });

  /* ---------- pulling one ---------- */
  const take = (d, e) => { if (e.pointerType === 'mouse' && !e.button && !S.still) held = { d, y: e.clientY, high: d.high + d.peek.x, open: d.open, by: 0, moves: false }; };
  addEventListener('pointermove', e => {
    if (!held) return; const { d, open } = held; held.by = e.clientY - held.y;
    if (held.moves || (open ? Math.abs(held.by) : held.by) < PULLS) return;
    held.moves = true; rest(); d.peek.x = d.peek.v = 0; add.classList.add('pulls');
    if (!here) come(); if (!open) d.front.click(); // It counts as open as soon as it moves, and you hear it.
  });
  const letGo = () => {
    if (!held) return; const { d, open, moves } = held; held = null; if (!moves) return;
    add.classList.remove('pulls'); d.from = d.k; d.t = 0;
    if ((open ? d.tall - d.high : d.high) > ENOUGH === open) d.front.click(); else steer(d); // Far enough in, or not far enough out: it shuts.
    const not = e => { e.stopPropagation(); e.preventDefault(); }; addEventListener('click', not, true); setTimeout(() => removeEventListener('click', not, true)); // The browser takes the end of a pull for a click.
  };
  for (const n of ['pointerup', 'pointercancel', 'blur']) addEventListener(n, letGo);
  links.addEventListener('dragstart', e => e.preventDefault()); // Otherwise the mouse pulls out the address of the link.

  for (const n of ['wheel', 'touchmove', 'keydown']) addEventListener(n, rest, { passive: true }); // Somebody scrolls by themselves.
  for (const d of all) for (const el of [d.link, d.front]) {
    el.addEventListener('pointerenter', e => {
      d.over = e.pointerType === 'mouse'; if (d.over && !d.open && !held && S.mouse.idle < .3) S.sound.ui('tok', { v: .13, k: 1.45 - .13 * all.indexOf(d) }); // The lower ones are bigger drawers, by the sound of it.
    });
    el.addEventListener('pointerleave', () => { d.over = d.down = false; });
    el.addEventListener('pointerdown', e => { d.down = true; take(d, e); }); for (const n of ['pointerup', 'pointercancel']) el.addEventListener(n, () => { d.down = false; });
    const focus = () => {
      d.over = el.matches(':focus-visible');
      // On short screens scrolling a link into view replaces it with its
      // real drawer. Give that button focus before the link disappears.
      if (d.over && el === d.link && innerHeight < 520) {
        come();
        d.front.focus({ preventScroll: true });
        d.front.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    };
    el.addEventListener('focus', focus);
    if (el === document.activeElement) focus(); // Tab can get here before the chapter is drawn.
    el.addEventListener('blur', () => { d.over = false; });
  }

  return {
    get open() { return all.some(d => d.open); },
    present() { shown = 0; },

    // Called after the page has got another size.
    measure() {
      c.h = Math.max(c.h, add.offsetTop + add.offsetHeight - c.el.offsetTop); // The chest is drawn for as long as any part of it is there.
      for (const d of all) {
        d.tall = d.body.offsetHeight; const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = d.stand; d.spot = { x: x + w / 2, y: d.tall - y - h / 2, size: w };
      }
    },
    fit(f) {
      const { v, tall, cell } = f;
      // The handle is in the middle, unless a name reaches that far. Then all three go to the right, as on a phone.
      const aside = tall || all.some(d => { const b = f.box(d.link), name = f.box(d.faces[0].firstElementChild); return name.x + name.w + 14 > b.x + b.w / 2 - Math.max(60, 5.75 * v); });
      for (const d of all) {
        const b = f.box(d.link), name = f.box(d.faces[0].firstElementChild), w = tall ? Math.max(46, 11.8 * v) : Math.max(120, 11.5 * v), h = Math.max(12, Math.round(b.h * .27 / cell) * cell);
        d.look.fit({ w: b.w, h: Math.round(b.h / cell) * cell }, { curve: Math.min(16, (tall ? 3.7 : 1.02) * v), label: name.x - b.x + name.w + (tall ? 8 : 26), cell, knob: { x: aside ? b.w / 2 - Math.max(16, 4.6 * v) - w / 2 : 0, y: 0, w, h } });
      }
    },

    // box: where the chat box is. eye: the middle of the screen. Both in px.
    follow(f, box, eye) {
      const { dt, still, tall } = f, shut = all.every(d => !d.open);
      // Focus may have just scrolled to a real drawer during this frame.
      // Use the new position, allowing for fractional chapter heights.
      const past = scrollY - end(), on = still || past > -1;
      if (on !== here) arrive(on);
      // Somebody goes back up to the box, so it shuts behind them. A link from elsewhere can also open one before anybody is here.
      been = !shut && (been || (on && past > 40)); if (been && !still && !hand && !held && (!on || (past < 40 && f.vel < -30))) { all.find(d => d.open).front.click(); rest(); }
      const now = f.enter > .97 && f.p < .02; if (now && !arrived) shown = 0; arrived = now || f.p > 0; shown = shut ? shown + dt : 9;
      const reach = REACH + (still || f.mouse.touch ? 0 : SWAY * f.mouse.nx);

      let shift = 0, under = box.y + box.h; // how far down everything has been pushed so far, and where the thing above it ends
      all.forEach((d, i) => {
        const b = f.box(d.link), gap = b.y - under, pulled = held?.moves && held.d === d; under = b.y + b.h;
        if (pulled) { d.k = clamp((held.high + held.by) / d.tall); d.t = 0; } else if (d.t < 2) {
          const before = d.t, [at, how] = STOPS[d.open ? 'out' : 'in']; d.t += dt; if (before < at && d.t >= at && (d.open || shut)) S.sound.ui('tok', how);
          d.k = d.open ? mix(d.from, 1, out(d.t)) : d.from * (1 - (shut ? clamp(d.t / IN) ** 1.8 : out(d.t)));
        }
        if (Math.round(d.k * d.tall) !== d.high) show(d); shift += d.high; d.at = b.y + shift;

        // What it does besides: it peeks out when you point at it, and goes in a little when it is out already. The others make way for one that is out.
        const from = SHOW.wait + i * SHOW.next, hello = still ? 0 : SHOW.px * hump(span(shown, from, from + SHOW.secs)) ** 1.3;
        const goal = still || pulled ? 0 : (d.over ? (d.open ? -2 * PRESS : PEEK) : 0) - (d.down ? PRESS : 0), peek = d.peek.to(goal, dt) + hello + (d.open || !shut ? 0 : hop(d.t)), near = clamp(peek / PEEK), lit = Math.max(+d.open, near), aside = +(!shut && !d.open);
        d.light = still ? lit : damp(d.light, lit, 12, dt); d.aside = still ? aside : damp(d.aside, aside, 12, dt);

        const big = 1 + .034 * d.k + .012 * near * (1 - d.k) - .014 * d.aside, up = d.k * d.k, { spot, mark } = d;
        d.look.pose({ x: b.cx, y: b.cy + shift + peek, top: b.y + shift - d.high - gap * clamp((d.high + peek) / 8), big, tip: .3 * d.k + .09 * near * (1 - d.k), z: 60 * d.k + 26 * near, reach, lit: d.light, flow: d.k, under: clamp((all[i - 1]?.high ?? 0) / 60) }, eye, S.D, f.y0 - f.scroll);
        mark.g.visible = d.k > .02;
        if (mark.g.visible) mark.pose({ x: b.x + spot.x, y: d.at - spot.y + (1 - up) * spot.size, size: spot.size, z: -200, turn: (1 - up) * -2.6 + f.mouse.nx * .3 - .25, back: -.1, edge: b.cy + shift + peek }, eye, S.D);

        // The words on the front go where it goes. So do those of the other one, which isn't there yet, or not any more.
        const moved = `${peek.toFixed(1)} ${big.toFixed(4)} ${shift}`; if (moved === d.moved) return; d.moved = moved;
        d.faces.forEach((el, real) => { el.style.transform = `translateY(${(peek + (real ? 0 : shift)).toFixed(1)}px) scale(${big.toFixed(4)})`; });
      });

      // The page scrolls along. The top of what has come out has to stay below the header. If there is room for all of it, the front stays on the screen.
      if (!hand) return;
      const { d, y } = hand; hand.to ??= d.open ? Math.max(Math.min(y, f.vh - d.front.offsetHeight - 24), (tall ? 68 : 104) + d.tall) : y;
      const goal = Math.round(Math.max(end(), (still ? c.top : end()) + d.at - mix(y, hand.to, still ? 1 : out(d.t))));
      if (goal !== Math.round(f.scroll)) { scrollTo({ top: goal, behavior: 'instant' }); c.group.position.y += goal - f.scroll; }
      if (d.t > .7) rest();
    },
  };
};
