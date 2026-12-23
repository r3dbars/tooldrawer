// Text to Speech. The bell points along +x. About 2.2 units long.
import { THREE, M, PI, box, cyl, group, lathe, mesh } from '../forms.js';
let G; const geo = () => G ??= {
  bell: lathe([[.3, -.62], [.33, -.3], [.42, .05], [.6, .45], [.86, .8], [1.02, .95], [1.0, .98], [.82, .82], [.55, .45], [.36, .02], [.2, -.3]], 72),
  lip: new THREE.TorusGeometry(1.01, .065, 18, 80), cap: cyl(.36, .36, .5, 48), seam: new THREE.TorusGeometry(.363, .022, 10, 48), end: cyl(.3, .24, .12, 48), horn: new THREE.SphereGeometry(.2, 32, 20),
  grip: box(.26, .78, .3, .1), trigger: box(.1, .22, .14, .04),
};
export const megaphone = () => {
  const g = geo(), o = new THREE.Group(), body = group(o), h = group(body);
  mesh(h, g.bell, M.white); mesh(h, g.lip, M.hot, 0, .96, 0, a => a.rotation.x = PI / 2); mesh(h, g.cap, M.hot, 0, -.72, 0);
  for (const y of [-.52, -.92]) mesh(h, g.seam, M.steel, 0, y, 0, a => a.rotation.x = PI / 2);
  mesh(h, g.end, M.steel, 0, -1.02, 0); mesh(h, g.horn, M.steel, 0, .28, 0); h.rotation.z = -PI / 2;
  const grip = mesh(body, g.grip, M.steel, -.52, -.62, 0, a => a.rotation.z = -.22), trigger = mesh(body, g.trigger, M.hot, -.3, -.5, 0, a => a.rotation.z = -.22);
  const mouth = new THREE.Object3D(); mouth.position.set(1, 0, 0); body.add(mouth);
  body.rotation.z = .28;
  // mouth: centre of the bell's opening, its +x points where the sound goes. act(): a shout, 0 to 1.
  o.userData = { body, mouth, grip, trigger, act: k => { body.scale.set(1 - .05 * k, 1 + .06 * k, 1 + .06 * k); trigger.position.x = -.3 - .06 * k; } };
  return o;
};
