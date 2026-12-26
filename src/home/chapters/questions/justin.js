// Justin. One of the drawers rattles now and then. Open it, and he pops up out of it, says so, and waves.
// He is the same drawing that stands in the `justin` chapter, at another size. See mascot.js there.
import { back, clamp, span } from '../../engine/ease.js';
import { mountMascot } from '../justin/mascot.js';
import { goneBehind } from './open.js';
import { put } from './paper.js';
import { STEP, project } from './pose.js';

// In his own pixels, --j in style.css: the room he takes with his bubble, and how much of him looks out of the drawer.
const WIDE = 78, HIGH = 103, ALL = 83, UP = 79;

// What he does, in seconds after you opened the drawer.
const COMES = .3, STANDS = .68, WAVES = .62;
const SAYS = [.86, .94, 1.02]; // his bubble grows
const FALLS = .15;             // how long he takes to be gone again

// The rattle: how long one takes, and how often it comes. It comes more often while your hand is on the drawer.
const SHAKES = .62, EVERY = 3.6, NEAR = 1.3;

// `home` is his drawer.
export const makeJustin = (S, c, home, drawers) => {
  const him = c.$('.him'), says = c.$('.says');
  let mascot = null; // made when the wall is on the screen for the first time, because that loads his picture
  let rows = 0; // how much you see of him
  let was = 0;  // for how long it had been open a frame ago
  let next = 1.2, shakes = 9, met = false;

  // Shakes the drawer, before it gets its pose. `n` is one pixel of the pattern.
  const rattle = (f, near, here, n) => {
    mascot ??= mountMascot(document.getElementById('justin'), S.sound, him);
    const quiet = !f.still && here && !home.t && !drawers.some(d => d.open);
    next -= f.dt;
    shakes += f.dt;
    if (near && !met) next = Math.min(next, .05);
    met = near;
    if (!quiet) { next = Math.max(next, .9); shakes = 9; }
    else if (next <= 0) {
      next = near ? NEAR : EVERY;
      shakes = 0;
      if (near) for (const [i, delay] of [0, .12, .26].entries()) S.sound.ui('tok', { v: .2 - i * .04, k: 1.1 + i * .15, pan: .3, delay });
    }
    // Two knocks, and each one dies out.
    const at = shakes % (SHAKES / 2) / (SHAKES / 2), on = shakes < SHAKES ? (1 - at) * (shakes < SHAKES / 2 ? 1 : .7) : 0;
    home.shake = Math.round(Math.sin(shakes * 62) * on * 3) * n;
    home.ajar = on * .6;
    home.glow = shakes < 1.1 ? .9 * span(shakes, 0, .06) * (1 - span(shakes, SHAKES, 1.1)) : 0; // or nobody would see it in the dark
  };

  const draw = (eye, f, { n, dot }) => {
    const { pose: p, open, since: t } = home, j = n * dot, whole = v => Math.round(v / n) * n, now = s => !f.still && was < s && t >= s;
    const lip = project(eye, p, p.h / 2, 0, n * STEP), left = whole(lip.x - WIDE * j / 2), foot = whole(lip.y) + n;
    rows = f.still ? (open ? UP : 0) : open ? UP * back(span(t, COMES, STANDS), 1.1) : Math.max(0, rows - f.dt / FALLS * UP);

    const seen = home.k > 0 && !goneBehind(drawers, home, lip.x, foot - 20 * j, 20 * j, 20 * j);
    mascot.show(seen);
    put(home.tray, 'visibility', seen ? 'visible' : 'hidden');
    put(home.tray, 'transform', `translate(${left}px,${foot - HIGH * j}px)`);
    put(him, 'transform', `translateY(${(ALL - rows) * j}px)`);
    const size = String(!open ? 0 : f.still ? 3 : SAYS.filter(s => t >= s).length);
    if (says.dataset.size !== size) says.dataset.size = size;

    if (now(COMES)) S.sound.ui('note', { n: 5, v: .16, pan: .3 });
    if (now(SAYS[0])) S.sound.ui('note', { n: 9, v: .12, pan: .3 });
    if (now(WAVES)) mascot.wave();
    // He looks at you, and once he has said it at your hand.
    const { mouse } = f, follows = !mouse.touch && mouse.idle < 4 && t > SAYS[2] + .8, reach = 60 * j;
    mascot.look(follows ? clamp((mouse.x - lip.x) / reach, -1, 1) : 0, follows ? clamp((mouse.y - foot + 45 * j) / reach, -1, 1) : 0);
    was = t;
  };
  return { rattle, draw };
};
