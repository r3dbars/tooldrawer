// Clean Up Audio. Bristles at the bottom. About 2.7 units long.
import { THREE, M, V3, box, group, lathe, mesh } from '../forms.js';
let G; const N = 17 * 4, geo = () => G ??= {
  handle: lathe([[.001, 1.5], [.1, 1.46], [.15, 1.3], [.12, 1.0], [.15, .6], [.2, .25], [.19, .02]], 44), ferrule: box(.98, .4, .3, .07), band: box(1.0, .035, .32, .015, 2), hair: new THREE.CapsuleGeometry(.036, .74, 6, 8),
  place: (() => { const q = new THREE.Quaternion(), e = new THREE.Euler(); return Array.from({ length: N }, (_, i) => { const u = (i % 17) / 16 - .5, v = Math.floor(i / 17) / 3 - .5; e.set(v * .16, 0, u * .24); q.setFromEuler(e); return new THREE.Matrix4().compose(new V3(u * .88 + u * .1, -.72 - .06 * Math.cos(u * 3), v * .2), q, new V3(1, 1, 1)); }); })(),
};
export const brush = () => {
  const g = geo(), o = new THREE.Group(), body = group(o), h = group(body), sway = { value: 0 };
  mesh(h, g.handle, M.white); mesh(h, g.ferrule, M.steel, 0, -.12, 0); for (const y of [-.02, -.2]) mesh(h, g.band, M.dark, 0, y, 0);
  // The bristles lean away from the way the brush is moving, more at the ends than at the top.
  const hair = M.hot.clone(); hair.onBeforeCompile = s => { s.uniforms.sway = sway; s.vertexShader = 'uniform float sway;\n' + s.vertexShader.replace('#include <project_vertex>', 'vec4 mvPosition=vec4(transformed,1.);mvPosition=instanceMatrix*mvPosition;float dn=max(0.,-mvPosition.y-.3);mvPosition.x+=sway*dn*dn*1.5;mvPosition.y+=abs(sway)*dn*dn*.35;mvPosition=modelViewMatrix*mvPosition;gl_Position=projectionMatrix*mvPosition;'); };
  hair.customProgramCacheKey = () => 'bristles'; const b = new THREE.InstancedMesh(g.hair, hair, N); g.place.forEach((m, i) => b.setMatrixAt(i, m)); h.add(b); b.frustumCulled = false;
  h.rotation.z = -.42; h.position.y = -.12; const edge = new THREE.Object3D(); edge.position.set(0, -1.08, 0); h.add(edge);
  // edge: middle of the bristle ends. bend(k): -1 to 1, which way the bristles drag. body.rotation / handle.rotation.z set the lean.
  o.userData = { body, handle: h, edge, bend: k => { sway.value = k; }, act: (k, t) => { body.rotation.z = Math.sin(t * 5) * .16 * k; sway.value = -Math.cos(t * 5) * .5 * k; } };
  return o;
};
