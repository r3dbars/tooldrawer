// The way back out. One press, and the tools come up out of the drawer one after another and stand over their names. Now they are links.
// All of it runs on one clock, in seconds. Shutting the drawer runs the clock back, so it can be turned around at any moment.
import { clamp, damp, easeOut, hump, mix, smooth, span } from '../../engine/ease.js';
import { THREE, V3 } from '../../engine/forms.js';
import { HANG, inFront, put } from './fall.js';
import { FLOOR } from './name.js';

const FIRST = .22, STEP = .07, TAKES = .72, ALL = FIRST + 7 * STEP + TAKES;
const BACK = 1.35; // that much faster on the way home
const UNITS = 2.75; // how tall a tool is, in its own units, with a little air
// How they stand in the row: tipped a little toward you, each one turned a little more than the one before.
// FACE is how each one turns when you point at it, to show you its best side.
const TIP = .16, turnOf = i => -.4 + i * .1, FACE = [-.75, .25, .35, 0, -.35, -.3, -.35, -.15];

// Where the middle of a tool's outline is, as it stands in the row. The kit builds them around a point that is handy for moving them,
// not for lining them up.
const middleOf = (o, i) => {
  o.scale.setScalar(1);
  o.position.set(0, 0, 0);
  o.rotation.set(TIP, turnOf(i), 0);
  o.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(o.userData.body, true).getCenter(new V3()).sub(o.getWorldPosition(new V3()));
};

export const makeRow = (S, c, tools, name) => {
  const button = c.$('.toggle'), list = c.$('ul'), links = c.$$('li a'), spots = c.$$('li i');
  const names = links.map(a => [...a.querySelectorAll('span,small')]), shown = links.map(() => -1);
  const middle = tools.map(middleOf), heat = tools.map(() => 0), from = new V3();
  let hot = -1, arrived = 0; // which one somebody points at, and how many stand in their place
  let chosen = -1, leaving = false, kept = 0; // the one whose page is on its way, and how far that one is still out, 0 to 1

  // A name comes in dots when its tool lands on it. Before that there is nothing to press: on a phone the page moves while the tools
  // come out, and the second half of a double tap would open whatever slides under the finger.
  const label = (i, k) => {
    if (shown[i] === k) return;
    shown[i] = k;
    for (const e of names[i]) S.dissolve(e, k);
    links[i].classList.toggle('off', !k);
  };

  // One tool, somewhere on its way between the drawer (k is 0) and its name (k is 1). hand: how big it is at the drawer.
  const fly = (f, i, k, hand) => {
    const o = tools[i], spot = f.box(spots[i]), size = spot.h / UNITS, mid = middle[i], hang = HANG[i], { userData: can } = o;
    const wanted = hot === i || (leaving && chosen === i), warm = heat[i] = damp(heat[i], wanted ? 1 : 0, 9, f.dt);
    // Straight up until it is clear of the drawer, then across, a little toward you on the way. It comes a little too high, and drops onto
    // its name.
    const up = easeOut(k, 2.8), across = smooth(k), near = hump(span(k, .18, 1)) * 1.6 * hand;
    const high = spot.h * .06 * smooth(span(k, .3, .86)) * (1 - span(k, .86, 1) ** 2);
    const x = mix(from.x, spot.cx - mid.x * size, across), z = mix(from.z, 0, across) + near;
    const y = mix(from.y + hand * 1.6, spot.cy + mid.y * size - warm * spot.h * .12, up) - high;
    const idle = f.still ? 0 : Math.sin(f.t * .8 + i) * .05 + f.lean * .06, turn = mix(turnOf(i), FACE[i], warm) + idle;
    const big = mix(hand * .8 * hang.size, size * (1 + .12 * warm), across);
    put(o, x, y, z, big, TIP, mix(hang.ry - 2, turn, easeOut(k, 2)), mix(hang.rz, 0, across));
    // On its way in each one shows for a moment what it does, and again when you point at it.
    const act = Math.max(warm, hump(span(k, .4, 1)));
    can.act(act, f.t);
    can.open?.(.3 + .15 * Math.sin(f.t * 9) * act); // scissors that rest a little open look like scissors
    can.shape?.(1 - act * (.5 + .5 * Math.sin(f.t * 2.6))); // and the frame goes all the way
  };

  const row = {
    clock: S.still ? ALL : 0, // without movement they are simply there
    out: S.still,
    toggle(on) {
      if (row.out === on) return;
      if (!on && list.contains(document.activeElement)) button.focus({ preventScroll: true });
      row.out = on;
      button.setAttribute('aria-expanded', on);
      list.inert = !on;
      if (on) S.sound.ui('open', { v: .8, pan: -.6 });
    },
    // The page goes back up, so everything has to be in the drawer again before the show can run backwards.
    goHome() {
      row.toggle(false);
      leaving = false;
    },
    // After a jump up the page they are simply gone.
    reset() {
      row.goHome();
      row.clock = kept = arrived = 0;
      links.forEach((_, i) => label(i, 0));
      inFront(S, name.g, false);
    },
    // ready: the show is over. With the keyboard the button can be pressed before that. Then the tools wait for it.
    step(dt, ready) {
      row.clock = clamp(row.clock + dt * (!row.out ? -BACK : ready ? 1 : 0), 0, ALL);
      if (row.clock === ALL) leaving = false; // the whole row is there again, so it is one of eight
      kept = leaving ? 1 : clamp(kept - dt * BACK / TAKES);
    },
    // busy: one of them is out of the drawer. home: nobody needs it open any more, because the chosen one isn't coming.
    get busy() { return row.clock > 0 || kept > 0; },
    get home() { return row.clock <= FIRST; },
    // How far the light has moved from the name to the row, 0 to 1.
    get light() { return smooth(Math.max(span(row.clock, FIRST, FIRST + 1), kept)); },
    get pointed() { return spots[hot < 0 && leaving ? chosen : hot]; },

    pose(f, hand) {
      // On a tall screen they fly past the button, so in the air they are drawn in front of the page. So is the name, because the front of
      // its drawer has to cover them.
      const flying = f.tall && row.clock > FIRST && row.clock < ALL;
      inFront(S, name.g, flying);
      name.inside(FLOOR, from);
      let there = 0;
      tools.forEach((o, i) => {
        // The one with the longest way to go leaves first, so nobody overtakes. On a tall screen that is the upper row.
        const turn = f.tall ? (i < 4 ? 3 - i : 11 - i) : 7 - i, start = FIRST + turn * STEP;
        const k = Math.max(span(row.clock, start, start + TAKES), i === chosen ? kept : 0);
        if (k === 1) there++;
        label(i, span(k, .82, 1));
        inFront(S, o, flying);
        o.visible = k > 0;
        if (o.visible) fly(f, i, k, hand);
      });
      // Eight notes going up bring them out, eight going down put them back.
      if (there !== arrived && !f.still) {
        const n = Math.max(there, arrived);
        S.sound.ui('note', { n: 3 + n, v: .07, pan: .8 - n * .18 });
      }
      arrived = there;
    },
  };
  if (S.still) return row;

  list.inert = true;
  links.forEach((a, i) => {
    label(i, 0);
    const on = () => {
      if (hot !== i) S.sound.ui('note', { n: 4 + i, v: .07, pan: i / 5 - .7 });
      hot = i;
    };
    const off = () => { hot = -1; };
    for (const n of ['pointerenter', 'focus']) a.addEventListener(n, on);
    for (const n of ['pointerleave', 'blur']) a.addEventListener(n, off);
    // The tool you choose stays out and does its job, while the others go home and the drawer shuts, until the next page is there.
    // With a key held down that page opens somewhere else, and then nothing has to happen here.
    a.addEventListener('click', e => {
      if (a.hash || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      setTimeout(() => { // after the browser has followed the link
        chosen = i;
        leaving = true;
        row.toggle(false);
      });
    });
  });
  // Somebody comes back with the back button.
  addEventListener('pageshow', e => { if (e.persisted && leaving) row.toggle(true); });
  return row;
};
