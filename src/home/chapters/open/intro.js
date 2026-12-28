// The first visit. One drawer in the dark. It opens, nine tools rise out of it and hang in an arc,
// then everything glides into place, each tool turns once and is a letter, and the drawer shuts.
// Rules for this film: one thing moves at a time, nothing shakes, nothing flies at the camera, every move eases out.
import { THREE, V3 } from '../../engine/forms.js';
import { OX, OY, letterGeometry } from '../../engine/word.js';
import { letterTool } from '../../engine/letters.js';
import { clamp, damp, easeInOut, easeOut, hump, mix, smooth, span } from '../../engine/ease.js';
import { NOTES } from '../../engine/sound.js';

export const FILM = {
  open: .1, openLen: 1.4,                          // the drawer glides out
  rise: 1.0, riseStep: .28, riseLen: 1.1,          // tools come up, the middle one first, then in pairs, like a fan
  sweep: 2.9, sweepLen: 1.4,                       // a rest. Only the lamp moves, along the arc, close by
  travel: 4.2, travelLen: 1.5,                     // the drawer leaves first, along the floor and up to the front of the word
  line: 4.5, lineStep: .03, lineLen: 1.1,          // the tools follow and line up
  stem: 5.6, stemLen: .4,                          // the drawer grows its stem and is a T. Then a rest: the name, written in tools
  flip: 6.6, flipStep: .14, flipLen: .7,           // each tool makes half a turn and is a letter
  shut: 8.5, shutLen: .45, flat: 9.25, flatLen: .8, end: 10.1,
};
const TILT = { x: .25, y: .25 };

export const createIntro = (S, c, { word, cast, falling, logos, name, done }) => {
  let nine = null, glow = null, arrive = null, onend = null; const g = c.group, a = new V3(), b = new V3(), D = new THREE.Object3D(), inv = new THREE.Matrix4();
  const I = { on: false, state: 'off', t: 0, wait: 0, clock: null, near: 0, over: false };
  const build = () => { if (nine) return; nine = letterGeometry(S.letters).map((q, i) => letterTool(i, q)); nine.forEach(q => { word.g.add(q.o); q.o.traverse(o => { o.castShadow = o.receiveShadow = false; }); }); glow = new THREE.PointLight('#ff5a24', 0, 0, 1.2); g.add(glow); };

  // Where the nine hang, in screen px. One arc on a wide screen. On a phone two rows, "ool" over "Drawer", like the name will be.
  const halo = i => {
    const H = S.vh, W = S.vw, wide = !S.two; if (wide) { const n = (i - 4) / 4, ang = Math.PI / 2 - Math.sign(n) * [0, .31, .64, 1, 1.42][Math.abs(i - 4)], rx = Math.min(W * .385, H * .72), ry = H * .43; return { x: W / 2 + Math.cos(ang) * rx, y: H * .665 - Math.sin(ang) * ry, lean: n * -.3, size: Math.min(W * .1, H * .158) }; }
    const top = i < 3, n = top ? i - 1 : (i - 5.5) / 2.5; return { x: W / 2 + n * W * (top ? .24 : .35), y: H * (top ? .19 + .02 * n * n : .335 + .045 * n * n), lean: n * (top ? -.14 : -.18), size: (top ? 80 : 56) * (S.phone ? 1 : W / 480) };
  };

  I.frame = dt => {
    const q = FILM, waiting = I.state === 'wait'; I.wait += dt;
    // An immediate tap still leaves a second before the first tool rises.
    // Prepare at most one morph per frame, in order of appearance.
    if ((!waiting || I.wait > .1) && I.t < q.flat) {
      const order = S.two ? [1, 0, 2, 5, 4, 6, 3, 7, 8] : [4, 3, 5, 2, 6, 1, 7, 0, 8];
      const i = order.find(i => !nine[i].ok);
      if (i != null) { nine[i].prep(); nine[i].ok = true; if (waiting && nine.every(n => n.ok)) S.warm(g); }
    }
    if (!waiting) { const k = I.clock?.(); if (k != null && k > I.t - .25) I.t = Math.max(I.t, k); else I.t += dt; }
    const t = waiting ? -1 : I.t, T = S.t, len = (from, d) => span(t, from, from + d), u = S.u, W = S.vw, H = S.vh, m = S.mouse;
    if (t >= q.end - .1 && arrive) { const f = arrive; arrive = null; f(); } if (t >= q.end) return finish();
    g.visible = true; g.position.set(0, 0, 0); cast.forEach(o => { o.visible = false; }); falling.forEach(o => { o.visible = false; }); logos.forEach(l => { l.style.opacity = 0; });

    // The word sits where it will stay, tilted a little until the very end.
    if (word.two !== S.two) word.layout(S.two); const n = c.f.box(name), un = n.w / word.wide, flat = smooth(len(q.flat, q.flatLen)), k = 1 - flat, w = word.g; w.visible = true;
    w.position.set(n.x + OX * un, -(n.y + (OY + 2) * un), 0); w.rotation.set(TILT.x * k, TILT.y * k, 0); w.scale.set(un, un, un); word.flat(flat); const white = len(q.flat + .25, .5); word.ink.emissiveIntensity = white < 1 ? white ** 2 * .9 : 3.2; w.updateMatrixWorld(true); inv.copy(w.matrixWorld).invert();

    // The drawer: alone in the middle, then up to the front of the word.
    const born = waiting ? easeOut(I.wait / 1.6) : 1, go = smooth(len(q.travel, q.travelLen)), tx = smooth(len(q.travel, q.travelLen * .82)), ty = smooth(len(q.travel + q.travelLen * .4, q.travelLen * .6)), gs = smooth(len(q.travel, q.travelLen * .8)), size = Math.min(W * (S.phone ? .62 : S.two ? .5 : .33), H * .5) / 164, calm = smooth(len(0, 1.2));
    if (waiting) I.near = damp(I.near, I.over ? 1 : 0, 9, dt); /* it stays ajar when you press */ const rest = Math.max(0, (I.wait % 4.6) - 3.9) / .7, nudge = waiting ? hump(rest) * Math.sin(rest * Math.PI * 3) : 0;
    let open = waiting ? I.near * .14 + Math.max(0, nudge) * .05 : mix(I.near * .14, 1, easeOut(len(q.open, q.openLen), 2.2)); open *= mix(1, .72, go) * (1 - easeInOut(len(q.shut, q.shutLen))); word.open(open);
    const settle = Math.exp(-Math.max(0, t - q.shut - q.shutLen) * 9) * Math.sin(Math.max(0, t - q.shut - q.shutLen) * 26) * (t > q.shut + q.shutLen ? 1 : 0), sway = Math.sin(T * .5) * .05 * (1 - calm);
    a.set(W / 2, -H * (S.phone ? .62 : .665), 0); a.x = mix(a.x - size * (S.two ? 15.6 : 12.8) * (1 - calm), w.position.x, tx); /* shut it is turned, and looks as if it stood too far to the right */ a.y = mix(a.y, w.position.y, ty) - 84 * u * smooth(len(q.travel, q.travelLen * .4)) * (1 - ty); a.z = hump(go) * 90 * u;
    D.position.copy(a); D.position.y += settle * -2.2 * un; D.scale.setScalar(size * mix(.95, 1, born) * (1 + .035 * calm) * (1 - gs) + un * gs);
    D.rotation.set(mix(mix(.4, .52, calm), TILT.x * k, go) + (waiting ? m.ny * .05 : 0), mix(mix(-.32, 0, calm) + sway + (waiting ? m.nx * .16 : 0), TILT.y * k, go), nudge * .012); D.updateMatrix(); D.matrixWorld.copy(D.matrix);
    if (go < 1) { word.T.matrixAutoUpdate = false; word.T.matrix.multiplyMatrices(inv, D.matrix); } else { word.T.matrixAutoUpdate = true; word.T.position.set(0, settle * -2.2, 0); word.T.rotation.set(0, 0, 0); word.T.scale.setScalar(1); word.T.updateMatrix(); }
    const stem = easeOut(len(q.stem, q.stemLen), 4); word.stem.visible = stem > 0; word.stem.scale.set(1, Math.max(.01, stem), 1); w.updateMatrixWorld(true);

    // Nine tools.
    const mouth = word.mouth.getWorldPosition(b).clone(), from = inv && mouth.clone().applyMatrix4(inv);
    nine.forEach((x, i) => {
      const o = x.o, cx = x.c.x - OX + word.shifts[i][0], cy = x.c.y + OY + word.shifts[i][1], beat = S.two ? [1, 0, 1, 4, 3, 2, 2, 3, 4][i] : Math.abs(i - 4), r = len(q.rise + beat * q.riseStep, q.riseLen), fl = len(q.flip + i * q.flipStep, q.flipLen); word.spelling[i].visible = fl >= 1; o.visible = r > 0 && fl < 1; if (!o.visible) return;
      const h = halo(i), up = easeOut(r, 2.4), side = up, in_ = smooth(len(q.line + i * q.lineStep, q.lineLen)), air = 1 - in_;
      a.set(h.x, -h.y + Math.sin(T * 1.15 + i * .55) * 5 * u * easeOut(r) * air, 70 * u).applyMatrix4(inv); const hs = h.size / 150 / un, sizeIn = mix(.12, 1, easeOut(r * 1.35, 2.4)), e = smooth(fl), lift = hump(fl);
      o.position.set(mix(mix(from.x, a.x, side), cx, in_), mix(mix(from.y, a.y, up), cy, in_) + hump(in_) * 20 + lift * 16, mix(mix(from.z, a.z, up), x.c.z, in_) + hump(in_) * 90 + lift * 60);
      o.scale.setScalar(mix(hs * sizeIn, 1, in_) * (1 + .05 * lift));
      o.rotation.set((1 - up) * 1.1 * air, (1 - easeOut(r, 2.6)) * -1.6 * air + Math.sin(T * .9 + i * .5) * .2 * easeOut(r) * air + e * Math.PI, h.lean * side * air);
      x.morph(smooth(span(fl, .28, .72)), 0);
    });

    // Light: a warm glow out of the tray while things rise, then the lamp comes close and goes along the arc, and every tool lights up in turn.
    const heat = clamp(open) * (waiting ? .5 : mix(1, .25, smooth(len(q.sweep, 1.4)))) * (1 - go); glow.position.copy(mouth); glow.position.y += 30 * u; glow.position.z += 40 * u; glow.intensity = heat * 430 * u;
    const pass = easeInOut(len(q.sweep, q.sweepLen)) * .5 + len(q.sweep, q.sweepLen) * .5, near = smooth(span(t, q.sweep - .1, q.sweep + .3)) * (1 - smooth(span(t, q.sweep + q.sweepLen - .3, q.sweep + q.sweepLen + .15)));
    const pn = mix(-1.2, 1.2, pass), along = Math.PI / 2 - pn * 1.42, lx = S.two ? W * mix(.02, .98, pass) : W / 2 + Math.cos(along) * Math.min(W * .385, H * .72), ly = S.two ? H * .27 : H * .665 - Math.sin(along) * H * .43, early = smooth(len(.2, 1.4));
    S.lampTo(waiting ? W * (.36 + .1 * Math.sin(T * .5)) + m.nx * W * .16 : mix(mix(W * .36, W * .3, smooth(len(.6, 1.8))), lx, near), waiting ? H * .16 : mix(H * .2, ly + 60, near), mix(mix(760, 900, waiting ? 0 : early), 330, near) * u, 1, mix(waiting ? 1.05 : mix(1.05, .8, early) + .3 * go, .5, near)); S.sky(1 - .72 * near);
    S.ambient(mix(mix(.24, .3, smooth(len(q.open, 1.6))) + .02 * go, .13, near)); S.exposure(born * (1 + .06 * hump(len(q.shut + q.shutLen - .05, .5))));
    const left = q.end - Math.max(0, t); if (left < .3) S.resolve(left < .12 ? 1 : left < .22 ? 2 : 0, smooth(1 - left / .3));
  };

  const finish = () => {
    I.on = false; I.state = 'off'; I.clock = null; S.takeover = null; nine.forEach(q => { q.o.visible = false; }); glow.intensity = 0; word.T.matrixAutoUpdate = true; word.T.position.set(0, 0, 0); word.T.rotation.set(0, 0, 0); word.T.scale.setScalar(1);
    word.stem.visible = true; word.stem.scale.set(1, 1, 1); word.spelling.forEach(l => { l.visible = true; }); word.open(0); logos.forEach(l => { l.style.opacity = 1; }); done(); const f = onend; onend = null; f?.(); arrive = null;
  };
  // land() runs when the page may appear, end() when the film is over.
  I.begin = ({ land, end }) => { S.wake(); build(); S.measure(); Object.assign(I, { on: true, state: 'wait', t: 0, wait: 0, clock: null, near: 0, over: false }); arrive = land; onend = end; S.takeover = I.frame; };
  // Context loss stops the clock, so release the page without a final frame.
  I.cancel = () => { if (I.on) { arrive?.(); finish(); } };
  I.go = () => { if (I.state !== 'wait') return; I.state = 'play'; I.t = 0; };
  I.skip = () => { if (!I.on) return; I.state = 'play'; I.clock = null; I.t = Math.max(I.t, FILM.flat - .02); };
  return I;
};

// The same times, as sound. Home chord, away, and home again when the drawer shuts.
export const introScore = () => {
  const q = FILM, e = [], at = (t, f) => e.push([t, f]);
  at(0, (k, w) => k.tok(w, .7, 0, 1.05));
  at(q.open, (k, w) => { k.slide(w, q.openLen, 7, 0); k.pad(w + .1, 3.2, [73.42, 146.83, 220, 329.63], .05, 240, 1100, 1.5); });
  // The middle tool, then four pairs, wider and higher each time.
  [[4], [6, 7], [7, 9], [8, 10], [9, 11]].forEach((pair, beat) => at(q.rise + beat * q.riseStep + .16, (k, w) => pair.forEach((n, j) => k.mallet(w + j * .018, NOTES[n], .17 - beat * .008, pair.length === 1 ? 0 : (j ? 1 : -1) * beat * .19, 1.7, .6))));
  at(q.line, (k, w) => k.pad(w, q.flip - q.line, [98, 146.83, 246.94, 369.99], .04, 420, 900, .8));
  at(q.travel, (k, w) => k.slide(w, q.travelLen, 3, 0, -1));
  at(q.stem + .2, (k, w) => k.tok(w, .7, -.5, .8));
  at(q.flip + .1, (k, w) => k.pad(w, q.shut - q.flip, [110, 164.81, 220, 293.66], .035, 500, 1300, .7));
  [4, 5, 6, 7, 8, 9, 10, 11, 12].forEach((n, i) => at(q.flip + i * q.flipStep + q.flipLen * .8, (k, w) => k.mallet(w, NOTES[n], .13, -.6 + i * .15, 1.4, .6)));
  at(q.shut, (k, w) => k.slide(w, q.shutLen, 7, -.45, -1));
  at(q.shut + q.shutLen - .02, (k, w) => { k.tok(w, 1.15, -.4, .76); k.tone(w, 98, 73.42, .7, .3, { drop: .12, pan: -.2, wet: .3 }); });
  // The last chord comes when the name turns to you, and dies away.
  at(q.flat + .08, (k, w) => { [73.42, 146.83, 220, 369.99].forEach((f, i) => k.tone(w, f, f, 3.2, .085 - i * .012, { a: .05, type: 'triangle', wet: .5 })); [4, 6, 7, 9, 12].forEach((n, i) => k.mallet(w + .05 + i * .11, NOTES[n], .12, (i - 2) * .22, 2.2, .7)); });
  return e;
};
