// The price tag with its steel ring. One unit is the width of the tag.
import { THREE, M, extrude, group, lathe, mesh } from '../../engine/forms.js';
import { THIN, makeCord } from './cord.js';

export const HIGH = 1.36;
const CUT = .2, THICK = .075, HOLE = .046, RIM = .083;
const HOLE_UP = HIGH / 2 - CUT * .62; // the hole, measured up from the middle of the tag
// The cord pulls on the top of the hole. The tag's middle hangs this far below that spot.
export const BELOW = HOLE_UP + HOLE - THIN;
// It never hangs quite square to the reader: its left side is nearer, so that the lamp shines on the cut edge you see. Its print rises to the right, on both sides.
// Both less so on a tall screen, where the tag is nearly as wide as the screen.
const WIDE = { facing: .4, lean: .13 }, TALL = { facing: .36, lean: .06 };
export const hangs = tall => tall ? TALL : WIDE;

/* ---------- the card ---------- */
// The card has a lamp of its own, worked out in its own shader. The stage's lamp belongs to whichever chapter asks last, and the chapters above and below
// ask while the tag is still in view. It hangs close to the upper left corner, where the orange breaks into white dots, and it has a shade over it:
// from there to the lower right its light goes, but never all of it, so that the corner down there keeps its shape on a black page.
const card = (light, colour) => new THREE.ShaderMaterial({
  uniforms: { ...light, colour: { value: new THREE.Color(colour) } },
  vertexShader: 'varying vec3 at,out_;void main(){vec4 w=modelMatrix*vec4(position,1.);at=w.xyz;out_=mat3(modelMatrix)*normal;gl_Position=projectionMatrix*viewMatrix*w;}',
  fragmentShader: `uniform vec3 lamp,shade,colour;uniform float power;varying vec3 at,out_;void main(){
    vec3 to=lamp-at;float far=length(to),lit=power*max(dot(normalize(out_),to/far)+.25,.03)/far;
    lit*=1.-.9*clamp(dot(at.xy-shade.xy,vec2(.7,-.7))/shade.z,0.,1.);
    gl_FragColor=vec4(colour*lit,1.);}`,
});

const outline = () => {
  const s = new THREE.Shape(), x = .5, y = HIGH / 2, r = .028;
  s.moveTo(-x + r, -y); s.lineTo(x - r, -y); s.quadraticCurveTo(x, -y, x, -y + r);
  s.lineTo(x, y - CUT); s.lineTo(x - CUT, y); s.lineTo(-x + CUT, y); s.lineTo(-x, y - CUT);
  s.lineTo(-x, -y + r); s.quadraticCurveTo(-x, -y, -x + r, -y);
  const hole = new THREE.Path(); hole.absarc(0, HOLE_UP, HOLE * 1.15, 0, Math.PI * 2, true); s.holes.push(hole);
  return s;
};

// A round steel lip on both sides, with the hole through it.
const ringShape = () => {
  const mid = (HOLE + RIM) / 2, half = (RIM - HOLE) / 2, points = [], arc = 10;
  for (const side of [1, -1]) for (let i = 0; i <= arc; i++) {
    const a = Math.PI * i / arc;
    points.push([mid + side * Math.cos(a) * half, side * (THICK / 2 + Math.sin(a) * half * .8)]);
  }
  points.push(points[0]);
  return lathe(points, 64);
};

/* ---------- all of it ---------- */
// face and back are the two sides, for the print. upper is the part of the cord above the tag, for drawing it over the page.
export const makeTag = parent => {
  const o = group(parent), tag = group(o), body = group(tag); tag.rotation.order = 'ZXY';
  const light = { lamp: { value: new THREE.Vector3() }, power: { value: 1 }, shade: { value: new THREE.Vector3() } };
  mesh(body, extrude(outline(), THICK, 0, 24), [card(light, '#ff5428'), card(light, '#ffffff')], 0, -BELOW, THICK / 2); // orange on both sides, white where it was cut
  mesh(body, ringShape(), M.steel, 0, HOLE_UP - BELOW, 0, r => { r.rotation.x = Math.PI / 2; });
  const face = group(body, 0, -BELOW, THICK / 2), back = group(body, 0, -BELOW, -THICK / 2); back.rotation.y = Math.PI;
  const cord = makeCord(o, THICK / 2 + (RIM - HOLE) * .4 + THIN * 1.3);
  return {
    o, face, back, upper: cord.upper, cover: cord.cover,
    // Puts everything in its place. x, y is where the cord holds it, measured from where the cord is tied, y down.
    // tilt is the swing, yaw how far it has turned, rock how far its foot has gone away from the reader. lean is a tilt in its own plane, as if the hole was not quite in the middle: it turns round with the tag.
    hang({ x, y, tilt, yaw, rock = 0, lean = 0, slack = 0 }) {
      o.rotation.x = rock; tag.position.set(x, -y, 0); tag.rotation.set(0, yaw, tilt); body.rotation.z = lean; cord.bend(x, -y, yaw, slack);
    },
    // Puts the card's lamp above the upper left of a tag whose middle is at x, y in the world and which is w wide. right and up: how far the lamp has moved from there, in widths.
    // near: 1 when it leans in. The shade stays where it is, so that it never comes over the words.
    shine(x, y, w, right = 0, up = 0, near = 0) {
      const away = 1 - near / 4;
      light.lamp.value.set(x + (right - .5) * away * w, y + (up + 1.05) * away * w, .6 * away * w); light.power.value = 2.8 * w;
      light.shade.value.set(x + .06 * w, y - .06 * w, .78 * w);
    },
  };
};
