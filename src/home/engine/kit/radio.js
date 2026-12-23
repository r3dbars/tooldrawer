// Not a tool: the orange radio from the photo. It is the thing the page's running example is about. About 3 units wide and 2.1 tall, without the aerial.
import { THREE, M, box, cyl, group, mesh, tube } from '../forms.js';
let G; const geo = () => {
  if (G) return G;
  const holes = [[0, 0]]; for (let ring = 1; ring < 8; ring++) for (let i = 0; i < ring * 6; i++) { const a = i / (ring * 6) * Math.PI * 2; holes.push([Math.cos(a) * ring * .092, Math.sin(a) * ring * .092]); }
  return G = {
    body: box(3, 2.1, .95, .3, 6), ring: new THREE.TorusGeometry(.78, .05, 14, 80), plate: cyl(.77, .77, .06, 64), hole: new THREE.CircleGeometry(.03, 8), holes,
    window: box(1.02, .5, .09, .09), scale: box(.88, .36, .1, .05), tick: new THREE.BoxGeometry(.018, .13, .02), needle: new THREE.BoxGeometry(.035, .28, .02),
    knob: cyl(.3, .34, .24, 56), cap: cyl(.23, .23, .05, 48), mark: new THREE.BoxGeometry(.04, .17, .02), rib: new THREE.BoxGeometry(.035, .22, .035),
    grip: new THREE.CapsuleGeometry(.09, 1.55, 10, 28), arm: tube([[0, 0], [.06, .16], [.2, .24]], .055, 24, 12), hinge: cyl(.12, .12, .16, 28), foot: cyl(.12, .1, .1, 24),
    pole: [cyl(.034, .034, .62, 16), cyl(.024, .024, .6, 16), cyl(.015, .015, .55, 12)], tip: new THREE.SphereGeometry(.05, 16, 12),
  };
};
export const radio = () => {
  const g = geo(), o = new THREE.Group(), body = group(o), F = .475, flat = a => a.rotation.x = Math.PI / 2;
  mesh(body, g.body, M.hot);
  // the speaker, on the left
  const speaker = group(body, -.42, -.02, F); mesh(speaker, g.plate, M.white, 0, 0, .02, flat); mesh(speaker, g.ring, M.steel, 0, 0, .04);
  const dots = new THREE.InstancedMesh(g.hole, M.dark, g.holes.length), at = new THREE.Matrix4(); g.holes.forEach(([x, y], i) => dots.setMatrixAt(i, at.makeTranslation(x, y, .056))); speaker.add(dots);
  // the dial, top right, with a needle that can move
  const dial = group(body, .9, .47, F); mesh(dial, g.window, M.steel, 0, 0, .01); mesh(dial, g.scale, M.white, 0, 0, .04);
  for (let i = 0; i < 7; i++) mesh(dial, g.tick, M.dark, -.36 + i * .12, .08, .096); const needle = mesh(dial, g.needle, M.hot, .1, 0, .1);
  // the knob under it
  const knob = group(body, .9, -.4, F + .12); mesh(knob, g.knob, M.white, 0, 0, 0, flat); mesh(knob, g.cap, M.steel, 0, 0, .13, flat); mesh(knob, g.mark, M.hot, 0, .13, .165);
  for (let i = 0; i < 20; i++) { const a = i / 20 * Math.PI * 2; mesh(knob, g.rib, M.white, Math.cos(a) * .32, Math.sin(a) * .32, 0, r => { r.rotation.set(Math.PI / 2, 0, 0); r.rotation.order = 'ZXY'; r.rotation.z = a; }); }
  // handle, feet, aerial
  mesh(body, g.grip, M.white, .18, 1.36, 0, a => a.rotation.z = Math.PI / 2); for (const s of [-1, 1]) { mesh(body, g.arm, M.steel, .18 + s * 1.12, 1.1, 0, a => a.scale.x = -s); mesh(body, g.hinge, M.steel, .18 + s * 1.12, 1.08, 0, flat); mesh(body, g.foot, M.white, s * 1.05, -1.09, .15); }
  const aerial = group(body, .3, 1.06, -.3); aerial.rotation.z = -.95; let y = 0; g.pole.forEach((p, i) => { const l = [.62, .6, .55][i]; mesh(aerial, p, M.steel, 0, y + l / 2, 0); y += l * .94; }); mesh(aerial, g.tip, M.steel, 0, y + .03, 0);
  const mouth = new THREE.Object3D(); mouth.position.set(-.42, -.02, F + .1); body.add(mouth);
  // tune(k): 0 to 1 along the dial, turns the knob with it. mouth: where the sound comes out. act(): playing music to itself.
  const tune = k => { needle.position.x = -.36 + k * .72; knob.rotation.z = -k * 4.4; };
  o.userData = { body, knob, needle, aerial, mouth, tune, act: (k, t) => { body.scale.set(1 + Math.sin(t * 9) * .008 * k, 1 + Math.sin(t * 9 + 1.5) * .012 * k, 1); body.rotation.z = Math.sin(t * 4.5) * .025 * k; } };
  tune(.6); return o;
};
