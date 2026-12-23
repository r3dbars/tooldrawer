// How far the scene is, in seconds. Scrolling starts it as soon as the page holds still, and scrolling back past that point undoes it.
// In between it plays by itself, because half a head or an empty bubble looks broken. The faster you scroll the faster it plays,
// so that somebody who is only passing through meets him too.
import { clamp, hump, span } from '../../engine/ease.js';

// What happens when. At END he is up and has said everything, and nothing moves by itself any more.
export const SEND = [0, .12], OPEN = [.12, .48], POP = [.32, .72]; // the button goes in, the drawer opens, he comes up
export const JUMP = [.32, .46], LAND = [.6, .72];                  // he pushes himself up from the box, and lands
export const GROW = [.6, .69, .78], HELLO = [.8, .9], LETTER = [.84, 1], END = 1; // the bubble grows in three steps, and the words come

const READ = .5;      // seconds to read the question before it is sent
const START = 4;      // it starts this many px into the held part
const HURRY = 250;    // px a second. Above that it plays faster, in step with the scrolling …
const FASTEST = 2.6;  // … up to this many times as fast. More than that is a flash and no longer somebody popping up.
const UNDO = 2.4;     // how fast it goes back

export const makeScene = (S, c) => {
  let t = -READ, pressed = false, waiting = 0, y = 0;
  return {
    // Somebody pressed send. False if he is already up.
    play() {
      if (t >= POP[1]) return false;
      pressed = true;
      t = Math.max(t, 0);
      return true;
    },

    // Somebody came here with the Tab key. What they are on has to be visible at once.
    finish() {
      pressed = true;
      t = END;
    },

    // asked: is the whole question on the screen?
    step(f, asked) {
      const begun = f.scroll > c.top + START, away = f.enter < .02 || f.leave > .98, jumped = Math.abs(f.scroll - y) > S.vh;
      if (begun || away) pressed = false;
      const goal = begun || pressed ? END : asked ? 0 : -READ;
      if (f.still) t = END;
      else if (jumped) t = goal;
      else t += clamp(goal - t, -UNDO * f.dt, clamp(Math.abs(f.vel) / HURRY, 1, FASTEST) * f.dt);
      waiting = t === 0 && f.scroll === y ? waiting + f.dt : 0;
      y = f.scroll;
      return t;
    },

    // Nobody scrolls and nobody presses send, so he knocks: twice, after two seconds, and again every seven seconds.
    knock() {
      const s = (waiting + 5) % 7;
      return hump(span(s, 0, .1)) + hump(span(s, .2, .3));
    },
  };
};
