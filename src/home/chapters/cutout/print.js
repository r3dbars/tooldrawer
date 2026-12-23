// The photo on the stage. It looks like one sheet, but it is two pieces lying edge to edge: the background with a hole in it, and the headphones.
// Both are the same picture; each one leaves out what belongs to the other. Sizes are in photo units: the picture is 1 by 1, with 0,0 in its middle.
import { THREE, group, photo } from '../../engine/forms.js';
import { OPENS } from './path.js';

export const PIN = .035;                                  // the sheet hangs from a point this far from its top right corner, both ways
const ROLL = '.045';                                      // how tightly the loose corner rolls up: the radius of the roll

const SHARED = `uniform sampler2D marks;
uniform float done, gap, line, ahead, loose, gone, roll;
uniform vec4 stem;
bool open, dash;
float b2(vec2 a) { a = floor(a); return fract(a.x / 2. + a.y * a.y * .75); }
float b8(vec2 a) { return b2(.25 * a) * .0625 + b2(.5 * a) * .25 + b2(a); }
`;

// What the scissors have done to a pixel so far: is it cut away, or is there a dash to follow?
const CUT = `
vec4 mark = texture2D(marks, vMapUv);
bool thing = mark.r > .5, metal = mark.g > .5;
open = mark.a < gap * smoothstep(0., ${OPENS}, done - mark.b);
dash = mark.a < line && mark.b > done && mark.b < done + ahead && fract(mark.b * 36.) < .56;
`;

const LOOK = {
  // Blue and quiet. Once the sheet is loose, the cut is a real edge and you see through it. The back of the paper is white, and the roll throws a shadow.
  // Where a letter has gone through the paper there is a hole, and above the hole the letter is in front.
  sheet: `${CUT}
if (thing || (open && loose > .5)) discard;
vec2 pin = vMapUv - vec2(1. - ${PIN});
float side = dot(pin, vec2(stem.x, -stem.y)), up = dot(pin, stem.yx);
if (stem.w > 0. && (length(pin) < stem.z * 1.6 || (abs(side) < stem.z && up > 0. && up < stem.w))) discard;
float grey = dot(diffuseColor.rgb, vec3(.3, .59, .11));
diffuseColor.rgb = vec3(.018 + pow(grey * 1.9, 1.7) * .2);
float past = dot(vec2(vMapUv.x, 1. - vMapUv.y), vec2(.7071)) - roll;
if (!gl_FrontFacing) { diffuseColor.rgb = vec3(.8); open = dash = false; }
else if (roll > 0.) diffuseColor.rgb *= mix(.12, 1., smoothstep(-.01, .11, past));`,
  // Orange leather and pale steel. The real photo lies right underneath, so letting go of these pixels uncovers it, from the top down.
  thing: `${CUT}
if (!thing) discard;
open = false;
float down = (1. - vMapUv.y) * .7 + vMapUv.x * .3;
if (gone > 0. && b8(gl_FragCoord.xy) < (gone * 1.5 - down) * 2.) discard;
float most = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
diffuseColor.rgb = metal ? vec3(pow(most, 1.2) * 2.) : vec3(1., .2, .06) * pow(most, 1.2) * .7;`,
};

// Paper takes its light from the lamp. The sun is only there for the shadow of the scissors, so here a shadow dims everything.
const LIGHT = `
reflectedLight.indirectDiffuse *= .1;
reflectedLight.directSpecular = reflectedLight.indirectSpecular = vec3(0.);
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
if (receiveShadow) {
  DirectionalLightShadow by = directionalLightShadows[0];
  float lit = getShadow(directionalShadowMap[0], by.shadowMapSize, by.shadowIntensity, by.shadowBias, by.shadowRadius, vDirectionalShadowCoord[0]);
  reflectedLight.directDiffuse *= mix(.16, 1., lit);
}
#endif`;

const LINES = `#include <dithering_fragment>
if (open) gl_FragColor.rgb = vec3(0.);
if (dash) gl_FragColor.rgb = vec3(3.);`;

// A loose sheet is never quite flat. It bends away from the corner it hangs by, and its other top corner rolls over toward us.
const BEND = `#include <begin_vertex>
float far = dot(vec2(1.) - uv, vec2(.5));
transformed.z -= bend * far * far;
float over = roll - dot(vec2(uv.x, 1. - uv.y), vec2(.7071));
if (over > 0.) {
  float turn = min(over / ${ROLL}, 3.6);
  transformed.xy += vec2(.7071, -.7071) * (over - ${ROLL} * sin(turn));
  transformed.z += ${ROLL} * (1. - cos(turn));
}`;

export const makePrint = url => {
  const base = photo(url, { lit: true }).material, plain = base.onBeforeCompile, number = () => ({ value: 0 });
  const empty = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  const dial = {
    marks: { value: empty },                              // what is where in the photo, see makeMarks()
    done: number(),                                       // how far the cut has got
    gap: { value: .0108 },                                // how wide it is, from its middle to one side
    line: number(), ahead: number(),                      // the same for the dashes, and how far they run ahead of the scissors
    loose: number(), bend: number(), roll: number(),      // the sheet has come off, and what the paper does then
    stem: { value: new THREE.Vector4() },                 // the letter it hangs on: which way that points (cos, sin), half its width, and how far it sticks through
    gone: number(),                                       // how much of the ink has turned into the photo
  };
  const piece = (part, cuts) => {
    const m = base.clone();
    m.flatShading = part === 'sheet';
    m.roughness = .9;
    m.onBeforeCompile = s => {
      plain(s);
      Object.assign(s.uniforms, dial);
      s.fragmentShader = SHARED + s.fragmentShader
        .replace('#include <color_fragment>', LOOK[part])
        .replace('#include <aomap_fragment>', LIGHT)
        .replace('#include <dithering_fragment>', LINES);
      if (part === 'sheet') s.vertexShader = 'uniform float bend, roll;\n' + s.vertexShader.replace('#include <begin_vertex>', BEND);
    };
    m.customProgramCacheKey = () => 'cutout ' + part;
    const o = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, cuts, cuts), m);
    o.frustumCulled = false;
    o.receiveShadow = true;
    return o;
  };

  // The sheet turns round its pin, and the headphones round their hook.
  const g = new THREE.Group(), hinge = group(g), hook = group(g), sheet = piece('sheet', 64), thing = piece('thing', 1);
  sheet.position.set(PIN - .5, PIN - .5, 0);
  hinge.add(sheet);
  hook.add(thing);
  // The background falls behind the headphones, however much the paper curls.
  thing.renderOrder = 1;
  thing.material.depthTest = false;

  return {
    g, hinge, hook, sheet, dial,
    // Where the headphones hang from, in photo units from the top left.
    setHook: (x, y) => thing.position.set(.5 - x, y - .5, 0),
    setMarks: ({ marks, size }) => {
      const t = new THREE.DataTexture(marks, size, size, THREE.RGBAFormat, THREE.FloatType);
      t.needsUpdate = true;
      dial.marks.value.dispose();
      dial.marks.value = t;
    },
  };
};
