// Questions. The lights are off, you are holding a torch, and every drawer opens. Here is the timing. The other files:
//   wall.js   where the drawers hang             cabinet.js  draws them
//   open.js   where they go when they open       torch.js    the light
//   pose.js   anywhere between the two           paper.js    the labels, and what stands up in a drawer
//   press.js  your hands
// Some of the drawers without a label aren't empty: see justin.js, scissors.js, bulb.js, and thorough.js for whoever opens enough of them.
import { clamp, damp, hash, mix, smooth, span } from '../../engine/ease.js';
import { THREE } from '../../engine/forms.js';
import { makeBulb } from './bulb.js';
import { crooked, makeCabinet } from './cabinet.js';
import { makeJustin } from './justin.js';
import { goneBehind, labelBehind } from './open.js';
import { hangButton, hangLabel, raise, takeDown, wordsOf } from './paper.js';
import { poseOf } from './pose.js';
import { makeHands } from './press.js';
import { makeScissors } from './scissors.js';
import { makeNote } from './thorough.js';
import { makeTorch } from './torch.js';
import { gridOf, hang, hasWall } from './wall.js';

const OPENS = .56, SHUTS = .34; // seconds, with what stands up in it. The drawer itself takes three quarters of that.
const DARKENS = .16, LIGHTS = .13; // the paper of a label
const seat = text => (text ? text.split(',').map(Number) : null); // column, row, and how many columns it takes

export default (S, c) => {
  const root = c.el, heading = c.$('h2');
  const drawers = c.$$('.slot').map((el, i) => {
    const front = el.querySelector('.front'), tray = el.querySelector('.tray'), answer = el.classList.contains('answer'), his = el.id === 'q-justin';
    return {
      i, el, front, tray, answer, card: tray.firstElementChild,
      title: el.id === 'q-top', // the first drawer has the headline on it
      label: answer ? front : null, words: answer ? front.firstElementChild : null, sheet: null, // the button, what it says, and its paper
      find: tray.querySelector('.note'), // what the light can find in it
      empty: el.classList.contains('empty'),
      calm: answer || his, // somebody says something in it, so while it is open the rest of the wall goes dark
      seat: { wide: seat(el.dataset.wide), tall: seat(el.dataset.tall) }, pose: { shade: +his }, open: el.classList.contains('open'),
      ajar: 0, shake: 0, glow: 0, // Justin's rattles: how far out it is, how far to the side, and how much light it catches. See justin.js
      since: 0, // for how many seconds it has been open
      // These go from 0 to 1.
      t: 0, // its clock
      k: 0, // how far it is open
      up: 0, // how far what is inside has stood up
      lean: 0, // how far it comes out to meet your hand
      out: 0, // how far it sticks out while it is shut, for whatever reason
      gone: 0, // how far its label has gone out behind an open drawer
      lit: 0, // the paper of its label, which it only has in the light
    };
  });
  const named = id => drawers.find(d => d.el.id === id), labels = drawers.filter(d => d.label), title = named('q-top'), home = named('q-justin');
  for (const d of labels) {
    d.sheet = document.createElement('i');
    d.label.prepend(d.sheet);
  }
  // All of this is made here and not in the first frame, so that the engine can warm it up before anyone is near.
  const bulb = makeBulb(S, named('q-bulb')), torch = makeTorch(title, drawers[0], home, bulb.light), hands = makeHands(S, c, drawers);
  const scissors = makeScissors(S, named('q-scissors'), torch), justin = makeJustin(S, c, home, drawers);
  let cell = S.cell || 3;
  const cabinet = makeCabinet(drawers.length, torch), stage = new THREE.Group();
  cabinet.shape(cell);
  stage.add(cabinet.g, bulb.o, scissors.o);
  c.group.add(stage);
  stage.visible = false; // until there is a wall

  /* ---------- a wall or a list ---------- */
  const asks = title.words.textContent;
  let wall = false;
  const setWall = on => {
    if (on === wall) return;
    wall = stage.visible = on;
    root.classList.toggle('wall', on);
    heading.classList.toggle('sr', on); // on the wall you press the headline itself
    title.words.textContent = on ? heading.textContent : asks;
    if (on) return;
    if (!hands.open?.answer) hands.open?.front.click(); // a list has no drawers without questions, so nothing in them may go on
    labels.forEach(d => takeDown(S, d));
  };
  setWall(hasWall());

  /* ---------- sizes ---------- */
  let stale = true, grid = null;
  const change = () => { stale = true; };
  c.onsize = change;
  makeNote(c, drawers, change);
  const measure = f => {
    stale = false;
    setWall(hasWall());
    if (!wall) return;
    grid = gridOf(f);
    const { n, label, grip, dot } = grid, tell = (name, pixels) => root.style.setProperty(name, pixels * n + 'px');
    tell('--n', 1);
    tell('--j', dot);
    tell('--lw', label.w);
    for (const d of labels) d.ink = wordsOf(d);
    const longest = Math.max(...labels.map(d => (d.title ? 0 : d.ink.h)));
    label.h = Math.min(label.most, Math.max(label.h, Math.ceil((longest + 14) / n)));
    tell('--lh', label.h);
    for (const d of drawers) c.boxes.delete(d.tray); // what is in it can have another size than the last time
    hang({ x: S.cw / 2 - c.x, y: S.ch / 2, D: S.D }, f, grid, drawers, f.box('[data-slots]').x);
    if (n !== cell) cabinet.shape(cell = n);
    cabinet.grip.set(grip.w * n, grip.h * n);
    for (const d of drawers) {
      if (!d.on) { // no place for it on a screen of this shape
        d.t = d.k = d.up = 0;
        cabinet.hide(d.i);
      } else if (!d.label) Object.assign(d.front.style, { left: d.x - d.w / 2 + 'px', top: d.y - d.h / 2 + 'px', width: d.w + 'px', height: d.h + 'px' });
    }
  };

  /* ---------- time ---------- */
  const eye = { x: 0, y: 0, D: 0 }; // see pose.js
  const moveDrawer = (d, f, near) => {
    d.since = !d.open ? 0 : f.still ? 99 : d.since + f.dt;
    d.t = f.still ? +d.open : clamp(d.t + (d.open ? f.dt / OPENS : -f.dt / SHUTS));
    d.k = span(d.t, 0, .75);
    d.up = span(d.t, f.tall ? .52 : .4, 1); // on a phone the card is as wide as the drawer until that has grown
    d.lean = f.still ? 0 : damp(d.lean, d === near && !d.open ? (f.mouse.down ? .25 : 1) : 0, 13, f.dt);
    if (d.lean < .002) d.lean = 0;
    // The wall comes in untidy, and its drawers slide shut one after another on the way up.
    const from = mix(.36, .88, d.turn), late = 1 - smooth(span(f.enter, from, from + mix(.26, .12, d.turn)));
    d.out = Math.max(d.lean, late * (.8 + hash(d.i) * (d.row ? .8 : 1.3)), d.ajar);
    poseOf(eye, f, d);
  };

  // A label is only paper in the light, or all of the wall would look lit. Grey words are hard to read on more than .1 of light. It keeps its
  // paper a little longer than that, so that it doesn't flicker at the edge.
  const inLight = d => {
    const { x, y } = crooked(d.i), reach = torch.uniforms.reach.value; // the light on its front is that far out of place
    return torch.on(d.x + d.lx + x * reach, d.y - d.ly - y * reach, 0, d.ink.w / 2, d.ink.h / 2) > (d.lit > .5 ? .05 : .1);
  };

  let last = -9, came = 0;
  return f => {
    if (!f.cell) return; // the stage has no size before its first frame
    if (stale || f.cell !== cell) measure(f);
    if (!wall) return;
    const jump = f.still || f.t - last > .3; // after a while off the screen everything starts in its place
    last = f.t;
    eye.x = S.cw / 2 - c.x;
    eye.y = S.ch / 2 + S.scroll - f.y0;
    eye.D = S.D;
    hands.look(f, jump);
    const near = hands.near(f), { open, over, held } = hands;

    let front = null, rise = 0; // the drawer that is open furthest, and how near one has come
    justin.rattle(f, near === home, f.enter > .98 && !jump, grid.n);
    for (const d of drawers) {
      if (d.on) moveDrawer(d, f, near);
      if (!d.k) continue;
      rise = Math.max(rise, d.pose.z);
      if (d.k > (front?.k ?? 0)) front = d;
    }
    bulb.draw(eye, f);
    torch.follow(f, hands, rise, jump);
    for (const d of drawers) {
      if (!d.on) continue;
      if (d.label) {
        const { gone, bare } = labelBehind(drawers, d), dark = bare || !d.k && d !== over && d !== held && (open?.calm || !inLight(d));
        d.gone = gone;
        d.lit = jump ? +!dark : clamp(d.lit + (dark ? -f.dt / DARKENS : f.dt / LIGHTS));
      }
      d.pose.gone = goneBehind(drawers, d, d.x + d.pose.side, d.y + d.h / 2 - d.inset, cabinet.grip.x / 2, cabinet.grip.y / 2);
      cabinet.set(d.i, d.pose);
    }
    cabinet.done(front);
    scissors.draw(eye, f);

    for (const d of drawers) {
      if (!d.on) continue;
      if (d.label) hangLabel(S, eye, d, d === over);
      else hangButton(eye, d);
      if (d !== home) raise(S, eye, d, torch);
    }
    justin.draw(eye, f, grid);

    if (!jump && f.vel > 0 && came <= .985 && f.enter > .985) S.sound.ui('shut', { v: .25 }); // the last one is home
    came = f.enter;
  };
};
