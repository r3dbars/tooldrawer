// The clock of the film that runs by itself. It starts as soon as the chapter stands still, rests at "Hear it." and starts again.
// Whoever leaves, or presses something, finds it finished.
import { TYPING } from './film.js';

const HERE = .9, GONE = .74;    // it starts when this much of the chapter has slid in, and is finished at once when less than that is left
const SLOW = 30, STOOD = .25;   // between the two it starts for somebody who stops there: the page has moved slower than so many px a second, for so many seconds
const LEFT = .15;               // it is also finished at once when this much of the chapter has slid out at the top
const UNSEEN = .15;             // below this nothing of the film can be seen, so it goes back to the beginning
const START = -.75;             // an empty page and a blinking caret come first, in seconds
const REST = 5.5;               // how long "Hear it." stands there
const SOONER = 6, FASTER = 1.4; // for somebody who scrolls on, the wait for the first word is so many times shorter and the film so many times as fast. Any faster and nobody could read it.
export const CLEAR = [-1.35, -.95]; // before it starts again the typed lines dissolve: from when to when

export const makeClock = () => {
  // `T` is the time in the film. `fresh`: nobody has seen the chapter for a while, so everything is simply there, without flying. `runs`: the film may run, so the megaphone has to be out.
  const me = { T: START, fresh: true, runs: false }; let done = false, s = 0, seen = -9, stood = 0;

  // `busy`: somebody is about to press something, so it doesn't start again under their hand. `taken`: somebody has pressed something, so it stays finished until they come back.
  me.step = (f, { busy, taken }) => {
    const { dt, enter } = f, onward = f.s > s; s = f.s; me.fresh = f.t - seen > .5 || enter < UNSEEN; seen = f.t;
    if (me.fresh) { me.T = START; done = false; } if (taken) done = true;
    stood = Math.abs(f.vel) < SLOW ? stood + dt : 0; me.runs = enter > GONE && (me.runs || enter >= HERE || stood > STOOD);

    if (f.still || done || f.leave > LEFT || (me.T !== START && enter < GONE)) me.T = TYPING.over;
    else if (!me.runs) return;
    else if (me.T < TYPING.over) me.T = Math.min(TYPING.over, me.T + dt * (!onward ? 1 : me.T < 0 ? SOONER : FASTER));
    else { me.T += dt; if (busy) me.T = Math.min(me.T, TYPING.over + REST - 1.5); if (me.T > TYPING.over + REST) me.T = CLEAR[0]; }
  };
  return me;
};
