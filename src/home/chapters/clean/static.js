// The noise: traffic, drawn by one shader on the canvas in front of the page, so it lies over the white bars of the voice and hides them.
// It has the outline of the real noisy recording, and is made of little dashes in exactly three of the page's colours: black, deep blue and blue.
import { THREE } from '../../engine/forms.js';
import { clamp } from '../../engine/ease.js';
import { clean, noisy } from './assets/recording.json';
import { MIDDLE, SWEPT } from './film.js';

// The three strokes of the film begin at 0, 4 and 2. This is how far one of them is at `q`: 0 not begun, 1 on its way, 2 done.
const band = (q, from) => q <= from ? 0 : q < from + 1 ? 1 : 2;

const VERTEX = 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';
// Everything in here is counted in cells, the pixels of the pattern. Rows count down from the top of the chapter.
const FRAGMENT = `
uniform ivec2 origin;  // the chapter's top left corner, from the bottom left of the canvas
uniform sampler2D shape; // how high the noisy recording is, from its start to its end
uniform vec4 track;    // where the recording starts, how long it is, the row in its middle, and how much of its length half a bar is
uniform float tall;    // half its height
uniform vec4 wall;     // rows: top, end of the upper band, start of the lower band, bottom
uniform float share;   // who has the brush: 0 the film, 1 the visitor. In between, some of the dashes belong to one and some to the other.
uniform vec4 state[2]; // for each of them: upper band, middle, lower band (0 untouched, 1 being swept, 2 clean), and how high it piles up in front of the bristles, counted in the size of the brush
uniform vec4 front[2]; // where the bristles end: x = front.x + front.y * row + front.z * row * row. And which way they are going, 1 or -1.
uniform vec2 reach[2]; // the rows the bristles cover
uniform float unit;    // the size of the brush
uniform vec2 room;     // how many rows the heap may take above the strip and below it
uniform float busy;    // 0 while the brush only lies there, 1 when it sweeps
uniform vec2 tip,collar,grip; // the brush's shadow: the ends of the bristles, the collar, the end of the handle
uniform float broad;   // half the width of its head
uniform int shift;     // counts up while the noise is alive, and slides the dashes along
uniform int now;       // the column that is being played, or less than 0

// The usual sin() hash shows stripes at this size. This one doesn't.
uvec3 mash(uvec3 v){v=v*1664525u+1013904223u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v^=v>>16u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;return v;}
float rnd(int x,int y,int z){return float(mash(uvec3(x+8192,y+8192,z)).x>>8u)/16777216.;}
int part(int x,int n){return (x+8192)/n;}
// Smooth hills along x, n cells apart.
float hills(int x,int n,int z){int i=part(x,n);return mix(rnd(i,z,1),rnd(i+1,z,1),smoothstep(0.,1.,float((x+8192)%n)/float(n)));}

// Half the height of the recording here. Half a bar to each side counts too, so that the noise is wider than the white bar under it.
float high(float x){vec2 at=vec2((x+.5-track.x)/track.y,.5),by=vec2(track.w,0.);return max(texture2D(shape,at).r,max(texture2D(shape,at-by).r,texture2D(shape,at+by).r))*tall;}

// The shadow of the head, which is flat, and of the handle, which is round. 1 inside, falling to 0 within "soft" of it.
float head(vec2 p,vec2 a,vec2 b,float wide,float soft){
  vec2 d=b-a; float l=length(d); d/=l; p-=a; float u=dot(p,d),v=abs(p.x*d.y-p.y*d.x); return smoothstep(soft,0.,max(max(-u,u-l),v-wide));
}
float handle(vec2 p,vec2 a,vec2 b,float wide,float soft){vec2 d=b-a;return smoothstep(soft,0.,distance(p,a+d*clamp(dot(p-a,d)/dot(d,d),0.,1.))-wide);}

void main(){
  int x=int(gl_FragCoord.x)-origin.x,y=origin.y-1-int(gl_FragCoord.y); vec2 p=vec2(x,y);
  if(p.y<wall.x||p.y>=wall.w)discard;
  if(x==now){gl_FragColor=vec4(.53,.06,.02,1.);return;} // comes out as the page's orange

  int who=rnd(part(x+int(rnd(y,8,3)*5.),5),y,13)<share?1:0; vec4 s=state[who],line=front[who];
  float row=clamp(p.y,reach[who].x,reach[who].y),ahead=(p.x-line.x-row*(line.y+row*line.z))*line.w;

  // Which of the three bands is this? In front of the brush the last one swells to both sides, more and more: what is swept goes somewhere.
  float above=wall.y-p.y,below=p.y-wall.z+1.,beyond=max(above,below),here=beyond<=0.?s.y:above>0.?s.x:s.z;
  float swell=s.y!=1.?0.:min(unit*s.w*smoothstep(-unit*.1,unit*.35,ahead)*exp(-ahead*ahead/(unit*unit*1.1)),above>below?room.x:room.y);
  if(here>1.&&s.y>1.)discard;
  if(here>1.){if(rnd(part(x+int(rnd(y,8,1)*5.),4),y,5)>1.02-pow(beyond/max(swell,.1),1.8))discard;here=1.;}
  else{
    // Everywhere else it ends where the recording does, or at a band that is swept already. The edge is frayed, here more and there less.
    float edge=min(high(p.x)+swell-abs(p.y+.5-track.z),min(above<=0.&&(s.x>1.||s.x==1.&&ahead<0.)?-above:1e4,below<=0.&&(s.z>1.||s.z==1.&&ahead<0.)?-below:1e4));
    int side=p.y<track.z?3:5; float fray=max(1.,unit*.13-swell*4.)*hills(x,29,side)*hills(x,11,side+1);
    if(edge<fray&&rnd(part(x+int(rnd(y,8,2)*5.),4),y,6)>max((edge+.5)/fray,.2*exp(edge/(unit*.045))))discard;
  }

  // Behind the bristles nothing is left but a torn edge and a few dashes. In front of them the dashes pile up.
  float pile=0.;
  if(here==1.){
    float tear=unit*.18,torn=((rnd(part(y,2),3,2)-.5)*.62+(rnd(part(y,7),4,2)-.5)*.38)*tear,past=-ahead-torn;
    if(past>0.){float d=past/(tear*2.4);if(d>1.||rnd(part(x+int(rnd(y,9,1)*9.),6),y,3)>.5*(1.-d)*(1.-d))discard;}
    pile=exp(-max(-past-unit*.7,0.)/(unit*.5));
  }

  // Dashes of one to five cells. Three rows at a time slide by the same amount, like lanes on a road.
  int len=1+int(rnd(y,5,1)*rnd(y,6,1)*5.),slide=int((rnd(part(y,3),7,1)-.5)*7.)*shift;
  float v=rnd(part(x+slide,len),y,11),lane=sin(p.y*.23)*.08+sin(p.y*.061+2.)*.07;
  float soft=unit*.14,shade=max(head(p,tip,collar,broad,soft),handle(p,collar,grip,unit*.12,soft*1.6))*mix(1.,.7*smoothstep(unit*.8,unit*1.8,ahead),busy);
  float black=mix(mix(.31+lane,.06,pile),.78,shade),deep=mix(mix(.68+lane,.34,pile),1.,shade);
  if(v<.07*(1.-pile)*(1.-shade))discard; // a little of the voice shows through
  gl_FragColor=vec4(vec3(v<black?0.:v<deep?.0361:.2126),1.);
}`;

export const makeStatic = (S, g) => {
  const v2 = () => new THREE.Vector2(), v4 = () => new THREE.Vector4(), is = value => ({ value });
  const heights = new Uint8Array(noisy.length), shape = new THREE.DataTexture(heights, noisy.length, 1, THREE.RedFormat); shape.minFilter = shape.magFilter = THREE.LinearFilter;
  const u = {
    origin: is(v2()), shape: is(shape), track: is(v4()), tall: is(0), wall: is(v4()), share: is(0), state: is([v4(), v4()]), front: is([v4(), v4()]), reach: is([v2(), v2()]), unit: is(0), room: is(v2()),
    busy: is(0), tip: is(v2()), collar: is(v2()), grip: is(v2()), broad: is(0), shift: is(0), now: is(-1),
  };
  const paint = new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERTEX, fragmentShader: FRAGMENT, depthTest: false, depthWrite: false });
  const o = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), paint);
  o.renderOrder = -1; o.frustumCulled = false; // always behind the brush, which would sink into it when it is turned on its edge

  // Where a bar stands for two moments, the noise is as high there as the louder one. It always covers the voice.
  let every = 0;
  const measure = () => {
    if (every === g.every) return; every = g.every; shape.needsUpdate = true;
    for (let i = 0; i < noisy.length; i += every) heights.fill(Math.round(Math.max(...noisy.slice(i, i + every), ...clean.slice(i, i + every)) * 2.55), i, i + every);
  };

  // Changes at most six times a second, and stops a second after the last thing happened.
  let quiet = 1, since = 0, last = 0; // seconds since something happened, seconds since the last change, and what the picture was then
  const shimmer = (f, at, playing) => {
    const now = at.sweep + at.wiped + at.brush; quiet = playing || Math.abs(f.vel) > 6 || now !== last ? 0 : quiet + f.dt; last = now; since += f.dt;
    if (!f.still && quiet < 1 && since > 1 / 6) { since = 0; u.shift.value = (u.shift.value + 1) % 600; }
  };

  // The line of bristle ends is a curve through three points. `ends` comes from brush.js, `who` is 1 when the visitor has the brush and 0 when the film has it.
  const sweep = (who, at, [a, b, z], cell) => {
    const slope = (b.x - a.x) / (b.y - a.y), bow = ((z.x - b.x) / (z.y - b.y) - slope) / (z.y - a.y), q = at.sweep;
    u.front.value[who].set((a.x - slope * a.y + bow * a.y * b.y) / cell, slope - bow * (a.y + b.y), bow * cell, (who ? at.right : q >= 2 && q < 3) ? 1 : -1); u.reach.value[who].set(a.y / cell, z.y / cell);
    if (who) { const all = band(at.wiped, 0), done = from => band(at.kept, from) > 1 ? 2 : all; u.state.value[1].set(done(0), all, done(2), .03); }
    else u.state.value[0].set(band(q, 0), band(q, MIDDLE), band(q, 2), .1 + .52 * clamp(q - MIDDLE));
  };

  // rest: how much the brush is at home, 0 to 1. played: where the recording is, in px, or less than 0.
  const step = (f, at, brush, rest, played) => {
    o.visible = played >= 0 || at.share < 1 && at.sweep < SWEPT || at.share > 0 && at.wiped < 1; if (!o.visible) return; measure(); shimmer(f, at, played >= 0);
    const cell = f.cell, cells = px => Math.round(px / cell);
    o.scale.set(f.vw + 2 * cell, f.vh, 1); o.position.set(f.vw / 2, -f.vh / 2, 0);
    u.origin.value.set(cells(f.c.x), cells(S.ch) - cells(f.y0 - f.scroll)); u.wall.value.set(cells(g.top), cells(g.above), cells(g.below), cells(g.bottom));
    u.track.value.set(g.from / cell, g.length / cell, g.mid / cell, every / noisy.length / 2); u.tall.value = g.half / cell + 1.5; u.now.value = played < 0 ? -1 : cells(played);
    u.share.value = at.share; u.unit.value = g.size / cell; u.busy.value = 1 - rest; u.room.value.set((g.above - g.top) / cell, (g.bottom - g.below) / cell);
    brush.shadow(.1, cell, u.tip.value); brush.shadow(1.3, cell, u.collar.value); brush.shadow(2.6, cell, u.grip.value); u.broad.value = brush.half() * brush.o.scale.x / cell;
  };
  return { o, sweep, step };
};
