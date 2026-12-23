// The scissors of Background Remover, put away in the wrong drawer. They stand in it with the rings up, and snip twice when you find them.
import { THREE, fadable } from '../../engine/forms.js';
import { scissors } from '../../engine/kit/index.js';
import { back, clamp, hump, mix, span } from '../../engine/ease.js';
import { STEP, project, stand } from './pose.js';

const TOP = 1.41, SEEN = 2.35;        // how far the rings are above the pivot, and how much of the whole looks out of the drawer, in its own units
const SNIPS = [.6, .84], LASTS = .22; // seconds after you opened the drawer, and how long one takes
const OPEN = .22, SHUT = .05;         // half the angle between the blades

// A black line around them, `wide` px, because their handles are as orange as the inside of the drawer: every part once more, a little fatter, and only its far side.
const outline = (o, wide) => {
  const black = new THREE.ShaderMaterial({
    side: THREE.BackSide, uniforms: { wide },
    vertexShader: 'uniform float wide; void main() { vec4 p = modelViewMatrix * vec4(position, 1.); p.xy += normalize((normalMatrix * normal).xy + 1e-4) * wide; gl_Position = projectionMatrix * p; }',
    fragmentShader: 'void main() { gl_FragColor = vec4(0., 0., 0., 1.); }',
  });
  const parts = [];
  o.traverse(part => { if (part.isMesh) parts.push(part); });
  for (const part of parts) part.add(new THREE.Mesh(part.geometry, black));
};

// `home` is the drawer they are in.
export const makeScissors = (S, home, torch) => {
  const o = scissors(), cut = o.userData.open, show = fadable(o), wide = { value: 0 };
  let was = 0;
  outline(o, wide);
  show(0);
  return { o, draw(eye, f) {
    const { up, to, pose: p, since: t } = home;
    if (!up) return show(0);
    const lip = project(eye, p, p.h / 2, 0, S.cell * STEP), size = to.cardH / SEEN, rise = home.open ? back(up, 1.1) : up;
    const seenX = lip.x - to.cardW * (f.tall ? .32 : .23), seenY = lip.y - to.cardH * rise + TOP * size; // at the left, because there is a note at the right
    const { x, y, z, k } = stand(eye, seenX, seenY, p.z - S.cell * 20);
    o.position.set(x, y, z);
    o.scale.setScalar(size / k * mix(.45, 1, up)); // they are longer than the front is high, so while they go down they go back too
    o.rotation.set(-.3, -.35, Math.PI + .1 + .16 * Math.exp(-3.4 * t) * Math.sin(13 * t)); // turned so that the light runs down the blades. They swing until they stand still
    cut(mix(OPEN, SHUT, SNIPS.reduce((most, s) => Math.max(most, hump(span(t, s, s + LASTS))), 0)));
    for (const s of SNIPS) if (was < s && t >= s && !f.still) S.sound.ui('snip', { v: .5, delay: LASTS / 2 });
    was = t;
    wide.value = S.cell;
    show(clamp(torch.on(seenX, seenY, p.open) * 2.6 - .1)); // in the dark only labels and handles can be seen
    S.lampTo(f.c.x + seenX - size, f.y0 + seenY - size * 1.6, p.z + size * 3);
  } };
};
