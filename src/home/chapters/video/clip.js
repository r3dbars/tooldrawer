// The picture of the clip on the stage: a wall, a lamp, a table, the host behind it and the co-host asleep on it. Everything has its place in the picture's own
// units (set.js). A `view` says how that picture lies on the screen, so the close-up of the first act, the wide picture and the tall clip are all the same one.
import { THREE, group, mesh } from '../../engine/forms.js';
import { makeHost } from './host.js';
import { makePrint, tone, V2 } from './print.js';
import { COHOST, HOST, LAMP, MIC, SET, TABLE } from './set.js';
import COHOST_ASLEEP from './assets/cohost.webp';
import LAMP_ON from './assets/lamp.webp';
import MICROPHONE from './assets/mic.webp';

// The wall and the front of the table are flat paint. The top of the table is a little darker where it bends down, and one row of dots along its back is white,
// where the light catches it.
const FLAT = 'uniform vec3 near;void main(){ink(near);}';
const TOP = 'uniform vec3 near,far;void main(){ink(mix(near,far,smoothstep(.86,1.,q.y))+step(q.y,fwidth(q.y)));}';

// The co-host breathes: the back goes up and down, and the head on the arms a little with it.
const ASLEEP = `varying vec2 w,q;uniform float breath;
void main(){
  q=vec2(uv.x,1.-uv.y);vec2 p=q,d=(q-vec2(.17,.42))*vec2(3.2,3.6);
  p.y-=breath*(.030*exp(-dot(d,d))+.008*(1.-smoothstep(.3,.8,q.y)));
  vec4 g=modelMatrix*vec4(p.x-.5,.5-p.y,0.,1.);w=g.xy;gl_Position=projectionMatrix*viewMatrix*g;
}`;

const ON_STAGE = `varying vec2 w;
void main(){vec4 p=modelMatrix*vec4(position,1.);w=p.xy;gl_Position=projectionMatrix*viewMatrix*p;}`;
const NOISE = 'float noise(){return fract(sin(dot(floor(gl_FragCoord.xy),vec2(12.99,78.23)))*43758.55);}';

// Night: black behind everything. The page itself is not quite black, and without this the dark parts of the picture would end in a visible edge.
// At the top and bottom of the chapter it thins out, so there is no edge there either.
const night = () => new THREE.ShaderMaterial({
  depthWrite: false, toneMapped: false,
  uniforms: { top: { value: 0 }, bottom: { value: 1 }, soft: { value: V2(1, 1) } },
  vertexShader: ON_STAGE,
  fragmentShader: `varying vec2 w;uniform float top,bottom;uniform vec2 soft;${NOISE}
void main(){
  if(min((-w.y-top)/soft.x,(bottom+w.y)/soft.y)<noise())discard;
  gl_FragColor=vec4(0.,0.,0.,1.);
}`,
});

// Lid: only for reduced motion, where the picture and the tools scroll away with the page. It dissolves them under the header,
// as the page's own shade does with the words. It has no color, only a depth in front of everything. edge: where it ends.
const lid = () => new THREE.ShaderMaterial({
  colorWrite: false, uniforms: { edge: { value: 0 } },
  vertexShader: ON_STAGE,
  fragmentShader: `varying vec2 w;uniform float edge;${NOISE}
void main(){if((edge+w.y)/40.<noise())discard;gl_FragDepth=0.;}`,
});

export const makeClip = (S, c) => {
  // A pile of flat things less than a pixel high: enough to know what lies on what, too little for the lens to shift the edges.
  const paper = group(c.group), plane = new THREE.PlaneGeometry(1, 1), print = makePrint(S), { all } = print, paint = (near, far = near) => ({ near: { value: tone(near) }, far: { value: tone(far) } });
  const lay = (m, { x, y, w, h, k = 1 }, z, shape = plane) => mesh(paper, shape, m, x + w * k / 2, -y - h * k / 2, z, o => o.scale.set(w * k, h * k, 1));
  const across = (m, top, bottom, z) => lay(m, { x: 0, y: top, w: SET.w, h: bottom - top }, z);
  const asleep = { breath: { value: 0 } };
  // Everything in the room but the host and the microphone. The light goes on there when the camera moves back.
  const room = [
    across(print.material(FLAT, paint(.22)), 0, SET.h, -1), lay(print.drawing(LAMP_ON), LAMP, -.5),
    across(print.material(TOP, paint(.74, .62)), TABLE.top, TABLE.front, 1), across(print.material(FLAT, paint(.36)), TABLE.front, SET.h, 1),
    lay(print.drawing(COHOST_ASLEEP, ASLEEP, asleep), COHOST, 2, new THREE.PlaneGeometry(1, 1, 14, 10)),
  ];
  const host = makeHost(paper, print), front = [host.it, lay(print.drawing(MICROPHONE), MIC, 1.5)];

  const dark = mesh(c.group, plane, night(), 0, 0, -3), cover = S.toFront(mesh(c.group, plane, lid()));
  dark.renderOrder = cover.renderOrder = -10;

  const drawNight = f => {
    dark.visible = !f.still; cover.visible = f.still;
    if (f.still) {
      cover.position.set(f.vw / 2, f.y0 - S.scroll, 0); cover.scale.set(f.vw * 1.2, 200, 1); cover.material.uniforms.edge.value = S.scroll + 92;
      return;
    }
    const { top, bottom, soft } = dark.material.uniforms;
    dark.position.set(f.vw / 2, -f.vh / 2, -3); dark.scale.set(f.vw * 1.2, f.vh * 1.1, 1);
    top.value = f.y0; bottom.value = f.y0 + f.vh; soft.value.set(1 + f.vh * .3 * (1 - f.enter), 1 + f.vh * .3 * f.leave);
  };

  // view: { x, y, z } puts the top left corner of the picture at x, y with z px to a unit. l and r are the edges of what the frame keeps, in units, and ghost is how
  // much of the rest is gone, 0 to 1. day: how much light there is in the room. dusk: from here to there, in px, it gets dark toward the bottom, or null.
  // light: how much there is on the host. color: how far the color has come, { x, y, r, soft } in px, or null for none of it.
  return (f, view, pose, light, color) => {
    drawNight(f);
    const { x, y, z } = view, { x: X, y: Y } = f.c.group.position, day = view.day ** 2.2;
    paper.position.set(x, -y, 0); paper.scale.set(z, z, .2); paper.visible = light > .01;
    for (const o of room) { o.visible = view.day > .01; o.material.uniforms.light.value = day; }
    for (const o of front) o.material.uniforms.light.value = light * light;
    // Before there is a room there are no edges either.
    if (view.day > .01) all.whole.value.set(X + x, X + x + SET.w * z, Y - y - SET.h * z, Y - y); else all.whole.value.set(-1e6, 1e6, -1e6, 1e6);
    all.kept.value.set(X + x + view.l * z, X + x + view.r * z, -1e6, 1e6); all.ghost.value = view.ghost;
    // On the black page the dark hair needs all the light it has. In the room it can be black.
    all.toe.value = .006 * view.day;
    if (view.dusk) all.dusk.value.set(view.dusk[0] - Y, view.dusk[1] - Y); else all.dusk.value.set(1e6, 2e6);
    if (color) all.color.value.set(X + color.x, Y - color.y, color.r, color.soft); else all.color.value.set(0, 0, -1, 1);
    asleep.breath.value = f.still ? .5 : Math.sin(f.t * 1.25) * .5 + .5;
    host.pose(pose);
  };
};
