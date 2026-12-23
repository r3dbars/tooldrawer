// What happens when you poke him: he winces, ducks, and the drawer shuts. A second of nothing. Then a crack, a look to each side, and up he comes again.
import { back, easeIn, easeOut, hump, mix, span } from '../../engine/ease.js';
import { passed } from './page.js';

// By the second.
const DUCK = .1, CLOSE = .18, GONE = .3, SHUT = .46, CRACK = 1.45, PEEK = 1.6, LEFT = 1.95, RIGHT = 2.3, FRONT = 2.65, UP = 2.9, END = 3.3;
const HUSH = [.16, .22, .3], AGAIN = [3.05, 3.13, 3.21]; // he stops talking in three steps, and starts again in three
const ALL = 154, EDGE = 66;                              // how many more of his rows are down in the drawer: all of him, and all but his eyes
const AJAR = .6;                                         // how far the drawer is open while he looks over the edge

// What the poke does. Everything is as usual in `calm`.
//   open: the share of the drawer that stays open. down: rows he is further down. knock: how far the box is pushed down, in rows.
//   look, sway: how far his eyes and all of him go to the side. words: 3 while he has something to say, 0 when he is quiet.
//   talks: his mouth is open. ouch: his eyes are squeezed shut. inside: he is in the drawer. busy: he can't look where he wants.
const calm = { open: 1, down: 0, knock: 0, look: 0, sway: 0, words: 3, talks: false, ouch: false, inside: false, busy: false };
const hidden = { ...calm, open: 0, down: ALL, words: 0, inside: true, busy: true };

export const makePoke = S => {
  const now = { ...calm, busy: true };
  let t = -1, from = 0, hurt = false; // seconds since the poke, how far down he already was, and did it hurt
  let timer = 0;                      // only when nothing may move: until he is back

  const sound = (name, v) => S.sound.ui(name, { v, pan: -.3 });

  const move = () => {
    if (t < CRACK) {
      now.down = mix(from + 3, ALL, easeIn(span(t, DUCK, GONE), 1.6));
      now.open = 1 - easeIn(span(t, CLOSE, SHUT));
    } else if (t < UP) {
      now.down = mix(ALL, EDGE, easeOut(span(t, PEEK, LEFT - .1)));
      now.open = AJAR * easeOut(span(t, CRACK, PEEK + .1));
    } else {
      now.down = mix(EDGE, 0, back(span(t, UP, END), 1.25));
      now.open = mix(AJAR, 1, back(span(t, UP, UP + .25), 1.7));
    }
    now.knock = hump(span(t, SHUT, SHUT + .12));
    now.look = t < LEFT || t > FRONT ? 0 : t < RIGHT ? -4 : 4;
    now.sway = now.look / 2;
    const again = passed(t, AGAIN);
    now.words = 3 - passed(t, HUSH) + again;
    now.talks = again > 0 && t < AGAIN[again - 1] + .05;
    now.ouch = hurt && t < CRACK;
    now.inside = t > GONE && t < UP;
  };

  // Without movement he is simply gone for a moment.
  const vanish = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = 0; S.redraw(); }, 1200);
    S.redraw();
    sound('shut', .5);
  };

  return {
    // You can poke him again as soon as you can see him again. ouch is false when he goes and comes back, but nobody hit him.
    start(ouch) {
      if (S.still) return vanish();
      if (t >= 0 && t < PEEK) return;
      from = t < 0 ? 0 : now.down;
      hurt = ouch;
      t = 0;
    },

    stop() { t = -1; },

    step(f) {
      if (timer) return hidden;
      if (t < 0) return calm;
      const was = t;
      t += f.dt;
      if (was < CLOSE + .06 && t >= CLOSE + .06) sound('shut', .5);
      if (was < UP && t >= UP) sound('tok', .4);
      if (t > END) { t = -1; return calm; }
      move();
      return now;
    },
  };
};
