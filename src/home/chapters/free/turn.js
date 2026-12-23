// How far round the tag is, in radians: what the scroll does, and what hands do on top of that. 0 shows the front, PI the back.
import { Spring, damp, hump, mix, smooth, span } from '../../engine/ease.js';
import { createSpin } from './spin.js';

const PI = Math.PI;
// What the scroll does, from 0, the front, to 1, the back. It goes a little too far and comes back.
const scrolled = s => smooth(span(s, .2, .56)) + .05 * hump(span(s, .5, .66));

export const createTurn = () => {
  // side counts half turns: even shows the front, odd the back. flipped is true for the one frame in which another side comes round.
  const t = { angle: 0, side: 0, flipped: false, spin: createSpin() }, round = new Spring(0, 70, 10);
  let seen = 0;  // how long the price has hung there for everybody to see. 1 is long enough
  let quiet = 0; // seconds since the page stopped
  let alone = 0; // 0: the scroll says how far round it is. 1: it has gone on to the nearest side by itself

  // Nobody has touched it yet, and the scroll is at s. known: whoever comes from there has seen the price.
  t.reset = (s, known) => {
    round.x = t.angle = PI * scrolled(s); round.v = 0; t.side = Math.round(t.angle / PI); t.flipped = false;
    t.spin.set(0, 0); seen = known ? 1 : 0; quiet = alone = 0;
  };

  // hangs: is it down, on a tight cord? pulled: how many widths a hand has pulled it since it took hold, or null.
  t.run = (f, hangs, pulled) => {
    const speed = Math.abs(f.vel);
    // Nobody misses the price, however fast they scroll: it hangs there for a moment before the tag turns. The faster they are, the shorter that moment.
    if (hangs) seen = Math.min(1, seen + f.dt * (1 + speed / f.vh) / 1.2);
    // If somebody stops scrolling half way round, it goes on by itself to the nearest side.
    quiet = speed < 12 ? quiet + f.dt : 0;
    alone = quiet > .35 ? damp(alone, 1, 3, f.dt) : damp(alone, 0, 6, f.dt);
    const by = scrolled(f.s) * smooth(span(seen, .35, 1));
    round.to(PI * mix(by, Math.round(by), alone), f.dt);
    t.spin.run(f.dt, pulled, round.x);
    t.angle = round.x + t.spin.at;
    const side = Math.round(t.angle / PI);
    t.flipped = side !== t.side; t.side = side;
  };
  // After a push: has it come to rest, with one side to the reader?
  t.rests = () => !t.spin.wound && Math.abs(t.spin.speed) < .5 && Math.abs(Math.sin(t.angle)) < .3;
  return t;
};
