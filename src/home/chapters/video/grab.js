// Move the frame. The finished clip can be dragged sideways like a profile picture, and there is the co-host, still asleep. Let go and it springs back.
// The tool can do this too: when it follows the wrong one, you move the frame. A tap plays the clip, as people expect from a video.
import { Spring, clamp, damp, smooth, span } from '../../engine/ease.js';

// From here on the sleeping face is in the picture. Before that there is only a sleeve and a mug in it.
export const COHOST_SEEN = .8;
// Nobody can know that this picture moves, least of all without a mouse. So once, when the finished clip has been lying there for a moment, the frame comes back
// by itself, pulls the picture over to the one who is asleep, holds it there long enough to read, and lets go. In seconds.
const HINT = { frame: 1, pull: [1.4, 2.2], drop: 3.5 };

export const makeGrab = (S, c, onTap) => {
  const el = c.$('.grab'), input = el.querySelector('input'), spring = new Spring(0, 95, 12), touch = matchMedia('(hover:none)').matches;
  // at: 0 on the host, 1 on the co-host. near: someone points at it, holds it or uses the keys, or the hint is on.
  const g = { el, at: 0, near: false };
  let want = 0, down = false, held = false, from = 0, start = 0, began = 0, over = false, keys = false;
  const wake = () => S.redraw?.();

  // A press can be a tap, or a thumb that scrolls on. It holds the picture only when it moves sideways.
  el.addEventListener('pointerdown', e => {
    if (e.button) return;
    down = true; start = e.clientX; began = e.timeStamp; el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', e => {
    if (!down || (!held && Math.abs(e.clientX - start) < 8)) return;
    if (!held) { held = true; from = spring.x; start = e.clientX; }
    // Two thirds of the clip's width are enough to get all the way to the other one.
    want = clamp(from + (e.clientX - start) / (el.offsetWidth * .66), -.12, 1); wake();
  });
  el.addEventListener('pointerup', e => { if (down && !held && e.timeStamp - began < 300) onTap(); });
  // A click on a label puts the focus on what is in it. Then the arrow keys would move the frame, and people who just played the clip want to scroll on.
  el.addEventListener('click', e => e.preventDefault());
  const drop = () => { if (held) { want = 0; wake(); } down = held = false; };
  for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(n, drop);
  el.addEventListener('pointerenter', e => { over = e.pointerType === 'mouse'; wake(); });
  el.addEventListener('pointerleave', () => { over = false; wake(); });

  // The same thing for the arrow keys. It stays where they put it until they move on.
  const say = () => input.setAttribute('aria-valuetext', want >= COHOST_SEEN ? 'On the co-host. That one’s asleep.' : want > .35 ? 'Between the two' : 'On the host');
  input.addEventListener('focus', () => { keys = input.matches(':focus-visible'); wake(); });
  input.addEventListener('input', () => { want = input.value / 100; keys = true; say(); wake(); });
  input.addEventListener('blur', () => { keys = false; want = 0; input.value = 0; say(); wake(); });

  // rest: how long nobody has scrolled. shown: the hint has been given, or they found it without one.
  let rest = 0, was = 0, shown = false;
  // ready: the clip is finished, and nobody is playing it.
  g.step = (f, ready) => {
    rest = ready && Math.abs(f.s - was) < .0002 ? rest + f.dt : 0; was = f.s;
    const found = over || keys || held, waiting = !shown && !f.still, pulled = waiting && !found && rest > HINT.pull[0] && rest < HINT.drop;
    if (waiting && !held) want = pulled ? smooth(span(rest, ...HINT.pull)) : input.value / 100;
    shown ||= found || rest > HINT.drop;
    // It follows a hand, or the hint. Without them it swings.
    if (f.still) spring.x = want;
    else if (held || pulled) { spring.x = damp(spring.x, want, 20, f.dt); spring.v = 0; }
    else spring.to(want, f.dt);
    if (Math.abs(spring.x - want) < .0005 && Math.abs(spring.v) < .001) spring.x = want;
    g.at = spring.x;
    // The frame stays until the picture is back in its place. A finger can't point at things to find out what they do, so there it stays for good.
    g.near = found || spring.x !== want || (waiting && rest > HINT.frame) || (touch && shown && ready);
  };
  return g;
};
