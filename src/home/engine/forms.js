// Shapes and materials. Keep to these materials so everything on the page belongs to one box of tools.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
export { THREE, RoundedBoxGeometry };
export const V2 = THREE.Vector2, V3 = THREE.Vector3, PI = Math.PI;

const phys = (color, metalness, roughness, clearcoat, more = {}) => new THREE.MeshPhysicalMaterial({ color, metalness, roughness, clearcoat, ...more });
// Shared, so never change these at run time. Clone one first if you need to animate it.
export const M = {
  steel: phys('#e9edf6', 1, .16, 1),                                       // blades, rings, ferrules
  white: phys('#f4f6ff', .1, .35, .7, { side: THREE.DoubleSide }),          // bodies
  hot: phys('#ff4a1c', .05, .32, .8, { side: THREE.DoubleSide }),           // handles. The only warm colour.
  dark: new THREE.MeshStandardMaterial({ color: '#30344a', metalness: .6, roughness: .4 }),
  glass: phys('#5a6cff', .2, .06, 1),                                       // the lens
  blue: phys('#4a5cff', .15, .35, .6),                                      // quiet objects
  ink: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: .5, metalness: .05 }), // the letters, paper, drawers
  tray: new THREE.MeshStandardMaterial({ color: '#ff4a1c', roughness: .8, side: THREE.DoubleSide, emissive: '#ff4a1c', emissiveIntensity: .12 }), // inside every drawer
};

export const mesh = (parent, geometry, material, x = 0, y = 0, z = 0, tweak) => {
  const m = new THREE.Mesh(geometry, material); m.position.set(x, y, z); tweak?.(m); parent?.add(m); return m;
};
export const group = (parent, x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.position.set(x, y, z); parent?.add(g); return g; };
export const cyl = (top, bottom, height, sides = 40) => new THREE.CylinderGeometry(top, bottom, height, sides);
export const lathe = (points, sides = 56) => new THREE.LatheGeometry(points.map(p => new V2(...p)), sides);
export const box = (w, h, d, r = 3, seg = 4) => new RoundedBoxGeometry(w, h, d, seg, r);
export const tube = (points, radius, along = 90, around = 18, tension = .35) =>
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(p => new V3(p[0], p[1], p[2] ?? 0)), false, 'catmullrom', tension), along, radius, around);

// A rectangle with round corners, centred on 0,0.
export const roundRect = (w, h, r) => {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y); return s;
};
// Gives a flat shape thickness. The front face ends up at z = 0 and the body goes back from there.
export const extrude = (shape, depth, bevel = 1.6, curve = 14) => {
  const g = new THREE.ExtrudeGeometry(shape, { depth: depth - 2 * bevel, bevelEnabled: true, bevelSize: bevel, bevelOffset: -bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: curve });
  g.translate(0, 0, bevel - depth); return g;
};
// Turns an SVG path (y down) into shapes (y up).
export const shapesOf = d => {
  const flip = pts => pts.map(p => new V2(p.x, -p.y)), out = [];
  const svg = new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="${d}"/></svg>`);
  for (const path of svg.paths) for (const s of SVGLoader.createShapes(path)) {
    const { shape, holes } = s.extractPoints(14), n = new THREE.Shape(flip(shape));
    n.holes = holes.map(h => new THREE.Path(flip(h))); out.push(n);
  }
  return out;
};

// A real picture on the stage. It comes out in the six colours. The plane is 1 by 1, so scale.set(width, height, 1) puts it exactly over an HTML box.
// `light` brightens or darkens it. `warm` is how much of its colour survives: 1 lets reds and yellows turn orange, 0 is all blue. Both can change at any time
// through o.userData.light.value and o.userData.warm.value. lit: true makes it a printed sheet that the lamp shines on.
export const photo = (url, { light = 1, warm = 1, lit = false } = {}) => {
  const map = new THREE.TextureLoader().load(url); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  const look = { map, alphaTest: .5, side: THREE.DoubleSide }, m = lit ? new THREE.MeshStandardMaterial({ ...look, roughness: .7 }) : new THREE.MeshBasicMaterial({ ...look, toneMapped: false }), dial = { light: { value: light }, warm: { value: warm } };
  m.onBeforeCompile = s => { Object.assign(s.uniforms, dial); s.fragmentShader = 'uniform float light, warm;\n' + s.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(.3, .59, .11))), diffuseColor.rgb, warm) * light;'); };
  m.customProgramCacheKey = () => 'photo'; const o = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m); o.userData = dial; return o;
};

// Lets one object appear and disappear in dither: const show = fadable(object); show(.4). Call it once, after the object is complete.
// It works by darkening. Black is empty on this page, so a dark thing breaks up and is gone.
export const fadable = o => {
  const level = { value: 1 }, copies = new Map();
  const copyOf = from => {
    const m = from.clone(), was = from.onBeforeCompile, key = from.customProgramCacheKey();
    m.onBeforeCompile = (s, r) => { was.call(from, s, r); s.uniforms.level = level; s.fragmentShader = 'uniform float level;\n' + s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\ngl_FragColor.rgb *= level;'); };
    m.customProgramCacheKey = () => 'fadable ' + key; return m;
  };
  o.traverse(q => { if (!q.isMesh) return; if (!copies.has(q.material)) copies.set(q.material, copyOf(q.material)); q.material = copies.get(q.material); });
  return k => { level.value = k * k; o.visible = k > .02; };
};

// One drawer in its cabinet, any size, in the same style as the bar of the T. The middle of the closed front is at 0,0,0 and the cabinet goes back from there.
// open(0) is shut, open(1) is out. `inside` is a marker in the middle of the tray, for things that come out or go in.
export const makeDrawer = (w, h, d, { cabinet = true } = {}) => {
  const g = new THREE.Group(), drawer = group(g), t = Math.max(1.2, Math.min(w, h) * .075), slab = (p, sx, sy, sz, m, x, y, z) => mesh(p, new THREE.BoxGeometry(sx, sy, sz), m, x, y, z);
  const front = mesh(drawer, extrude(roundRect(w, h, Math.min(w, h) * .18), t * 2.2, t * .4), M.ink), pull = mesh(drawer, extrude(roundRect(w * .3, Math.min(h * .3, w * .09), Math.min(h * .145, w * .044)), t * 3, t * .6), M.hot, 0, 0, t * 2.4);
  const tw = w - t * 4, th = h * .64, td = d * .9, y = -h * .04, z = -td / 2 - t * 2;
  slab(drawer, tw, t * .6, td, M.tray, 0, y - th / 2, z); for (const s of [-1, 1]) slab(drawer, t * .7, th, td, M.tray, s * tw / 2, y, z); slab(drawer, tw, th, t * .7, M.tray, 0, y, z - td / 2); slab(drawer, tw, th, t * .4, M.tray, 0, y, -t * 2.4);
  if (cabinet) { const c = -d / 2 - t * 2.2; for (const s of [-1, 1]) { slab(g, w, t, d, M.ink, 0, s * (h / 2 - t / 2), c); slab(g, t, h - t * 2, d, M.ink, s * (w / 2 - t / 2), 0, c); } slab(g, w, h, t, M.ink, 0, 0, -d - t * 2); }
  const inside = new THREE.Object3D(); inside.position.set(0, 0, z); drawer.add(inside);
  return { g, drawer, front, pull, inside, open: k => { drawer.position.z = Math.max(0, k) * d * .82; } };
};
