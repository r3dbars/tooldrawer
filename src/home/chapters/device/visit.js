// One small tool leaves the T, crosses the black and goes into the machine from above, the ring first. It doesn't come out again.
import { M, PI, THREE, V3, mesh } from '../../engine/forms.js';
import { paint } from './inks.js';
import { clamp, curve, easeIn, glide, hump, mix, smooth, span } from './small.js';

const LANDS = .93, GONE = .97; // when it hits the machine, and when nothing of it can be seen any more

// The lens, drawn for a size of a dozen dots: thicker than the one in the kit, and an open ring, because that is what still looks like a lens.
// It is 3 long with its middle at 0,0. The ring glows a little, so that it can be seen far away from the lamp.
const smallLens = () => {
  const o = new THREE.Group(), white = M.white.clone();
  white.emissive.copy(white.color);
  white.emissiveIntensity = .5;
  mesh(o, new THREE.TorusGeometry(.7, .19, 14, 48), white, 0, .61, 0);
  mesh(o, new THREE.CapsuleGeometry(.24, .84, 8, 20), paint('orange'), 0, -.84, 0);
  return o;
};

export const makeVisit = (S, c, landed) => {
  // It flies in front of the page, because it comes out of the header.
  const tool = S.toFront(smallLens()), slot = new V3(), up = new V3(), facing = new THREE.Quaternion(), roll = new THREE.Quaternion(), e = new THREE.Euler();
  c.group.add(tool);
  let inside = false, stays = false;

  return {
    // Somebody jumped right into the chapter: the tool is where it would have been, and nothing has just landed.
    settle(go) {
      inside = go > LANDS;
      stays = go >= GONE;
    },
    // `unit` is the size of one unit of the machine in px, `go` runs from 0 to 1. Comes back with whether the tool is out.
    step(f, m, unit, go) {
      const was = inside;
      inside = go > LANDS;
      if (inside && !was && !stays && f.vel > 0) landed();
      // Scrolling back up doesn't bring it out of the machine. Once the whole trip is undone it can start again.
      if (go >= GONE) stays = true;
      else if (go <= 0) stays = false;
      tool.visible = go > .002 && go < GONE && !stays && !f.still;
      m.open(tool.visible ? smooth(span(go, .56, .72)) * smooth(span(go, .968, .93)) : 0);
      if (!tool.visible) return false;

      m.slot.updateWorldMatrix(true, false);
      m.slot.getWorldPosition(slot).sub(c.group.position);
      m.slot.getWorldQuaternion(facing);
      up.set(0, 1, 0).applyQuaternion(facing);

      // First it falls, then it drifts across, comes nearer on the way, and stops just above the machine. Then it drops.
      // `size` is for a lens 84 of the machine's units long, so that the ring just fits into the mouth. On a phone that would be too long for the window.
      const { v } = f, t = glide(span(go, 0, .74), .3), size = clamp(84 * unit, 42, .17 * f.vw) / 3;
      const high = mix(1.5 * size + .7 * v, -1.5 * size - 2, easeIn(span(go, .76, .95)));
      const x = slot.x + up.x * high, y = slot.y + up.y * high, z = slot.z + up.z * high;
      const hx = S.home.x - f.c.x, hy = -(S.home.y + S.scroll - f.y0), falls = Math.max(26 * v, 150), over = Math.max(7 * v, 60);
      tool.position.set(curve(hx, hx + 2 * v, x - 26 * v, x, t), curve(hy, hy - falls, y + over, y, t), curve(0, 6 * v, z, z, t));

      // Once around as it comes out, then it leans the way it goes, and half around again: it hangs straight over the mouth with the ring down.
      const turns = .45 * smooth(span(t, 1, .75)) - PI * 2 * smooth(span(t, .45, 0)) + PI * smooth(span(t, .45, .95));
      roll.setFromEuler(e.set(.3 * hump(t), -.35 * hump(t), turns));
      tool.quaternion.identity().slerp(facing, smooth(span(t, .4, 1))).multiply(roll);
      tool.scale.setScalar(size * mix(.14, 1, smooth(span(go, 0, .2))) * (1 + .5 * hump(span(t, .1, .95))));
      S.homeOpen = Math.max(S.homeOpen, hump(span(go, 0, .26)));
      return true;
    },
  };
};
