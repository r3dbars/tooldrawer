// What you put into the drawer yourself: a recording, an article, a photo or a video. Each is a stiff white card, one unit wide or a little more,
// and you can see the tool's work on it.
import { M, THREE, extrude, group, mesh } from '../../engine/forms.js';
import { easeIn, hump, mix, span } from '../../engine/ease.js';
import { makeParrot } from './parrot.js';

// The share of the way at which a card touches the bottom of the drawer. After that it hops once.
export const LANDS = .74;
const FOLD = .28, WAVE = [.2, .5, .72, .42, .6, .26];
// A video, in units: the card, and the picture on it.
export const VIDEO = { w: 1.66, h: 1.04, wide: 1.46, high: .84 };

const outline = points => { const s = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y))); s.closePath(); return s; };
const white = M.ink.clone(); white.emissive.set('#ffffff'); white.emissiveIntensity = 1.4; // so that a card stays white as it turns
const bar = (o, x, y, w, h, material = M.blue) => mesh(o, new THREE.BoxGeometry(w, h, .02), material, x, y, .02);

// A sheet of paper with a folded corner.
const sheet = tall => {
  const o = new THREE.Group(), w = .5, h = tall / 2;
  mesh(o, extrude(outline([[-w, -h], [w, -h], [w, h - FOLD], [w - FOLD, h], [-w, h]]), .04, .008), white);
  mesh(o, extrude(outline([[0, 0], [FOLD, 0], [0, FOLD]]), .02, .004), M.blue, w - FOLD, h - FOLD, .03);
  return o;
};
const card = (w, h) => { const o = new THREE.Group(); mesh(o, extrude(outline([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]), .05, .01), white); return o; };

// Lines of text that fill up from the first word to the last. Returns fill(k), k from 0 to 1.
const LINES = [[.3, .11, .5], [.1, .07, .72], [-.05, .07, .72], [-.2, .07, .72], [-.35, .07, .46]]; // the height, thickness and length of each
const writing = (o, material) => {
  const all = LINES.map(([y, h, w]) => ({ w, line: bar(o, 0, y, w, h, material) }));
  return k => all.forEach(({ w, line }, i) => { const part = span(k * all.length, i, i + 1); line.visible = part > .01; line.scale.x = Math.max(.01, part); line.position.x = w * part / 2 - .36; line.position.z = .024; });
};

// Each has `done`: how far a tool has got with it, 0 to 1, and which tool that is.
const MAKE = {
  // The specks are the traffic, and the brush wipes them away from its own side to the other. For the pencil the sound turns into writing.
  sound() {
    const o = sheet(1.24), specks = new THREE.InstancedMesh(new THREE.BoxGeometry(.085, .085, .02), M.blue, 26), at = new THREE.Matrix4();
    const wave = WAVE.map((tall, i) => bar(o, (i - 2.5) * .145, -.06, .085, tall)), write = writing(o, M.blue);
    for (let i = 0; i < specks.count; i++) specks.setMatrixAt(i, at.makeTranslation(.42 - i / 25 * .84, ((i * 11) % 26) / 26 * .86 - .52, .025));
    o.add(specks); return {
      o, tall: 1.24,
      done(k, id) {
        specks.count = id === 'clean' ? Math.round(26 * (1 - k)) : 0; specks.visible = specks.count > 0;
        const written = id === 'transcribe' ? k : 0, loud = 1 - span(written, 0, .2); write(span(written, .2, 1)); for (const b of wave) { b.visible = loud > .02; b.scale.y = Math.max(.02, loud); }
      },
    };
  },
  // The lines turn orange as they are read.
  text() { const o = sheet(1.24); for (const [y, h, w] of LINES) bar(o, w / 2 - .36, y, w, h); return { o, tall: 1.24, done: writing(o, M.hot) }; },
  // A small photo, for the lens.
  photo() { const o = card(1.3, 1.3), bird = makeParrot(); bird.small.scale.setScalar(1.12); bird.small.position.z = .02; o.add(bird.small); return { o, tall: 1.3, bird, done() {} }; },
  // A picture of somebody, for the scissors. What is behind them goes.
  person() {
    const o = card(1.3, 1.3), behind = bar(o, 0, 0, 1.12, 1.12), body = new THREE.Shape(); body.absellipse(0, 0, .4, .46, 0, Math.PI, false); body.closePath();
    mesh(o, extrude(body, .03, .004), M.hot, 0, -.56, .06); mesh(o, new THREE.CylinderGeometry(.2, .2, .03, 32), M.hot, 0, .14, .045, a => { a.rotation.x = Math.PI / 2; });
    return { o, tall: 1.3, done(k) { behind.visible = k < .99; behind.scale.y = Math.max(.01, 1 - k); behind.position.y = -.56 * k; } };
  },
  // A video. The stamp leaves three words on it. The magnet pulls an orange one out from between two others, and they close up. The frame
  // closes on the middle of it.
  video() {
    const { w, h, wide, high } = VIDEO, o = card(w, h), paper = o.children[0], picture = bar(o, 0, 0, wide, high);
    const speaker = group(o), shoulders = new THREE.Shape();
    shoulders.absellipse(0, 0, .2, .27, 0, Math.PI, false); shoulders.closePath();
    mesh(speaker, extrude(shoulders, .03, .004), white, 0, -.42, .06);
    mesh(speaker, new THREE.CircleGeometry(.125, 32), white, 0, 0, .06);
    const play = mesh(o, extrude(outline([[-.13, -.17], [.19, 0], [-.13, .17]]), .04, .008), white, 0, .09, .07);
    const words = [[-.42, .36], [-.02, .3], [.39, .4]].map(([x, w]) => mesh(o, new THREE.BoxGeometry(w, .13, .02), white, x, -.28, .045)), um = mesh(o, new THREE.BoxGeometry(.3, .13, .02), M.hot);
    const trim = (part, width, left, right) => { part.scale.x = (right - left) / width; part.position.x = (left + right) / 2; };
    return {
      o, speaker, tall: h,
      done(k, id) {
        const pulls = id === 'fillers', gone = pulls ? easeIn(span(k, .2, .6)) : 0; speaker.visible = id === 'reframe'; play.visible = !speaker.visible;
        um.visible = pulls; um.position.set(-.02 - 1.08 * gone, .1 * hump(gone) - .28, mix(.045, .5, gone));
        words.forEach((word, i) => { word.visible = pulls ? i !== 1 : id === 'captions' && k * 3 > i + .5; }); words[2].position.x = .39 - (pulls ? .36 * span(k, .65, .95) : 0);
        if (id !== 'reframe') this.crop(-w / 2, w / 2, 0);
      },
      // Trim the card to the moving frame so the result itself is a portrait.
      crop(from, to, k) {
        const close = Math.min(1, k * 5), left = mix(-w / 2, from, close), right = mix(w / 2, to, close);
        trim(paper, w, left, right);
        trim(picture, wide, Math.max(-wide / 2, left), Math.min(wide / 2, right));
      },
    };
  },
};

export const makeFiles = parent => {
  const all = Object.fromEntries(Object.entries(MAKE).map(([kind, make]) => { const it = make(), o = group(parent); o.add(it.o); o.visible = false; return [kind, Object.assign(it, { o })]; }));
  return {
    all, kinds: Object.keys(all),
    // Tossed in from the side, under the headline, and it hops once when it lands.
    // fall: 0 is beyond the edge of the screen, 1 is standing in the drawer. there: 1 is there, 0 is sunk out of sight.
    // x: its middle. y, z: the edge of the drawer, and how far back. size: px for one unit. turn, tilt: how far it is turned, and how far it leans.
    // from: how far to the right it comes from, in px. Below 0 it comes from the left. above: how much higher it is there.
    put(kind, fall, there, { x, y, z, size, lean, turn, tilt, from, above }) {
      const { o, tall } = all[kind]; o.visible = fall > .001 && there > .02; if (!o.visible) return;
      const flown = span(fall, 0, LANDS), left = 1 - flown, hop = hump(span(fall, LANDS, 1)), up = tall * size * .43; // up: how high its middle is above the edge
      o.scale.setScalar(size); o.rotation.set(0, left * 1.2 + turn, tilt + lean + Math.sign(from) * (.14 * hop - .9 * left));
      o.position.set(x + left * from, up + .16 * size * hop + above * (1 - flown * flown) - (1 - there) * size * tall - y, z);
    },
  };
};
