// The lens is a 3D ring on the stage and the parrot is an ordinary picture in the page. This is where the two meet: it works out where the ring is
// on the screen right now and gives it back as a CSS clip-path, so that the picture is only seen through the ring, however far that is tipped.
import { M, PI, THREE, V3, group, mesh } from '../../engine/forms.js';
import { lens } from '../../engine/kit/index.js';

// The lens in its own units, from the middle of the ring: the edge of the opening, the middle of the metal, its outer edge, and the end of the handle.
// GRIP is how thick the handle is, from its middle.
export const INNER = .605, METAL = .72, OUTER = .835, LENGTH = 2.02, GRIP = .165;

// The lens from the box of tools, drawn over the page and without its glass, because the picture has to stay clear.
// It turns round the middle of the ring, and its handle points straight down until it is turned.
export const makeLens = (S, parent) => {
  const it = group(parent), tool = lens(), { glass, handle } = tool.userData, [ring, , neck, collar, grip] = handle.children;
  it.add(tool); glass.visible = false; handle.rotation.z = 0; tool.position.y = -.6;
  // This lens gets as big as the screen, so it has to be tidier than in the box. The collar is as wide as the grip and hides its round top.
  collar.scale.set(1.27, 1.3, 1.27); grip.position.y -= .03;
  // And no single dots that look like dead pixels: the grip is matt, because a glint on orange comes out of the dither as a few blue ones, and the metal
  // shines by itself just enough that its darkest side never gets a few black ones.
  grip.material = Object.assign(M.hot.clone(), { roughness: 1, clearcoatRoughness: 1 });
  ring.material = neck.material = collar.material = Object.assign(M.steel.clone(), { emissive: new THREE.Color('#fff'), emissiveIntensity: .018 });
  // A thin orange line round the collar. There is only room for it when the lens is that big.
  it.userData.fine = mesh(handle, new THREE.TorusGeometry(.171, .008, 8, 64), M.hot, 0, -.53, 0, line => { line.rotation.x = PI / 2; });
  return S.toFront(it);
};

// The cut runs under the middle of the metal, so nobody ever sees it.
const STEPS = 48, p = new V3();
const RING = Array.from({ length: STEPS }, (_, i) => new V3(Math.cos(i / STEPS * 2 * PI) * METAL, Math.sin(i / STEPS * 2 * PI) * METAL, 0));

export const holeOf = (S, f, lens) => {
  const g = f.c.group.position, midX = S.cw / 2 - g.x, midY = S.ch / 2 + S.scroll - f.y0;
  let points = '';
  lens.updateWorldMatrix(true, false);
  for (const point of RING) {
    p.copy(point).applyMatrix4(lens.matrixWorld);
    const near = S.D / Math.max(60, S.D - p.z);  // the stage's own perspective
    points += `${points && ','}${(midX + (p.x - g.x - midX) * near).toFixed(1)}px ${(midY + (g.y - p.y - midY) * near).toFixed(1)}px`;
  }
  return `polygon(${points})`;
};
