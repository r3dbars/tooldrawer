// Act 1. What the host says, and the magnet that takes the ums and the long silences out of it.
import { M, THREE, extrude, group, mesh, shapesOf } from '../../engine/forms.js';
import { magnet } from '../../engine/kit/index.js';
import { Spring, back, easeIn, hump, mix, smooth, span } from '../../engine/ease.js';
import { COUNTS, CUTS, HANG, LINES_OUT, MAGNET_HOME, TIDY } from './score.js';
import { fly, hover, isClear, pickUp, putInFront } from './fly.js';
import { write } from './write.js';

const isUm = cut => cut.kind === 'um', LAST = CUTS.length - 1;

// "um" as a thing: two fat letters, one unit high, standing on 0 and 2.62 units wide. Where each letter begins, and its outline.
const LETTERS = [
  [0, 'M0,-1H.28V-.42C.28,-.3.36,-.23.48,-.23C.6,-.23.68,-.3.68,-.42V-1H.96V0H.68V-.1C.62,-.02.52,.03.4,.03C.16,.03 0,-.13 0,-.4Z'],
  [1.12, 'M0,0V-1H.28V-.9C.34,-.98.44,-1.03.55,-1.03C.69,-1.03.79,-.97.85,-.86C.92,-.97 1.03,-1.03 1.17,-1.03C1.38,-1.03 1.5,-.89 1.5,-.65V0'
    + 'H1.22V-.6C1.22,-.72 1.16,-.78 1.06,-.78C.96,-.78.89,-.71.89,-.59V0H.61V-.6C.61,-.72.55,-.78.45,-.78C.35,-.78.28,-.71.28,-.59V0Z'],
];
// White in front and blue at the sides, so they are lumps and not print. The sides are matte: with a gloss on them they catch the lamp when an um turns,
// get as pale as the front, and nobody can read it. The black edge at the back keeps them apart from the white and orange of the magnet.
// While the recording plays, the ums the host hasn't said yet are as dim as the words that are still to come.
const THICK = .62, BLACK = new THREE.MeshBasicMaterial({ color: '#000' });
const front = (color, glow, emissiveIntensity) => Object.assign(M.white.clone(), { color: new THREE.Color(color), emissive: new THREE.Color(glow), emissiveIntensity });
// Held flat to the light, a varnished magnet turns white. This one has no varnish, so it stays orange.
const dull = it => { const paint = Object.assign(M.hot.clone(), { clearcoat: 0, roughness: .75 }); it.traverse(q => { if (q.material === M.hot) q.material = paint; }); return it; };
const side = color => Object.assign(M.white.clone(), { color: new THREE.Color(color), roughness: 1, clearcoat: 0 });
const SAID = [front('#ffffff', '#c9d4ff', 1.2), side('#2c3bcb')], UNSAID = [front('#8292ff', '#5a68e0', .5), side('#202ad0')];
const makeUm = parent => {
  const um = group(parent), body = group(um, -1.31, -.5, THICK / 2);
  um.userData.letters = LETTERS.map(([x, path]) => {
    const shape = shapesOf(path)[0], edge = { depth: .02, bevelSize: .13, bevelThickness: .01, bevelSegments: 1, curveSegments: 10 };
    mesh(body, new THREE.ExtrudeGeometry(shape, edge), BLACK, x, 0, -THICK);
    return mesh(body, extrude(shape, THICK, .05), SAID, x);
  });
  return um;
};
// How each of the four stands in its line. All of them are seen from the side a little, and that alone lifts their right end by .06.
const LEAN = [.13, .09, -.2, .12];
// Where it sticks to the magnet while there is still work to do: on its front, so that the ends stay free, and side by side, or two of them would read as one long
// "umm". Then where it hangs when everything is done: one from each end, and one more from each of those, as iron things do. x, y, lean.
const STUCK = [[-.8, -.2, -.05], [.38, -.2, .06], [.8, .27, -.05], [-.38, .27, .05]];
const HUNG = [[-.88, -1.72, .1], [.64, -1.73, -.1], [.76, -1.22, .12], [-.7, -1.22, -.12]];
// After every cut the host stands a little differently, as in any video that has been cut.
const JUMPS = [.9, -.7, .5, -1, .7, -.5];

export const makeUms = (S, c) => {
  const talk = c.$('.talk'), count = c.$('.count'), lie = c.$('.lie.magnet'), near = c.$('.near'), mag = pickUp(c, dull(magnet()));

  // The words, piece by piece. cutNo: which cut takes this piece out, or -1 for words that stay. x, y, w, h: where it stands before anything moves.
  // room: how much space it leaves behind. slid: how far it has moved. giveX, giveY: how far it makes way for an um. tidyX, tidyY, line: where it ends up.
  let n = 0;
  const pieces = c.$$('.lines>:is(.run,.hole,del)').map(el => (
    { el, cutNo: el.matches('.run') ? -1 : n++, x: 0, y: 0, w: 0, h: 0, room: 0, slid: 0, giveX: 0, giveY: 0, tidyX: 0, tidyY: 0, line: 0 }
  )), spots = pieces.filter(piece => piece.cutNo >= 0);
  // The long silences are between the sentences, so what follows one begins a new line in the end.
  const sentences = [[]];
  for (const piece of pieces) { if (piece.cutNo < 0) sentences.at(-1).push(piece); else if (!isUm(CUTS[piece.cutNo])) sentences.push([]); }
  // For every cut its um, or null for a silence, and which of the four it is.
  const ums = CUTS.map(cut => isUm(cut) ? makeUm(c.group) : null), nth = CUTS.map((_, i) => CUTS.slice(0, i).filter(isUm).length), pop = CUTS.map(() => new Spring(0, 520, 22));
  for (const um of ums) if (um) um.visible = false;

  const pose = { x: 0, y: 0, z: 0, s: 1, rx: 0, ry: 0, rz: 0 }, spot = new THREE.Vector3();
  // What the others need to know: where the magnet is, 1 while it has nothing to do, how the picture jumped, and how hard an um is being pulled out.
  const now = { x: 0, y: 0, calm: 0, jump: 0, pull: 0 };
  // The lines as they are on this screen, where the magnet stops for each cut, how high its middle may go before it would cover the heading, and how far
  // the label comes up when there are fewer lines.
  let rows = [], stops = [], high = 0, lift = 0, shown = '';

  // Without motion the magnet stays in the place the page keeps for it and for what hangs from it.
  const lieStill = f => {
    const b = f.box(lie), s = b.h / 3.2, rz = .24, stop = { x: b.cx + Math.sin(rz) * s, y: b.y + (1.13 + Math.cos(rz)) * s, rz, glide: 0, arc: 0 };
    pose.s = s; high = 0; stops = Array(CUTS.length + 1).fill(stop);
  };

  const measure = f => {
    if (f.still) return lieStill(f);
    rows = []; for (const piece of pieces) move(piece.el, 0);
    // To a fraction of a pixel, because f.box only knows whole ones. Together with style.css, where the lines stand on whole cells of the pattern, the words of a
    // sentence are all on one line in the end, wherever they came from.
    const pin = c.pin.getBoundingClientRect();
    for (const piece of pieces) {
      const b = piece.el.getBoundingClientRect(), row = rows.at(-1); Object.assign(piece, { x: b.x - pin.x, y: b.y - pin.y, w: b.width, h: b.height });
      if (row && Math.abs(row[0].y - piece.y) < b.height * .5) row.push(piece); else rows.push([piece]);
    }
    // A piece takes the space before it along, or the space after it when it begins the line.
    for (const row of rows) row.forEach((piece, i) => {
      if (piece.cutNo < 0) return;
      const before = row[i - 1], after = row[i + 1];
      piece.room = piece.w + (before ? piece.x - before.x - before.w : after.x - piece.x - piece.w);
    });
    const [um1, um2, hole1, um3, hole2, um4] = spots, left = Math.min(...pieces.map(p => p.x)), space = rows[0][1].x - um1.x - um1.w, top = rows[0][1].y, step = rows[1][0].y - top;
    lift = (rows.length - sentences.length) * step;
    sentences.forEach((line, i) => { let x = left; for (const piece of line) { piece.tidyX = x; piece.tidyY = top + i * step; piece.line = i; x += piece.w + space; } });

    // Where the poles go for each cut, and how the magnet is turned: from above into a silence, and from the end of the line for an um, so that it never covers
    // a word that is still to be read. On a short screen it is as small as it must be to fit between the heading and the lines.
    // glide: how far a line that closes pulls it along. arc: how high the um jumps on its way.
    const head = f.box('h2'), below = head.y + head.h;
    const s = pose.s = Math.min(f.tall ? f.vw * .124 : f.v * 7.3, (hole1.y - below - 8) / 2.2); high = below + s * 1.1 + 9;
    const rowOf = piece => rows.find(r => r.includes(piece)), endOf = row => row.at(-1).x + row.at(-1).w, mid = piece => piece.x + piece.w / 2;
    // How far earlier cuts in the same line have already moved it.
    const moved = piece => rowOf(piece).slice(0, rowOf(piece).indexOf(piece)).reduce((sum, p) => sum + p.room, 0);
    const stop = (x, y, rz, { glide = 0, arc = .2 } = {}) => ({ x, y, rz, glide, arc });
    const over = (hole, x = 0, y = .1, rz = -.1) => stop(mid(hole) - moved(hole) + s * x, hole.y - s * y, rz, { glide: hole.room / 2 - s * .08 });
    const beside = (um, end, y, rz) => stop(end + s * .26, um.y + um.h * .5 + s * y, rz, { arc: 1 });
    const end = Math.max(endOf(rows[0]), endOf(rows[1]));
    const host = f.box(near), tidyEnd = Math.max(...sentences.map(line => line.at(-1).tidyX + line.at(-1).w)), room = host.x + host.w * .04 - tidyEnd;
    stops = [
      beside(um1, end, .12, -1.5),
      beside(um2, end, -.42, -1.4),
      over(hole1, 0, .13, -.12),
      // Over the silence that comes next, so that it covers nothing. On a phone this um stands at the end of its line.
      rowOf(um3).at(-1) === um3 ? beside(um3, endOf(rowOf(um3)), -.5, -1.32) : stop(mid(hole2), um3.y - s * .12, -.16, { arc: 1 }),
      f.phone ? over(hole2, 1, .3, -.5) : over(hole2),
      beside(um4, endOf(rowOf(um4)) - moved(um4), .1, -1.45),
      // It rests between the words and the host. Where there is no room for that, below the end of the words, but not on the host's head.
      room > s * 3.2 ? stop(tidyEnd + room * .52, rows[2][0].y + s * .2, .24)
        : f.tall ? stop(f.vw - s * 1.58, Math.min(rows[3][0].y + s * 2, host.y - s * 1.2), .1) : stop(tidyEnd + s * 1.1, rows[3][0].y + s * 2, .1),
    ];
  };

  // While the host says an um it elbows its way into the sentence. The word before it moves left, unless it stands at the margin, the word after it moves right,
  // and the word right above it moves up.
  const elbow = () => {
    for (const piece of pieces) piece.giveX = piece.giveY = 0;
    rows.forEach((row, r) => row.forEach((um, i) => {
      const push = um.cutNo < 0 ? 0 : pop[um.cutNo].x * um.h; if (Math.abs(push) < .1) return;
      const before = i > 1 && row[i - 1], after = row[i + 1], above = rows[r - 1]?.find(p => p.x < um.x + um.w && p.x + p.w > um.x && p.cutNo < 0);
      if (before) before.giveX = -.21 * push; if (after) after.giveX = .21 * push; if (above) above.giveY = -.17 * push;
    }));
  };

  // How far a silence is closed. First both sides come together under the magnet, and then the whole line moves over to where it belongs.
  const meet = (s, cut) => easeIn(span(s, cut.shut[0], cut.hit), 1.8), over = (s, cut) => smooth(span(s, cut.hit + .001, cut.shut[1]));
  const move = (el, x, y = 0) => write(el, 'translate', x || y ? `${x.toFixed(1)}px ${y.toFixed(2)}px` : '');
  // In the end every sentence goes to a line of its own. Its words are over at the side before they have gone up by much, so that none of them runs across another.
  const settle = (s, line, long) => span(s, TIDY.at + line * TIDY.next, TIDY.at + line * TIDY.next + long);
  const slide = s => {
    for (const row of rows) row.forEach((piece, i) => {
      let x = 0;
      row.forEach((gap, j) => {
        if (gap.cutNo < 0) return;
        const cut = CUTS[gap.cutNo], after = j < i;
        if (isUm(cut)) x -= after ? gap.room * back(span(s, ...cut.shut), 1.1) : 0;
        else x += gap.room / 2 * ((after ? -1 : 1) * meet(s, cut) - over(s, cut));
      });
      piece.slid = x; if (piece.cutNo < 0) move(piece.el, mix(x + piece.giveX, piece.tidyX - piece.x, smooth(settle(s, piece.line, TIDY.x))), mix(piece.giveY, piece.tidyY - piece.y, back(settle(s, piece.line, TIDY.y), 1)));
    });
    move(count, 0, -lift * back(settle(s, sentences.length - 1, TIDY.y), 1));
  };

  // The magnet goes from stop to stop, with a jolt when something hits it. In the drawer at the start and at the end.
  const moveMagnet = (f, s, t, jolt) => {
    const next = CUTS.findIndex(cut => s < cut.shut[1]), i = next < 0 ? CUTS.length : next, done = i > LAST;
    const from = stops[Math.max(0, i - 1)], to = stops[i], closed = CUTS[LAST].shut[1], silence = !done && !isUm(CUTS[i]);
    const go = i === 0 ? 1 : smooth(done ? span(s, closed, closed + .011) : span(s, ...CUTS[i].go));
    const poleX = mix(from.x - from.glide, to.x, go) - (silence ? to.glide * over(s, CUTS[i]) : 0), poleY = mix(from.y, to.y, go) - (i === 0 || done ? 0 : hump(go) * pose.s * .06);
    // Before and after the work it sways a little and turns toward the pointer.
    const calm = now.calm = f.still ? 0 : i === 0 ? 1 - smooth(span(s, ...CUTS[0].go)) : done ? go : 0;
    pose.rx = -.1 + f.mouse.ny * .2 * calm; pose.ry = (Math.sin(t * .7) * .08 + f.mouse.nx * .3) * calm;
    pose.rz = mix(from.rz, to.rz, go) - jolt * .05 + (Math.sin(t * .9) * .03 + f.lean * .06) * calm;
    // The stops are places for the poles, but it turns around its middle.
    const arm = pose.s + jolt * 7;
    pose.x = poleX - Math.sin(pose.rz) * arm; pose.y = Math.max(high, poleY - Math.cos(pose.rz) * arm); pose.z = pose.s * .5;
    // On its way home it turns only a little, so that everyone can see what hangs on it.
    const home = smooth(span(s, ...MAGNET_HOME)), out = smooth(span(f.enter, .42, 1)) * (1 - home);
    fly(S, f, mag, pose, out, home ? -.3 : 1); const front = isClear(f, mag, out);
    for (const o of [mag, ...ums]) if (o) putInFront(S, o, front);
    // It squeezes a silence shut.
    if (silence) mag.scale.x *= 1 - .22 * meet(s, CUTS[i]) * (1 - over(s, CUTS[i]));
    mag.updateMatrix(); mag.userData.act(done ? 0 : hump(span(s, CUTS[i].shake[0], CUTS[i].jump[1])) * .7, t);
    now.x = mag.visible ? poleX - Math.sin(pose.rz) * pose.s * .5 : 0; now.y = poleY - Math.cos(pose.rz) * pose.s * .5;
  };

  // An um stands in its line, trembles, and flies to its place on the magnet. In the recording it is dim until the host says it, and then it jumps up.
  const moveUm = (f, s, t, i, jolt, voice) => {
    const um = ums[i], cut = CUTS[i], from = spots[i], k = nth[i], p = um.position, said = !voice || voice.ums > k;
    const gone = easeIn(span(s, ...cut.jump), 2.1), shake = span(s, ...cut.shake) * (1 - gone), hang = smooth(span(s, ...HANG)), up = pop[i].x;
    um.visible = f.enter > .02 && (gone < 1 || mag.visible) && s < MAGNET_HOME[1]; if (!um.visible) return;
    now.pull = Math.max(now.pull, hump(span(s, cut.shake[0], cut.jump[1])));
    for (const letter of um.userData.letters) letter.material = said ? SAID : UNSAID;
    hover(S, f, um, from.x + from.w / 2 + from.slid + Math.sin(t * 47 + i) * 1.5 * shake, from.y + from.h / 2 - (shake * .1 + up * .04) * from.h, from.h * (.4 + up));
    const at = n => mix(STUCK[k][n], HUNG[k][n], hang);
    spot.set(at(0), at(1), .5).applyMatrix4(mag.matrix);
    // Where the magnet waits at the end of the line, the um flies there in an arc. It rises to the front first, or a pole would cover it on the way.
    p.set(mix(p.x, spot.x, gone), mix(p.y, spot.y, gone) + hump(gone) * from.h * stops[i].arc, mix(p.z, spot.z, Math.min(1, gone * 4)));
    // It fills the gap that the page keeps for it.
    um.scale.setScalar(mix(from.w * .36, mag.scale.y * .36, gone) * (1 + shake * .06 + up * .1));
    // On the magnet it turns with the magnet.
    um.rotation.x = -.16 + (mag.rotation.x - pose.rx) * gone;
    um.rotation.y = -.38 * (1 - gone * .4) + Math.sin(t * .8 + i) * .1 * (1 - shake) + (mag.rotation.y - pose.ry) * gone;
    um.rotation.z = mix(LEAN[k] + shake * .1, at(2) + Math.sin(t * 1.9 + i) * .03 - jolt * .1 + mag.rotation.z - pose.rz, gone);
  };

  // voice: the recording while the messy take is playing, or null. finished: somebody has just listened to all of it.
  const draw = (f, voice, finished) => {
    // Without motion this is the end of the act: the magnet lies beside the words with all four on it. In the page they are crossed out.
    const s = f.still ? LINES_OUT[0] : f.s, t = f.still ? 0 : f.t;
    CUTS.forEach((cut, i) => pop[i].to(voice && isUm(cut) && voice.um === nth[i] ? 1 : 0, f.dt));
    if (!f.still) { elbow(); slide(s); }
    const knock = at => hump(span(s, at, at + .008)), jolt = CUTS.reduce((sum, cut) => sum + knock(cut.hit), 0);
    now.jump = 0; now.pull = 0;
    moveMagnet(f, s, t, jolt);
    let cuts = 0;
    CUTS.forEach((cut, i) => {
      if (s >= cut.hit) { cuts++; now.jump = s < TIDY.at ? JUMPS[i] : 0; }
      if (ums[i]) moveUm(f, s, t, i, jolt, voice);
    });
    // Whoever has heard the ums is told how to get rid of them.
    const says = finished ? 'Now scroll to take them out.' : COUNTS[cuts][f.phone && !f.still ? 'short' : 'long'];
    if (shown !== says) { shown = count.textContent = says; count.classList.toggle('done', finished || cuts === CUTS.length); }
    S.dissolve(talk, 1 - span(s, ...LINES_OUT));
    return now;
  };
  const hide = () => {
    mag.visible = false; for (const um of ums) if (um) um.visible = false;
    S.dissolve(talk, 0);
  };
  return { measure, draw, hide };
};
