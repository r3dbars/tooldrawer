// The photo as a sheet of rubber, tied to its screen. While somebody pulls at it, this says where every point of it goes.
import { put } from './plane.js';

const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];
const NEAR = .8; // how much of the pull the nearest corner gives in to. The farthest corner stays where it is
const SPREAD = .4; // the stretch is spread over at least this share of the photo, or the last bit of it would have to do it all

// `glass` is where the photo lies when nobody touches it, `grab` the point being held, and (dx, dy) how far that point has come with the hand, in px.
// Comes back as a function: from a point of the photo, 0 to 1 both ways, to the share of the pull that this point gives in to.
// Along the pull, every point comes at least as far as the one behind it. So the photo is drawn out, and can never fold over itself.
export const stretch = (glass, { grab, dx, dy }) => {
  const far = Math.hypot(dx, dy) || 1, ax = dx / far, ay = dy / far, [gx, gy] = put(glass, grab.u, grab.v);
  // Seen from the hand: how far a point is ahead in the direction of the pull, and how far to the side.
  const ahead = (x, y) => (x - gx) * ax + (y - gy) * ay, aside = (x, y) => (y - gy) * ax - (x - gx) * ay;
  const corners = CORNERS.map(([u, v]) => put(glass, u, v)), a = corners.map(p => ahead(...p)), s = corners.map(p => aside(...p));
  const last = Math.min(...a), length = Math.max(...a) - last, left = Math.min(...s), right = Math.max(...s);
  const tail = Math.max(-last, length * SPREAD), least = (right - left) * SPREAD;
  // How much of the pull each corner gives in to.
  const [k0, k1, k2, k3] = a.map(v => NEAR * ((v - last) / length) ** 2);

  return (u, v) => {
    const [x, y] = put(glass, u, v), tied = (1 - v) * ((1 - u) * k0 + u * k1) + v * ((1 - u) * k3 + u * k2);
    // In the hand it comes along all the way, and so does everything straight ahead of it. Behind it and to the sides less and less.
    const back = Math.min(0, ahead(x, y)) / tail, out = aside(x, y), side = out / Math.max(out > 0 ? right : -left, least);
    const held = (1 - back * back) * (1 - side * side);
    return tied + held - tied * held;
  };
};
