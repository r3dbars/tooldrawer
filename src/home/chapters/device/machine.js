// The thing the visitor is holding: a laptop on a wide screen, a phone or a tablet on a tall one. It stands on the floor in a pool of light.
// Each one comes back as { o, screen, w, h, slot, facing, rise, back, open, near, layer }, in the machine's own units, where a laptop is 300 wide:
//   screen, w, h   a marker in the middle of the glass, and the size of the glass. What lies on the glass is put in there
//   slot, open     a marker in the middle of the upper edge, where a tool goes in, and open(k), which raises a lip behind it
//   rise, back     how far above and behind the middle of the floor the glass is
//   facing         the tilt at which it looks straight at the reader
//   near           near(k) says whether it is seen from close by, 1, or from far away, 0
//   layer          layer(n) puts all of it but what lies on the glass on one layer of the stage: 0 is behind the page, 1 in front of it, and nobody sees 2
import { THREE, M, PI, V2, box, cyl, extrude, group, mesh, roundRect } from '../../engine/forms.js';
import { DOTS, INK, paint } from './inks.js';
import { mix, once } from './small.js';

const deep = paint('deep'), blue = paint('blue'), orange = paint('orange');
// The body glows just enough to be deep blue where the lamp doesn't reach. Otherwise its dark side would break up into the black.
const body = M.white.clone();
body.emissive.setRGB(...INK.deep);

// The mouth in the upper edge. While a tool goes in, a lip rises behind the edge. It is orange, like the inside of every drawer here.
const mouth = (slot, wide) => {
  const lip = mesh(slot, box(wide, 26, 3, 1, 1), orange, 0, 0, -3);
  return k => {
    lip.visible = k > 0;
    lip.position.y = mix(-14, 0, k);
  };
};
// Hiding is done with a layer too. If the machine itself were made invisible, the photo on it would go with it.
const layered = o => {
  const parts = [];
  o.traverse(part => parts.push(part));
  return once(n => { for (const { layers } of parts) layers.set(n); });
};

export const laptop = () => {
  const o = new THREE.Group(), wide = 300, deepness = 204, thick = 13, w = 276, h = 184, lean = .2;
  mesh(o, box(wide, thick, deepness, 6), body, 0, thick / 2, 0);
  mesh(o, box(264, 3, 114, 1.4, 2), deep, 0, thick, -37);
  mesh(o, box(86, 3, 46, 1.4, 2), orange, 0, thick, 54);
  mesh(o, cyl(5, 5, 214, 20), deep, 0, thick + 1, 6 - deepness / 2, hinge => { hinge.rotation.z = PI / 2; });

  // From far away a gap thinner than a pixel of the pattern turns to noise. So the gaps between the keys fill up: a bar comes up under each row.
  const keys = new THREE.InstancedMesh(box(21, 6, 23, 2, 2), blue, 3 * 10), at = new THREE.Matrix4(), bars = group(o);
  [-75, -37, 1].forEach((row, r) => {
    for (let k = 0; k < 10; k++) keys.setMatrixAt(r * 10 + k, at.makeTranslation((k - 4.5) * 25.4, thick, row));
    mesh(bars, box(249.6, 5, 23, 2, 2), blue, 0, thick, row);
  });
  o.add(keys);

  const high = h + 26, up = high / 2 + 2, front = 5, lid = group(o, 0, thick, 6 - deepness / 2);
  lid.rotation.x = -lean;
  mesh(lid, extrude(roundRect(wide, high, 10), 8, 1.4), body, 0, high / 2, 4);
  const slot = group(lid, 0, high, 0), open = mouth(slot, 66);
  return {
    o, screen: group(lid, 0, up, front), w, h, slot, open, facing: lean, layer: layered(o),
    rise: thick + up * Math.cos(lean) + front * Math.sin(lean), back: deepness / 2 - 6 + up * Math.sin(lean) - front * Math.cos(lean),
    near: k => { bars.position.y = -3 * k; },
  };
};

// w is the width of the glass, ratio its width over its height.
export const phone = (w, ratio) => {
  const o = new THREE.Group(), h = w / ratio, wide = w + 26, high = h + 26, up = high / 2, front = 8;
  mesh(o, extrude(roundRect(wide, high, 27), 15, 2.4), body, 0, up, 7.5);
  // The one orange part: the button on its side.
  mesh(o, box(6, 46, 8, 2, 2), orange, wide / 2 + 1, up + h * .2, 0);
  const slot = group(o, 0, high, 0), open = mouth(slot, 74);
  return { o, screen: group(o, 0, up, front), w, h, slot, open, facing: 0, layer: layered(o), rise: up, back: -front, near: () => {} };
};

// Light on the floor: a round pool of dots with a clear edge. It sets its own dots, in the pattern of the stage, and leaves everything between them out.
// The black of the stage is a shade darker than the page, so a plain disc would show up as a dark hole around the machine.
//   middle, edge   the share of dots in the middle and at the edge, 0 to 1
//   wide, deep     the foot of the machine, which throws a shadow to the right and a little to the front. `soft` is how far that fades out.
export const pool = (radius, { middle, edge, wide, deep: long, soft }) => {
  const u = {
    share: { value: 0 }, slide: { value: 0 }, ring: { value: 0 }, glow: { value: 0 }, radius: { value: radius }, soft: { value: soft },
    fill: { value: new V2(middle, edge) }, foot: { value: new V2(wide / 2, long / 2) },
  };
  const vertexShader = 'varying vec2 at;void main(){at=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';
  const fragmentShader = `varying vec2 at;uniform float share,slide,ring,glow,radius,soft;uniform vec2 fill,foot;
${DOTS}
void main(){
  float far=length(at);if(far>radius)discard;
  float shadow=1.-min(1.,length(max(abs(at-vec2(16.,10.))-foot,0.))/soft),least=threshold(slide);
  float dots=(mix(fill.x,fill.y,far/radius)*share+glow*max(0.,1.-abs(far-ring)/50.))*(1.-shadow);
  if(dots<least)discard;
  gl_FragColor=vec4(dots-1.<least?DEEP:BLUE,1.);
}`;
  const dots = new THREE.ShaderMaterial({ uniforms: u, toneMapped: false, vertexShader, fragmentShader });
  const o = mesh(null, new THREE.PlaneGeometry(radius * 2, radius * 2), dots);
  o.rotation.x = -PI / 2;
  return {
    o, radius,
    // k turns the light up, 0 to 1. `slide` keeps the dots in place on the page while it scrolls, in steps of one dot. The pattern repeats after 8.
    // A ring of more light runs through it: `ring` is how far out it is, and `glow` how many dots it adds. Where they are all lit, the next blue comes in.
    draw(k, slide, ring, glow) {
      o.visible = k > .01;
      u.share.value = k;
      u.slide.value = slide;
      u.ring.value = ring;
      u.glow.value = glow;
    },
  };
};
