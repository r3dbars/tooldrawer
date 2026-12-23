// The drawer he comes out of: the chat box is its front, and behind it is a deep orange tray. The same furniture as the chest in `ask`.
// The hinge is the lower edge of the front, so the box tips toward the reader without leaving its place.
import { M, THREE, extrude, group, mesh, roundRect } from '../../engine/forms.js';

const TILT = .33, SIDE = Math.PI / 2;

// Its two materials. There is only one of each, because a new one has to be compiled, and the drawer is built again whenever the window changes its size.
const lining = M.tray.clone();
lining.vertexColors = true;
lining.emissiveIntensity = .04;
lining.roughness = 1; // or the blue light at the right shines back from the darkest corner
// The rim shines by itself, so brightly that a cell of the dither it only touches is white too. Otherwise its edges fray into blue.
const white = new THREE.MeshBasicMaterial({ vertexColors: true });
white.color.setScalar(8);

// Gives every point of a shape its own shade: 1 is in full light, .05 is almost black.
const shade = (g, of) => {
  const at = g.attributes.position, light = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) light.fill(of(at.getY(i), at.getZ(i)), i * 3, i * 3 + 3);
  g.setAttribute('color', new THREE.BufferAttribute(light, 3));
  return g;
};
// A flat piece that goes from one shade at its lower edge to another at its upper edge.
const shaded = (w, h, from, to) => shade(new THREE.PlaneGeometry(w, h, 1, 8), y => from + (to - from) * (y / h + .5));
const bar = (...size) => shade(new THREE.BoxGeometry(...size), () => 1);

// In px: the width and height of the front, the radius of its corners, and how far the tray goes back.
export const makeDrawer = (w, h, curve, deep) => {
  const g = new THREE.Group(), tip = group(g), face = group(tip, 0, h / 2, 0), tray = group(face), made = [];
  const put = (parent, geometry, material, x, y, z, turn = 0, axis = 'y') => {
    made.push(geometry);
    return mesh(parent, geometry, material, x, y, z, o => { o.rotation[axis] = turn; });
  };

  // The tray is not as high as the front and sits high in it, so that you look down into it. It is darker toward the reader and further down.
  const thick = .2 * h, top = .41 * h, wall = .62 * h, floor = top - wall, tw = w - .53 * h, rim = .04 * h;
  // Only the upper edge of the front is white. Its face is black, although the chat box lies on it: that is part of the page, and the page moves a moment before the stage does.
  const front = put(face, shade(extrude(roundRect(w - 6, h - 4, curve), thick, 2), (y, z) => (y > h / 2 - curve && z < -1.5 ? 1 : 0)), white, 0, 1, -1);
  put(tray, shaded(tw, deep, .03, .15), lining, 0, floor, -thick - deep / 2, -SIDE, 'x');
  put(tray, shaded(tw, wall, .13, .44), lining, 0, floor + wall / 2, -thick - deep);
  put(tray, bar(tw + 2 * rim, rim, rim), white, 0, top, -thick - deep);
  for (const s of [-1, 1]) {
    put(tray, shaded(deep, wall, .06, .32), lining, s * tw / 2, floor + wall / 2, -thick - deep / 2, -s * SIDE);
    put(tray, bar(rim, rim, deep), white, s * (tw + rim) / 2, top, -thick - deep / 2);
  }

  let low = 0, eye = 0, D = 1;
  // Where a point of the drawer is on the screen, in px from the top of the chapter. up is how high above the hinge it is, behind how far behind the front.
  const seen = (k, up, behind) => {
    const cos = Math.cos(TILT * k), sin = Math.sin(TILT * k);
    return eye + (low - up * cos - behind * sin - eye) * D / (D - up * sin + behind * cos);
  };
  // The far edge of the front's top. He disappears behind it. (1px, because the front is a little smaller than the box and its edges are rounded.)
  const lip = k => seen(k, h - 1, thick - 1);
  // How much of the tray you see above that, up to its far edge. Less than nothing when it is almost shut.
  const inside = k => lip(k) - seen(k, h / 2 + top + rim / 2, (thick + deep) * k);

  return {
    g, face, lip, inside,
    // x is the middle of the drawer and hinge its lower edge, in px in the chapter. The reader looks from the height `from`, `far` away.
    place(x, hinge, from, far) {
      g.position.set(x, -hinge, 0);
      low = hinge;
      eye = from;
      D = far;
    },
    // 0 is shut, 1 is open. While you can't look into it, it is only a chat box. The tray slides out from behind it, because we look down on the box all the time.
    open(k) {
      front.visible = tray.visible = inside(k) > 0;
      tip.rotation.x = TILT * k;
      tray.scale.z = Math.max(.01, k);
    },
    dispose() { made.forEach(geometry => geometry.dispose()); },
  };
};
