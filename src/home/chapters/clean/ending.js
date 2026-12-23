// What happens after the last stroke. It runs by itself, in seconds: the brush has gone out on the left, comes back along the top of the wave, so that the bars
// swing under its bristles one after the other, and rests beside the heading again.
import { easeInOut, hump, mix, smooth, span } from '../../engine/ease.js';
import { WALL } from './film.js';
import { between, toward, turn } from './moves.js';

export const BACK = [.12, .74]; // while it goes along the wave
export const LANDS = .96;       // the moment it touches down
export const END = 1.3;         // and is still
export const STRAIGHT = .72;    // it starts here when the brush isn't out on the left: then it goes straight home

const ALONG = { aim: Math.PI + .14, roll: .1, lift: .4, sway: -.3, spread: .5 }; // its bristles brush the tops of the bars

export const makeEnding = () => {
  const from = {}, was = {}; let hop = 0;
  // `held` is where the brush has to be for its stroke. This moves it on from there, or takes it home when it has nothing to do. `last` is the brush in the frame before.
  // Returns how much it is at home, 0 to 1.
  return (at, g, held, last, dt) => {
    let rest = at.mine ? 0 : 1 - smooth(span(at.sweep, WALL, 0)); // the film takes it out of there by itself
    if (at.after > 0) {
      const t = at.after, k = span(t, ...BACK), up = rest = smooth(span(t, BACK[1] - .1, LANDS));
      between(ALONG, ALONG, 0, held); held.x = mix(g.left, g.home.x, easeInOut(k)); held.y = g.brow; held.size = g.home.size; held.sway *= hump(k); held.spread = mix(.1, held.spread, hump(k));
      turn(Object.assign(from, held), g.home, up, held);
    } else if (at.mine && at.home) { Object.assign(held, g.home); rest = 1; }
    // When it is needed somewhere else it hurries there. It goes down before it goes across, and up after it, so it never crosses the heading.
    if (at.hops) { at.hops = false; hop = 1; Object.assign(was, last); }
    if (hop > 0) {
      hop = toward(hop, 0, dt / .28); const down = held.y > was.y, k = smooth(hop);
      const x = mix(held.x, was.x, smooth(down ? hop / .7 : (hop - .3) / .7)), y = mix(held.y, was.y, smooth(down ? (hop - .4) / .6 : hop / .6));
      turn(held, was, k, held); held.x = x; held.y = y; rest *= 1 - k;
    }
    return rest;
  };
};
