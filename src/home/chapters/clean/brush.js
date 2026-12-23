// The brush from the kit with the head of a well used one: more and finer hairs, of different lengths and shades, that spread when it is pressed down.
// Also knows how to put it on the page by the ends of its bristles, where those ends are on the screen, and where its shadow falls.
import { brush } from '../../engine/kit/index.js';
import { M, PI, THREE, V3 } from '../../engine/forms.js';
import { hash } from '../../engine/ease.js';

const ACROSS = 25, DEEP = 6;      // hairs
const HALF = .52;                 // half the width of the head at the ends of the bristles
const END = -1.2, COLLAR = -.3;   // where those ends are on the brush's own middle line, and where the hairs begin to bend
const BEND = (COLLAR - END - .12) ** 2; // a hair bends by the square of its length. This is what that comes to near its end.
const TILT = .1;                  // the whole brush leans back a little, so its upper side catches the lamp
const UP = new V3(0, 1, 0);

// Two numbers move all the hairs at once. sway drags their ends to one side, spread fans them out. end() below does the same sum.
const hairPaint = (sway, spread) => {
  // They shine in their own colour. White light on a dark hair makes grey, and the stage draws grey in blue.
  const paint = Object.assign(M.hot.clone(), { clearcoat: 0, roughness: .55 }); paint.specularColor.copy(paint.color);
  paint.onBeforeCompile = s => {
    Object.assign(s.uniforms, { sway, spread });
    s.vertexShader = 'uniform float sway,spread;\n' + s.vertexShader.replace('#include <project_vertex>', `
      vec4 mvPosition=instanceMatrix*vec4(transformed,1.); float far=max(0.,${COLLAR.toFixed(1)}-mvPosition.y),bend=far*far;
      mvPosition.x+=(mvPosition.x*spread+sway*1.5)*bend; mvPosition.y+=abs(sway)*.35*bend;
      mvPosition=modelViewMatrix*mvPosition; gl_Position=projectionMatrix*mvPosition;`);
  };
  paint.customProgramCacheKey = () => 'worn bristles'; return paint;
};
const comb = hairs => {
  const m = new THREE.Matrix4(), at = new V3(), down = new V3(), turn = new THREE.Quaternion(), lean = new THREE.Euler(), size = new V3(), shade = new THREE.Color();
  const uneven = (i, n) => hash(i * 5 + n) - .5;
  for (let i = 0; i < hairs.count; i++) {
    const across = (i % ACROSS) / (ACROSS - 1) - .5, deep = Math.floor(i / ACROSS) / (DEEP - 1) - .5, long = (1 + uneven(i, 1) * .16) * (1 - .16 * Math.abs(across * 2) ** 3);
    lean.set(deep * .16 + uneven(i, 2) * .05, 0, across * .2 + uneven(i, 3) * .05); turn.setFromEuler(lean); size.set(.6, long, .6);
    // Hairs are placed by their middle, so a shorter one has to move up to stay in the collar.
    at.set(across * .97, -.72 - .05 * Math.cos(across * 3), deep * .22).add(down.set(0, -.41 * (long - 1), 0).applyQuaternion(turn));
    hairs.setMatrixAt(i, m.compose(at, turn, size));
    hairs.setColorAt(i, shade.setScalar(.09 + .36 * hash(i * 5 + 4))); // dark enough that the lamp can make a light one and a dark one next to each other
  }
};

export const makeBrush = S => {
  const o = brush(), { body, handle } = o.userData, old = handle.children.find(q => q.isInstancedMesh), sway = { value: 0 }, spread = { value: 0 };
  const hairs = new THREE.InstancedMesh(old.geometry, hairPaint(sway, spread), ACROSS * DEEP); comb(hairs); hairs.frustumCulled = false;
  handle.rotation.z = 0; handle.remove(old); handle.add(hairs);
  // It brings its own light from all sides, little enough that each hair keeps its shade. The light on the page is for all chapters and changes with them.
  // The collar is dull: a polished one is a white slab every time the lamp comes along.
  o.traverse(q => {
    if (!q.isMesh) return; const dull = q.material === M.steel ? { roughness: .45, clearcoat: .12 } : {};
    q.material = Object.assign(q === hairs ? q.material : q.material.clone(), { envMap: S.scene.environment, envMapIntensity: .18, ...dull });
  });

  const e = new THREE.Euler(), v = new V3(), three = [new V3(), new V3(), new V3()], pose = { x: 0, y: 0, z: 0, s: 0, rx: 0, ry: 0, rz: 0 };
  // A point on the line of bristle ends, in the brush's own space. across: -1 to 1.
  const end = (across, to) => {
    to.set(across * HALF * (1 + spread.value * BEND) + sway.value * 1.5 * BEND, END + Math.abs(sway.value) * .35 * BEND, 0); return to.applyAxisAngle(UP, body.rotation.y);
  };

  // The pose that puts the middle of the bristle ends at (p.x, p.y), in px of the chapter. See strokeAt() in film.js for the rest of p.
  const hold = p => {
    sway.value = p.sway; spread.value = p.spread; body.rotation.y = p.roll;
    e.set(TILT + p.lift * Math.sin(p.aim), -p.lift * Math.cos(p.aim), p.aim - PI / 2); end(0, v).applyEuler(e).multiplyScalar(p.size);
    pose.x = p.x - v.x; pose.y = p.y + v.y; pose.z = 16 - v.z; pose.s = p.size; pose.rx = e.x; pose.ry = e.y; pose.rz = e.z; return pose;
  };
  // Three places on the line of bristle ends of the brush as it was last held, as they are on the screen, from top to bottom. In px of the chapter, y down.
  const ends = f => {
    const cx = f.vw / 2, cy = S.ch / 2 + f.scroll - f.y0;
    three.forEach((p, i) => {
      end(i - 1, p).applyEuler(e).multiplyScalar(pose.s); const near = S.D / (S.D - p.z - pose.z);
      p.set(cx + (p.x + pose.x - cx) * near, cy + (pose.y - p.y - cy) * near, 0);
    });
    return three.sort((a, b) => a.y - b.y);
  };
  // Where a point on the brush's middle line throws its shadow on the page, with light from the upper left. y counts up from the ends of the bristles.
  const shadow = (y, cell, to) => {
    v.set(0, y + END, 0).applyEuler(o.rotation).multiplyScalar(o.scale.x).add(o.position);
    to.set((v.x + v.z * .22) / cell, (-v.y + v.z * .34) / cell);
  };
  return { o, hold, ends, shadow, half: () => HALF * Math.max(.4, Math.cos(body.rotation.y)) };
};
