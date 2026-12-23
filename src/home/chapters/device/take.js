// "Go on, try to pull the photo out." Pull at it and it comes along a little, tied to its screen, and snaps back. The line that invites you changes every time.
import { under } from './plane.js';
import { Spring, clamp, damp } from './small.js';

const FOLLOW = 34, FLY = 14; // how closely the photo follows a hand, and how quickly it goes out by itself (rates for damp)
const SNAP = [620, 17]; // the spring that takes it home: how strong it is, and how much it is held back
const SLIPS = 2.8; // pull this many times further than it can stretch, and it slips out of your fingers
const TAP = 5; // px: a press that moved less than this was a tap
const GOES = .14, COMES = .26; // seconds for a line to go, and for the next one to come

// photo: the part of the page that lies over the photo and takes the pointer. where: gives back where the glass is right now, see plane.js.
export const makeTake = (S, { photo, button, knock, where }) => {
  const lines = [...button.querySelectorAll('.line')], x = new Spring(0, ...SNAP), y = new Spring(0, ...SNAP);
  const me = {
    canPull: false, // the machine stands still, so the photo can be pulled at (never with reduced motion)
    away: false, // the photo is off its screen
    grab: { u: .5, v: .5 }, // the point being held, 0 to 1 both ways
    dx: 0, dy: 0, // how far that point has come, in px
    lift: 0, // 0 to 1: the photo comes up a little to meet the pointer
  };
  let held = null; // the pointer, from the moment it took hold
  let trip = null; // the photo is out by itself, or on its way home
  let ax = 1, ay = 0; // the direction it was pulled in
  let reach = 100, over = false, teased = false, tries = 0;

  /* ---------- the line ---------- */
  // The old line goes first, and only then does the next one come. So there is never more than one, however fast somebody pulls.
  const shown = lines.map((line, i) => (i ? 0 : 1));
  const show = (i, k) => {
    shown[i] = clamp(k);
    S.dissolve(lines[i], shown[i]);
  };
  const settle = () => lines.forEach((line, i) => show(i, i === tries ? 1 : 0));
  const turn = dt => {
    const old = shown.findIndex((k, i) => k > 0 && i !== tries);
    if (old >= 0) show(old, shown[old] - dt / GOES);
    else if (shown[tries] < 1) show(tries, shown[tries] + dt / COMES);
  };
  const next = () => {
    tries = Math.min(tries + 1, lines.length - 1);
    S.tell(lines[tries].textContent);
    if (S.still) settle();
  };
  settle();

  /* ---------- out, and home again ---------- */
  // The photo comes `far` px out, stays there for `left` seconds and then goes home. `counts`: was it a try?
  const jump = (u, v, toX, toY, far, left, counts) => {
    if (!me.canPull || held || trip) return;
    me.grab = { u, v };
    ax = toX; ay = toY;
    trip = { far, left, counts };
  };
  // For a tap, a click and the keyboard: the photo jumps off its screen, up and to the right.
  const leap = () => {
    if (S.still) next();
    else jump(.62, .45, .66, -.75, Math.max(48, reach * .62), .3, true);
  };
  // Once per visit a corner comes loose without anybody touching it. That shows what there is to take.
  me.tease = () => {
    if (teased || tries || !me.canPull || held || trip) return;
    teased = true;
    jump(.97, .05, .75, -.66, reach * .24, .14, false);
  };

  /* ---------- a hand ---------- */
  const drop = () => {
    held = null;
    photo.classList.remove('held');
  };
  const letGo = () => {
    const { far } = held;
    drop();
    if (far < TAP) leap();
    else trip = { far, left: 0, counts: true };
  };
  // Only one finger at a time can hold it. A second one is not listened to.
  const holds = e => held?.id === e.pointerId;
  photo.addEventListener('pointerdown', e => {
    if (!me.canPull || held || e.button || !e.isPrimary) return;
    trip = null;
    held = { id: e.pointerId, x: e.clientX, y: e.clientY, nowX: e.clientX, nowY: e.clientY, far: 0 };
    const [u, v] = under(where(), e.clientX, e.clientY);
    me.grab = { u: clamp(u), v: clamp(v) };
    photo.setPointerCapture(e.pointerId);
    photo.classList.add('held');
  });
  photo.addEventListener('pointermove', e => { if (holds(e)) { held.nowX = e.clientX; held.nowY = e.clientY; } });
  for (const name of ['pointerup', 'lostpointercapture']) photo.addEventListener(name, e => { if (holds(e)) letGo(); });
  // The finger turned out to be scrolling the page. That doesn't count as a try, but the photo gives a tug.
  photo.addEventListener('pointercancel', e => {
    if (!holds(e)) return;
    if (held.far > TAP) trip = { far: reach * .5, left: .16, counts: false };
    drop();
  });
  photo.addEventListener('dragstart', e => e.preventDefault());
  // The right button, or a long press, asks for the picture's menu, and that would let you save it. It is a try like any other.
  photo.addEventListener('contextmenu', e => {
    if (!me.canPull) return;
    e.preventDefault();
    leap();
  });
  button.addEventListener('click', leap);
  // Point at the photo, or at the line that talks about it, and the photo comes up a little.
  for (const el of [photo, button]) {
    el.addEventListener('pointerenter', () => { over = true; });
    el.addEventListener('pointerleave', () => { over = false; });
  }
  button.addEventListener('focus', () => { over = button.matches(':focus-visible'); });
  button.addEventListener('blur', () => { over = false; });

  /* ---------- every frame ---------- */
  const moveTo = (toX, toY, rate, dt) => {
    x.x = damp(x.x, toX, rate, dt); y.x = damp(y.x, toY, rate, dt);
    x.v = y.v = 0;
  };
  // At first it follows the hand, then it holds back more and more.
  const follow = dt => {
    const dx = held.nowX - held.x, dy = held.nowY - held.y, d = Math.hypot(dx, dy), far = reach * (1 - Math.exp(-d / reach));
    held.far = Math.max(held.far, d);
    if (d > .5) { ax = dx / d; ay = dy / d; }
    moveTo(ax * far, ay * far, FOLLOW, dt);
    if (d > reach * SLIPS) letGo();
  };
  const goHome = dt => {
    x.to(0, dt); y.to(0, dt);
    if (!trip || x.x * ax + y.x * ay > 0) return;
    // It passes its own place for the first time: the machine takes the knock and the line changes, unless nobody pulled.
    const { far, counts } = trip, hard = clamp(far / reach, .35, 1);
    trip = null;
    if (!counts) return;
    knock.hit(hard, ay < 0 ? 1 : -.7, .2 + .5 * hard, .92);
    next();
  };

  // `far` is about as far as the photo will come, in px.
  me.step = (dt, far) => {
    reach = far;
    if (held && !me.canPull) letGo();
    if (held) follow(dt);
    else if (trip?.left > 0) {
      trip.left -= dt;
      moveTo(ax * trip.far, ay * trip.far, FLY, dt);
    } else goHome(dt);
    me.away = !!held || !!trip || Math.abs(x.x) + Math.abs(y.x) > .35 || Math.abs(x.v) + Math.abs(y.v) > 12;
    if (!me.away) x.x = y.x = x.v = y.v = 0;
    me.dx = x.x; me.dy = y.x;
    me.lift = damp(me.lift, me.canPull && (over || held) ? 1 : 0, 14, dt);
    if (me.lift < .01) me.lift = 0;
    turn(dt);
  };
  // Somebody who comes back later starts from the first line.
  me.reset = () => {
    if (held) drop();
    trip = null; teased = false; tries = 0;
    x.x = y.x = x.v = y.v = 0;
    settle();
  };
  return me;
};
