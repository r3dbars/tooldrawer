// What the scroll does, as one number, so it can run backwards and start anywhere.
//  -1 to 0  the brush gets ready                         2 to 3  second stroke, back along the bottom
//   0 to 1  first stroke, to the left along the top      3 to 4  it turns round again
//   1 to 2  it turns round, outside the window           4 to 5  third stroke, to the left through the middle. Now all of the voice is clean.
// The last stroke goes to the left because time goes to the right: what is still noisy stands before what is clean, to the eye and to the ear.
import { clamp, hump, mix, smooth, span } from '../../engine/ease.js';
import { between, turn } from './moves.js';

export const WALL = -1, MIDDLE = 4, SWEPT = 5;

/* ---------- when ---------- */
// Speeds up during the first part `a`, keeps one speed, and slows down during the last part `b`.
export const glide = (a, b) => t => {
  const speed = 1 / (1 - (a + b) / 2);
  if (t < a) return speed * t * t / (2 * a);
  if (t > 1 - b) return 1 - speed * (1 - t) ** 2 / (2 * b);
  return speed * (t - a / 2);
};

// Rows of [share of the scroll, place in the film, how it moves from there to the next row]. The way back has the scroll from LAST to OVER.
export const LAST = .65, OVER = .8;
const SCROLL = [[.08, WALL], [.125, 0, glide(.4, .05)], [.22, 1], [.243, 2, glide(.1, .05)], [.34, 3], [.37, MIDDLE, glide(.16, .1)], [LAST, SWEPT]];
export const byScroll = s => {
  let i = 1; while (i < SCROLL.length - 1 && s > SCROLL[i][0]) i++;
  const [from, a, ease] = SCROLL[i - 1], [to, b] = SCROLL[i], t = span(s, from, to);
  return mix(a, b, ease ? ease(t) : t);
};

/* ---------- where ---------- */
// How the brush is held. aim: which way the handle points, in radians, 0 is right. roll: how far it is turned on its edge, because the first two bands are
// narrow. lift: how far the end of the handle comes toward the reader. sway and spread: which way and how hard the bristles are pressed.
const LEFT = Math.PI;
const FIRST = { aim: LEFT, roll: -1, lift: .3, sway: .06, spread: .2 };
const SECOND = { aim: .06, roll: -1, lift: .3, sway: -.08, spread: .2 };
const THIRD = { aim: LEFT - .3, roll: 0, lift: .45, sway: .34, spread: .82 };

const across = (q, g) => {
  if (q >= MIDDLE) return mix(g.right, g.left, clamp(q - MIDDLE));
  if (q < 1) return mix(g.right, g.left, clamp(q));
  if (q < 2) return g.left - hump(q - 1) * g.size * 2.8; // far enough out that its handle never swings through the header
  if (q < 3) return mix(g.left, g.right, q - 2);
  return g.right + hump(q - 3) * g.size * 2.8;
};

// Where the middle of the bristle ends is, in px of the chapter, and how the brush is held. `q` is the place in the film, `g` the places on this screen.
export const strokeAt = (q, g, to) => {
  const ready = smooth(span(q, WALL, 0)), low = smooth(span(q, .92, 2.08)), middle = smooth(span(q, 2.92, 4.04));
  between(FIRST, SECOND, low, to); between(to, THIRD, middle, to);
  to.sway *= smooth(span(q, 0, .16)); // the bristles start to trail when they are dragged
  to.size = mix(mix(g.first.size, g.second.size, low), g.size, middle); to.y = mix(mix(g.first.y, g.second.y, low), g.mid - g.size * .02, middle); to.x = across(q, g);
  turn(g.home, to, ready, to);
};

/* ---------- in the visitor's hands ---------- */
// There is only one stroke, which takes off everything at once, however high it is. It goes to the left like the last one of the film, or to the right.
// The place in it that is `k` of the way across, in px:
export const along = (k, right, g) => right ? mix(g.left, g.right, k) : mix(g.right, g.left, k);
// The brush at the end of what is wiped. Its hairs trail behind it when it is pulled, relax when it stands still, and fan out when it is pushed back. See `at` in toy.js.
export const broadAt = ({ wiped, right, pull }, g, to) => {
  const aim = .25 - .05 * pull, sway = .1 + .24 * pull;
  to.size = g.half * 1.38; to.x = along(wiped, right, g); to.y = g.mid - to.size * .02;
  to.aim = right ? aim : LEFT - aim; to.sway = right ? -sway : sway; to.spread = .7 + (pull > 0 ? .12 : -.35) * pull; to.roll = 0; to.lift = .45;
};
