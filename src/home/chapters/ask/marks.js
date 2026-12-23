// What stands in the three drawers: the ChatGPT mark, the Claude mark and a prompt, cut out of something thick.
import { THREE, extrude, group, mesh, shapesOf } from '../../engine/forms.js';
import { INK } from './pull.js';

const BOX = 24, THICK = 5.2; // The marks are drawn on a sheet of 24 by 24. This is how thick they are, measured the same way.
const PROMPT = 'M2.6 6.1 5.4 3.300 14.100 12 5.400 20.700 2.600 17.900 8.500 12ZM12.600 17.200H22.200V21H12.600Z';

// high: how far a point is above the middle of the mark, in px. Below `foot` it's hidden, because that part is still behind the front.
const VERTEX = `varying vec3 turned; varying float up, high;
void main() { turned = normalize(mat3(modelMatrix) * normal); up = position.y / 24. + .5; high = (modelMatrix * vec4(position, 0.)).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;
const BEHIND = INK + 'varying vec3 turned; varying float up, high; uniform float foot; void main() { if (high < foot) discard; ';
// Lit from the upper left, like everything in the chest: white in front, blue at the sides.
const LIT = BEHIND + 'float l = .14 + .78 * max(dot(turned, vec3(-.34, .5, .797)), 0.) + .2 * up; gl_FragColor = vec4(ink(l), 1.); }';
const SHADOW = BEHIND + 'gl_FragColor = vec4(hot(.1995), 1.); }'; // one flat dark orange

// Where two curves of a drawing meet, the same point is there twice, and then a hole can get lost. So doubles are taken out before it is cut.
const once = points => points.filter((p, i) => p.distanceTo(points[(i || points.length) - 1]) > .01);
const cut = path => shapesOf(path).map(s => { const n = new THREE.Shape(once(s.getPoints())); n.holes = s.holes.map(h => new THREE.Path(once(h.getPoints()))); return n; });

// path: the mark as it is drawn on the front of the drawer. Without one it's the prompt.
export const makeMark = (parent, path = PROMPT) => {
  const shape = extrude(cut(path), THICK, .3, 6); shape.translate(-BOX / 2, BOX / 2, THICK / 2);
  const foot = { value: 0 }, paint = fragmentShader => new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms: { foot }, toneMapped: false });
  const g = group(parent), body = mesh(g, shape, paint(LIT)), dark = mesh(g, shape, paint(SHADOW));
  return {
    g,
    // x, y: its middle, in px on the screen. size: how big it is. turn: how far it has turned round. back: how far it leans back.
    // edge: where the front is that it comes up behind.
    pose({ x, y, size, z, turn, back, edge }, eye, far) {
      const k = 1 - z / far; g.position.set(eye.x + (x - eye.x) * k, -eye.y - (y - eye.y) * k, z); g.scale.setScalar(size / BOX * k); foot.value = (y - edge) * k;
      body.rotation.set(back, turn, 0); dark.rotation.copy(body.rotation); dark.position.set(2.1, -1.5, -THICK * 2);
    },
  };
};
