// Remove Fillers & Pauses. A horseshoe magnet that pulls the ums out of a sentence. The ends point down. About 2.4 units long.
import { THREE, M, extrude, group, mesh } from '../forms.js';
const R = .98, r = .47, LEG = .72, TIP = .5; let G;
// One flat U, from y = 0 (where the legs start) up over the top.
const bend = () => { const s = new THREE.Shape(); s.moveTo(-R, -LEG); s.lineTo(-R, 0); s.absarc(0, 0, R, Math.PI, 0, true); s.lineTo(R, -LEG); s.lineTo(r, -LEG); s.lineTo(r, 0); s.absarc(0, 0, r, 0, Math.PI, false); s.lineTo(-r, -LEG); s.closePath(); return s; };
const end = () => { const s = new THREE.Shape(), w = (R - r) / 2; s.moveTo(-w, 0); s.lineTo(w, 0); s.lineTo(w, -TIP); s.lineTo(-w, -TIP); s.closePath(); return s; };
const geo = () => G ??= { bend: extrude(bend(), .52, .06, 28), end: extrude(end(), .52, .06) };
export const magnet = () => {
  const g = geo(), o = new THREE.Group(), body = group(o), h = group(body, 0, .22, .26);
  mesh(h, g.bend, M.hot); const ends = [-1, 1].map(s => mesh(h, g.end, M.white, s * (R + r) / 2, -LEG, 0));
  const pole = new THREE.Object3D(); pole.position.set(0, .22 - LEG - TIP, 0); body.add(pole); body.rotation.z = .3;
  // pole: the point between the two ends, where things get pulled to. act(): it trembles, as if something is about to jump.
  o.userData = { body, ends, pole, act: (k, t) => { body.position.x = Math.sin(t * 31) * .018 * k; body.position.y = Math.sin(t * 2.4) * .06 * k; } };
  return o;
};
