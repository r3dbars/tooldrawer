// Speech to Text. The point is at the bottom, straight down once `lean` is 0. About 2.8 units long.
import { THREE, M, PI, cyl, group, mesh } from '../forms.js';
let G; const geo = () => G ??= {
  barrel: cyl(.24, .24, 1.75, 6), wood: cyl(.24, .055, .5, 6), lead: cyl(.056, .004, .13, 16), ferrule: cyl(.25, .25, .26, 40), ring: new THREE.TorusGeometry(.252, .018, 8, 40), rubber: new THREE.CapsuleGeometry(.225, .18, 8, 32),
};
export const pencil = () => {
  const g = geo(), o = new THREE.Group(), body = group(o);
  mesh(body, g.barrel, M.white, 0, .1, 0); mesh(body, g.wood, M.steel, 0, -1.02, 0); mesh(body, g.lead, M.dark, 0, -1.33, 0); mesh(body, g.ferrule, M.steel, 0, 1.08, 0);
  for (const y of [1.02, 1.14]) mesh(body, g.ring, M.dark, 0, y, 0, a => a.rotation.x = PI / 2);
  mesh(body, g.rubber, M.hot, 0, 1.3, 0);
  const tip = new THREE.Object3D(); tip.position.set(0, -1.395, 0); body.add(tip); body.rotation.z = -.5;
  // tip: the point of the lead. body.rotation.z is the lean.
  o.userData = { body, tip, act: (k, t) => { body.rotation.z = -.5 + Math.sin(t * 13) * .07 * k; body.position.y = Math.abs(Math.sin(t * 9)) * .06 * k; } };
  return o;
};
