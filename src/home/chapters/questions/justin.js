// Justin. One of the drawers isn't quite shut: his hair is in the way, and he holds on to its edge. Open it, and he hides, gives up, looks up at you
// and says so.
// He is a drawing on the page, made of pixels as big as the stage's, and he only moves by whole ones. It is his portrait from the `justin` chapter at
// six tenths, with his hair, his eyes, his mouth and his hands drawn again for that size.
import { back, clamp, damp, hash, mix, smooth, span } from '../../engine/ease.js';
import { goneBehind } from './open.js';
import { put } from './paper.js';
import { STEP, project } from './pose.js';

// The drawing, in its own pixels, as in style.css: the room it takes with his bubble, how high he is, and how much of him looks out of the drawer.
const WIDE = 78, HIGH = 93, ROWS = 67, UP = 63;
// The hair that sticks out while the drawer is shut has a drawing of its own. How high that is, and how far it goes to both sides of his middle.
const TUFT = 26, LEFT = -11, RIGHT = 31;
const LONG = 11, LOW = 9; // its long locks start this far to the right of his middle. The others stay this low, under the handle of the drawer above
const END = 30;           // where the drawer ends, to the right of his middle
const CLOSER = 11;        // how much closer to his hair his hand is than when he looks out

// What he does, in seconds after you opened the drawer.
const HIDDEN = .12;             // his hair is gone
const GRABS = [.2, .32];        // one hand is on the edge, and the other
const COMES = .4, STANDS = .78; // his head comes up, looking down
const LOOKS = .94;              // he blinks, and looks at you
const SAYS = [1.1, 1.18, 1.26]; // his bubble grows
const SAID = 1.95, GLAD = 2.7;  // he has said it, and is glad for so long
const FALLS = .15, CALM = .8;   // how long he takes to be gone again, and how long it has to be quiet before his hair is back

// The drawings of his hair, his eyes and his mouth.
const STRAIGHT = 1, OPEN = 0, HAPPY = 1, SHUT = 2, SMILE = 0, TALK = 1, OH = 2;
const WIGGLE = [0, 2, 2, 0, 0, 2], BEAT = .055, REST = 6; // his hair, to the left and to the right, now and then

// Every five to eight seconds. It depends on nothing but the clock.
const blinks = t => {
  const at = t % 6.5 - hash(Math.floor(t / 6.5)) * 1.5;
  return at > 0 && at < .14;
};

// `home` is his drawer.
export const makeJustin = (S, c, home, drawers, torch) => {
  const [hole, ember, lit, him, hair, eyes, mouth, hands, says] = ['hole', 'ember', 'lit', 'him', 'hair', 'eyes', 'mouth', 'hands', 'says'].map(name => c.$('.' + name));
  const show = (el, i) => put(el, 'background-position-y', i * 50 + '%'); // each is a strip of three
  const at = { x: 0, y: 0, j: 1 }; // the middle of his hair's lower edge, and one of his pixels, in px on the screen
  let rows = 0;              // how much you see of him, or of his hair
  let out = false;           // is it him
  let from = 0;              // how much that was when the drawer opened
  let was = 0;               // for how long it had been open a frame ago
  let quiet = 9, moved = -9; // since when nobody has been here, and when his hair last moved
  let met = false;           // was your hand here a frame ago
  S.dissolve(lit, .5); // the first one on a page draws all its patterns and takes a while, so that happens now and not when he appears

  // Is this point on the screen on his hair?
  home.hair = (x, y) => {
    const side = (x - at.x) / at.j, up = (at.y - y) / at.j;
    return quiet > CALM && side > LEFT && side < RIGHT && up > 0 && up < (side < LONG ? LOW : TUFT);
  };

  // `near` says that you are about to open the drawer.
  return (eye, f, { n, dot }, near, jump) => {
    const { pose: p, open, since: t } = home, j = n * dot, whole = v => Math.round(v / n) * n, now = s => !f.still && was < s && t >= s;
    // His hair is at the right end of the drawer. From there he comes to the middle, but he does that while he is hiding.
    const lip = project(eye, p, p.h / 2, mix(home.w / 2 - END * j, 0, smooth(home.k)), n * STEP);
    const left = whole(lip.x - WIDE * j / 2), foot = whole(lip.y) + n, high = TUFT / 2 * j, middle = lip.x + (LEFT + RIGHT) / 2 * j;
    const covered = goneBehind(drawers, home, middle, foot - high, (RIGHT - LEFT) / 2 * j, high) > 0, bright = torch.on(middle, foot - high);
    Object.assign(at, { x: lip.x, y: foot, j });
    quiet = home.k || covered ? 0 : jump ? 9 : quiet + f.dt;

    if (open) {
      if (!was) from = rows;
      rows = f.still ? UP : t < HIDDEN ? from * (1 - t / HIDDEN) : UP * back(span(t, COMES, STANDS), .8);
    } else if (home.k) rows = Math.max(0, rows - f.dt / FALLS * UP);
    else {
      const want = quiet < CALM ? 0 : TUFT;
      rows = jump ? want : damp(rows, want, want < rows ? 24 : 7, f.dt);
    }
    if (rows < .5 || jump) out = open; // the two drawings change places while there is nothing to see

    // His hair moves now and then, and when your hand comes, but not while you are reading something.
    const calm = !f.still && !out && rows > TUFT - 1 && !drawers.some(d => d.open);
    if (now(STANDS) || calm && (f.t - moved > REST || near && !met)) moved = f.t;
    met = near;

    put(home.tray, 'transform', `translate(${left}px,${foot - HIGH * j}px)`);
    put(home.tray, 'visibility', home.k ? 'visible' : 'hidden');
    const rise = (el, all, seen) => put(el, 'transform', `translateY(${(all - (seen ? Math.round(rows) : 0)) * j}px)`);
    rise(him, ROWS, out);
    rise(ember, TUFT, !out);
    rise(lit, TUFT, !out);
    for (const el of [ember, lit, hair]) show(el, WIGGLE[Math.floor((f.t - moved) / BEAT)] ?? STRAIGHT);
    S.dissolve(hole, rows < .5 ? 0 : 1);
    S.dissolve(lit, home.k ? 1 : clamp(bright * 5 - .7)); // outside the light there is still the dark one behind it

    // One hand is on the edge while the drawer is shut, but only in the light. He lets go when you press, and then the left one comes first.
    const hold = !home.k ? 1 : open ? GRABS.filter(s => t >= s).length : 0;
    put(hands, 'clip-path', `inset(0 ${100 - hold * 50}% 0 0)`);
    put(hands, 'transform', home.k ? 'none' : `translateX(${CLOSER * j}px)`);
    S.dissolve(hands, home.k ? 1 : rows > TUFT - 1 ? clamp(bright * 8 - 2) : 0);

    if (home.k) act(f, f.still ? GLAD : t, left + 40 * j, foot - 25 * j, j, now); // with reduced motion all of it has already happened
    was = t;
  };

  // His face and his bubble, at t seconds. x and y are where his eyes are.
  function act(f, t, x, y, j, now) {
    const { open } = home, { mouse } = f, size = String(open ? SAYS.filter(s => t >= s).length : 0);
    if (says.dataset.size !== size) says.dataset.size = size;

    // Once he has said it, his eyes follow your hand.
    const toward = distance => (f.still || mouse.touch || mouse.idle > 4 ? 0 : Math.round(clamp(distance / (50 * j), -1, 1)));
    const [dx, dy] = t < LOOKS ? [0, 2] : t < SAID ? [0, -1] : [toward(mouse.x - x), toward(mouse.y - y)];
    put(eyes, 'transform', `translate(${dx * j}px,${dy * j}px)`);
    const blink = !open || t > LOOKS && t < LOOKS + .07 || !f.still && blinks(f.t);
    show(eyes, blink ? SHUT : t > SAID && t < GLAD ? HAPPY : OPEN);
    const speaks = t > SAYS[2] && t < SAID && (t - SAYS[2]) % .2 < .11;
    show(mouth, t < SAYS[2] ? OH : speaks ? TALK : SMILE);

    GRABS.forEach((s, i) => { if (now(s)) S.sound.ui('tok', { v: .3, k: 1.5 + i * .25, pan: .3 }); });
    if (now(SAYS[0])) S.sound.ui('note', { n: 9, v: .09, pan: .3 });
  }
};
