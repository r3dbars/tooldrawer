// The top drawer of the chest, seen when it tips open: a white front with the chat box lying on it, and an orange tray behind that.
// The hinge is the lower edge of the front, so the box never leaves the drawer under it.
import { M, THREE, extrude, group, mesh, roundRect } from '../../engine/forms.js';

const THICK = 26, TILT = .33; // How thick the front is, in px, and how far it tips. Any further and the type on it looks squashed.

// A flat piece whose colour goes from one shade to another along its height. Below 0 it is black.
const shaded = (w, h, from, to, steps = 8) => {
  const g = new THREE.PlaneGeometry(w, h, 1, steps), y = g.attributes.position, c = new Float32Array(y.count * 3);
  for (let i = 0; i < y.count; i++) c.fill(from + (to - from) * (y.getY(i) / h + .5), i * 3, i * 3 + 3);
  g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g;
};
// A round shadow, one unit wide and one high: black in the middle, nothing at the edge.
const blot = () => {
  const g = new THREE.RingGeometry(0, .5, 40, 6), p = g.attributes.position, c = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) c[i * 4 + 3] = Math.min(1, 2 * Math.max(0, 1 - 2 * Math.hypot(p.getX(i), p.getY(i))));
  g.setAttribute('color', new THREE.BufferAttribute(c, 4)); return g;
};

export const makeChest = parent => {
  const g = group(parent), tip = group(g), face = group(tip), sides = [-1, 1];
  // Tools are half orange and they have to lie on black. So the tray is a band of pure orange under the rim that falls away into the dark,
  // and the lamp has nothing to do with it. The front and the rim are white from every side.
  const lining = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, .07, .012), vertexColors: true, side: THREE.DoubleSide, toneMapped: false });
  const white = M.ink.clone(); white.emissive.set('#ffffff'); white.emissiveIntensity = 4;
  // Whatever stands in it throws a shadow on the back wall.
  const shadow = mesh(g, blot(), new THREE.MeshBasicMaterial({ color: 0, vertexColors: true, transparent: true, depthWrite: false }));
  let slab, lift, w = 0, h = 0, deep = 0; // The size of the front, and how far back the tray goes.

  const chest = {
    g, face,
    // Builds the drawer behind a front of this size, if it isn't that size already. v, tall: the frame's.
    fit(front, { v, tall, cell = 3 }) {
      lift = 2 * cell + 1;
      if (w === front.w && h === front.h) return;
      face.children.forEach(part => part.geometry.dispose()); face.clear();
      w = front.w; h = front.h; deep = (tall ? 34 : 17) * v; face.position.y = h / 2;
      const wall = (tall ? 14 : 5.2) * v, curve = (tall ? 6 : 1.7) * v; // How high the walls of the tray are, and how round the front's corners are.
      slab = mesh(face, extrude(roundRect(w - 6, h - 4, curve), THICK, 2), white, 0, 1, -1);

      // The tray is shallow and sits high, so that you look down on its floor. tw: how wide it is.
      const top = h / 2 - 12, floor = top - wall, tw = w - Math.min(70, 1.8 * curve), z = -THICK;
      mesh(face, shaded(tw, deep, .015, .015), lining, 0, floor, z - deep / 2, o => { o.rotation.x = -Math.PI / 2; });
      mesh(face, shaded(tw, wall, -.2, .5), lining, 0, floor + wall / 2, z - deep);
      for (const s of sides) mesh(face, shaded(deep, wall, -.2, .4), lining, s * tw / 2, floor + wall / 2, z - deep / 2, o => { o.rotation.y = -s * Math.PI / 2; });
      // The rim round the top of the walls.
      mesh(face, new THREE.BoxGeometry(tw + 14, 5, 7), white, 0, top, z - deep);
      for (const s of sides) mesh(face, new THREE.BoxGeometry(7, 5, deep), white, s * (tw / 2 + 3.5), top, z - deep / 2);
    },

    // From here on k says how far the front has tipped, from 0 to 1.
    tip(k) {
      tip.rotation.x = TILT * k;
      // The closed chat box still has the same bright rim as the drawers below it.
      slab.position.y = 1 + lift * (1 - Math.min(1, Math.max(0, k * 4)));
      for (const part of face.children) part.visible = part === slab || k > .004;
    },
    // How far back the middle of the tray is. Things stand there, so that they never go through a wall.
    middle(k) { const a = TILT * k; return h * Math.sin(a) - (THICK + deep / 2) * Math.cos(a); },
    // Where the top edge of the front is on the screen, when the hinge is at y and the middle of the lens at eye (px, down).
    // Whatever stands in the drawer is cut off there.
    lip(k, y, eye, far) {
      const a = TILT * k, z = h * Math.sin(a) - THICK * Math.cos(a);
      return eye + (y - h * Math.cos(a) - THICK * Math.sin(a) - eye) * far / (far - z);
    },

    // The shadow of what stands in it. up: how far that has come up, 0 to 1. y: its middle, above the hinge. z: how far back. wide, high: its size.
    shade(up, y, z, wide, high) { shadow.visible = up > .05; shadow.position.set(0, y, z); shadow.scale.set(wide * up, high * up, 1); },
  };
  chest.fit({ w: 1000, h: 200 }, { v: 10, tall: false }); // Any size will do for now. The page gets its colours ready long before anybody is here.
  return chest;
};
