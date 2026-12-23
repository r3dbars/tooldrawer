// A drawer anywhere between shut and open, and what the lens of the stage does with it.
//
// `eye` is that lens in this chapter's px: { x, y } is the middle of the screen, D is how far away the reader is. Whatever comes off the
// wall looks bigger, so on the stage a thing is smaller than what you see of it. That is what "before the lens" means.
//
// `d.pose` is what the stage draws. Everything in it is px before the lens, and y runs down:
//   x, y, z      the middle of the front. z is how far it has come toward the reader
//   rx           how far it is tipped, in radians
//   w, h         the front
//   deep, drop   the tray: from front to back, and how much lower its edge is than the edge of the front
//   side         the handle: how far it is to the right of the middle of the front
//   inset, lift  the handle: how far up it is from the lower edge of the front, and a correction to that while the drawer is ajar
//   gripSize     the handle: 1 is its size on the shut wall
//   lx, ly       the label: how far it is to the right of the middle of the front, and how far UP from it
//   labelSize    the label: the same as for the handle
//   open         0 while it is shut, 1 when it is open
//   shade        1 if its tray is darker than the others. It is part of the drawer and never changes
//   gone         how far its handle has gone out, 0 to 1, because another drawer is open in front of it. index.js fills this in
import { back, easeOut, mix, smooth, span } from '../../engine/ease.js';

// What stands up in a drawer stands this far behind its front, and the handle of an open one sticks out as far before it. In pixels of the
// pattern.
export const STEP = 4;

// Shut, slid out a little by `d.out`, or open by `d.k`. On the screen it goes in a straight line from its place to where it opens. It
// comes off the wall ahead of that, and tips a little too far before it settles.
export const poseOf = (eye, f, d) => {
  const p = d.pose, { to, out, k } = d;
  const go = smooth(k), near = easeOut(span(k, 0, .8), 2), ajar = out * 60 * f.u;
  p.z = mix(ajar, to.z, near);
  p.rx = mix(out * .24, to.rx, back(go, .9));
  p.open = Math.min(1, k * 5); // from here on the light stays on this one
  // Takes off again what the lens is going to add: always from its place, and from its size as soon as it opens.
  const flat = 1 - p.z / eye.D, size = d.ajar ? flat : mix(1, flat, p.open);
  p.x = eye.x + (mix(d.x, to.x, go) - eye.x) * flat;
  p.y = eye.y + (mix(d.y + out * 2, to.y, go) - eye.y) * flat;
  p.w = mix(d.w, to.w, go) * size;
  p.h = mix(d.h, to.h / Math.cos(to.rx), go) * size;
  p.deep = mix(ajar, to.deep, go);
  p.drop = mix(f.cell * 2, to.drop, go);
  // On an open drawer the handle and the label are in the middle, wherever they were.
  p.side = mix(d.side, 0, go);
  p.inset = mix(d.inset, to.inset, go);
  p.lift = mix(d.lift, 0, go);
  p.gripSize = mix(d.gripSize, 1, go);
  p.lx = mix(d.lx, 0, go);
  p.ly = mix(d.ly, to.ly, go);
  p.labelSize = mix(1, to.labelSize, go);
};

// Where a point on a drawer ends up on the screen: `up` px above the middle of its front, `side` px to the right of it and `behind` px into
// the drawer, all before the lens. `k` is how much bigger the lens makes it.
export const project = (eye, p, up, side = 0, behind = 0) => {
  const sin = Math.sin(p.rx), cos = Math.cos(p.rx);
  const k = eye.D / (eye.D - p.z - up * sin + behind * cos);
  return { x: eye.x + (p.x + side - eye.x) * k, y: eye.y + (p.y - up * cos - behind * sin - eye.y) * k, k };
};

// The other way round, for a thing that stands on the stage itself: where it has to be, `z` px off the wall, so that you see it at x, y on the
// screen. On the stage y runs up. `k` is again how much bigger the lens makes it.
export const stand = (eye, x, y, z) => {
  const k = eye.D / (eye.D - z);
  return { x: eye.x + (x - eye.x) / k, y: -eye.y - (y - eye.y) / k, z, k };
};
