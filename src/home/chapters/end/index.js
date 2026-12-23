// The page tidies up after itself. Eight tools fall out of the little T in the header into the big one, in one straight line.
// The last one doesn't fit, until it remembers what it is for. The drawer shuts. One button brings them all out again, and then they
// are links. show.js says when things happen, fall.js is the way down, row.js the way back out.
import { kit } from '../../engine/kit/index.js';
import { clamp, damp, smooth, span } from '../../engine/ease.js';
import { makeDoor } from './door.js';
import { HANG, makeFall } from './fall.js';
import { makeLight } from './light.js';
import { makeName } from './name.js';
import { makePage } from './page.js';
import { makePress } from './press.js';
import { makeRow } from './row.js';
import { REWIND, SHUT, pace } from './show.js';
import { makeUm } from './um.js';

const MAGNET = 5; // which tool that is
// In seconds: how long the bang rings before the letters move, how long they take to lie down and turn white, and the words to appear.
const RING = .5, LIE = .42, SAY = .3;
const TILT = .5; // how far the name leans while its drawer is open, in radians
// Point at it, and it leans this far and sways after the pointer, and the drawer comes out this much.
const PEEK = .36, SWAY = .1, CRACK = .42;

export default (S, c) => {
  const logo = c.$('.logo'), pictures = c.$$('.logo svg'), small = document.querySelector('.mark svg');
  const tools = kit(c.group), name = makeName(S, c.group), door = makeDoor(), fall = makeFall(S, tools, name);
  const row = makeRow(S, c, tools, name), page = makePage(S, c), light = makeLight(S, name, row);
  // The engine compares the width with the height of the picture, and here that is less than the screen. The stylesheet looks at the
  // whole screen. They have to agree.
  const upright = matchMedia('(max-aspect-ratio:1/1)');

  // Without movement: the tools over the white name, which is a picture in the page.
  if (S.still) {
    name.g.visible = false;
    return f => {
      const b = f.box(logo);
      f.tall = upright.matches;
      fall.measure(f, b);
      row.pose(f, fall.hand);
      light(f, b);
    };
  }

  const { body, pole } = tools[MAGNET].userData, um = makeUm(body, .86), press = makePress(S, c, row, page);
  um.position.y = pole.position.y - .14;
  tools.forEach(o => o.traverse(q => { q.renderOrder = 2; })); // after the floor of the drawer, see name.js

  let s = 0, scrolled = 0; // how far the show is, and how far the scroll was
  let up = 1, lean = 0, said = 0; // the letters: 1 stands and is made of dots, 0 is flat and white. How far they lean, and the words
  let peeking = false;

  // What is going on, in one word. Everything else follows from it.
  const phaseNow = f => {
    if (row.busy) return row.out ? 'out' : 'closing'; // the tools stand over their names, or they go home
    if (s < SHUT || f.s < SHUT) return 'falling'; // the scroll fills the drawer
    if (!up) return 'ready'; // shut, flat and white, and there is a button
    if (up === 1 && (door.k || door.since < (press.hurry ? 0 : RING))) return 'shutting'; // the full stop of the page has to ring out
    return 'lying'; // the letters lie down
  };
  // How far the drawer should be open.
  const doorNow = (f, phase) => {
    if (phase === 'falling') return smooth(span(f.enter, .8, 1));
    if (phase === 'out') return 1;
    if (phase === 'closing') return row.home && f.s >= SHUT ? 0 : 1; // the page goes back up? Then it stays open for what comes next
    return peeking ? CRACK : 0;
  };

  // The last sound of the page. A full drawer runs home and bangs, eight tools slide about in it, and the knock goes through the letters,
  // which ring from left to right. The little drawer in the header shuts with it, and the little name hops.
  const bang = () => {
    S.sound.ui('shut', { v: 1, pan: -.6 });
    S.sound.ui('tok', { v: .6, k: .5, pan: -.6, delay: .2 });
    S.sound.ui('rattle', { v: .22, pan: -.5, delay: .25 });
    [0, 2, 4, 6, 7].forEach((n, i) => S.sound.ui('note', { n, v: .15 - i * .02, pan: i * .3 - .6, delay: .24 + i * .045 }));
    const hop = [0, -2, 1, 0].map(y => ({ translate: `0 ${y}px` }));
    small?.animate(hop, { duration: 180, delay: 220 });
  };

  return f => {
    const { t, dt } = f, b = f.box(logo);
    f.tall = upright.matches;

    // Someone may arrive in the middle, or be brought here. Then nothing falls or bangs: everything is simply where it belongs.
    const jumped = t - page.seen > .3 || (f.s === f.p && Math.abs(f.s - scrolled) > .01);
    scrolled = f.s;
    const before = jumped ? f.s : s;
    s = jumped || press.hurry ? f.s : clamp(f.s, s - REWIND * dt, s + pace(s, f.p > .98) * dt);
    if (jumped) {
      if (s < SHUT) row.reset();
      up = s < SHUT || row.busy ? 1 : 0;
    } else if (row.busy && s < SHUT) {
      // Scroll back, and the tools go home before the show runs backwards.
      row.goHome();
      s = SHUT;
    }
    row.step(dt, s >= SHUT);
    const phase = phaseNow(f);

    // The drawer. The little T and the big one are the same one: whatever one does, the other does.
    const peek = press.curious && (phase === 'lying' || phase === 'ready');
    if (peek && !peeking) S.sound.ui('open', { v: .4, pan: -.6 });
    peeking = peek;
    const open = doorNow(f, phase);
    if (jumped) door.set(open);
    else if (door.to(open, dt) && phase !== 'falling') door.k > .6 ? bang() : S.sound.ui('shut', { v: .4, pan: -.6 });
    S.homeOpen = Math.max(S.homeOpen, .9 * door.k);

    // The letters, and the words once most of them are down.
    if (phase === 'falling' || phase === 'out' || phase === 'closing') up = clamp(Math.max(up, lean) + dt / LIE);
    else if (phase === 'lying') up = clamp(up - dt / LIE);
    lean = damp(lean, peek ? 1 : 0, 8, dt);
    if (lean < .004) lean = 0;
    if (phase === 'falling') page.ended = false;
    else if (up < .4 || row.out) page.ended = true;
    if (page.ended) press.hurry = false;
    said = jumped ? Number(page.ended) : clamp(said + (page.ended ? dt : -dt) / SAY);
    page.step(f, said, !row.busy);

    // Flat and white the name is a picture in the page. It comes in dots over the one on the stage, which goes when nothing moves any more.
    const lie = 1 - Math.max(up, lean);
    for (const e of pictures) S.dissolve(e, span(lie, .75, 1));
    name.g.visible = lie < 1 || door.k > 0 || door.since < .6;
    if (name.g.visible) {
      const mx = clamp((f.mouse.x - b.cx) / b.w * 2, -1, 1), my = clamp((f.mouse.y - b.cy) / b.h, -1, 1);
      const rx = Math.max(smooth(span(up, .2, 1)) - lean, 0) * TILT + lean * (PEEK + my * .1);
      name.pose(b, f.tall, door, { rx, ry: lean * mx * SWAY, lie, sag: fall.sag(dt) });
    }

    // The tools belong to the way down or to the row, never to both.
    fall.measure(f, b);
    if (row.busy) row.pose(f, fall.hand); else fall.pose(s, before, dt);
    um.visible = !row.busy;
    um.rotation.z = HANG[MAGNET].rz - tools[MAGNET].rotation.z; // it hangs, so it stays level while the magnet sways
    light(f, b);
  };
};
