// Background Remover. The blades point up, the pivot is at 0,0. About 2.8 units long.
import { THREE, M, PI, box, cyl, group, mesh } from '../forms.js';
let G; const geo = () => {
  if (G) return G; const b = new THREE.Shape(); b.moveTo(-.13, -.12); b.lineTo(.15, -.08); b.quadraticCurveTo(.17, .8, .02, 1.42); b.quadraticCurveTo(-.11, .9, -.13, -.12);
  return G = { blade: new THREE.ExtrudeGeometry(b, { depth: .06, bevelEnabled: true, bevelSize: .025, bevelThickness: .025, bevelSegments: 2, curveSegments: 20 }), arm: box(.17, .62, .13, .05, 3), loop: new THREE.TorusGeometry(.33, .1, 20, 52), pin: cyl(.09, .09, .26, 28), slot: box(.12, .025, .02, .005, 1) };
};
export const scissors = () => {
  const g = geo(), o = new THREE.Group(), body = group(o);
  const half = s => {
    const h = group(body); mesh(h, g.blade, M.steel, 0, 0, s * .055 - .03, a => a.scale.x = s);
    mesh(h, g.arm, M.hot, -s * .13, -.4, s * .05, a => a.rotation.z = -s * .3); mesh(h, g.loop, M.hot, -s * .34, -.94, s * .04, a => a.scale.set(.88, 1.1, 1)); return h;
  };
  const halves = [half(1), half(-1)]; mesh(body, g.pin, M.dark, 0, 0, 0, a => a.rotation.x = PI / 2); mesh(body, g.slot, M.steel, 0, 0, .135, a => a.rotation.z = .6);
  const cut = new THREE.Object3D(); cut.position.set(0, .62, 0); body.add(cut);
  const open = a => { halves[0].rotation.z = -a; halves[1].rotation.z = a; }; open(.22);
  // open(angle): 0 is shut, .5 is wide open. cut: where the blades meet while cutting.
  o.userData = { body, halves, cut, open, act: (k, t) => open(.16 + .2 * Math.abs(Math.sin(t * 5)) * k) };
  return o;
};
