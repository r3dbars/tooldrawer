// The ToolDrawer name as an object. The letters come from the real logo, and the bar of the T is a real drawer.
// It is built in logo units: 1336 wide, y up, the origin in the middle of the T's bar. Front faces sit at z = 0.
import { THREE, M, V3, box, extrude, group, mesh, roundRect, shapesOf } from './forms.js';
import { smooth, span, mix } from './ease.js';

export const WIDE = 1336, OX = 84, OY = 19.5, DEPTH = 54;   // logo width, centre of the T bar, thickness of the letters
export const STACK = { x: -484, y: 196, wide: 852 };          // the second line on phones
const CABINET = 132;                                         // how far back the drawer goes

let shapes;
const geometry = letters => shapes ??= {
  letters: letters.map(d => extrude(shapesOf(d), DEPTH)),
  stem: extrude((() => { const s = new THREE.Shape(); s.moveTo(-23, 0); s.lineTo(-23, -118); s.quadraticCurveTo(-23, -125, -16, -125); s.lineTo(16, -125); s.quadraticCurveTo(23, -125, 23, -118); s.lineTo(23, 0); return s; })(), DEPTH),
  front: extrude(roundRect(164, 39, 7), 9), pull: extrude(roundRect(48, 12, 5.9), 13, 2.4),
};
export const letterGeometry = letters => geometry(letters).letters;

export const makeWord = letters => {
  const G = geometry(letters), ink = M.ink.clone(), pull = M.hot.clone(), tray = M.tray; ink.emissive.set('#ffffff'); ink.emissiveIntensity = 0; pull.emissive.set('#ff4a1c'); pull.emissiveIntensity = 0;
  const g = new THREE.Group(), slab = (p, w, h, d, m, x, y, z) => mesh(p, new THREE.BoxGeometry(w, h, d), m, x, y, z);
  const spelling = G.letters.map(q => { const h = group(g); mesh(h, q, ink, -OX, OY, 0); return h; });
  const T = group(g), stem = mesh(T, G.stem, ink, 0, -19.5, 0);
  // The cabinet: five walls with an open mouth.
  const c = -CABINET / 2 - 9;
  slab(T, 164, 4, CABINET, ink, 0, 17.5, c); slab(T, 164, 4, CABINET, ink, 0, -17.5, c); slab(T, 4, 31, CABINET, ink, -80, 0, c); slab(T, 4, 31, CABINET, ink, 80, 0, c);
  slab(T, 164, 39, 4, ink, 0, 0, -CABINET - 7); slab(T, 156, 31, 1, tray, 0, 0, -CABINET - 3);
  // The drawer: a front, a pull and an orange tray.
  const drawer = group(T); mesh(drawer, G.front, ink); mesh(drawer, G.pull, pull, 0, -.5, 12);
  slab(drawer, 150, 2.5, 118, tray, 0, -13.5, -68); slab(drawer, 3, 25, 118, tray, -74, -1.5, -68); slab(drawer, 3, 25, 118, tray, 74, -1.5, -68); slab(drawer, 150, 25, 3, tray, 0, -1.5, -126); slab(drawer, 148, 26, 1.5, tray, 0, -1.5, -10);
  const mouth = new THREE.Object3D(); mouth.position.set(0, 4, -56); drawer.add(mouth);
  const w = {
    g, T, drawer, stem, spelling, mouth, ink, pull, wide: WIDE, shifts: G.letters.map(() => [0, 0]),
    // On phones the name stands on two lines, "Tool" over "Drawer", so it can be twice as big.
    layout(two) { w.two = two; w.wide = two ? STACK.wide : WIDE; w.shifts = w.shifts.map((_, i) => two && i > 2 ? [STACK.x, -STACK.y] : [0, 0]); spelling.forEach((h, i) => h.children[0].position.set(-OX + w.shifts[i][0], OY + w.shifts[i][1], 0)); return w; },
    open(k) { drawer.position.z = Math.max(0, k) * 104; },
    // 0 is a lit 3D object, 1 is flat white ink, exactly like the logo. `deep` keeps the thickness while the word turns.
    flat(k, deep = 1 - k) { const f = smooth(span(k, .72, 1)); ink.emissiveIntensity = f * 3.2; pull.emissiveIntensity = mix(.1, .36, f); g.scale.z = g.scale.x * mix(.015, 1, smooth(span(deep, 0, .4))); },
    mouthAt(v = new V3()) { g.updateWorldMatrix(true, true); return mouth.getWorldPosition(v); },
  };
  return w;
};
