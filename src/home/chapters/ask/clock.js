// Turns scrolling into the film's own time. Normally the two are the same. But stop scrolling half way through something and it finishes:
// the request gets written, sent and answered. Then the film waits, and after a few seconds it goes on to the next one.
// Nobody has to scroll through what has already played by itself: the page is held for that much less.
import { clamp, damp } from '../../engine/ease.js';
import { PLAYS, RESTS } from './film.js';

// Seconds without scrolling: before it finishes something, before it starts on the empty box, and before it leaves an answer.
const FINISH = .25, BEGIN = .4, NEXT = 3;

// Where the film may rest next, or 0 if it already does. on: leave this rest and go to the one after it.
const rest = (q, on) => {
  const i = RESTS.findIndex(([, to]) => q < to - 1e-6), [from] = RESTS[i];
  if (q < from - 1e-6) return from;
  return on && i + 1 < RESTS.length ? RESTS[i + 1][0] : 0;
};
// How fast it plays at q.
const speed = q => {
  let from = 0;
  for (const [to, secs] of PLAYS) { if (q < to) return (to - from) / secs; from = to; }
  return 0;
};

// whole: for how many screens the page is held at first.
export const createClock = whole => {
  // y: how far into the held part the page is, in px. y0, q0: a place in the page, and the place in the film that belongs to it.
  // goal: where it is playing to, or 0. hurry: how many times as fast as usual. idle: seconds without scrolling. seen: where the page was then.
  let y = 0, y0 = 0, q0 = 0, goal = 0, hurry = 1, idle = 0, seen = 0;
  let high = 0, screen = 0, long = 0; // In px: the held part, one screen, and the whole film.

  const clock = {
    hold: whole, // for how many screens the page has to be held now

    // Returns q. busy: somebody is using the box, so it waits. near: the pointer is on it, so it doesn't start on something new.
    step({ c, s, p, scroll, enter, dt }, busy, near) {
      const now = c.run + c.vh;
      if (now !== high) { // The page has another size, because of the window or because of us.
        const was = screen; high = now; screen = high / (1 + clock.hold); long = screen * (1 + whole) - c.vh;
        if (was) { y *= screen / was; y0 *= screen / was; }
      }
      const to = clamp(scroll - c.top, 0, c.run), before = y, jumped = Math.abs(to - y) > .6 * screen;
      y = jumped || s === p ? to : damp(y, to, 11, dt);
      idle = Math.abs(scroll - seen) < .5 && !busy ? idle + dt : 0; seen = scroll;
      if (jumped) { y0 = y; q0 = y / c.run; goal = 0; }

      // At the top, and coming in or going out: back to the beginning.
      if (!y && (jumped || enter < .75)) {
        y0 = goal = 0; q0 = q0 < .001 ? 0 : damp(q0, 0, 7, dt); if (!q0) clock.hold = whole;
        return q0;
      }
      // Further down, the rest of the film fills the rest of the held part. Further up, it runs back at the usual speed.
      const q = y < y0 ? Math.max(0, q0 - (y0 - y) / long) : q0 + (y - y0) * (1 - q0) / Math.max(1, c.run - y0), moved = y - before;
      if (goal && (moved < -.5 || moved > 5)) goal = idle = 0; // Somebody scrolls on.
      if (goal && q >= goal) { goal = idle = 0; clock.hold = (y + (1 - q) * long + c.vh) / screen - 1; }
      if (!goal && idle > FINISH) { goal = rest(q, !near && idle > (q < RESTS[0][1] ? BEGIN : NEXT)); hurry = 1; }
      if (!goal) return q;
      y0 = y; q0 = Math.min(goal, q + speed(q) * hurry * dt); return q0;
    },

    // Somebody pressed send at q: play now, up to the answer.
    play(q) { goal = rest(q, true); hurry = 2.2; },
  };
  return clock;
};
