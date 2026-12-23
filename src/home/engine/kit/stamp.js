// Add Captions. A rubber stamp: it comes down and leaves a word behind. The rubber faces down. About 2.6 units tall.
import { THREE, M, box, group, lathe, mesh } from '../forms.js';
let G; const geo = () => G ??= {
  knob: lathe([[.001, 1.42], [.2, 1.4], [.36, 1.28], [.43, 1.08], [.38, .86], [.24, .7], [.17, .58]], 48),
  neck: lathe([[.17, .6], [.15, .34], [.17, .05], [.26, -.2], [.46, -.38], [.6, -.44]], 48),
  collar: new THREE.TorusGeometry(.19, .045, 12, 44), block: box(1.72, .42, .96, .09), rubber: box(1.6, .14, .86, .04),
};
export const stamp = () => {
  const g = geo(), o = new THREE.Group(), body = group(o);
  mesh(body, g.knob, M.hot); mesh(body, g.neck, M.white); mesh(body, g.collar, M.steel, 0, .58, 0, a => a.rotation.x = Math.PI / 2);
  mesh(body, g.block, M.white, 0, -.63, 0); mesh(body, g.rubber, M.dark, 0, -.91, 0);
  const face = new THREE.Object3D(); face.position.set(0, -.98, 0); body.add(face); body.rotation.z = -.16;
  // face: the middle of the rubber, the part that touches the page. act(): small thumps.
  o.userData = { body, face, act: (k, t) => { const b = Math.abs(Math.sin(t * 4.2)); body.position.y = b * .16 * k; body.scale.set(1 + (1 - b) * .03 * k, 1 - (1 - b) * .05 * k, 1); } };
  return o;
};
