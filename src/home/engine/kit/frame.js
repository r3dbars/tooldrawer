// Reframe Video. Four orange corners on steel rails, so it can go from wide to tall. The middle of the opening is at 0,0.
import { THREE, M, box, group, mesh } from '../forms.js';
const LONG = .62, FAT = .24; let G;
const geo = () => G ??= { bar: box(LONG, FAT, .34, .06), post: box(FAT, LONG, .34, .06), rail: new THREE.CylinderGeometry(.075, .075, 1, 20) };
export const frame = () => {
  const g = geo(), o = new THREE.Group(), body = group(o), corners = [], rails = [];
  for (const [x, y] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) { const c = group(body); mesh(c, g.bar, M.hot, -x * (LONG - FAT) / 2, 0, 0); mesh(c, g.post, M.hot, 0, -y * (LONG - FAT) / 2, 0); c.userData = { x, y }; corners.push(c); }
  for (let i = 0; i < 4; i++) rails.push(mesh(body, g.rail, M.steel, 0, 0, 0, a => { if (i % 2 === 0) a.rotation.z = Math.PI / 2; }));
  // size(w, h) sets the opening, in units. The rails slide inside the corners. `corners` can be moved one by one if a chapter wants them to arrive separately.
  const size = (w, h) => { const X = w / 2 + FAT / 2, Y = h / 2 + FAT / 2; corners.forEach(c => c.position.set(c.userData.x * X, c.userData.y * Y, 0)); rails.forEach((r, i) => { const flat = i % 2 === 0; r.position.set(flat ? 0 : (i === 1 ? X : -X), flat ? (i === 0 ? Y : -Y) : 0, 0); r.scale.y = Math.max(.01, flat ? w + FAT : h + FAT); }); o.userData.w = w; o.userData.h = h; };
  // shape(0) is wide, 16 to 9. shape(1) is tall, 9 to 16. Both have the same long side.
  o.userData = { body, corners, rails, size, shape: k => size(2.1 + (1.18 - 2.1) * k, 1.18 + (2.1 - 1.18) * k), act: (k, t) => o.userData.shape(1 - .5 * k * (.5 + .5 * Math.sin(t * 2.2))) };
  o.userData.shape(1); body.rotation.z = -.1; return o;
};
