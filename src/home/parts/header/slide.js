// How the drawer moves: it is pulled out, or pushed shut, or somebody holds the pull and moves it by hand. Lengths are in px, times in ms.
import { clamp, easeIn, easeOut, mix } from '../../engine/ease.js';

// Pulled out, a drawer takes three frames to get going, and then it glides.
const OUT = 420, glide = k => (1 - (1 + 7.5 * k) * Math.exp(-7.5 * k)) / .9953;
// Pushed shut, it gathers speed, hits the end, gives 3px and is still.
const HIT = 260, GIVE = 90;
const slam = deep => k => {
  const t = k * (HIT + GIVE);
  return t < HIT ? easeIn(t / HIT, 1.7) : 1 + 3 / deep * Math.sin(Math.PI * (t - HIT) / GIVE);
};

// show(y) puts the drawer in its place. frame(ms, kick) moves what is in it and returns whether that goes on: kick is how much the speed of the
// drawer changed since the last frame, in drawers per second. rest() is called when everything has stopped.
export const makeSlide = ({ still, show, frame, rest }) => {
  // y is how far the drawer is out, and `deep` how far it goes. `move` is a slide on its way, `hand` is somebody who holds the pull.
  let y = 0, deep = 0, speed = 0, move = null, hand = null, running = false, last = 0;

  const advance = ms => {
    // Pulled past its end, the drawer gives a little.
    if (hand) y = hand.y > deep ? deep + 26 * (1 - Math.exp((deep - hand.y) / 80)) : Math.max(0, hand.y);
    if (!move) return;
    move.t += ms;
    const k = clamp(move.t / move.ms);
    y = mix(move.from, move.to, move.ease(k));
    if (k === 1) move = null;
  };
  // Everything counts its own time, and no more than 50 ms per frame. So a long frame delays the drawer a little, and never makes it jump.
  const tick = now => {
    const ms = clamp(now - last, 1, 50), was = y, before = speed;
    last = now;
    advance(ms);
    show(y);
    speed = (y - was) / ms * 1000;
    const goesOn = frame(ms, (speed - before) / deep);
    running = Boolean(goesOn || move || hand);
    if (running) { requestAnimationFrame(tick); return; }
    speed = 0;
    rest();
  };
  const wake = () => {
    if (running || still) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(tick);
  };
  const go = (to, ms, ease) => {
    if (still) { y = to; show(y); rest(); return; }
    move = { from: y, to, ms, ease, t: 0 };
    wake();
  };

  return {
    wake,
    moving: () => Boolean(move),
    out() { go(deep, OUT, glide); },
    shut() { hand = null; go(0, HIT + GIVE, slam(deep)); },
    // The tray has another depth. An open drawer goes there at once, also when it was still on its way.
    size(px, open) {
      deep = px;
      if (open) { move = null; y = deep; show(y); }
    },
    // The three things a hand does with the pull. `at` is where it is in the window.
    take(at) { hand = { grab: at - y, y, far: 0 }; move = null; wake(); },
    drag(at) {
      if (!hand) return;
      hand.y = at - hand.grab;
      hand.far = Math.max(hand.far, Math.abs(hand.y - deep));
      if (still) { advance(0); show(y); }
    },
    // Returns whether the drawer has to shut: the pull was only pressed, or pushed far enough, or fast enough. If not, it goes all the way out again.
    drop() {
      if (!hand) return false;
      const shut = hand.far < 5 || y < deep * .7 || speed < -700;
      hand = null;
      if (!shut) go(deep, 260, easeOut);
      return shut;
    },
  };
};
