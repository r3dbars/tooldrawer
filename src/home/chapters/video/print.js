// How the picture gets onto the stage. Everything in it is drawn by one small shader that does three things: it cuts the picture off at its edges, it lets
// the part go that the frame leaves out, and it knows where the picture already has all its colors and where it is still printed in blue.
// The six colors themselves are the stage's (the dither pass in engine/stage.js).
import { THREE } from '../../engine/forms.js';

export const V2 = (x = 0, y = 0) => new THREE.Vector2(x, y), V4 = (a = 0, b = 0, c = 0, d = 0) => new THREE.Vector4(a, b, c, d);

// The brightness that comes out of the dither pass as `level`: .22 is solid deep blue, .48 solid blue, .75 solid pale, 1 solid white.
export const tone = level => { const v = level ** 2.2, c = v / (1 - .32 * v); return new THREE.Color(c, c, c); };

// w: the place on the stage. q: the place on the drawing, y down, from 0 to 1.
const FLAT = `varying vec2 w,q;
void main(){q=vec2(uv.x,1.-uv.y);vec4 p=modelMatrix*vec4(position,1.);w=p.xy;gl_Position=projectionMatrix*viewMatrix*p;}`;

// press: a drawing has soft shadows, and they come out as noise. So its blacks and whites are pressed until most of it is flat, like ink. The orange is flat already.
// ink: whatever isn't orange stays in the blues, also after the color has come. If the sweater changed too, it would sink into the wall.
const INK = `varying vec2 w,q;uniform vec4 whole,kept,color;uniform vec2 dusk;uniform float ghost,light,toe;
float b2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
float b8(vec2 a){return b2(.25*a)*.0625+b2(.5*a)*.25+b2(a);}
bool beyond(vec4 r){return w.x<r.x||w.x>r.y||w.y<r.z||w.y>r.w;}
bool orange(vec3 c){return c.r>c.b*1.6&&c.r>.08;}
vec3 press(vec3 c){return orange(c)?c:max(c-toe,0.)*1.36;}
void ink(vec3 c){
  float left=beyond(kept)?1.-ghost:1.;
  if(beyond(whole)||left<.005)discard;
  if(!orange(c)||(color.z-distance(w,color.xy))/color.w<b8(gl_FragCoord.xy)+.008)c=vec3(dot(c,vec3(.3,.59,.11)));
  left*=1.-smoothstep(dusk.x,dusk.y,-w.y);
  gl_FragColor=vec4(c*light*left*left,1.);
}
`;

export const makePrint = S => {
  // These belong to the whole picture, and every part of it reads the same ones.
  const all = {
    whole: { value: V4() }, kept: { value: V4() }, // the edges of the picture on the stage, and of the part the frame keeps: left, right, bottom, top
    ghost: { value: 0 },                           // how much of the rest is gone
    toe: { value: 0 },                             // everything darker than this is black
    color: { value: V4(0, 0, -1, 1) },             // how far the color has come: from x, y, this many px, and how wide its ragged edge is
    dusk: { value: V2(1e6, 2e6) },                 // from here to there, downward, it gets dark
  };
  const load = url => { const map = new THREE.TextureLoader().load(url, () => S.redraw?.()); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 2; return map; };
  // main: a fragment shader that ends with ink(). uniforms: what it needs besides. vertex: for something that bends.
  const material = (main, uniforms = {}, vertexShader = FLAT) => new THREE.ShaderMaterial({ uniforms: { ...all, light: { value: 1 }, ...uniforms }, vertexShader, fragmentShader: INK + main });
  // A drawing with a clear background.
  const drawing = (url, vertexShader, uniforms) => material('uniform sampler2D map;void main(){vec4 t=texture2D(map,vec2(q.x,1.-q.y));if(t.a<.5)discard;ink(press(t.rgb));}', { map: { value: load(url) }, ...uniforms }, vertexShader);
  return { all, load, material, drawing };
};
