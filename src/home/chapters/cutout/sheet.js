// How the sheet comes off, once it has been cut out. One corner rolls up, it swings away from the photo, hangs for a moment so that the hole can be seen, and drops.
// On a wide screen its other corner comes down on the d of "background": the letter goes through the paper, the line sinks under the weight, and springs back
// when the paper tears. On a phone that corner gets caught behind the right ear cup, and slips out.
import { easeIn, mix, smooth, span } from '../../engine/ease.js';
import { PIN } from './print.js';
import { DROP, PEEL, TAKE } from './timeline.js';

// How the corner gets to the letter, as shares of TAKE.
const OVER = .51;                                         // by then it is right above it
const DOWN = [.3, .6];                                    // it comes down on it
// Lengths are shares of the photo.
const ABOVE = .1;                                         // how far above the letter the corner arrives
const THROUGH = .05;                                      // how far the letter goes through the paper
const PULL = .016;                                        // how far the line sinks

const FADE = 1.9, BEAT = 4.6;                             // how fast the hanging sheet comes to rest, and how fast it swings
const SPRING = .03;                                       // how long the line takes to spring back, as a share of the held part

// Like span(), but it goes on counting past 1: things go on swinging after they have arrived.
const since = (s, [from, to]) => Math.max(0, (s - from) / (to - from));
// Something springy that is let go: 1 until then, and then it swings back to 0.
const release = u => u > 0 ? Math.exp(-2.2 * u) * Math.cos(5 * u) : 1;

// How far the sheet pulls the line down, as a share of the photo.
export const pullAt = s => {
  const caught = mix(...TAKE, DOWN[1]), torn = DROP[0];
  return PULL * (release((s - torn) / SPRING) - release((s - caught) / SPRING));
};

export const makeSheet = (S, { hinge, sheet, dial }) => {
  // Where something has to be at depth z, so that it is seen at (x, y) on the screen.
  const seenAt = (x, y, z) => {
    const far = 1 - z / S.D;
    return { x: S.cw / 2 + (x - S.cw / 2) * far, y: S.ch / 2 + (y - S.ch / 2) * far };
  };

  // s: how far the chapter is. photo: where it was cut out, in px. show: how it hangs, from posters.js. letter: what catches it, if anything does.
  // Returns where the light has to go to show it, and how much there is to see.
  return (f, s, photo, show, letter) => {
    const w = photo.w, t = since(s, TAKE), fall = span(s, ...DROP);

    // From here on everything is in photo units, from the top left of the photo, at the depth where the sheet hangs.
    // The corner goes from its own place on the photo to `end`. y is how low it is now, and `through` how far the letter sticks out above it.
    const floor = (seenAt(0, f.vh, show.z * w).y - photo.y) / w;
    let across, end, y, through = 0;
    if (letter) {
      const seen = seenAt(letter.x, letter.y, show.z * w), top = (seen.y - photo.y) / w;
      across = smooth(t / OVER);
      end = { x: (seen.x - photo.x) / w, y: top + THROUGH };
      y = mix(PIN, end.y - ABOVE, across) + ABOVE * easeIn(span(t, ...DOWN), 1.6);
      through = fall > 0 ? 1 : y - top;                   // when it tears, the hole is open all the way up
    } else {
      across = smooth(t);
      end = { x: show.x, y: Math.min(show.y, floor - .9) };
      y = mix(PIN, end.y, across);
    }

    // It swings out from rest, too far at first, then settles.
    const tilt = show.tilt * (1 - Math.exp(-FADE * t) * (Math.cos(BEAT * t) + FADE / BEAT * Math.sin(BEAT * t)));
    // It falls slowly at first, then fast. The last thing to leave the screen is the corner.
    hinge.position.set(mix(1 - PIN, end.x, across) + fall * .06 - .5, .5 - y - easeIn(fall, 2.2) * (floor - end.y + .1), show.z * across);
    hinge.rotation.set(-.5 * easeIn(fall, 1.6), show.turn * across, tilt + easeIn(fall, 1.5) * .35);
    sheet.visible = fall < 1;
    dial.loose.value = +(t > 0);
    dial.bend.value = .16 * across;
    dial.roll.value = .22 * smooth(span(s, ...PEEL));
    dial.stem.value.set(Math.cos(tilt), Math.sin(tilt), letter ? letter.half * (1 - show.z * w / S.D) / w : 0, through);

    return { x: photo.x + (end.x - .5) * w, y: photo.y + (end.y + .4) * w, shown: across * (1 - smooth(fall)) };
  };
};
