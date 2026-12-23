// One sweep for each stroke, moving across with the brush. When it comes back along the bars they ring, one after the other, and it lies down with a small knock.
// While he talks there is only the one stroke that takes the noise off his voice.
import { clamp, mix } from '../../engine/ease.js';
import { BACK, LANDS } from './ending.js';

const BARS = 7, NOTES = 5; // how many of the bars ring, and the lowest note, in the engine's scale

export const makeSounds = S => {
  let q = 0, brush = 0, after = 0, strokes = 0, hand = false, run = '', start = 0, played = false;
  const swish = (v, x, to) => S.sound.ui('sweep', { v, pan: clamp(x * 1.4 - .7, -.7, .7), to: clamp(to * 1.4 - .7, -.7, .7) });
  // Once in every movement that goes on in one direction, as soon as it is clear that it is one.
  const moving = (name, was, now, far, sound) => { if (now === was) return; if (name !== run) { run = name; start = was; played = false; } if (!played && Math.abs(now - start) > far) { played = true; sound(); } };

  // x: where the stroke is, 0 to 1 across the screen. byHand: is there a hand on the brush? The scroll only sounds forward, a hand both ways.
  return (at, x, byHand) => {
    if (at.strokes !== strokes) at.right ? swish(.5, at.brush, .9) : swish(.5, 1 - at.brush, .1);
    else if (!S.sound.talking) {
      const stroke = Math.floor(at.sweep / 2);
      // When somebody takes it or lets go, or when it is somewhere else all of a sudden, a new movement begins.
      if (byHand !== hand || Math.max(Math.abs(at.sweep - q), Math.abs(at.brush - brush)) > .5) run = '';
      else if (byHand) { const on = at.brush > brush; moving('hand' + on, brush, at.brush, .06, () => swish(.4, x, x + (on === at.right ? .4 : -.4))); }
      else if (!at.mine && at.sweep > q && at.sweep >= 0 && at.sweep - stroke * 2 <= 1) moving('film' + stroke, q, at.sweep, .05, () => swish(stroke === 2 ? .55 : .4, x, x + (stroke === 1 ? .6 : -.6)));
      if (at.after > after && at.after - after < .3) {
        for (let i = 0; i < BARS; i++) { const t = mix(...BACK, .2 + i / (BARS - 1) * .6); if (after < t && at.after >= t) S.sound.ui('note', { n: NOTES + i, v: .05, pan: i / (BARS - 1) - .5 }); }
        if (after < LANDS && at.after >= LANDS) S.sound.ui('tok', { v: .24, pan: .5, k: 1.3 });
      }
    }
    ({ sweep: q, brush, after, strokes } = at); hand = byHand;
  };
};
