// Loose grains: little dashes of noise that jump off the heap in front of the brush and fall.
// Where each one is depends only on where the brush is, so going back puts every grain where it came from.
import { THREE } from '../../engine/forms.js';
import { hash, mix } from '../../engine/ease.js';
import { END } from './ending.js';
import { MIDDLE } from './film.js';

const COUNT = 110;

// Lengths are in px of the chapter, y down.
const VERTEX = `
attribute vec4 seed;
uniform vec4 stroke;   // where the stroke starts, at the right, and ends, at the left. Where the bristles are now, and the size of the brush.
uniform float right;   // 1 for a stroke to the right. Then all of this is seen in a mirror.
uniform vec2 strip;    // the middle of the strip, and half its height
uniform float ground;  // the words under it
uniform vec2 grid;     // cells across and down the canvas
varying float shade;
void main(){
  float size=stroke.w,born=mix(stroke.x,stroke.y,seed.x)-size*.5,up=seed.y>.36?-1.:1.,t=(born-stroke.z+size*1.3)/(size*(1.1+seed.z*.7));
  vec2 p=vec2(born-size*t*(.1+seed.w*.5),strip.x+up*strip.y*(.8+.3*seed.z)-size*(up<0.?.5+seed.w*1.5:.3+seed.w*.4)*t*(1.-t)+size*t*t*(.3+seed.z*.8)); p.x=mix(p.x,stroke.x+stroke.y-p.x,right);
  float wide=t<=0.||t>=1.||p.y>ground?0.:p.y>ground-size*.2?1.:seed.w>.72?5.:seed.w>.3?3.:1.; shade=fract(seed.w*7.)>.78?.64:.2126;
  // Whole cells, like the dashes of the noise itself: one row high and up to five long.
  vec4 q=projectionMatrix*modelViewMatrix*vec4(p.x,-p.y,2.,1.); vec2 at=(floor((q.xy/q.w*.5+.5)*grid)+position.xy*vec2(wide,1.))/grid*2.-1.;
  gl_Position=wide<.5?vec4(2.,2.,2.,1.):vec4(at*q.w,q.z,q.w);
}`;
const FRAGMENT = 'varying float shade; void main(){gl_FragColor=vec4(vec3(shade),1.);}';

export const makeGrains = (S, g) => {
  const shape = new THREE.InstancedBufferGeometry(); shape.instanceCount = COUNT;
  shape.setIndex([0, 1, 2, 2, 1, 3]); shape.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
  shape.setAttribute('seed', new THREE.InstancedBufferAttribute(Float32Array.from({ length: COUNT * 4 }, (_, i) => hash(i + 11)), 4));
  const u = { stroke: { value: new THREE.Vector4() }, right: { value: 0 }, strip: { value: new THREE.Vector2() }, ground: { value: 0 }, grid: { value: new THREE.Vector2() } };
  const o = new THREE.Mesh(shape, new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERTEX, fragmentShader: FRAGMENT })); o.frustumCulled = false;
  const step = (f, at) => {
    // When the brush goes back, or when the stroke is over, the grains that are still in the air come down as if it went on.
    const k = at.mine ? at.wiped * 2 - at.brush : at.sweep - MIDDLE; o.visible = k > 0 && at.after < END; if (!o.visible) return;
    u.stroke.value.set(g.right, g.left, mix(g.right, g.left, k + at.after * 1.2), g.size); u.strip.value.set(g.mid, g.below - g.mid); u.right.value = at.mine && at.right ? 1 : 0;
    u.ground.value = g.ground; u.grid.value.set(Math.round(S.cw / f.cell), Math.round(S.ch / f.cell));
  };
  return { o, step };
};
