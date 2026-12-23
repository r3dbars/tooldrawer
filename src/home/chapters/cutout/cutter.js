// How the scissors work their way along a path. They bite, close, and slide forward to bite again, they turn with the line they are cutting,
// and every snip lets go of a sliver of paper.
import { THREE, M, mesh } from '../../engine/forms.js';
import { scissors } from '../../engine/kit/index.js';
import { clamp, easeIn, easeOut, hash, mix, smooth, span } from '../../engine/ease.js';

// Lengths are in scissor units: the scissors are about 2.8 long. A poster's `size` says how much of the photo one unit is.
const LONG = 1.36;                                        // from the pin to the tips
const BITE = [.32, 1.05];                                 // how far from the pin the blades meet when a snip starts, and when it ends
const SNIP = 1.9;                                         // how far one snip gets them
const GRIP = .68;                                         // the share of a snip in which they close; in the rest they open again
const TILT = -.3;                                         // the handles come up off the paper, toward us
const TOP = 10;                                           // how far their handles stay below the top of the window, in px
const FALL = .3;                                          // how long a sliver is on its way down, as a share of the whole cut
const SLIVERS = 12;

// How wide the blades have to be open for them to meet at r from the pin.
const jaw = r => Math.atan2(.118 * (1 - Math.min(1, r / LONG) ** 2.2), r);
// How far they get in the first part t of a snip. Most of the way is made while they close.
const gain = t => mix(t, smooth(t / GRIP), .6);
const snips = (path, size) => Math.max(1, Math.round(path.length / (size * SNIP)));
// Turns them toward level until they point no further up and no further down than two angles allow.
const between = (turn, up, down) => {
  const dips = Math.asin(Math.sin(turn)), by = dips - clamp(dips, -up, down);
  return turn + (Math.cos(turn) < 0 ? by : -by);
};

// In the pattern of the photo steel and plastic would get lost. So the blades shine a little by themselves, the handles shine less than elsewhere,
// and a black line runs all the way round. `line` is how wide it is, in scissor units.
const makeScissors = line => {
  const o = scissors(), parts = [];
  o.rotation.order = 'ZXY';
  const blade = M.steel.clone(), handle = M.hot.clone(), black = new THREE.MeshBasicMaterial({ color: 0, depthWrite: false });
  blade.emissive.set('#fff');
  blade.emissiveIntensity = .55;
  handle.color.multiplyScalar(.62);
  handle.clearcoat = .35;
  handle.roughness = .5;
  black.onBeforeCompile = s => {
    s.uniforms.line = line;
    s.vertexShader = 'uniform float line;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += normalize(normal) * line;');
  };
  o.traverse(q => { q.renderOrder = 3; if (q.isMesh) parts.push(q); });
  for (const part of parts) {
    if (part.material === M.steel) part.material = blade;
    if (part.material === M.hot) part.material = handle;
    part.castShadow = true;
    mesh(part, part.geometry, black, 0, 0, 0, q => { q.renderOrder = 2; });
  }
  return o;
};

// Slivers are long and pointed, and a little curled. They fall in front of the sheet and behind the headphones.
const makeSlivers = () => {
  const all = new THREE.Group();
  const paper = new THREE.MeshStandardMaterial({ roughness: .8, side: THREE.DoubleSide, depthTest: false });
  const strip = new THREE.PlaneGeometry(1, 1, 6, 1), p = strip.attributes.position;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i), p.getY(i) * (.5 - p.getX(i)), p.getX(i) ** 2);
  strip.computeVertexNormals();
  for (let i = 0; i < SLIVERS; i++) mesh(all, strip, paper, 0, 0, 0, q => { q.renderOrder = .5; });
  return all;
};

export const makeCutter = () => {
  const line = { value: 0 }, o = makeScissors(line), slivers = makeSlivers(), spot = { x: 0, y: 0, angle: 0 };
  const pose = { x: 0, y: 0, z: 0, s: 1, rx: TILT, ry: .35, rz: 0 };

  // photo: where it is, in px. floor: what their handles have to stay above, in px. k: how much of the cut is done, 0 to 1.
  // idle: 1 when they lie closed where `rest` says, 0 when they cut.
  // Returns the pose of the scissors, how far the cut has got along the path, and where on the page the blades meet.
  const at = (photo, path, { size, rest }, floor, k, idle) => {
    const n = snips(path, size), t = k * (n - 1 + GRIP), i = Math.floor(t), part = t - i;
    const done = path.length * (i + gain(part)) / (n - 1 + gain(GRIP));
    path.at(done, spot);

    const shut = smooth(part / GRIP) * (1 - smooth((part - GRIP) / (1 - GRIP)));
    const reach = mix(mix(...BITE, shut), LONG, idle);
    o.userData.open(jaw(reach));

    // Once round is a full turn. Lying down again must not undo it.
    const rounds = Math.round((spot.angle - rest.turn) / (2 * Math.PI));
    const x = photo.x + mix(spot.x, rest.x, idle) * photo.w, y = photo.y + mix(spot.y, rest.y, idle) * photo.w, s = size * photo.w;

    // The steeper they stand, the more room their rings need, above the small print and under the top of the window. Where there is hardly any,
    // the handles even point a little the other way. The numbers were measured, in scissor units: the upper ring looks bigger, because it is nearer to us.
    const steep = (room, ring) => Math.asin(clamp((room / s - ring) / (reach + .74), -.5));
    const turn = between(mix(spot.angle + .1 - rounds * 2 * Math.PI, rest.turn, idle), steep(floor - y, .9), steep(y - TOP, 1.12));

    // (x, y) is where the blades meet. The pin is `reach` behind that, and a little above the paper.
    const flat = reach * s * Math.cos(TILT);
    pose.s = s;
    pose.x = x - Math.cos(turn) * flat;
    pose.y = y - Math.sin(turn) * flat;
    pose.z = -Math.sin(TILT) * reach * s;
    pose.rz = -turn - Math.PI / 2;
    return { pose, done, x, y };
  };

  // Every sliver starts where a snip ended, drifts out to the side where it can be seen, and is gone before it gets to the foot of the photo.
  // k goes on past 1 here, for the last ones. The very last snip lets go of nothing, so that nothing is in the air when everything holds its breath.
  const litter = (photo, path, { size }, k) => {
    const n = snips(path, size), w = photo.w;
    slivers.children.forEach((sliver, i) => {
      const age = (k - (i + GRIP) / (n - 1 + GRIP)) / FALL;
      sliver.visible = i < n - 1 && age > 0 && age < 1;
      if (!sliver.visible) return;
      const random = j => hash(i * 7 + j) - .5;
      path.at(path.length * (i + gain(GRIP)) / (n - 1 + gain(GRIP)), spot);
      const x = mix(spot.x, (spot.x < .5 ? .07 : .93) + random(1) * .08, easeOut(age, 2)), y = mix(spot.y, 1.05, easeIn(age, 2)), left = 1 - smooth(span(y, .84, 1));
      sliver.position.set(photo.x + x * w, -photo.y - y * w, 0);
      sliver.scale.set(.11 + random(2) * .04, .042 + random(3) * .01, .05).multiplyScalar(w * left);
      sliver.rotation.set(2.4 + age * (5 + random(4) * 4), age * random(5) * 5, -spot.angle + age * random(6) * 9);
    });
  };

  // Keeps the black line one pixel of the pattern wide, whatever size they are.
  const outline = cell => { line.value = cell / o.scale.x; };

  return { o, slivers, at, litter, outline };
};
