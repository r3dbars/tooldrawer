// The photo on the glass of the machine, printed in the page's own inks and dots. It is printed again in every frame, for the size it has right then. So its
// dots are always as big as all the others on the page: when it fills the window, and when it is as small as a playing card.
// The dots keep their place in the window while the camera moves. Where the photo is one even tone, and that is most of it, not one of them changes.
import { THREE, V2, V3, group, mesh, roundRect } from '../../engine/forms.js';
import { DOTS, paint } from './inks.js';
import { onto, put, under } from './plane.js';
import { clamp, mix, once, span } from './small.js';
import { stretch } from './stretch.js';
import { decoded } from '../../parts/decoded.js';

const LIFT = 6; // how many px the photo comes up to meet the pointer
const LIP = 12; // rows of dots in the shadow under the page that is lifted off the photo. As many as under the front of a drawer
const HEM = 24; // under that page black hair would be black on black. For this many rows it gets some blue, so that the photo keeps its edge
const RIM = 3.5; // the photo has a thin black rim, in the machine's units. You see it when the photo is off its screen: her hair is as orange as what is under it
const CORNERS = [[-.5, .5], [.5, .5], [.5, -.5], [-.5, -.5]];

const VERTEX = 'varying vec2 at;void main(){at=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';
const FRAGMENT = `varying vec2 at; // the place on the glass, 0,0 at the top left. The rim lies outside of 0 to 1
uniform sampler2D photo;
uniform vec2 glass; // the size of the glass, in the machine's units
uniform float corner,part,sky; // how round its corners are, how much of the height of the photo there is room for, and how much more sky there is above it
uniform float rows,top; // how many rows of dots the window has, and the first one with photo in it. Above that lies the page that came before
uniform float small; // 0 to 1: how close it is to its smallest size
uniform vec2 dusk; // it gets dark toward the header: all black down to the first of these rows, all photo from the second
uniform float slide;
${DOTS}
// Sixteen steps from one ink to the next. That is enough for a cheek, and a tone that is nearly even gets one even pattern.
bool more(float tone,float from,float to,float least){return floor(clamp((tone-from)/(to-from),0.,1.)*16.+.5)/16.>least;}
void main(){
  vec2 side=max(abs(at-.5)*glass-glass*.5+corner,0.);
  float past=length(side)-corner,row=rows-gl_FragCoord.y,least=threshold(slide); // past: how far outside the glass this is
  // Every dot looks at four places in the photo, so that small things such as the corner of an eye are still there when it is small.
  vec2 a=dFdx(at)*.25,b=dFdy(at)*.25;
  vec3 c=vec3(0.);
  for(int i=0;i<4;i++){
    vec2 q=at+(i<2?a:-a)+(i==0||i==2?b:-b);
    c+=.25*texture2D(photo,vec2(q.x,1.+sky-q.y*part),-1.).rgb; // its first row is plain sky, and goes on above it
  }
  float tone=dot(c,vec3(.36,.44,.2));
  bool warm=c.r-c.b>.34*max(c.r,c.g);
  // When it is small, an eye is a handful of dots. Every grey beside it would turn into a blue dot, so it becomes black or white. The soft blue side of a face stays.
  if(!warm)tone=max(mix(tone,smoothstep(.52,.9,tone),small*(1.-smoothstep(.14,.34,c.b-c.r))),.22-.22*(row-top)/${HEM}.);
  vec3 ink;
  if(past>0.)ink=BLACK;
  else if(warm)ink=more(tone,.1,.4,least)?ORANGE:BLACK;
  else if(tone<.22)ink=more(tone,0.,.22,least)?DEEP:BLACK;
  else if(tone<.48)ink=more(tone,.22,.48,least)?BLUE:DEEP;
  else if(tone<.75)ink=more(tone,.48,.75,least)?PALE:BLUE;
  else ink=more(tone,.75,.95,least)?WHITE:PALE;
  // Only now are dots left out. The ones next to them need them, to find out how much of the photo one dot covers.
  if(past>${RIM}||row<top||1.-(row-top)/${LIP}.>least||1.-smoothstep(dusk.x,dusk.y,row)>least)discard;
  gl_FragColor=vec4(ink,1.);
}`;

// The file goes to the graphics chip as soon as it is read, long before anybody gets here. Its colours are taken as they are: averaged like that, a thin dark
// line on white stays dark.
const load = (S, url) => {
  const map = new THREE.Texture(), img = new Image();
  img.src = url;
  decoded(img).then(() => {
    map.image = img;
    map.anisotropy = 4;
    map.needsUpdate = true;
    S.R.initTexture(map);
    S.redraw?.();
  }).catch(e => console.warn('device', e));
  return map;
};

// m is the machine it lies on. The rest is explained in index.js.
export const makePicture = (S, { m, url, shape, sky = 0, round, bezel, tiles }) => {
  const { w, h, screen } = m, value = v => ({ value: v }), dial = {
    photo: value(null), glass: value(new V2(w, h)), corner: value(round), part: value(Math.min(1, shape * h / w)), sky: value(sky),
    rows: value(0), top: value(0), small: value(0), dusk: value(new V2()), slide: value(0),
  };
  // Three things lie on the glass, each in front of the one before: a black edge, orange like the inside of every drawer here, and the photo.
  const all = group(screen), flat = (more, ink) => mesh(all, new THREE.ShapeGeometry(roundRect(w + 2 * more, h + 2 * more, round + more), 6), paint(ink));
  const print = new THREE.ShaderMaterial({ uniforms: dial, toneMapped: false, vertexShader: VERTEX, fragmentShader: FRAGMENT });
  const edge = flat(bezel, 'black'), inside = flat(0, 'orange'), sheet = mesh(all, new THREE.PlaneGeometry(w + 2 * RIM, h + 2 * RIM, ...tiles), print);
  [edge, inside, sheet].forEach((o, i) => {
    o.renderOrder = i + 1;
    o.material.depthTest = false;
  });
  sheet.frustumCulled = false; // it can be pulled out of its place
  const inFront = once(on => S.toFront(all, on));

  // The points of the sheet: which place on the glass each of them belongs to, and where they are when nobody pulls.
  const { position, uv } = sheet.geometry.attributes, home = position.array.slice();
  for (let i = 0; i < uv.count; i++) uv.setXY(i, .5 + position.getX(i) / w, .5 - position.getY(i) / h);

  // Where the glass is seen in the window, through the lens of the stage. `up` moves it along the glass, in the machine's units.
  const p = new V3(), look = up => onto(...CORNERS.flatMap(([x, y]) => {
    p.set(x * w, y * h + up, 0).applyMatrix4(screen.matrixWorld);
    const eyeX = S.cw / 2, eyeY = S.ch / 2, k = S.D / (S.D - p.z);
    return [eyeX + (p.x - eyeX) * k, eyeY + (-p.y - S.scroll - eyeY) * k];
  }));

  // Every point comes along with the hand as far as stretch.js says, and stays in the plane of the glass.
  let bent = false;
  const pull = (glass, take) => {
    const share = stretch(glass, take);
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i), v = uv.getY(i), k = share(u, v), [x, y] = put(glass, u, v), [s, t] = under(glass, x + take.dx * k, y + take.dy * k);
      position.setXY(i, (s - .5) * w, (.5 - t) * h);
    }
    position.needsUpdate = bent = true;
  };
  const release = () => {
    position.array.set(home);
    position.needsUpdate = true;
    bent = false;
  };

  return {
    load() { dial.photo.value ??= load(S, url); },
    // `at` is where the camera is, `take` what the visitor is doing to the photo, and `front` says that the machine is in front of the page.
    // Comes back with where the glass is, see plane.js.
    draw(f, at, take, front) {
      // As long as the photo covers the window it lies in front of the page, and of the shade that the page has under the header. Just before the photo is
      // small enough to have an edge, it gets as dark up there as that shade. So nobody sees it go behind the page.
      const covers = at.over > 1, from = Math.min(1.08, at.most), dark = covers ? clamp((from - at.over) / (from - 1)) : 0, shade = S.phone ? 90 : 102;
      inFront(covers || front);
      dial.corner.value = round * span(at.over, 1.04, 1); // the corners get round just before they come into the window
      dial.rows.value = S.ch / f.cell;
      dial.top.value = at.hold / f.cell - HEM * span(f.enter, .7, 1);
      dial.small.value = span(Math.log(at.size / at.end), 1.1, .5);
      dial.dusk.value.set(mix(-shade, .52 * shade, dark), mix(0, shade, dark)).divideScalar(f.cell);
      dial.slide.value = -Math.round(Math.max(0, S.scroll - f.y0) / f.cell);

      const up = take.lift * LIFT / at.size;
      sheet.position.y = up;
      edge.visible = !covers;
      inside.visible = up > 0 || take.away;
      screen.updateWorldMatrix(true, false);
      const glass = look(up);
      if (take.away) pull(glass, take);
      else if (bent) release();
      return glass;
    },
  };
};
