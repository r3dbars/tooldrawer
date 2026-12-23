// What a click on the name does: it leans back, the drawer opens, five tools come out one after another into a row, go back in, and the drawer shuts.
// The same manners as the film: nothing shakes, nothing flies at you, every move eases out.
// It is a pure function of time, so any frame can be revisited and tested.
import { easeInOut, easeOut, smooth, span } from '../../engine/ease.js';

export const SHOW = { knock: 0, push: .05, open: .3, openLen: .95, burst: .7, step: .2, rise: 1.4, dive: 3.7, diveStep: .1, diveLen: .8, slam: 4.85, slamLen: .45, settle: 5.35, flat: 6.2 };
const ORDER = [4, 3, 2, 1, 0]; // the one with the longest way leaves first and comes home last, so that they never cross

export const show = t => {
  const q = SHOW, len = (a, d) => span(t, a, a + d);
  const push = smooth(len(q.push, .9)), end = smooth(len(q.settle, .85)), k = push * (1 - end);
  const open = easeInOut(len(q.open, q.openLen)) * (1 - easeInOut(len(q.slam, q.slamLen)));
  const hit = t - q.slam - q.slamLen, bump = hit > 0 ? Math.exp(-9 * hit) * Math.sin(hit * 38) : 0;
  return {
    rx: .25 * k + bump * .02, ry: .25 * k, rz: 0, zoom: 1 - .03 * k, aim: 0,
    open, flat: 1 - k, bump, still: t < q.knock || t >= q.flat,
    hop: () => 0,
    tool: i => { const o = ORDER.indexOf(i), a = len(q.burst + o * q.step, q.rise), b = len(q.dive + (4 - o) * q.diveStep, q.diveLen); return { k: easeOut(a, 2.2) * (1 - smooth(b)), on: a > 0 && b < 1, spin: (1 - easeOut(a, 2.2)) * -1.6 + smooth(b) * 1.6 }; },
  };
};

// The same times, as sound.
export const showScore = () => {
  const q = SHOW, e = [], at = (t, f) => e.push([t - q.knock, f]);
  at(0, (k, w) => k.tok(w, .6, -.4, 1));
  at(q.open, (k, w) => k.slide(w, q.openLen, 5, -.3));
  [587.33, 739.99, 880, 987.77, 1174.66].forEach((f, i) => at(q.burst + i * q.step + .06, (k, w) => k.mallet(w, f / 2, .13, .6 - i * .3, 1.2)));
  at(q.slam, (k, w) => k.slide(w, q.slamLen, 5, -.35, -1));
  at(q.slam + q.slamLen - .02, (k, w) => { k.tok(w, 1.1, -.35, .78); k.tone(w, 92, 46, .4, .3, { drop: .15, pan: -.15 }); });
  at(q.flat - .15, (k, w) => { k.mallet(w, 293.66, .1, -.1, 1.8); k.mallet(w + .05, 440, .08, .1, 1.8); });
  return e;
};
