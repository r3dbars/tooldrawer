// Act 2. One unbroken move: the camera goes back until the whole table is in the picture, the frame closes in on whoever is talking, and the tall clip comes out of it.
import { frame } from '../../engine/kit/index.js';
import { damp, hump, mix, smooth, span } from '../../engine/ease.js';
import { CLOSE, END, FRAME_HOME, FRAME_IN, GROW, PULL } from './score.js';
import { HOST, SET, TALKING } from './set.js';
import { fly, isClear, pickUp, putInFront } from './fly.js';

// The host leans left, then right, and comes back to the middle. In the picture's units.
const [A, B] = CLOSE, L = B - A;
export const sway = s => -58 * hump(span(s, A + L * .25, A + L * .75)) + 34 * hump(span(s, A + L * .62, B + L * .16));
// The frame follows, a little late, like a person holding a camera.
const follow = s => (sway(s - .004) + sway(s - .007) + sway(s - .01)) / 3;

// The edges of the picture stay on whole pixels of the pattern, or they would not meet the captions and the frame.
const snap = (v, cell) => Math.round(v / cell) * cell;

export const makeReframe = (S, c) => {
  const it = pickUp(c, frame()), wide = c.$('.wide'), clip = c.$('.clip'), near = c.$('.near'), foot = c.$('.foot'), pose = { x: 0, y: 0, z: 0, s: 1, rx: 0, ry: 0, rz: 0 };
  // How the picture lies on the screen, and which part of it is left. clip.js explains the names. middle: of the part that is left, in the picture's units.
  // grow: 0 while it is wide, 1 when it is tall.
  const view = { x: 0, y: 0, z: 1, l: 0, r: SET.w, ghost: 0, day: 0, dusk: null, middle: TALKING, grow: 0 };
  let again = 0;

  // The close-up, where the host fills the box .near, and the way from there to the wide picture. The size changes evenly, and one point of the picture stays where it is.
  const lookClose = (f, back) => {
    const a = f.box(wide), b = f.box(near), z0 = b.w / (HOST.w * HOST.k), z1 = a.w / SET.w, z = z0 * (z1 / z0) ** back, k = (z - z0) / (z1 - z0);
    // On a phone the small print stands below the host, and there it has to be dark.
    const low = f.tall || f.phone ? f.box(foot).y + back * f.vh : 0; view.dusk = low ? [low - f.v * 19, low - f.v * 5] : null;
    return Object.assign(view, { z, x: mix(b.x - HOST.x * z0, a.x, k), y: mix(b.y - HOST.y * z0, a.y, k), l: 0, r: SET.w, ghost: 0, day: smooth(back * 1.15), middle: SET.w / 2, grow: 0 });
  };

  // hold: which part of the picture is in the middle of the finished clip, while somebody moves it.
  const look = (f, hold) => {
    const { s, cell } = f, back = smooth(span(s, ...PULL)); if (back < 1) return lookClose(f, back);
    const a = f.box(wide), b = f.box(clip), shut = smooth(span(s, A, B)), grow = view.grow = smooth(span(s, ...GROW));
    // The part that is left: its middle and its width in the picture, then its middle and its size on the screen.
    const middle = s >= END ? hold : mix(SET.w / 2, TALKING + follow(s), shut), w = mix(SET.w, SET.tall, shut), z = a.w / SET.w;
    const x = mix(a.x + middle * z, b.cx, grow), y = mix(a.cy, b.cy, grow), h = snap(mix(SET.h * z, b.h, grow), cell), k = h / SET.h;
    const left = snap(x - w / 2 * k, cell), right = snap(x + w / 2 * k, cell);
    view.middle = middle; view.x = (left + right) / 2 - middle * k; view.y = snap(y - h / 2, cell); view.z = k; view.day = 1; view.dusk = null;
    view.l = (left - view.x) / k; view.r = (right - view.x) / k;
    view.ghost = mix(.72 * smooth(span(s, A, A + L * .3)), 1, smooth(span(s, B - L * .2, B + .006)));
    return view;
  };

  // The frame itself. `held` brings it back at the end, around the finished clip, while someone moves the picture in it.
  // Without motion it is always there. Says whether the frame can be seen.
  const draw = (f, held) => {
    const { s } = f, u = f.v * (f.tall ? 9.6 : 6.6), out = smooth(span(s, ...FRAME_IN)) * (1 - smooth(span(s, ...FRAME_HOME)));
    again = f.still ? 1 : damp(again, held && s >= END ? 1 : 0, 9, f.dt); if (again < .004) again = 0;
    // How far it stands off the picture: it snaps shut when it arrives, and opens again before it leaves. Never so far that a corner touches the words around it.
    // Then it goes home behind the picture.
    const arriving = .3 * (1 - smooth(span(s, FRAME_IN[1] - .006, FRAME_IN[1] + .003))), leaving = .16 * smooth(span(s, FRAME_HOME[0] - .008, FRAME_HOME[0]));
    const open = s > END ? .5 * (1 - again) : arriving + leaving, k = Math.max(out, smooth(again)), homeward = s > FRAME_HOME[0] && s < END;
    pose.x = view.x + (view.l + view.r) / 2 * view.z; pose.y = view.y + SET.h / 2 * view.z; pose.z = homeward ? -320 : 12; pose.s = u;
    fly(S, f, it, pose, k, homeward ? -1 : .35); putInFront(S, it, !homeward && isClear(f, it, k));
    // In the drawer it is small. On the way out it is soon as wide as the picture, so that it comes down around the two and not across a face.
    const w = (view.r - view.l) * view.z / u, h = SET.h * view.z / u, big = homeward ? k : Math.min(1, k * 1.5);
    if (it.visible) it.userData.size(mix(2.1, w, big) + open, mix(1.2, h, big) + open);
    return it.visible;
  };
  return { look, draw, tool: it };
};
