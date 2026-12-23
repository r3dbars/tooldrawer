// Image Upscaler. The ring's centre is at 0,0 once `body` is not leaning. Ring radius .72, about 2.4 units long.
import { THREE, M, cyl, group, mesh } from '../forms.js';
let G; const geo = () => G ??= { ring: new THREE.TorusGeometry(.72, .115, 24, 88), lip: new THREE.TorusGeometry(.64, .025, 10, 88), glass: new THREE.SphereGeometry(.7, 56, 28), neck: cyl(.1, .1, .26, 32), collar: cyl(.135, .135, .07, 32), grip: new THREE.CapsuleGeometry(.165, .72, 12, 36) };
export const lens = () => {
  const g = geo(), o = new THREE.Group(), body = group(o), h = group(body);
  mesh(h, g.ring, M.steel, 0, .48, 0); const glass = mesh(h, g.glass, M.glass, 0, .48, 0, a => a.scale.z = .16);
  mesh(h, g.neck, M.steel, 0, -.42, 0); mesh(h, g.collar, M.steel, 0, -.53, 0); mesh(h, g.grip, M.hot, 0, -.98, 0);
  h.rotation.z = .5; h.position.y = .12; const eye = new THREE.Object3D(); eye.position.set(0, .48, 0); h.add(eye);
  // eye: centre of the glass. glass.visible = false leaves an open ring, for looking at a real photo through it. radius: inside of the ring.
  o.userData = { body, handle: h, glass, eye, radius: .605, act: (k, t) => { body.position.x = Math.sin(t * 2.2) * .12 * k; body.rotation.z = Math.sin(t * 2.2) * .12 * k; } };
  return o;
};
