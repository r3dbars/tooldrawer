// The stage: one low-resolution 3D scene that sits behind the whole page, is dithered down to six
// colours, and is scaled back up by whole pixels. Every chapter puts its objects in this one scene, so
// they share one lamp, one lens and one pattern.
//
// World units are CSS pixels. x runs right, y runs UP, z comes toward the reader.
// Each chapter gets a group whose origin is the top left corner of what the reader sees of that chapter,
// so an object at (300, -200, 0) sits 300px from the left and 200px from the top of it.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { clamp, damp, hump, mix, smooth, span } from './ease.js';

export const PALETTE = ['#000000', '#1b22c4', '#3f55ff', '#ff5428', '#a9b9ff', '#ffffff'];

// Warm pixels go to an orange ramp. Everything else goes black, blue, pale blue, white by brightness.
const DITHER = `varying vec2 u;uniform sampler2D src;uniform vec2 res,off;uniform vec3 pal[6];uniform float hard,expo;
float b2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
float b8(vec2 a){return b2(.25*a)*.0625+b2(.5*a)*.25+b2(a);}
const vec3 K=vec3(.0196,.0196,.0235);
vec3 cool(float l,float t){vec3 a=K,b=pal[1];float f=l/.22;if(l>.22){a=pal[1];b=pal[2];f=(l-.22)/.26;}if(l>.48){a=pal[2];b=pal[4];f=(l-.48)/.27;}if(l>.75){a=pal[4];b=pal[5];f=(l-.75)/.2;}return f>t?b:a;}
vec3 warm(float l,float t){vec3 d=pal[3]*.42,h=mix(pal[3],vec3(1.),.62);vec3 a=K,b=d;float f=l/.2;if(l>.2){a=d;b=pal[3];f=(l-.2)/.22;}if(l>.72){a=pal[3];b=h;f=(l-.72)/.3;}return f>t?b:a;}
void main(){vec2 q=floor(u*res);vec4 s=texture2D(src,(q+.5)/res);if(s.a<.5){gl_FragColor=vec4(0.);return;}
vec3 c=max(s.rgb/s.a,0.)*expo;c=pow(c/(c*.32+1.),vec3(.4545));float t=mix(b8(q+off)+.008,.5,hard);
float mx=max(max(c.r,c.g),c.b),sat=(c.r-c.b)/max(mx,.001),l=dot(c,vec3(.36,.44,.2));
gl_FragColor=vec4(sat>.34?warm(mx*.8,t):cool(l,t),1.);}`;
const rgb = hex => { const k = new THREE.Color(hex); k.convertLinearToSRGB(); return new THREE.Vector3(k.r, k.g, k.b); };

export function createStage({ back, front, still = false }) {
  if (!back.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!window.__shots })) throw new Error('no WebGL 2');
  const R = new THREE.WebGLRenderer({ canvas: back, alpha: true, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!window.__shots });
  R.setPixelRatio(1); R.setClearColor(0, 0); R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFShadowMap; R.shadowMap.autoUpdate = false;
  const ink = front.getContext('2d'); R.debug.checkShaderErrors = !!window.__shots;
  // Only the resulting reflection map lives for the whole page. The room,
  // cubemap and filter passes are temporary, including after a GPU reset.
  let environment;
  const lightRoom = () => {
    const room = new RoomEnvironment(), generator = new THREE.PMREMGenerator(R);
    try {
      environment?.dispose();
      environment = generator.fromScene(room, .04);
      return environment.texture;
    } finally {
      generator.dispose();
      room.dispose();
    }
  };
  back.addEventListener('webglcontextlost', () => {
    S.lost = true;
    back.style.visibility = front.style.visibility = 'hidden';
    document.documentElement.classList.add('flat');
    S.sound?.stop(.05);
    S.intro?.cancel();
  });
  back.addEventListener('webglcontextrestored', () => {
    try {
      scene.environment = lightRoom();
      sizeWas = '';
      document.documentElement.classList.remove('flat');
      S.measure();
      S.settle();
      back.style.visibility = front.style.visibility = '';
      S.lost = false;
      S.wake();
      S.prepare?.();
    } catch (error) {
      document.documentElement.classList.add('flat');
      console.warn('Could not restore the animation.', error);
    }
  });

  /* ---------- scene, lens, lamps ---------- */
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, 50, 20000);
  // The stage itself never moves. Update just the visible chapter trees and
  // the lights once, even when the foreground and background both render.
  scene.matrixWorldAutoUpdate = false;
  const updateVisible = () => {
    for (const child of scene.children) if (child.visible) child.updateMatrixWorld();
  };
  scene.environment = lightRoom(); scene.environmentIntensity = .32;
  const lamp = new THREE.PointLight('#e4eaff', 1, 0, 1), rim = new THREE.PointLight('#8ea2ff', 1, 0, 1), top = new THREE.DirectionalLight('#e8ecff', 1.05);
  top.position.set(-.25, 1, .55);
  // The sun is off unless a chapter asks for it. It is the only light that throws shadows.
  const sun = new THREE.DirectionalLight('#eef1ff', 0); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); sun.shadow.bias = -.0012; sun.shadow.normalBias = 1.2; sun.shadow.radius = 3;
  scene.add(lamp, rim, top, sun, sun.target); [lamp, rim, top, sun].forEach(l => l.layers.enable(1));

  /* ---------- the dither pass ---------- */
  const paper = new THREE.Scene(), flat = new THREE.Camera();
  const pass = new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: DITHER, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { src: { value: null }, res: { value: new THREE.Vector2() }, off: { value: new THREE.Vector2() }, hard: { value: 0 }, expo: { value: 1 }, pal: { value: PALETTE.map(rgb) } },
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), pass); quad.frustumCulled = false; paper.add(quad);

  /* ---------- sizes ---------- */
  const probe = Object.assign(document.createElement('div'), { ariaHidden: 'true' });
  probe.style.cssText = 'position:absolute;top:0;left:0;width:0;height:100vh;height:100lvh;visibility:hidden;pointer-events:none'; document.body.append(probe);
  const low = probe.cloneNode(); low.style.height = '100vh'; low.style.height = '100svh'; document.body.append(low); // the height that stays the same when a phone's address bar slides away
  let rt, tall = 0, cellWas = 0, sizeWas = '', blank = false; const isPhone = matchMedia('(max-width:699px)'), isTall = matchMedia('(max-aspect-ratio:1/1)'), isLow = matchMedia('(max-height:560px) and (min-aspect-ratio:1/1)');
  const S = {
    THREE, R, scene, cam, still, lamp, sun, vw: 0, vh: 0, phone: false, u: 1, D: 1900, scroll: 0, vel: 0, lean: 0, t: 0, dt: .016, cell: 0, flow: 0,
    chapters: [], always: [], takeover: null, hold: false, home: { x: 40, y: 38 }, homeOpen: 0, quality: 1,
    mouse: { x: -1, y: -1, nx: 0, ny: 0, rx: 0, ry: 0, idle: 9, down: false, touch: false },
  };
  const setSize = cell => {
    const w = Math.ceil(S.vw / cell), h = Math.ceil(tall / cell); S.cell = cell; cellWas = cell; const now = [w, h, cell, S.quality].join(); if (now === sizeWas) return; sizeWas = now; blank = false; R.setSize(w, h, false);
    front.width = w; front.height = h; ink.imageSmoothingEnabled = false;
    for (const c of [back, front]) { c.style.width = w * cell + 'px'; c.style.height = h * cell + 'px'; }
    rt?.dispose(); rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, samples: S.quality > 0 ? 4 : 0 });
    pass.uniforms.src.value = rt.texture; pass.uniforms.res.value.set(w, h);
    S.cw = w * cell; S.ch = h * cell; S.D = 2.1 * tall; cam.aspect = w / h; cam.near = 40; cam.far = S.D + 5000; cam.fov = 2 * Math.atan(S.ch / 2 / S.D) * 180 / Math.PI; cam.updateProjectionMatrix();
    // The same lens for HTML: anything with .pin around it can be moved in 3D and will line up with the stage.
    document.documentElement.style.setProperty('--lens', S.D + 'px'); document.documentElement.style.setProperty('--lens-y', S.ch / 2 + 'px');
  };
  // A cell is a whole number of real screen pixels, or the pattern looks uneven on 125% and 150% displays.
  const cellFor = css => { const d = window.devicePixelRatio || 1; return Math.max(1, Math.round(css * d)) / d; };
  const baseCell = () => S.vw < 1100 ? 2 : S.vw < 2000 ? 3 : 4;

  S.measure = () => {
    S.vw = document.documentElement.clientWidth; S.vh = low.offsetHeight || window.innerHeight; tall = Math.max(probe.offsetHeight, window.innerHeight); S.phone = isPhone.matches; S.tall = isTall.matches; S.two = S.tall || S.phone && !isLow.matches /* the big name on two lines */; S.u = clamp(S.vw / 1440, S.phone ? .46 : .55, 1.25);
    const y = window.scrollY; let gone = 0;
    for (const c of S.chapters) {
      const r = c.el.getBoundingClientRect(); c.top = r.top + y; c.h = r.height; c.vw = c.pin === c.el ? r.width : c.pin.offsetWidth; c.vh = c.pin === c.el ? S.vh : c.pin.offsetHeight;
      c.run = c.pin === c.el || c.h - c.vh < 2 ? 0 : c.h - c.vh; c.x = r.left; c.before = gone; gone += c.run; c.boxes = new Map(); c.onsize?.(c.f);
    }
    cellWas = 0;
  };
  // Where an element sits inside its chapter, in px from the chapter's top left. Ignores CSS transforms.
  const boxOf = (c, el) => {
    let b = c.boxes.get(el); if (b) return b;
    let x = 0, y = 0, n = el; while (n && n !== c.pin) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; if (n && n !== c.pin && !c.pin.contains(n)) { const a = el.getBoundingClientRect(), p = c.pin.getBoundingClientRect(); x = a.left - p.left; y = a.top - p.top; break; } }
    const w = el.offsetWidth, h = el.offsetHeight; b = { x, y, w, h, cx: x + w / 2, cy: y + h / 2 }; c.boxes.set(el, b); return b;
  };

  /* ---------- chapters ---------- */
  // make(S, chapter) builds the objects once and returns a function that is called every frame while the chapter is near the screen.
  S.chapter = (el, make) => {
    const pin = el.querySelector(':scope > .pin') || el, g = new THREE.Group(); g.visible = false; scene.add(g);
    const c = { el, pin, make, group: g, top: 0, h: 1, vh: 1, vw: 1, run: 0, before: 0, p: 0, s: 0, boxes: new Map(), update: null, seen: false, $: q => el.querySelector(q), $$: q => [...el.querySelectorAll(q)] };
    c.f = { c, still, box: target => boxOf(c, typeof target === 'string' ? el.querySelector(target) : target), mouse: {}, pt: (x, y, z = 0) => new THREE.Vector3(x, -y, z) };
    S.chapters.push(c); return c;
  };
  S.build = c => { if (c.update) return; try { c.update = c.make(S, c) || (() => {}); } catch (e) { console.error('chapter ' + (c.el.id || '?'), e); c.update = () => {}; } c.fresh = true; };
  // Compiles shaders and uploads textures before anyone can see them, so nothing hitches on arrival.
  S.warm = async g => {
    // Restore flags before yielding. A scroll during compilation may have
    // changed the pose, so never restore a snapshot from a previous frame.
    const withAllVisible = run => {
      const was = [];
      g.traverse(o => { was.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; });
      // Compile for the same linear target and layers as the real draw.
      const target = R.getRenderTarget(), mask = cam.layers.mask;
      try {
        cam.layers.enable(1);
        R.setRenderTarget(rt);
        return run();
      } finally {
        R.setRenderTarget(target);
        cam.layers.mask = mask;
        for (const [o, visible, culled] of was) { o.visible = visible; o.frustumCulled = culled; }
      }
    };
    try {
      if (document.hidden || S.lost) return;
      if (!rt) setSize(cellFor(baseCell()));
      if (R.compileAsync && !S.hold) await withAllVisible(() => R.compileAsync(g, cam, scene));
      if (document.hidden || R.getContext().isContextLost()) return;
      withAllVisible(() => {
        updateVisible();
        R.render(scene, cam);
      });
    } catch (e) { console.warn(e); }
  };
  // Things that must be drawn over the page instead of behind it (a pencil on top of text, a lens on top of a photo).
  const over = new Set();
  S.toFront = (o, on = true) => { o.traverse(q => q.layers.set(on ? 1 : 0)); on ? over.add(o) : over.delete(o); return o; };
  const shown = o => { for (let n = o; n; n = n.parent) if (!n.visible) return false; return true; };
  S.shadows = (o, cast = true, receive = true) => { o.traverse(q => { if (q.isMesh) { q.castShadow = cast; q.receiveShadow = receive; } }); return o; };

  /* ---------- light requests, valid for one frame ---------- */
  // Only chapters on the screen are heard. With reduced motion only the one in the middle of it.
  let asking = true, wish = null, sunK = 0, expo = 1, hard = 0, wantCell = 0, amb = .32, sky = 1; const sunDir = new THREE.Vector3(-.4, .7, .9);
  S.lampTo = (x, y, z, k = 1, power = 1) => { if (asking && Number.isFinite(x + y + z + k + power)) wish = { x, y, z, k, power }; };             // page coordinates
  S.sunlight = (k, x = -.4, y = .7, z = .9) => { if (asking && k > sunK) { sunK = k; sunDir.set(x, y, z); } };
  S.exposure = v => { if (asking) expo *= v; };
  S.ambient = v => { if (asking) amb = v; };
  S.sky = v => { if (asking) sky = v; };                                                                 // the fixed light from above; 0 leaves only the lamp
  S.resolve = (cell, h) => { if (asking) { wantCell = cell; hard = h; } };                                   // finer pixels, for the moment a dithered thing turns crisp

  /* ---------- taking a tool out of the little T in the header, and putting it back ---------- */
  // pose: { x, y, z, s, rx, ry, rz } in this chapter's px (y down). Returns how far out of the drawer it is, 0 to 1.
  S.carry = (f, o, pose, { from = .42, to = 1, away = .02, gone = .56, spin = 1 } = {}) => {
    const k = smooth(span(f.enter, from, to)) * (1 - smooth(span(f.leave, away, gone))), out = f.leave > 0; o.visible = k > .004; if (!o.visible && !still) return 0;
    const e = still ? 1 : k, hx = S.home.x - f.c.x, hy = S.home.y + S.scroll - f.y0, a = hump(e), u = S.u;
    o.visible = true; o.position.set(mix(hx, pose.x, e) + a * 90 * u, -mix(hy, pose.y, e) - a * 30 * u, mix(0, pose.z ?? 0, e) + a * 150 * u);
    o.scale.setScalar(mix(6 * u, pose.s, e)); const w = (1 - e) * spin * (out ? -1 : 1);
    o.rotation.set((pose.rx ?? 0) + w * .9, (pose.ry ?? 0) - w * 3.4, (pose.rz ?? 0) + w * 1.1);
    // The T opens to let it through, and stays open a crack for as long as something is out.
    S.homeOpen = Math.max(S.homeOpen, hump(span(e, .0, .22)), still ? 0 : .4 * e); return e;
  };

  /* ---------- HTML that lies on a 3D thing: the print on a tag, the picture on a laptop's screen ---------- */
  // el is a .print directly inside .pin. It is laid flat on o, centred, and its width covers `wide` of o's own units.
  const lay = new THREE.Matrix4(), size = new THREE.Matrix4();
  S.print = (f, el, o, wide) => {
    const c = f.c, b = boxOf(c, el), k = wide / b.w; o.updateWorldMatrix(true, false);
    const e = lay.copy(c.group.matrixWorld).invert().multiply(o.matrixWorld).multiply(size.makeScale(k, k, k)).elements;
    let css = 'matrix3d('; for (let i = 0; i < 16; i++) css += (i ? ',' : '') + ((i % 4 === 1) !== (i >> 2 === 1) ? -e[i] : e[i]).toFixed(5); // y points down in CSS
    css += `) translate(${-b.w / 2}px,${-b.h / 2}px)`; if (el.__print !== css) { el.__print = css; el.style.transform = css; }
    // While the chapter slides in and out, the middle of the screen is somewhere else in it.
    const eye = `50% ${(S.ch / 2 + S.scroll - c.y0).toFixed(1)}px`; if (c.eye !== eye) { c.eye = eye; c.pin.style.perspectiveOrigin = eye; }
  };

  /* ---------- one frame ---------- */
  const m = S.mouse, progress = (c, dt) => {
    const f = c.f, y = S.scroll, end = c.top + c.h; c.y0 = c.run ? clamp(y, c.top, c.top + c.run) : c.top;
    c.p = c.run ? clamp((y - c.top) / c.run) : span(y, c.top - S.vh, end); c.s = c.fresh ? c.p : damp(c.s, c.p, 11, dt); if (Math.abs(c.s - c.p) < .0004) c.s = c.p; c.fresh = false;
    f.t = S.t; f.dt = dt; f.vw = c.vw; f.vh = c.vh; f.u = S.u; f.phone = S.phone; f.tall = S.tall; f.v = Math.min(c.vw / 100, f.tall ? S.vh * .00462 : Math.max(S.vh, 520) * .016); f.scroll = y; f.vel = S.vel; f.lean = still ? 0 : S.lean; f.y0 = c.y0; f.cell = S.cell;
    f.enter = still ? 1 : clamp((y + S.vh - c.top) / Math.min(S.vh, c.h)); f.leave = still ? 0 : clamp((y + S.vh - end) / S.vh); f.p = still ? 1 : c.p; f.s = still ? 1 : c.s;
    f.mouse.x = m.x - c.x; f.mouse.y = m.y + y - c.y0; f.mouse.nx = m.nx; f.mouse.ny = m.ny; f.mouse.idle = m.idle; f.mouse.down = m.down; f.mouse.touch = m.touch;
    c.group.position.set(c.x, -c.y0, 0); return f;
  };
  const drawn = o => o.visible && ((o.layers.isEnabled(0) && (o.isMesh || o.isPoints || o.isLine || o.isSprite)) || o.children.some(drawn));
  S.settle = () => S.chapters.forEach(c => { c.fresh = true; });
  let lx = 0, ly = 0, bent = 1, first = true;
  S.frame = dt => {
    if (!S.vw) S.measure(); if (!S.cell) setSize(cellFor(baseCell()));
    const y = window.scrollY; S.vel = damp(S.vel, dt > 0 ? (y - S.scroll) / dt : 0, 9, dt); S.lean = damp(S.lean, clamp(S.vel / 2400, -1, 1), 7, dt); S.scroll = y; S.dt = dt; S.t += dt;
    m.idle += dt; m.nx = damp(m.nx, m.rx, 6, dt); m.ny = damp(m.ny, m.ry, 6, dt); wish = null; sunK = 0; expo = 1; hard = 0; wantCell = 0; amb = .32; sky = 1; S.homeOpen = 0; let flow = y;
    for (const c of S.chapters) {
      if (c.run) flow -= clamp(y - c.top, 0, c.run);
      const near = !S.takeover && y + tall + 160 > c.top && y - 160 < c.top + c.h; if (near && !c.update) S.build(c);
      c.group.visible = near; if (near) { c.seen = true; asking = still ? c.top <= y + S.vh / 2 && y + S.vh / 2 < c.top + c.h : y + S.vh > c.top && y < c.top + c.h; try { c.update(progress(c, dt)); } catch (e) { if (!c.broken) console.error('chapter ' + c.el.id, e); c.broken = true; } } else c.fresh = true;
    }
    asking = true; S.takeover?.(dt); for (const fn of S.always) fn(dt); S.flow = flow;

    // The lamp follows the pointer. Leave the pointer alone for a moment and it wanders.
    const u = S.u, alive = m.idle < 2.5 && !m.touch; let gx = alive ? m.x : S.vw * (.5 + .34 * Math.sin(S.t * .7)), gy = alive ? m.y : S.vh * (.42 + .2 * Math.cos(S.t * .53)) - 60, gz = 430 * u * (bent = damp(bent, m.down && !m.touch ? .65 : 1, 16, dt)), power = 1; // press, and it leans in
    if (wish) { gx = mix(gx, wish.x, wish.k); gy = mix(gy, wish.y - y, wish.k); gz = mix(gz, wish.z, wish.k); power = mix(1, wish.power, wish.k); }
    if (first || still) { lx = gx; ly = gy; first = false; } lx = damp(lx, gx, 5, dt); ly = damp(ly, gy, 5, dt);
    lamp.position.set(lx, -(y + ly) + 60, gz); lamp.intensity = 1500 * u * power; rim.position.set(S.vw * 1.05, -(y + S.vh * .1), -260); rim.intensity = 1300 * u * sky; top.intensity = 1.05 * sky; scene.environmentIntensity = amb;
    sun.intensity = sunK; if (sunK > .001) { const cy = -(y + S.vh / 2), r = Math.max(S.vw, S.vh) * .6; sun.target.position.set(S.vw / 2, cy, 0); sun.position.copy(sunDir).normalize().multiplyScalar(2200).add(sun.target.position); const q = sun.shadow.camera; if (q.right !== r) { q.left = -r; q.right = r; q.top = r; q.bottom = -r; q.near = 200; q.far = 4400; q.updateProjectionMatrix(); } R.shadowMap.needsUpdate = true; }

    const cell = cellFor(wantCell || baseCell() + (S.quality < 0 ? 1 : 0)); if (cell !== cellWas) setSize(cell);
    cam.position.set(S.cw / 2, -(y + S.ch / 2), S.D); cam.rotation.set(0, 0, 0);
    pass.uniforms.hard.value = hard; pass.uniforms.expo.value = expo; pass.uniforms.off.value.set(0, -(Math.round(flow / cell) % 8)); // it repeats every 8 rows, and big numbers lose their precision in the shader
    let any = false; for (const o of over) if (shown(o)) { any = true; break; }
    const live = scene.children.some(drawn);
    if (any || live) updateVisible();
    if (any || front.dataset.on) {
      ink.clearRect(0, 0, front.width, front.height);
      if (any) { cam.layers.set(1); R.setRenderTarget(rt); R.render(scene, cam); R.setRenderTarget(null); R.render(paper, flat); ink.drawImage(back, 0, 0); front.dataset.on = 1; } else delete front.dataset.on;
    }
    // Foreground-only scenes already have their pixels on the top canvas.
    // A clear is enough to leave the back transparent, without a second pass.
    cam.layers.set(0);
    if (!live) {
      if (!blank || any) R.clear();
      blank = true;
      return;
    }
    blank = false;
    R.setRenderTarget(rt); R.render(scene, cam); R.setRenderTarget(null); R.render(paper, flat);
  };

  /* ---------- pointer ---------- */
  const move = e => { m.x = e.clientX; m.y = e.clientY; m.rx = e.clientX / S.vw * 2 - 1; m.ry = e.clientY / S.vh * 2 - 1; m.idle = 0; m.touch = e.pointerType !== 'mouse'; };
  addEventListener('pointermove', move, { passive: true }); addEventListener('pointerdown', e => { move(e); m.down = true; }, { passive: true });
  for (const n of ['pointerup', 'pointercancel', 'blur']) addEventListener(n, () => { m.down = false; }, { passive: true });

  /* ---------- the clock ---------- */
  // At the top the resting wordmark is SVG. Stop the clock entirely until
  // someone scrolls, points at it, replays it or changes the viewport.
  let queued = false;
  const wake = () => {
    if (queued || S.lost || document.hidden) return;
    queued = true;
    last = performance.now();
    requestAnimationFrame(tick);
  };
  let last = 0, slow = 0, fastest = 99, calm = 0, back_up = 0; S.pace = [];
  const tick = now => {
    queued = false;
    if (S.lost || document.hidden) return;
    const gap = now - last; last = now;
    if (S.hold) return wake();
    S.frame(clamp(gap / 1000, .001, .05));
    if (still || (blank && !S.scroll && !S.takeover && S.name?.flat && !S.name.over && !S.sound.talking)) return;
    if (!queued) { queued = true; requestAnimationFrame(tick); }
    // If a machine really can't keep up, first stop smoothing edges, then use bigger pixels.
    // A browser that saves energy at 30 frames a second is not a slow machine.
    if (gap > 4) fastest = Math.min(fastest, gap);
    if (gap < 200 && S.t > 4) { slow = damp(slow, Math.min(gap, 50), .6, gap / 1000); if (slow > Math.max(27, fastest * 1.6) && S.quality > -1) { S.quality--; slow = 12; calm = 0; cellWas = 0; }
      // One stall is not a slow machine: after six smooth seconds it gets another chance, twice at most.
      calm = gap < fastest * 1.35 ? calm + gap : Math.max(0, calm - gap * 8); if (S.quality < 1 && calm > 6000 && back_up < 2) { S.quality++; back_up++; calm = 0; cellWas = 0; } }
  };
  S.wake = wake;
  S.start = () => {
    S.measure();
    addEventListener('scroll', wake, { passive: true });
    document.addEventListener('visibilitychange', wake);
    if (still) S.redraw = wake;
    wake();
  };
  // A window that changes its size keeps its place: the same moment of the same part. Not when a phone's address bar comes and goes, because then no part changes.
  let stay = null, until = 0; const shape = () => S.vw + ' ' + S.chapters.map(c => Math.round(c.h)).join();
  const place = () => {
    const y = S.scroll, mid = y + S.vh / 2, c = S.chapters.find(c => c.top <= mid && mid < c.top + c.h); if (y < 2 || !c) return () => (y < 2 ? 0 : 1e7);
    // Zoom can turn a single screen into a long list. Keep the focused
    // control in this chapter visible when its position in the list changes.
    const control = c.el.querySelector(':focus-visible');
    const restore = fallback => {
      if (c.run || !control || control !== document.activeElement) return fallback;
      const box = control.getBoundingClientRect(), bar = document.getElementById('hd').offsetHeight;
      if (!box.height || box.height > S.vh - bar) return fallback;
      return scrollY + box.top + (box.height - S.vh - bar) / 2;
    };
    // A pinned section can become a scrolling list on rotation. Use its available travel in either layout.
    const travel = () => c.run || Math.max(0, c.h - S.vh), length = travel();
    if (!length || c.pin === c.el) { const k = (mid - c.top) / c.h; return () => restore(c.top + k * c.h - S.vh / 2); }
    if (y < c.top) { const k = (y - c.top) / S.vh; return () => restore(c.top + k * S.vh); }
    if (y > c.top + length) { const k = (y - c.top - length) / S.vh; return () => restore(c.top + travel() + k * S.vh); }
    const k = (y - c.top) / length; return () => restore(c.top + k * travel());
  };
  const again = () => { const was = shape(); S.measure(); if (stay && performance.now() < until && !S.takeover && shape() !== was) { scrollTo({ top: Math.max(0, stay()), behavior: 'instant' }); S.settle(); } wake(); };
  for (const k of ['wheel', 'touchstart', 'keydown']) addEventListener(k, () => { stay = null; }, { passive: true });
  addEventListener('resize', () => { const now = performance.now(); if (!stay || now > until) stay = place(); until = now + 400; again(); }); new ResizeObserver(again).observe(document.body); document.fonts?.ready.then(again);
  return S;
}
