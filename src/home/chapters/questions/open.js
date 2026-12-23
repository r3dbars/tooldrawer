// Where a drawer goes when it opens, and what it hides there.
//
// `d.to` is its pose when it is open, with the names from pose.js. But x, y, w and h are px on the screen here, and so is the size of what
// stands up in it: cardW, cardH.
import { mix, smooth, span } from '../../engine/ease.js';
import { STEP, poseOf, project } from './pose.js';

export const headerOf = f => (f.phone ? 90 : 102); // the page's header ends here, with its shade
const sideOf = f => (f.phone ? 16 : 28); // how near an open drawer comes to the sides of the screen

/* ---------- its shape ---------- */
// The front, in px on the screen. `words` is where the middle of the label is, from above, and `knob` the middle of the handle, from below.
// An answer gets a wide drawer, so that orange shows on both sides of the card. The gap that you see above, between and below label and
// handle is the same. That takes `tip`: on a tipped front the card, which is behind it, seems higher, and the handle, which sticks out, lower.
const answerFront = (f, d, card, grip, tip) => {
  const { v, tall } = f, gap = tall ? 4.2 * v : Math.max(12, 1.1 * v);
  const w = Math.min(f.vw - sideOf(f) * 2, tall ? Math.max(90 * v, 320) : Math.max(43 * v, card.w * 1.34));
  const size = Math.min(d.title ? 1.12 : tall ? 1.16 : 1.3, w * .82 / d.lw), label = d.lh * size; // it is nearer, so it is bigger
  return { w, h: gap + label + gap + grip + gap, size, words: gap - tip + label / 2, knob: gap + tip + grip / 2 };
};
// The others keep the shape they have, unless what is in them needs more room.
const blankFront = (f, d, card) => {
  const h = d.h * .82;
  return { w: Math.max(d.w * (f.tall ? 1 : 1.1), card.w * 1.08), h, size: 1, words: h / 2, knob: h * .3 };
};
// How deep it is, how much lower the edge of the tray is, and how far it tips. The higher an answer hangs the more it tips, because from below
// you would not see much of what is in it. `low` is 0 for the top row and 1 for the lowest.
const answerTray = ({ v, tall }, low) => ({ deep: (tall ? 80 : 30) * v, drop: 1.2 * v, rx: mix(.52, .36, low) });
const blankTray = ({ tall }, d) => ({ deep: d.h * (tall ? 1.9 : 1.25), drop: 8, rx: .5 });

// It comes straight at you until all of it is clear of the wall, also of the one that is always ajar.
export const openAt = (eye, f, grid, d, title) => {
  const card = f.box(d.tray), { deep, drop, rx } = d.answer ? answerTray(f, d.row / (grid.rows - 1)) : blankTray(f, d);
  const z = deep * Math.cos(rx) + 100 * f.u, lens = eye.D / (eye.D - z), seen = lens * Math.cos(rx); // how much of a px on the front you see
  const gripH = grid.grip.h * grid.n, tip = f.cell * STEP * Math.sin(rx) * lens;
  const { w, h, size, words, knob } = d.answer ? answerFront(f, d, card, gripH * seen, tip) : blankFront(f, d, card);
  d.to = {
    x: d.x, y: d.y, w, h, z, rx, deep, drop,
    inset: knob / seen, ly: (h / 2 - words) / seen, labelSize: size / lens,
    cardW: card.w, cardH: card.h,
  };
  makeRoom(eye, f, d, title, gripH);
};

/* ---------- where it stops ---------- */
// It moves as little as it can to have all of it on the screen, with what stands up in it. It stays clear of the headline if that takes one
// step to the side, or if there is room below it.
const makeRoom = (eye, f, d, title, gripH) => {
  const { to } = d, side = sideOf(f), highest = headerOf(f) + 14, lowest = f.vh - 2 * f.v;
  // Opens it in thought, and says how far it reaches.
  const reach = () => {
    d.k = 1;
    d.out = 0;
    poseOf(eye, f, d);
    d.k = 0;
    d.hides = outlineOf(eye, f, d);
    const [front, tray, inside] = d.hides;
    return { l: front.l, r: front.r, t: Math.min(tray.t, inside.t), b: front.b };
  };
  const fit = (left, right, top) => {
    for (let i = 0; i < 4; i++) { // the lens moves things a little further than they went, so once is not enough
      const all = reach();
      to.x += Math.max(0, left - all.l) - Math.max(0, all.r - right);
      to.y += Math.max(0, top - all.t) - Math.max(0, all.b - lowest);
    }
    reach();
    // So that the upper edge of its handle is a clean line. That edge is rounded, so it is widest a quarter of the way out.
    to.y -= project(eye, d.pose, d.pose.inset + gripH / 2 - d.pose.h / 2, 0, -f.cell * STEP / 4).y % f.cell;
  };
  // On a tall screen a drawer without a question stays in its own column. That way it hides no questions next to it.
  if (f.tall && !d.answer) return fit(d.x - d.w / 2, d.x + d.w / 2, highest);
  fit(side, f.vw - side, highest);

  const x = title.x + title.lx, y = title.y - title.ly, w = title.lw / 2 + 16, h = title.lh / 2 + 16;
  if (d === title || !covers(d, x, y, w, h)) return;
  const all = reach(), aside = x + w - all.l;
  if (aside < d.w && all.r + aside < f.vw - side) fit(x + w, f.vw - side, highest);
  else if (y + h + all.b - all.t < lowest) fit(side, f.vw - side, y + h);
};

/* ---------- what it hides ---------- */
// Three shapes on the screen: its front, the tray above that, which gets narrower toward the back, and what stands up in it. t and b are
// the upper and the lower edge, l and r the ends of the lower edge, lt and rt those of the upper one.
const outlineOf = (eye, f, { pose: p, to }) => {
  const at = (up, side, behind) => project(eye, p, up, side, behind), half = p.w / 2, top = p.h / 2;
  const t = at(top).y, l = at(top, -half).x, r = at(top, half).x;
  const back = top - p.drop, lip = at(top, 0, f.cell * STEP), cl = lip.x - to.cardW / 2, cr = lip.x + to.cardW / 2;
  return [
    { t, b: at(-top).y, l, r, lt: l, rt: r },
    { t: at(back, 0, p.deep).y, b: t, l, r, lt: at(back, -half, p.deep).x, rt: at(back, half, p.deep).x },
    { t: lip.y - to.cardH, b: lip.y, l: cl, r: cr, lt: cl, rt: cr },
  ];
};
// Is this point on the screen behind the open drawer? Or this thing, if it reaches w px to both sides and h px up and down.
export const covers = (d, x, y, w = 0, h = 0) => d.hides.some(({ t, b, l, r, lt, rt }) => {
  if (y + h <= t || y - h >= b) return false;
  const low = span(y + h, t, b); // the shapes are widest at their lower edge, so this is where the thing touches them first
  return x + w > mix(lt, l, low) && x - w < mix(rt, r, low);
});

// Whatever an open drawer covers goes out, or a corner of it would stick out. So does what only comes near its edge, because that looks cut off.
const NEAR = 6, outBy = d => smooth(span(d.k, 0, .45));
// How far something on drawer d has gone out, from 0 to 1.
export const goneBehind = (drawers, d, x, y, w, h) => {
  let gone = 0;
  if (!d.open) for (const o of drawers) if (o.k && o !== d && covers(o, x, y, w + NEAR, h + NEAR)) gone = Math.max(gone, outBy(o));
  return gone;
};
// The same for a label. If you are reading something, and that covers some of its paper but none of its words, only the paper goes, and the question can still be read.
export const labelBehind = (drawers, d) => {
  const x = d.x + d.lx, y = d.y - d.ly;
  let gone = 0, bare = false;
  if (!d.open) for (const o of drawers) {
    if (!o.k || o === d || !covers(o, x, y, d.lw / 2 + NEAR, d.lh / 2 + NEAR)) continue;
    if (o.calm && !covers(o, x, y, d.ink.w / 2 + NEAR, d.ink.h / 2 + NEAR)) bare ||= o.k > .2;
    else gone = Math.max(gone, outBy(o));
  }
  return { gone, bare };
};
