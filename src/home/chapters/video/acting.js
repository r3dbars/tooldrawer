// What the host does with all that happening: talks, blinks, nods with the words, looks up for the next one when there is only an um, and keeps an eye on the tool.
import { Spring, damp } from '../../engine/ease.js';
import { LOOKS_FROM } from './set.js';

export const makeActing = () => {
  const pose = { lean: 0, turn: 0, drop: 0, breath: 0, look: [0, 0], shut: false, mouth: 'c' }, nod = new Spring(0, 240, 13), think = new Spring(0, 110, 15);
  let words = 0;
  // mouth: 'c', 'h', 'o' or 'r'. um: there is only an um. at: what to look at, in px on the screen, or null. said: how many words so far. jump: a cut moved
  // the picture a little, -1 to 1. sway: how far they lean over, in the picture's units. thump: something just landed on the clip. glad: that was the last of it.
  return (f, view, { mouth, um, at, said, jump, sway, thump, glad }) => {
    pose.mouth = mouth; pose.lean = sway * 1.8; pose.shut = !!glad;
    if (f.still) { pose.look = [0, 0]; return pose; }
    // With nothing to look at they look at you. The eyes are quick, but they never jump.
    const x = at ? at.x - (view.x + LOOKS_FROM[0] * view.z) : 0, y = at ? at.y - (view.y + LOOKS_FROM[1] * view.z) : 0, far = Math.hypot(x, y) || 1, reach = Math.min(1, far / 90);
    const to = um ? [-.5, -1] : [x / far * reach, y / far * reach];
    pose.look = pose.look.map((v, i) => damp(v, to[i], 18, f.dt));
    // A small nod with every word.
    if (said > words) nod.v += 95; words = said;
    nod.to(0, f.dt); think.to(um ? 1 : 0, f.dt);
    pose.drop = nod.x - think.x * 5 + thump * 7;
    pose.turn = think.x * .05 - sway * .0007 + jump * .03 + Math.sin(f.t * .8) * .008 + nod.x * .0015;
    pose.lean += jump * 9 + Math.sin(f.t * .53) * 3; pose.breath = 2 + Math.sin(f.t * 1.7) * 2;
    pose.shut ||= f.t % 4.7 < .1;
    return pose;
  };
};
