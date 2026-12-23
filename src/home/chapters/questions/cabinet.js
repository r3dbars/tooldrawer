// The cabinet. Fronts, handles and trays are each drawn in one go, however many drawers there are.
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { THREE, extrude, roundRect } from '../../engine/forms.js';
import { hash, mix } from '../../engine/ease.js';
import { STEP } from './pose.js';
import { TORCH } from './torch.js';

// How crooked drawer i hangs, as a share of the light's reach. Nobody sees that until light falls on it: the rings of the light break at every
// drawer.
export const crooked = i => ({ x: (hash(i * 3) - .5) * .126, y: (hash(i * 5 + 1) - .5) * .126 });

/* ---------- shapes that take any size without stretching their corners ---------- */
// Every point knows which part of the drawer it belongs to (`anchor`, a share of its size) and how many px it sits from there (`position`).
const stretchy = (geometry, half) => {
  const p = geometry.attributes.position, anchor = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const sx = Math.sign(p.getX(i)), sy = Math.sign(p.getY(i));
    anchor[i * 3] = sx / 2;
    anchor[i * 3 + 1] = sy / 2;
    p.setXY(i, p.getX(i) - sx * half, p.getY(i) - sy * half);
  }
  geometry.setAttribute('anchor', new THREE.BufferAttribute(anchor, 3));
  return geometry;
};
const slab = (radius, depth, bevel) => stretchy(extrude(roundRect(60, 60, radius), depth, bevel, 6), 30);
const frontShape = n => slab(n * 4, n * 6, n * 2); // `n` is one pixel of the pattern
// A handle also takes any depth, so that it can lie flat while its drawer is shut. Further off the front, the lens would push it out of line.
const handleShape = n => {
  const g = slab(n * 1.5, n * 4, n), { position: p, anchor } = g.attributes;
  for (let i = 0; i < p.count; i++) {
    anchor.setZ(i, 1 + p.getZ(i) / (n * 4));
    p.setZ(i, 0);
  }
  return g;
};
// One board of a tray. Each side of it is [share of the drawer's size, px added to that], from low to high.
const board = (...sides) => {
  const g = new THREE.BoxGeometry(1, 1, 1), p = g.attributes.position, anchor = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    sides.forEach((ends, k) => {
      const [share, px] = ends[p.getComponent(i, k) > 0 ? 1 : 0];
      anchor[i * 3 + k] = share;
      p.setComponent(i, k, px);
    });
  }
  g.setAttribute('anchor', new THREE.BufferAttribute(anchor, 3));
  return g;
};
// A floor, two sides and a back.
const trayShape = n => {
  const t = n * 2, left = [-.5, t * 2], right = [.5, -t * 2], low = [-.5, 0], high = [.5, 0], far = [-1, 0], near = [0, -n * 4];
  return mergeGeometries([
    board([left, right], [low, [-.5, t]], [far, near]), board([left, [-.5, t * 3]], [low, high], [far, near]),
    board([[.5, -t * 3], right], [low, high], [far, near]), board([left, right], [low, high], [far, [-1, t]]),
  ]);
};

/* ---------- how they catch the light ---------- */
// size is the drawer's width, its height, how deep it is, and how open. hold is where its handle sits, from the middle of the front, and
// how crooked it hangs. For a tray the first number of that is its shade.
const VERTEX = `attribute vec3 anchor; attribute vec4 size; attribute vec4 hold; varying vec3 at, face, own; varying vec4 big, knob;
void main() {
  own = position + anchor * size.xyz; big = size; knob = hold;
  vec4 p = instanceMatrix * vec4(own, 1.); at = p.xyz; face = mat3(instanceMatrix) * normal;
  gl_Position = projectionMatrix * modelViewMatrix * p;
}`;
const LIGHT = TORCH + `uniform float px; varying vec3 face, own; varying vec4 big, knob;
float facing() { vec3 l = normalize(torch - at); return max(dot(normalize(face), l), 0.) / max(l.z, .3); }
float outside(vec2 p, vec2 half_) { vec2 e = abs(p) - half_; return length(max(e, 0.)) + min(max(e.x, e.y), 0.); } // how far p is from a box, below zero inside it
// Dark is empty, so the page shows. If something glows behind it, it is empty too, but then it still hides that.
vec4 paint(vec3 color, float l, bool hides) { if (l < .008 && !hides) discard; return vec4(color, 1.) * step(.008, l); }
`;
const FRONT = `uniform vec2 grip; uniform vec4 box; uniform float lift;
void main() {
  float k = pool(at.xy + knob.zw * reach, big.w);
  float l = power * k * mix(1., min(facing(), 1. + 6. * k), .85); // edges catch the light, but where it ends that would only be stray dots
  // The handle stands off the front, so it throws a shadow away from the torch.
  vec2 away = (torch.xy - at.xy) / (torch.z - at.z) * px * 8.; float gap = 9.;
  for (int i = 1; i < 9; i++) gap = min(gap, outside(own.xy - knob.xy + away * float(i) / 8., grip * .5));
  l *= mix(.3, 1., smoothstep(-2., 4., gap));
  // So does a drawer that has come out, on all the others.
  float clear = smoothstep(0., px * 14., outside(mix(at.xy, torch.xy, .08) - box.xy, box.zw));
  l *= mix(1., mix(.1, 1., clear), lift * (1. - big.w));
  l = max(l, .22 * big.w); // solid blue, so that an open one keeps clean edges in the dark
  gl_FragColor = paint(ink(l), l, ember > .01);
}`;
// A size.w below zero is how far it has gone out, behind the drawer that is open. Outside the light it is only an ember. In the light it has one
// flat colour, because shading on something this small is only stray dots. It is the brightest orange that is still one colour, so that a pixel
// it only half covers is orange too.
const HANDLE = `void main() {
  float open = max(big.w, 0.), gone = max(-big.w, 0.), k = pool(at.xy, open);
  float l = mix(.2, .7, smoothstep(0., .15, k)) * (1. - gone);
  if (own.y < px - big.y * .5) l = min(l, mix(.2, .7, open)); // its lower edge is one dark line, until it comes out
  // The torch glints on the upper edge.
  float half_ = big.x * .5 - px * 4., spot = abs(own.x - clamp(torch.x - at.x + own.x, -half_, half_));
  bool glint = big.w == 0. && k > .3 && own.y > big.y * .5 - px * 1.2 && spot < px * (1. + 7. * k);
  gl_FragColor = glint ? vec4(ink(1.), 1.) : paint(hot(l), l, false);
}`;
// Only the inside of a drawer is orange. It gets darker toward the floor and toward the front, and its sides are darker than its back. Justin's is
// darker than the others, or you couldn't see where his hair ends.
const TRAY = `void main() {
  vec3 n = normalize(face); float k = pool(at.xy, big.w);
  if (n.x * own.x > 0.) { gl_FragColor = paint(ink(.5 * k), .5 * k, ember > .01); return; } // the outside
  float glow = ember * smoothstep(px * 9., px * 14., big.z); // in the dark, and only until it is nearly shut
  float l = mix(glow, .6, smoothstep(0., .6, k)) * (1. - .42 * abs(n.x)) * (1. - .5 * knob.x);
  l *= mix(.55, 1., smoothstep(px * 2., px * 30., -own.z)) * mix(.5, 1., smoothstep(-.15 * big.y, .4 * big.y, own.y));
  gl_FragColor = paint(hot(l), l, false);
}`;

/* ---------- the cabinet ---------- */
export const makeCabinet = (count, torch) => {
  const g = new THREE.Group(), px = { value: 1 }, grip = { value: new THREE.Vector2() }, box = { value: new THREE.Vector4() }, lift = { value: 0 };
  const uniforms = { ...torch.uniforms, px, grip, box, lift };
  const many = main => {
    const material = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: LIGHT + main, uniforms, side: THREE.DoubleSide });
    const m = new THREE.InstancedMesh(new THREE.BufferGeometry(), material, count);
    m.frustumCulled = false;
    m.userData = { size: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4), hold: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4) };
    g.add(m);
    return m;
  };
  const fronts = many(FRONT), handles = many(HANDLE), trays = many(TRAY), all = [fronts, handles, trays];

  // Used again for every drawer in every frame.
  const nowhere = new THREE.Matrix4().makeScale(0, 0, 0), at = new THREE.Matrix4(), step = new THREE.Matrix4(), turn = new THREE.Euler(), quat = new THREE.Quaternion();
  const pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  const put = (m, i, x, y, w, h, deep, open) => {
    m.setMatrixAt(i, step.makeTranslation(x, y, 0).premultiply(at));
    m.userData.size.setXYZW(i, w, h, deep, open);
  };
  return {
    g, grip: grip.value,
    // Every edge is a whole number of pixels of the pattern, so a new pattern needs new shapes. Everything else stays, above all the shaders,
    // because compiling those takes long enough to see.
    shape(n) {
      px.value = n;
      [frontShape, handleShape, trayShape].forEach((make, k) => {
        const m = all[k], was = m.geometry;
        m.geometry = make(n);
        for (const name in m.userData) {
          was.deleteAttribute(name);
          m.geometry.setAttribute(name, m.userData[name]);
        }
        was.dispose();
      });
    },
    // Puts drawer i where its pose says. A tray that is hardly out yet is thinner than the front, so it stays hidden until it isn't.
    set(i, p) {
      const n = px.value, high = p.h - p.drop - n * 2, low = -p.h / 2, knob = low + p.inset + p.lift, { x, y } = crooked(i);
      at.compose(pos.set(p.x, -p.y, p.z), quat.setFromEuler(turn.set(p.rx, 0, 0)), one);
      put(fronts, i, 0, 0, p.w, p.h, 0, p.open);
      fronts.userData.hold.setXYZW(i, p.side, knob, x, y);
      put(handles, i, p.side, knob, grip.value.x * p.gripSize, grip.value.y * p.gripSize, n * mix(.25, STEP, p.open), p.gone ? -p.gone : p.open);
      trays.userData.hold.setX(i, p.shade);
      if (p.deep > n * 9) put(trays, i, 0, low + n * 2 + high / 2, p.w, high, p.deep, p.open); else trays.setMatrixAt(i, nowhere);
    },
    hide(i) { for (const m of all) m.setMatrixAt(i, nowhere); },
    // The drawer that is out furthest is the one that throws a shadow.
    done(d) {
      lift.value = d ? d.k : 0;
      if (d) {
        const [front, tray] = d.hides;
        box.value.set((front.l + front.r) / 2, -(tray.t + front.b) / 2, (front.r - front.l) / 2, (front.b - tray.t) / 2);
      }
      for (const m of all) m.instanceMatrix.needsUpdate = m.userData.size.needsUpdate = m.userData.hold.needsUpdate = true;
    },
  };
};
