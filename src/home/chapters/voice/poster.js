// Where everything stands. Worked out once for every size of the window, never in a frame. There are two posters.
// On a wide screen everything lies on one line, a little above the middle, and the words fly off to the right.
// On a tall one the megaphone stands beside the small words and points down, and the words drop out under both.
import { PI } from '../../engine/forms.js';
import { HEAR } from './film.js';

const HEADER = 102; // the header and the shade under it, in px. See #page::before in base.css.

export const makePoster = (S, c, horn, shouts) => {
  const [onWords, onHorn] = c.$$('.play'), hear = shouts[HEAR], put = (el, x, y, w, h) => Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
  // The headline can be pressed, on its letters and a hair around them, and so can the megaphone.
  const button = (space, weight, pad, ...megaphone) => { hear.fit(space, weight); put(onWords, hear.x - pad, hear.y - pad, hear.w + pad * 2, hear.h + pad * 2); put(onHorn, ...megaphone); };

  // Both posters answer with the same things:
  // rest           how the megaphone is held
  // space          the room for a giant word (see fit() in shout.js). At `end` a word that leaves is gone.
  // roomy          the room it has until the names in the foot come. On a tall screen that is a lot more.
  // air           the way out: does it go down, where the edge of dither ahead of a new word starts and how far it runs, how deep in the bell a word starts,
  //                and how far it stays away from the next one
  // swell          how much a word grows and shrinks with the voice
  // jolt, puff     how far a shout tips the megaphone up, and how much of the bell's own swelling there is room for
  // tilt           how much of a voice's own way of holding it there is room for
  // lamp           where the lamp is, seen from the megaphone and in its units (right, down, near)
  // from           when the megaphone comes out of the header, as a share of the chapter's way in. Until then the last tool of the list above is still going back in.
  // arc            how far the megaphone flies around the small words on its way out of the header
  const wide = (f, weight) => {
    const { v } = f, script = f.box('.script'), x = script.x + script.w + 25.8 * v, right = f.vw - script.x, middle = script.y + script.h / 2, start = x - 9 * v;
    const lifted = Math.max(0, f.vh - S.vh); // a phone on its side is lower than the chapter, and there base.css lifts the foot by as much
    const rest = { x: x - 13 * v, y: middle, z: 0, s: 9.86 * v, rx: .1, ry: -.42, rz: 0, tip: 0 };
    for (let i = 0; i < 3; i++) rest.x += x - .8 * v - horn.rim(f, rest, 1, 0).x; // the rim all but touches the first letter
    const space = { x, right, top: HEADER, bottom: f.box('.foot').y - lifted - 6 * v, middle, mouth: { x, y: middle }, end: f.vw + 2 * v }; button(space, weight, .4 * v, x - 24 * v, middle - 11 * v, 23.5 * v, 22 * v);
    return {
      rest, space, roomy: space, air: { down: false, start, length: right - start + 40 * f.cell, deep: 6 * v, gap: 1.6 * v, cell: f.cell },
      swell: .08, jolt: .035, puff: 1, tilt: 1, lamp: [-1.7, -2.1, 1.2], from: .7, arc: 11 * v,
    };
  };

  const tall = (f, weight) => {
    const { v } = f, script = f.box('.script'), foot = f.box('.foot').y, low = f.box('.listen').y, x = script.x, right = f.vw - x, beside = x + script.w + 1.5 * v, under = script.y + script.h;
    // The megaphone is 2.2 of its units wide here and 2.45 high. It is as big as the room beside the small words allows, and its bell hangs a little lower than the last of them.
    const s = Math.min(22.8 * v, (f.vw - beside - 1.5 * v) / 2.2), rest = { x: right - 1.08 * s, y: under, z: 0, s, rx: -.42, ry: PI, rz: -PI / 2, tip: 0 };
    for (let i = 0; i < 3; i++) { rest.y += under + .2 * s - horn.rim(f, rest, 0, 1).y; rest.x += Math.max(right + 1.5 * v - horn.rim(f, rest, 1, 0).x, beside - horn.rim(f, rest, -1, 0).x); }
    const lips = horn.rim(f, rest, 0, 1).y, left = horn.rim(f, rest, -1, 0).x, wide = horn.rim(f, rest, 1, 0).x - left, top = lips + 1.5 * v, mouth = { x: left + wide / 2, y: top }, start = top - 6 * v;
    const space = { x, right, top, bottom: foot - 5 * v, mouth, end: foot }, roomy = { ...space, bottom: low - 5 * v, end: low }; button(space, weight, .8 * v, left, lips - 2.45 * s, wide, 2.45 * s);
    return {
      rest, space, roomy, air: { down: true, start, length: low - start, deep: 5 * v, gap: 2.5 * v, cell: f.cell },
      swell: .05, jolt: 0, puff: .5, tilt: .25, lamp: [-1.7, -1.6, 1.4], from: .8, arc: 22 * v,
    };
  };

  return (f, weight) => (f.tall ? tall : wide)(f, weight);
};
