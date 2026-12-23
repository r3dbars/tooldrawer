// The shut wall: where every drawer hangs.
//
// index.js lists what it knows about a drawer. This file adds the following, in px on the screen, with y running down:
//   on              does it have a place on a screen of this shape
//   col, row, many  that place, counted from 0, and how many columns it takes
//   turn            0 for the first drawer, 1 for the last
//   x, y, w, h      its front: the middle, and the size
//   side, inset     its handle: how far it is to the right of the middle of the front, and how far up from the lower edge
//   lift, gripSize  its handle: a correction to that, and its size, for the drawer that is always ajar
//   lw, lh          its label: the size
//   lx, ly          its label: how far it is to the right of the middle of the front, and how far UP from it
//   to, hides       where it opens, and what it hides there. See open.js
import { clamp } from '../../engine/ease.js';
import { headerOf, openAt } from './open.js';
import { poseOf, project } from './pose.js';

// On a screen lower than this there is no room for a wall, for example on a phone on its side. style.css draws the same line, and shows the
// plain list. The browser may also take the graphics away, at any moment. Then the page gets the class `flat`, and it is a list as well.
const tooLow = matchMedia('(max-height:519px)'), page = document.documentElement.classList;
export const hasWall = () => !tooLow.matches && !page.contains('flat');

// One pixel more if that is what it takes to hang exactly in the middle of something `other` pixels wide.
const centred = (k, other) => k + (k + other) % 2;

// Six drawers across and four down, or two across and seven down on a tall screen. Everything in the grid counts pixels of the pattern,
// `n` px each, so every edge the stage draws is a clean line.
export const gridOf = f => {
  const n = f.cell, { v, tall } = f, cols = tall ? 2 : 6, rows = tall ? 7 : 4;
  const across = Math.floor(f.vw / n), down = Math.floor(f.vh / n), top = Math.ceil(headerOf(f) / n);
  const gap = Math.max(3, Math.round(Math.min(10, (f.vh - 300) * .02) / n));
  const w = Math.floor((across - gap * cols) / cols), left = Math.floor((across - w * cols - gap * (cols - 1)) / 2);
  const room = down - top - gap * (rows - 1) - 1, h = Math.floor(room / (tall ? rows + .3 : rows));
  const head = tall ? room - h * (rows - 1) : h; // the first row, because the headline needs more room on a phone
  const grip = { w: centred(Math.round((tall ? 19 : 5.2) * v / n), w), h: Math.round(clamp((tall ? 3.3 : 1.04) * v, 10, 24) / n) };
  const foot = Math.round(h * (tall ? .13 : .15)); // below the handle
  // There is blue on both sides of a label, or a phone shows a list of buttons. But a question has to fit on two lines.
  const wide = tall ? Math.max(w * .79, 134 / n) : Math.min(w * .92, Math.max(w * .78, 176 / n));
  const label = { w: centred(Math.round(wide), w), h: Math.round(clamp((tall ? 12 : 4.17) * v, 42, 96) / n), most: h - foot - grip.h - 4 };
  const dot = w < 168 ? 1 : 2; // one pixel of Justin. With both hands on its edge he needs a drawer that is 84 of them wide
  return { n, cols, rows, gap, w, h, head, top, left, grip, foot, label, dot };
};

// Gives every drawer its place on the wall, and the place where it opens. `gutter` is where the page's text starts.
export const hang = (eye, f, grid, drawers, gutter) => {
  const { n, gap, grip, foot, label } = grid, title = drawers.find(d => d.title);
  for (const d of drawers) {
    const seat = f.tall ? d.seat.tall : d.seat.wide;
    d.on = !!seat;
    d.el.hidden = !seat;
    if (!seat) continue;

    const [col, row, many = 1] = seat, wide = grid.w * many + gap * (many - 1), high = row ? grid.h : grid.head;
    d.col = col;
    d.row = row;
    d.many = many;
    d.turn = (row * grid.cols + col) / (grid.rows * grid.cols - 1);
    d.w = wide * n;
    d.h = high * n;
    d.x = (grid.left + col * (grid.w + gap) + wide / 2) * n;
    d.y = (grid.top + (row ? grid.head + gap + (row - 1) * (grid.h + gap) : 0) + high / 2) * n;

    const size = d.title ? f.box(d.label) : { w: label.w * n, h: label.h * n }, above = high - foot - grip.h; // the room above the handle
    d.lw = size.w;
    d.lh = size.h;
    d.lx = d.title && !f.tall ? toGutter(d, gutter, f.box(d.words).x, n) : 0;
    d.ly = d.h / 2 - Math.max(1, Math.floor((above - size.h / n) / 2)) * n - size.h / 2;

    d.side = d.lx + ((wide - grip.w) % 2 ? n / 2 : 0);
    d.inset = (foot + grip.h / 2) * n;
    d.lift = 0;
    d.gripSize = 1;
  }
  for (const d of drawers) {
    if (!d.on) continue;
    openAt(eye, f, grid, d, title);
    if (d.ajar) settle(eye, f, d, n * 2);
  }
};

// The headline starts where the logo starts, if there is room for that. `indent` is how far into the label the words begin.
const toGutter = (d, gutter, indent, n) => {
  const wish = gutter - indent - (d.x - d.lw / 2), room = (d.w - d.lw) / 2 - 2 * n;
  return Math.floor(Math.min(wish, room) / n) * n;
};

// The handle of a drawer that is always ajar hangs a little lower than its neighbours. By whole pixels, and no wider than they are although
// it is nearer, or it gets ragged ends.
const settle = (eye, f, d, lower) => {
  const p = d.pose;
  d.out = d.ajar;
  d.k = 0;
  poseOf(eye, f, d);
  const at = project(eye, p, p.inset - p.h / 2);
  d.side += (d.x - at.x) / at.k;
  d.lift = (at.y - (d.y + d.h / 2 - d.inset + lower)) / at.k / Math.cos(p.rx);
  d.gripSize = 1 / at.k;
};

// Is this point on the front of a shut drawer? `slack` is how much of the gap around it counts too.
export const holds = (d, x, y, slack) => d.on && Math.abs(x - d.x) <= d.w / 2 + slack && Math.abs(y - d.y) <= d.h / 2 + slack;
