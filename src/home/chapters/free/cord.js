// The doubled cord. It goes through the ring and back up, so there are two strands, and they wind round each other when the tag turns.
import { THREE, M, mesh } from '../../engine/forms.js';
import { mix, span } from '../../engine/ease.js';

export const THIN = .0088;       // its radius, in widths of the tag
const KNOTS = 46, SIDES = 8;     // each strand is a tube: this many rings of this many points
const BEND = 4;                  // the first few knots are the bend through the hole
const UPPER = 11;                // from this knot up it can be drawn in front of the page
const STRAIGHT = .1;             // the strands start to wind this far above the ring, in widths. Any lower and they would go through the card
const TIED = Math.PI / 2;        // where it is tied, the strands are side by side, this far from the middle:
const APART = .03;

const values = n => new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);

// clear: how far from the middle of the tag a strand has to be to get past the ring.
export const makeCord = (parent, clear) => {
  const count = 2 * KNOTS * SIDES, at = values(count), facing = values(count);
  // Both strands from one knot up, as one mesh. All meshes use the same points, so bending the cord moves them all.
  const strands = from => {
    const g = new THREE.BufferGeometry(), index = [];
    for (let k = from; k < KNOTS - 1; k++) for (let s = 0; s < 2; s++) for (let i = 0; i < SIDES; i++) {
      const ring = (s * KNOTS + k) * SIDES, a = ring + i, b = ring + (i + 1) % SIDES;
      index.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
    }
    g.setAttribute('position', at); g.setAttribute('normal', facing); g.setIndex(index);
    return mesh(parent, g, M.white, 0, 0, 0, o => { o.frustumCulled = false; });
  };
  strands(0);
  const upper = strands(UPPER);

  const spine = Array.from({ length: KNOTS }, () => new THREE.Vector3());
  const along = new THREE.Vector3(), across = new THREE.Vector3(), out = new THREE.Vector3(), point = new THREE.Vector3();
  // Puts the points of strand s, 0 or 1, round its spine.
  const wrap = s => {
    for (let k = 0; k < KNOTS; k++) {
      along.copy(spine[Math.min(k + 1, KNOTS - 1)]).sub(spine[Math.max(k - 1, 0)]).normalize();
      out.crossVectors(along, across).normalize();
      for (let i = 0; i < SIDES; i++) {
        const a = i / SIDES * Math.PI * 2, j = (s * KNOTS + k) * SIDES + i;
        point.copy(across).multiplyScalar(Math.cos(a)).addScaledVector(out, Math.sin(a));
        facing.setXYZ(j, point.x, point.y, point.z);
        point.multiplyScalar(THIN).add(spine[k]);
        at.setXYZ(j, point.x, point.y, point.z);
      }
    }
  };

  const drawn = { x: 0, y: 0, yaw: 0, slack: 0 };
  // It runs from 0,0, where it is tied, to x, y, where it holds the ring. yaw is how far the tag has turned.
  // slack is how much of it there is to spare: the strands hang out to both sides.
  const bend = (x, y, yaw, slack) => {
    if (Math.abs(x - drawn.x) + Math.abs(y - drawn.y) + Math.abs(yaw - drawn.yaw) + Math.abs(slack - drawn.slack) < 1e-5) return; // it hangs still
    Object.assign(drawn, { x, y, yaw, slack });
    across.set(Math.cos(yaw), 0, -Math.sin(yaw));
    const winds = STRAIGHT / Math.max(.2, Math.hypot(x, y)); // from here up they wind round each other. 0 is the ring, 1 is where it is tied
    for (let s = 0; s < 2; s++) {
      const side = s ? -1 : 1;
      for (let k = 0; k < KNOTS; k++) {
        // First a quarter of a circle through the hole, then up.
        const round = Math.min(1, k / (BEND - 1)) * Math.PI / 2, up = Math.max(0, (k + 1 - BEND) / (KNOTS - BEND));
        const angle = mix(yaw, TIED, span(up, winds, 1)), wide = mix(clear * Math.sin(round), APART, span(up, .1, 1)) * side;
        spine[k].set(
          x * (1 - up) + Math.sin(angle) * wide + slack * Math.sin(Math.PI * up) * side,
          y * (1 - up) + (up ? 0 : THIN * (1 - Math.cos(round))),
          Math.cos(angle) * wide,
        );
      }
      wrap(s);
    }
    at.needsUpdate = facing.needsUpdate = true;
  };
  // Leaves out a share of the upper part, from the top down.
  const cover = share => upper.geometry.setDrawRange(0, Math.round((KNOTS - 1 - UPPER) * (1 - share)) * 2 * SIDES * 6);
  return { bend, cover, upper };
};
