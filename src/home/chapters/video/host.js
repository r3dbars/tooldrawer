// The host. One drawing that can bend: the body leans, the head turns on the neck, the shoulders go up and down with every breath. The eyes are drawn here, so that
// they can look around. The mouth is one of four: closed, half open, open or round. All places are px of assets/host.webp.
import { THREE, mesh } from '../../engine/forms.js';
import { EYES, HOST, NECK } from './set.js';
import { V2, V4 } from './print.js';
import FIGURE from './assets/host.webp';
import FACES from './assets/faces.webp';

const point = ([x, y]) => `vec2(${x.toFixed(1)},${y.toFixed(1)})`, SHEET = point([HOST.w, HOST.h]);

// pose: how far the top leans over, how far the head is turned, how far it has dropped, and how full the lungs are.
const BEND = `varying vec2 w,q;uniform vec4 pose;
void main(){
  vec2 p=q=vec2(uv.x,1.-uv.y)*${SHEET};
  float head=1.-smoothstep(396.,500.,p.y),a=pose.y*head;
  vec2 d=p-${point(NECK)};
  p=${point(NECK)}+vec2(d.x*cos(a)-d.y*sin(a),d.x*sin(a)+d.y*cos(a));
  p.y+=pose.z*head-pose.w*(1.-smoothstep(430.,640.,q.y));
  p.x+=pose.x*(1.-q.y/${HOST.h.toFixed(1)});
  vec4 g=modelMatrix*vec4(p.x,-p.y,0.,1.);w=g.xy;gl_Position=projectionMatrix*viewMatrix*g;
}`;

// assets/faces.webp has the other three mouths side by side, and then both eyes the way they look when they are shut. Each lies exactly on its place in the face.
const FACE = `uniform sampler2D map,faces;uniform float mouth,shut;uniform vec2 look;
vec3 other(vec3 c,vec4 at,float x){
  vec2 m=(q-at.xy)/at.zw,d=min(m,1.-m);m=clamp(m,0.,1.);
  return mix(c,texture2D(faces,vec2((x+m.x*at.z)/509.,1.-m.y*at.w/108.)).rgb,smoothstep(0.,.05,min(d.x,d.y)));
}
float eye(vec2 at){vec2 e=(q-at-look)/vec2(13.8,22.6);float d=length(e),a=fwidth(d);return smoothstep(1.-a,1.+a,d);}
void main(){
  vec4 t=texture2D(map,vec2(q.x,${HOST.h.toFixed(1)}-q.y)/${SHEET});if(t.a<.5)discard;
  vec3 c=t.rgb;
  if(mouth>.5)c=other(c,vec4(216.,277.,124.,108.),(mouth-1.)*124.);
  if(shut>.5){c=other(c,vec4(191.,230.,68.,58.),372.);c=other(c,vec4(293.,208.,69.,59.),440.);}
  else c*=eye(${point(EYES[0])})*eye(${point(EYES[1])});
  ink(press(c));
}`;

const MOUTHS = 'chor'; // closed, half, open, round

export const makeHost = (parent, print) => {
  const dial = { pose: { value: V4() }, look: { value: V2() }, mouth: { value: 0 }, shut: { value: 0 }, map: { value: print.load(FIGURE) }, faces: { value: print.load(FACES) } };
  const it = mesh(parent, new THREE.PlaneGeometry(1, 1, 6, 30), print.material(FACE, dial, BEND), HOST.x, -HOST.y);
  it.scale.set(HOST.k, HOST.k, 1); it.frustumCulled = false; // it bends out of the 1 by 1 plane it is made from
  // p: the pose from acting.js.
  const pose = p => {
    dial.pose.value.set(p.lean / HOST.k, p.turn, p.drop, p.breath); dial.look.value.set(p.look[0] * 6, p.look[1] * 7);
    dial.mouth.value = MOUTHS.indexOf(p.mouth); dial.shut.value = p.shut ? 1 : 0;
  };
  return { it, pose };
};
