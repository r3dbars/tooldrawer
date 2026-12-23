// A light bulb, in one of the drawers. While that is open the light isn't in your hand but in here, and it reaches the whole wall.
import { THREE, lathe } from '../../engine/forms.js';
import { back, mix } from '../../engine/ease.js';
import { STEP, project, stand } from './pose.js';
import { TORCH } from './torch.js';

// From the screw up to the top of the glass: how wide it is, and how high that is.
const SHAPE = [[.001, -1.1], [.12, -1.08], [.16, -1], [.29, -.94], [.29, -.62], [.31, -.56], [.35, -.36], [.5, -.02], [.62, .3], [.61, .58], [.47, .84], [.25, .98], [.001, 1.02]];
const TOP = 1.02, FOOT = 1.1, SEEN = 1.86, NECK = '-.6'; // its highest and its lowest point, how much of it looks out of the drawer, and where the glass ends
const FLICKERS = .62, STOPS = .68, LIGHTS = .78; // seconds after you opened the drawer

const VERTEX = `varying vec3 face; varying float high;
void main() { high = position.y; face = normalMatrix * normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;
// Off, it is dark blue glass with one bright spot. On, it is white, with a blue edge all around, or it would be a flat disc.
const FRAGMENT = `uniform float on; varying vec3 face; varying float high;
void main() {
  vec3 n = normalize(face); float spot = pow(max(dot(n, normalize(vec3(-.5, .55, .7))), 0.), 6.);
  float glass = mix(.27 + .7 * spot, mix(.34, .4 + .68 * n.z, smoothstep(.25, .45, n.z)), on), screw = (.24 + .6 * max(n.z - .25, 0.)) * mix(.55, 1., step(.45, fract(high * 7.)));
  gl_FragColor = vec4(ink(high > ${NECK} ? glass : screw), 1.);
}`;

// `home` is its drawer.
export const makeBulb = (S, home) => {
  const on = { value: 0 }, light = { on: false, x: 0, y: 0 }; // `light` is for the torch: is the bulb lit, and where do you see it
  const o = new THREE.Mesh(lathe(SHAPE, 40), new THREE.ShaderMaterial({ uniforms: { on }, vertexShader: VERTEX, fragmentShader: TORCH + FRAGMENT }));
  o.visible = false;
  return { o, light, draw(eye, f) {
    const { up, to, pose: p, since } = home, was = light.on;
    light.on = since > LIGHTS;
    on.value = +(light.on || since > FLICKERS && since < STOPS);
    if (light.on && !was && !f.still) S.sound.ui('tick', { v: .8 });
    o.visible = up > 0;
    if (!up) return;
    const lip = project(eye, p, p.h / 2, 0, S.cell * STEP), size = to.cardH / SEEN, rise = home.open ? back(up, 1.1) : up;
    // It is longer than the front is high, so while it goes down it goes back too, or its screw would look out below. And its foot is never above the edge.
    const scale = size * mix(.45, 1, up), high = Math.max(lip.y - to.cardH * rise + TOP * size, lip.y + S.cell * 2 - FOOT * scale);
    const { x, y, z, k } = stand(eye, lip.x, high, p.z - to.cardH / 2); // in the middle of the drawer
    o.position.set(x, y, z);
    o.scale.setScalar(scale / k);
    light.x = lip.x;
    light.y = lip.y - to.cardH * .6;
  } };
};
