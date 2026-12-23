// Nine tools that are nearly letters, and the morph that finishes the job.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
const V2 = THREE.Vector2, V3 = THREE.Vector3, PI = Math.PI;
const M = {
  steel: () => new THREE.MeshPhysicalMaterial({ color: '#eef1fa', metalness: .5, roughness: .24, clearcoat: 1 }),
  white: () => new THREE.MeshPhysicalMaterial({ color: '#f4f6ff', metalness: .1, roughness: .35, clearcoat: .7, side: THREE.DoubleSide }),
  hot: () => new THREE.MeshPhysicalMaterial({ color: '#ff4a1c', metalness: .05, roughness: .32, clearcoat: .8, side: THREE.DoubleSide }),
  dark: () => new THREE.MeshStandardMaterial({ color: '#30344a', metalness: .6, roughness: .4 }),
  glass: () => new THREE.MeshPhysicalMaterial({ color: '#0d1140', metalness: .2, roughness: .1, clearcoat: 1 }),
  blue: () => new THREE.MeshPhysicalMaterial({ color: '#5a6cff', metalness: .2, roughness: .1, clearcoat: 1 }),
};
const add = (p, geom, m, x = 0, y = 0, z = 0, f) => { const a = new THREE.Mesh(geom, m); a.position.set(x, y, z); f?.(a); p.add(a); return a; };
const cyl = (a, b, h, n = 40) => new THREE.CylinderGeometry(a, b, h, n, 6), box = (w, h, d, r = 3) => new RoundedBoxGeometry(w, h, d, 3, r), tube = (pts, r, n = 90, k = 18) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(q => new V3(q[0], q[1], q[2] ?? 0)), false, 'catmullrom', .35), n, r, k);
const lie = a => { a.rotation.x = PI / 2; }, side = a => { a.rotation.z = PI / 2; };
const arc = (r, a0, a1, n, cx = 0, cy = 0) => Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + (a1 - a0) * i / n) * PI / 180; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; });

const BUILD = [
  // o  magnifier
  m => { const g = new THREE.Group(); add(g, new THREE.TorusGeometry(50, 17, 22, 72), m.steel); add(g, new THREE.SphereGeometry(38, 40, 20), m.glass, 0, 0, 0, a => a.scale.z = .22); const h = new THREE.Group(); h.rotation.z = PI / 4; add(h, cyl(10, 10, 18), m.steel, 0, -73, 0); add(h, new THREE.CapsuleGeometry(15, 46, 10, 30), m.hot, 0, -112, 0); g.add(h); return g; },
  // o  roll of tape
  m => { const g = new THREE.Group(), ring = (a, b, d, n = 64) => new THREE.LatheGeometry([[a, -d], [b - 3, -d], [b, -d + 3], [b, d - 3], [b - 3, d], [a, d], [a, -d]].map(q => new V2(...q)), n); add(g, ring(41, 67, 25), m.white, 0, 0, 0, lie); add(g, ring(32, 42, 27), m.hot, 0, 0, 0, lie); add(g, box(44, 4, 48, 1.5), m.white, 26, -66, 0, a => a.rotation.z = -.12); return g; },
  // l  pencil
  m => { const g = new THREE.Group(); add(g, cyl(23, 23, 92, 6), m.white, 0, 3, 0); add(g, cyl(23, 6, 34, 6), m.steel, 0, -60, 0); add(g, cyl(6, .5, 10, 16), m.dark, 0, -81, 0); add(g, cyl(24, 24, 15), m.steel, 0, 54, 0); add(g, new THREE.CapsuleGeometry(21, 8, 8, 32), m.hot, 0, 66, 0); for (const y of [50, 58]) add(g, new THREE.TorusGeometry(24, 1.6, 8, 40), m.dark, 0, y, 0, lie); return g; },
  // D  protractor
  m => { const g = new THREE.Group(), half = (l, r, cx) => { const s = new THREE.Shape(); s.moveTo(l, -r); s.lineTo(cx, -r); s.absarc(cx, 0, r, -PI / 2, PI / 2, false); s.lineTo(l, r); s.lineTo(l, -r); return s; }, s = half(-77, 82, -4); s.holes = [new THREE.Path(half(-34, 40, -2).getPoints(30).reverse())]; const e = new THREE.ExtrudeGeometry(s, { depth: 14, bevelEnabled: true, bevelSize: 2, bevelOffset: -2, bevelThickness: 2, bevelSegments: 2, curveSegments: 36 }); e.translate(0, 0, -7); add(g, e, m.blue); for (let a = -80; a <= 80; a += 10) { const big = a % 40 === 0, l = big ? 20 : 11, r = 76 - l / 2; add(g, new THREE.BoxGeometry(l, 3.6, 21), m.white, -4 + Math.cos(a * PI / 180) * r, Math.sin(a * PI / 180) * r, 0, q => q.rotation.z = a * PI / 180); } for (let y = -60; y <= 60; y += 15) add(g, new THREE.BoxGeometry(y % 30 ? 11 : 18, 3.6, 21), m.white, -68, y, 0); return g; },
  // r  hex key
  m => { const g = new THREE.Group(); add(g, tube([[-22, -60], [-22, -30], [-22, 2], [-17, 28], [2, 42], [24, 44], [45, 44]], 19, 90, 6), m.steel); add(g, cyl(23, 23, 44, 30), m.hot, -22, -40, 0); add(g, cyl(18.5, 18.5, 3, 6), m.steel, 45, 44, 0, side); return g; },
  // a  open padlock
  m => { const g = new THREE.Group(); add(g, box(112, 66, 46, 12), m.hot, 2, -29, 0); add(g, tube([[42, -6], [42, 6], ...arc(39, 0, 172, 12, 3, 12)], 12.5), m.steel); add(g, new THREE.SphereGeometry(12.5, 20, 14), m.steel, 3 - 39 * .99, 17.5, 0); add(g, cyl(10, 10, 50), m.dark, 0, -22, 0, lie); add(g, new THREE.BoxGeometry(8, 24, 50), m.dark, 0, -36, 0); return g; },
  // w  folding ruler
  m => { const g = new THREE.Group(), p = [[-86, 50], [-45, -46], [0, 44], [45, -46], [86, 50]]; for (let i = 0; i < 4; i++) { const [a, b] = [p[i], p[i + 1]], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy), h = new THREE.Group(); h.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, i % 2 ? 7 : -7); h.rotation.z = Math.atan2(dy, dx); add(h, box(l + 26, 30, 12, 4), m.white); for (let k = -4; k <= 4; k++) add(h, new THREE.BoxGeometry(3, k % 2 ? 9 : 15, 14), m.dark, k * l / 10, (k % 2 ? 10 : 7), 0); g.add(h); } p.forEach(([x, y], i) => add(g, cyl(i % 4 ? 13 : 8, i % 4 ? 13 : 8, 34), m.hot, x, y, 0, lie)); return g; },
  // e  patch cable
  m => { const g = new THREE.Group(); add(g, tube([[-30, -3], [0, -4], [30, -4], [46, 2], ...arc(48, 22, 298, 16)], 14.5, 140), m.white); add(g, new THREE.SphereGeometry(14.5, 20, 14), m.white, -30, -3, 0); const j = new THREE.Group(); j.position.set(23, -42, 0); j.rotation.z = 28 * PI / 180 - PI / 2; add(j, cyl(16, 19, 30), m.hot, 0, 10, 0); add(j, cyl(8.500, 8.500, 26), m.steel, 0, 36, 0); add(j, new THREE.SphereGeometry(9, 18, 12), m.steel, 0, 50, 0); g.add(j); return g; },
  // r  hammer
  m => { const g = new THREE.Group(); add(g, cyl(14, 19, 66), m.hot, -23, -29, 0); add(g, cyl(11, 13, 34), m.white, -23, 14, 0); add(g, box(40, 34, 34, 6), m.steel, -20, 43, 0); add(g, cyl(12, 12, 22), m.steel, 8, 43, 0, side); add(g, cyl(21, 21, 24), m.steel, 30, 43, 0, side); add(g, box(26, 11, 26, 4), m.steel, -44, 50, 0, a => a.rotation.z = .45); return g; },
];

// Flatten a group into meshes whose vertices already sit in the group's own space.
const bake = g => { g.updateMatrixWorld(true); const o = []; g.traverse(q => { if (!q.isMesh) return; const e = q.geometry.clone().applyMatrix4(q.matrixWorld); for (const k of Object.keys(e.attributes)) if (k !== 'position' && k !== 'normal') e.deleteAttribute(k); o.push(new THREE.Mesh(e, q.material)); }); return o; };
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const scatter = (geos, n) => { const tri = []; let tot = 0; const a = new V3(), b = new V3(), c = new V3(), u = new V3(), w = new V3(); for (const e of geos) { const p = e.attributes.position, ix = e.index, m = ix ? ix.count : p.count, at = i => ix ? ix.getX(i) : i; for (let i = 0; i < m; i += 3) { a.fromBufferAttribute(p, at(i)); b.fromBufferAttribute(p, at(i + 1)); c.fromBufferAttribute(p, at(i + 2)); u.subVectors(b, a); w.subVectors(c, a); const x = u.clone().cross(w), ar = x.length(); if (ar < 1e-5) continue; tot += ar; tri.push([tot, a.x, a.y, a.z, u.x, u.y, u.z, w.x, w.y, w.z, x.x / ar, x.y / ar, x.z / ar]); } }
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3); let j = 0; for (let i = 0; i < n; i++) { const t = (i + rnd()) / n * tot; while (j < tri.length - 1 && tri[j][0] < t) j++; const q = tri[j]; let r = rnd(), s = rnd(); if (r + s > 1) { r = 1 - r; s = 1 - s; } for (let k = 0; k < 3; k++) { P[i * 3 + k] = q[1 + k] + q[4 + k] * r + q[7 + k] * s; N[i * 3 + k] = q[10 + k]; } } return { P, N, n }; };
// The samples sorted into squares, so that the nearest one can be found without asking all of them.
const SQ = 9, gridOf = S => { if (S.grid) return S.grid; const { P, n } = S; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let o = 0; o < n * 3; o += 3) { x0 = Math.min(x0, P[o]); x1 = Math.max(x1, P[o]); y0 = Math.min(y0, P[o + 1]); y1 = Math.max(y1, P[o + 1]); }
  const W = Math.floor((x1 - x0) / SQ) + 1, H = Math.floor((y1 - y0) / SQ) + 1, cells = Array.from({ length: W * H }, () => []); for (let o = 0; o < n * 3; o += 3) cells[Math.floor((P[o + 1] - y0) / SQ) * W + Math.floor((P[o] - x0) / SQ)].push(o); return S.grid = { x: x0, y: y0, W, H, cells }; };
// Give every vertex of e a second home on the other surface, preferring places that face the same way. It looks in the square where the
// vertex is, then in rings around it, and stops when a ring is farther away than the best place so far.
const wrap = (e, S, sink) => { const p = e.attributes.position.array, n = e.attributes.normal.array, m = p.length, q = new Float32Array(m), r = new Float32Array(m), { P, N } = S, G = gridOf(S), keep = (v, n) => Math.max(0, Math.min(n - 1, Math.floor(v / SQ))); for (let i = 0; i < m; i += 3) { const x = p[i], y = p[i + 1], z = p[i + 2], a = n[i], b = n[i + 1], d = n[i + 2]; let best = 1e12, k = 0; const gx = keep(x - G.x, G.W), gy = keep(y - G.y, G.H);
  for (let ring = 0; ring < G.W + G.H; ring++) {
    if (ring > 1 && ((ring - 1) * SQ) ** 2 >= best) break;
    for (let v = gy - ring; v <= gy + ring; v++) { if (v < 0 || v >= G.H) continue; const edge = v === gy - ring || v === gy + ring; for (let u = gx - ring; u <= gx + ring; u += edge || !ring ? 1 : 2 * ring) { if (u < 0 || u >= G.W) continue; for (const o of G.cells[v * G.W + u]) { const X = P[o] - x, Y = P[o + 1] - y, Z = P[o + 2] - z, far = X * X + Y * Y + Z * Z * .4 + 900 * (1 - a * N[o] - b * N[o + 1] - d * N[o + 2]); if (far < best) { best = far; k = o; } } } }
  }
  for (let h = 0; h < 3; h++) { r[i + h] = N[k + h]; q[i + h] = P[k + h] - N[k + h] * sink; } } e.morphAttributes.position = [new THREE.BufferAttribute(q, 3)]; e.morphAttributes.normal = [new THREE.BufferAttribute(r, 3)]; };

export const letterTool = (i, letterGeo) => {
  const m = Object.fromEntries(Object.entries(M).map(([k, f]) => [k, f()])), meshes = bake(BUILD[i](m)), o = new THREE.Group(), tool = new THREE.Group(); meshes.forEach(q => { q.frustumCulled = false; tool.add(q); }); o.add(tool);
  letterGeo.computeBoundingBox(); const c = letterGeo.boundingBox.getCenter(new V3()), lg = letterGeo.clone().translate(-c.x, -c.y, -c.z).rotateY(PI), ink = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: .5, metalness: .05, emissive: '#ffffff', emissiveIntensity: 0 }), letter = new THREE.Mesh(lg, ink); letter.frustumCulled = false; letter.visible = false; o.add(letter); o.visible = false;
  const base = Object.values(m).map(q => [q, q.color.clone(), q.metalness, q.roughness, q.clearcoat ?? 0]), W = new THREE.Color('#ffffff'); let ready = false;
  return { o, c, prep() { if (ready) return; ready = true; const L = scatter([lg], 1800), S = scatter(meshes.map(q => q.geometry), 2200); meshes.forEach(q => { wrap(q.geometry, L, 2.5); q.updateMorphTargets(); }); wrap(lg, S, 3); letter.updateMorphTargets(); },
    // s: 0 is the tool exactly, 1 is the letter exactly
    morph(s, glow = 0) { letter.visible = s > .02; tool.visible = s < .985; if (ready) { meshes.forEach(q => q.morphTargetInfluences[0] = s); letter.morphTargetInfluences[0] = 1 - s; } const k = Math.min(1, s * 1.25); base.forEach(([q, col, me, ro, cc]) => { q.color.copy(col).lerp(W, k * k); q.metalness = me + (.05 - me) * k; q.roughness = ro + (.5 - ro) * k; if (q.clearcoat !== undefined) q.clearcoat = cc * (1 - k) + 1e-3; }); ink.emissiveIntensity = glow; } };
};
