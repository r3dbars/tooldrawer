// How a drawer under the chat box looks: a front with an orange handle, and the orange tray that comes out behind it. All of it in dots.
// Everything here is measured in px on the screen, because words lie on it that have to stay sharp. `at` takes a thing to its depth without
// moving it on the screen, so nearer only means that it covers what is further away. drawers.js says where each drawer is.
import { THREE, group, mesh, roundRect } from '../../engine/forms.js';

const THICK = 26, KNOB = 13, BACK = 420; // in px: how thick a front is, how far its handle stands off it, and how far behind it the floor of the tray is drawn

// The dither in stage.js picks a colour by brightness. ink(.5) comes out of it at exactly brightness .5, and hot(.5) does the same in orange.
export const INK = `vec3 ink(float l) { float v = pow(max(l, 0.), 2.2); return vec3(v / (1. - .32 * v)); }
vec3 hot(float l) { return ink(l / .8) * vec3(1., .04, .01); }
`;
// SOLID is the brightest pale blue that has no dots in it, so black words are easy to read on it.
const LIGHT = INK + `varying vec3 own, face;
const float SOLID = .7495;
float outside(vec2 p, vec2 half_) { vec2 e = abs(p) - half_; return length(max(e, 0.)) + min(max(e.x, e.y), 0.); } // how far p is from a box, below zero inside it
`;
const VERTEX = 'varying vec3 own, face; void main() { own = position; face = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';

// The light comes from the left. It is brightest where the label is and falls into dots to the right of it, at an angle across all the fronts.
// `reach` is how far it gets, as a share of the front. That goes along with the pointer, and then the dots flow over the drawers.
// `lit` is how much light is on this one, and `flow` is how far that has run to the right. The upper edge catches it all.
const FRONT = `uniform vec2 size; uniform vec4 knob; uniform float label, row, reach, lit, flow, under, px;
void main() {
  float down = size.y * .5 - own.y, x = own.x + size.x * .5 - (row + down) * .55, end = max(size.x * reach, label + px * 30.);
  float quiet = mix(SOLID, .27, smoothstep(label, end, x));
  float bright = mix(1., .5, smoothstep(mix(label, size.x * .55, flow), end * mix(1., 1.35, flow), x));
  float l = mix(quiet, bright, lit); if (down < px * 1.5) l = min(l, SOLID);
  l *= mix(.36, 1., smoothstep(-px, px * 2.6, outside(own.xy - knob.xy - vec2(px, -2. * px), knob.zw))); // the shadow of the handle
  l = max(l, .2195);
  l *= mix(1., smoothstep(-px, px * 5., down), under); // the shadow of an open drawer above it
  l = mix(l, 1., smoothstep(.3, .7, face.y));
  l = mix(l, .2195, smoothstep(.3, .7, -face.y)); // the brightest dark blue without dots
  gl_FragColor = vec4(ink(l), 1.);
}`;
const HANDLE = `void main() {
  float l = mix(.6, .9, smoothstep(.3, .7, face.y));
  gl_FragColor = vec4(mix(hot(l), ink(.2195), smoothstep(.3, .7, -face.y)), 1.);
}`;
// Looking down into it: two white rims that come closer together further back, two sides, and a flat floor to print on. What is under the drawer
// above lies in its shadow, and that is short while only a little of the drawer is out: then it's the orange you should see.
// area: the size of the picture. back, front: half the width at the far end and at the near end. lip: how much of the picture the front hides.
const TRAY = `uniform vec2 area; uniform float back, front, lip, px;
void main() {
  float down = (.5 - own.y) * area.y, in_ = mix(back, front, down / area.y) - abs(own.x * area.x);
  if (in_ < 0.) discard;
  float seen = area.y - lip, shade = smoothstep(-px, min(px * 17., seen * .42), down), side = px * 6.;
  if (in_ < px * 2.) { gl_FragColor = vec4(ink(shade), 1.); return; }
  float l = in_ < side ? (own.x < 0. ? .26 : .42) : mix(.3, .6, smoothstep(0., px * 3.5, own.x < 0. ? in_ - side : px * 4.));
  l *= mix(.5, 1., smoothstep(0., min(px * 7., seen * .16), seen - down));
  gl_FragColor = vec4(hot(l * shade), 1.);
}`;

// A block with round corners, its front at 0. slant: how wide the slanting edge around it is.
const block = (w, h, r, thick, slant) => {
  const g = new THREE.ExtrudeGeometry(roundRect(w, h, r), { depth: thick - 2 * slant, bevelSize: slant, bevelOffset: -slant, bevelThickness: slant, bevelSegments: 1, curveSegments: 8 });
  g.translate(0, 0, slant - thick); return g;
};
const material = (fragment, uniforms) => new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: LIGHT + fragment, uniforms, toneMapped: false });
const plane = new THREE.PlaneGeometry(1, 1);

// row: which drawer of the chest this is, from the top.
export const makePull = (parent, row) => {
  const g = group(parent), face = group(g), px = { value: 3 }, grip = new THREE.Vector4();
  const look = { size: { value: new THREE.Vector2() }, knob: { value: grip }, label: { value: 300 }, row: { value: 0 }, reach: { value: 1 }, lit: { value: 0 }, flow: { value: 0 }, under: { value: 0 }, px };
  const inside = { area: { value: new THREE.Vector2(1, 1) }, back: { value: 1 }, front: { value: 1 }, lip: { value: 0 }, px };
  const slab = mesh(face, plane, material(FRONT, look)), handle = mesh(face, plane, material(HANDLE, {})), tray = mesh(g, plane, material(TRAY, inside));
  let w = 0, h = 0, slant = 3, mid = 0; // mid: how far the handle is above the middle of the front

  return {
    g,
    // Cuts the front and its handle to size. label: how far right the words on it go. knob: { x, y, w, h }, from the middle of the front.
    fit(size, { curve, label, knob, cell }) {
      px.value = cell; slant = cell < 3 ? 2 * cell : cell; mid = knob.y; look.label.value = label; look.row.value = row * size.h * 1.16; grip.set(knob.x, mid, knob.w / 2, knob.h / 2);
      if (w === size.w && h === size.h) return;
      w = size.w; h = size.h; look.size.value.set(w, h);
      for (const o of [slab, handle]) if (o.geometry !== plane) o.geometry.dispose();
      slab.geometry = block(w, h, curve, THICK, slant); handle.geometry = block(knob.w, knob.h, knob.h * .34, KNOB, slant);
      handle.position.set(knob.x, mid, KNOB);
    },
    // x, y: the middle of the front. top: where the tray begins. big: how much larger than life the front is. tip: how far its upper edge leans
    // toward you, in radians. z: how near it is. eye: the middle of the screen. far: how far away the reader is. origin: where the chapter starts on the screen.
    pose({ x, y, top, big, tip, z, reach, lit, flow, under }, eye, far, origin) {
      const at = (o, bx, by, depth) => { const k = 1 - depth / far; o.position.set(eye.x + (bx - eye.x) * k, -eye.y - (by - eye.y) * k, depth); return k; };
      const s = big * at(face, x, y, z); face.scale.setScalar(s); face.rotation.x = tip;
      // The rows of dots are fixed to the screen. The flat part of the front and its handle begin exactly with a new row. A row that is only half
      // covered could turn out in either colour. off: how far an edge is from the next row. up: its height above the middle. own: its depth.
      const cell = px.value, off = (up, own) => { const it = eye.y - (face.position.y + s * up + eye.y) / (1 - (z + own * s) / far) + origin; return Math.round(it / cell) * cell - it; };
      at(face, x, y + off(h / 2 - slant, 0), z); handle.position.y = grip.y = mid - off(mid + grip.w, y > eye.y ? slant : KNOB - slant) / big; // Further down you see it from above.
      look.reach.value = reach; look.lit.value = lit; look.flow.value = flow; look.under.value = under;
      const end = y - h * .2, high = end - top, edge = y - big * (h / 2 * Math.cos(tip) + THICK * Math.sin(tip)); tray.visible = edge > top + px.value; if (!tray.visible) return;
      const deep = z - BACK, k = at(tray, x, (top + end) / 2, deep); tray.scale.set(w * 1.1 * k, high * k, 1);
      inside.area.value.set(w * 1.1, high); inside.lip.value = end - edge; inside.back.value = w / 2 - h * .1; inside.front.value = w * big / 2 - h * .07;
    },
  };
};
