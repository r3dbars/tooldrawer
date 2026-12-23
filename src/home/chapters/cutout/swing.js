// How the headphones move once they hang on the headline. They swing when they are pushed, come off when they are pulled,
// and fly back to their hook when they are let go. Everything is in px and radians, measured from the hook: x right, y down, a clockwise.
import { Spring, clamp, damp, smooth } from '../../engine/ease.js';

const WEIGHT = 19;                                        // how hard they want to hang straight down
const FASTEST = 2.1;                                      // rad per second at the lowest point, which is 27 degrees to each side
const SAG = .022;                                         // how far the line sinks under them, as a share of the photo

// low: how far their weight is below the hook, as a share of the photo. still: reduced motion, so no springs and no flying.
export const makeSwing = ({ still, onHook, onPull }) => {
  // at: where they are. y: how far they are from where they would hang. line: how far down the headline is under them.
  const at = { x: 0, y: 0, a: 0 }, v = { x: 0, y: 0, a: 0 }, line = new Spring(0, 300, 7);
  let y = 0, hooked = true, grip = null, lastX = 0, speed = 0, wide = 1, from = 0;

  // However often they are pushed, they never swing further than FASTEST takes them.
  const push = by => {
    const most = Math.sqrt(Math.max(0, FASTEST ** 2 - WEIGHT * at.a ** 2));
    v.a = clamp(v.a + by, -most, most);
  };
  // Something moves past by dx px, y below the hook. The lower it touches them, the more they swing.
  const brush = (dx, y) => { if (hooked && !still) push(-dx * Math.max(0, y) / (wide * wide) * 7); };
  // They come down on the line of type: it gives, and they swing.
  const land = () => { if (!still) { push(.55); line.v += wide * .42; } };
  // Takes hold at a point, given in px from the hook.
  const grab = (px, py) => {
    const c = Math.cos(-at.a), s = Math.sin(-at.a), dx = px - at.x, dy = py - at.y;
    grip = { x: dx * c - dy * s, y: dx * s + dy * c };
    lastX = px;
    speed = 0;
  };
  const drop = () => {
    grip = null;
    from = at.x;
    if (still) { at.x = at.a = 0; hooked = true; }
  };

  // What they are drawn to: a place, with how hard and how much it brakes them, and an angle with the same two.
  const to = { x: 0, y: 0, hard: 0, brake: 0, a: 0, turn: 0, slow: 0 };
  const hanging = lean => Object.assign(to, { x: 0, y: 0, hard: 260, brake: 25, a: lean, turn: WEIGHT, slow: 1.5 });
  // Held, but still on the hook: they follow the hand round it, and only give a little when they are pulled away from it.
  // Returns how far the hand is from where it would be if it only turned them, and how far down it pulls the line.
  const held = (px, py) => {
    const up = py - line.x, a = clamp(Math.atan2(grip.x, grip.y) - Math.atan2(px, Math.max(up, Math.hypot(grip.x, grip.y) * .2)), -.7, .7);
    const dx = px - grip.x * Math.cos(a) + grip.y * Math.sin(a), dy = up - grip.x * Math.sin(a) - grip.y * Math.cos(a);
    Object.assign(to, { x: dx * .22, y: dy * .1, hard: 260, brake: 25, a, turn: 160, slow: 22 });
    return { away: Math.hypot(dx, dy), pull: Math.max(0, dy * .2) };
  };
  // In the hand: the heavy end hangs down, and trails behind.
  const carried = (px, py, w, low) => Object.assign(to, {
    x: px - grip.x * Math.cos(at.a) + grip.y * Math.sin(at.a), y: py - grip.x * Math.sin(at.a) - grip.y * Math.cos(at.a), hard: 900, brake: 52,
    a: clamp(Math.atan2(-grip.x, w * low - grip.y) * .4, -.45, .45) + clamp(speed * .0004, -.35, .35), turn: 46, slow: 7,
  });
  // On the way home they come in from above, the only way onto a hook.
  const flying = (w, lean) => Object.assign(to, { x: 0, y: -w * .1 * smooth(Math.abs(at.x) / (w * .22)), hard: 95, brake: 14.5, a: lean, turn: 40, slow: 7 });
  // The further they have flown, the more they swing.
  const hookOn = w => {
    hooked = true;
    y -= line.x;
    v.a = (from < 0 ? -1 : 1) * clamp(Math.abs(from) / w * 3, 1, FASTEST);
    line.v += clamp(Math.abs(v.y), w * .15, w * .42);
    onHook();
  };

  // w is the width of the photo, (px, py) is the pointer. lean: how they hang because the page is moving. loaded: is their weight on the line yet?
  const step = (dt, w, low, px, py, lean, loaded) => {
    wide = w;
    const weight = () => hooked && loaded ? SAG * w : 0;
    if (still) {
      if (grip) { at.x = px - grip.x; at.y = py - grip.y; hooked = false; }
      line.x = weight();
      if (hooked) at.y = line.x;
      return at;
    }
    if (grip) { speed = damp(speed, (px - lastX) / Math.max(dt, .001), 12, dt); lastX = px; }
    const n = Math.max(1, Math.ceil(dt / .006)), h = dt / n;
    let pull = 0;
    for (let i = 0; i < n; i++) {
      if (grip && hooked) {
        const hand = held(px, py);
        pull = hand.pull;
        if (hand.away > w * .07) { hooked = false; y += line.x; onPull(); }
      } else if (grip) carried(px, py, w, low);
      else if (!hooked) {
        flying(w, lean);
        if (Math.hypot(at.x, y) < w * .022) hookOn(w);
      } else hanging(lean);
      v.x += ((to.x - at.x) * to.hard - v.x * to.brake) * h;
      v.y += ((to.y - y) * to.hard - v.y * to.brake) * h;
      v.a += ((to.a - at.a) * to.turn - v.a * to.slow) * h;
      at.x += v.x * h;
      y += v.y * h;
      at.a += v.a * h;
    }
    line.to(weight() + pull, dt);
    at.y = y + (hooked ? line.x : 0);
    return at;
  };

  return {
    at, push, brush, land, grab, drop, step,
    get sag() { return line.x; },
    get off() { return !hooked; },
    get way() { return v.a > 0 ? 1 : -1; },               // which way they are swinging right now
  };
};
