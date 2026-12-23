// The parrot from the photo in the Image Upscaler's chapter. He is here for one thing: to be made bigger. There is a small print of him, and
// the same bird large in the lens. Both come out in dots, and his eye is alive in both.
import { THREE } from '../../engine/forms.js';
import { INK } from './pull.js';
import parrot from './assets/parrot.webp';

// Places in the photo go from 0 to 1, with y up. EYE: where his eye is.
// FACE: what is in the middle of the lens. NEAR: how much of the photo fits in, from there to the edge.
const EYE = { x: .5246, y: .6577 }, NEAR = .16;
export const FACE = { x: .5, y: .645 };

const VERTEX = 'varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';
// His eye is only a few dots wide, so it's drawn here in solid colours: orange, a black pupil and a white glint.
// look: how far his pupil has moved. lid: 1 while he blinks.
const BIRD = INK + `varying vec2 at; uniform sampler2D photo; uniform vec2 look; uniform float lid;
vec3 bird(vec2 p) {
  vec2 d = p - vec2(${EYE.x}, ${EYE.y}); float r = length(d);
  if (r > .058) return texture2D(photo, p).rgb * 1.35;
  if (d.y > .058 - .116 * lid) return ink(.7);
  if (length(d - look) > .031) return hot(.6);
  return ink(length(d - look - vec2(-.011, .013)) < .0105 ? 1. : 0.);
}
`;
const SMALL = BIRD + 'void main() { gl_FragColor = vec4(bird(at), 1.); }';
// The round window in the ring. Glass bends the picture near the edge.
const BIG = BIRD + `uniform vec2 middle;
void main() {
  vec2 d = (at - .5) * 2.; float r = length(d);
  vec3 c = bird(middle + d * ${NEAR} * mix(.86, 1.18, r * r));
  gl_FragColor = vec4(mix(c, vec3(.05, .09, .9), .55 * smoothstep(.86, 1., r)), 1.);
}`;

export const makeParrot = () => {
  const map = new THREE.TextureLoader().load(parrot); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  const eye = { photo: { value: map }, look: { value: new THREE.Vector2() }, lid: { value: 0 } }, middle = { value: new THREE.Vector2(FACE.x, FACE.y) };
  const make = (geometry, fragmentShader, uniforms) => new THREE.Mesh(geometry, new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, toneMapped: false }));
  return { small: make(new THREE.PlaneGeometry(1, 1), SMALL, eye), big: make(new THREE.CircleGeometry(1, 48), BIG, { ...eye, middle }), look: eye.look.value, lid: eye.lid, middle: middle.value };
};
