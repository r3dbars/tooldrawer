// The camera. It starts so close to the photo that the photo is all there is, and backs away until the machine stands in its pool of light.
import { clamp, glide, mix, smooth, span } from './small.js';

const AWAY = [.05, .41]; // the part of the scroll in which the camera moves
const TURN = .22; // how far along it is when the machine begins to turn to its best side
const AIR = 8; // px between the pool of light and the words under it
const HEAD = [138, 110]; // px that stay free at the top, for the header and for the tool on its way into the machine. The second one is for a phone
const CLOSE = 1.04; // the photo starts at least this much bigger than the window

// How far the middle of the photo is from the middle of the window, in px, along one side of it. `middle` is the place in the photo that we want to look at,
// 0 to 1. `first` is how long the photo is at the start, `now` how long it is now, `seen` how much of that there is room for.
// The photo always reaches both ends of the window. It drifts to the middle while it shrinks, and is there when its edges come into the window.
const aside = (middle, first, now, seen) => {
  const spare = now - seen, all = first - seen;
  if (spare <= 0 || all <= 0) return 0;
  return clamp((.5 - middle) * first, -all / 2, all / 2) * (spare / all) * smooth(spare / all);
};

// How high the middle of the glass is in the end, in px from the top. The pool of light ends at `foot`, and the machine stands in it.
const resting = ({ m, pool, pitch, yaw }, size, foot, tall, lens) => {
  const radius = pool.radius * size, sin = Math.sin(pitch), cos = Math.cos(pitch), back = m.back * Math.cos(yaw);
  // The front of the pool is closer to the reader than the glass, so it looks lower than it is.
  const closer = radius * cos - size * (m.rise * sin - back * cos);
  const floor = tall / 2 + (foot - tall / 2) * (1 - closer / lens) - radius * sin;
  return floor - size * (m.rise * cos + back * sin);
};

// Every frame it puts the machine in its place and says where that is.
export const makeCamera = (S, text) => {
  const at = {
    k: 0, // how far the camera has come, 0 to 1
    turn: 0, // how far the machine has turned to its best side, 0 to 1
    size: 1, end: 1, // the size of one of the machine's units in px, now and in the end
    over: 1, // how much bigger than the window the photo is: from 1 up it covers all of it
    most: 1, // the same at the start, when it is at its biggest
    x: 0, y: 0, // where the middle of the glass is, in px from the top left of the window
    hold: 0, // how much of the window is still under the page that came before, in px
  };

  return (f, it) => {
    // The toolbar of a phone's browser comes and goes. The photo has to fill the window without it.
    const { m } = it, { vw } = f, tall = Math.max(f.vh, S.ch || 0), [left, top, right, bottom] = it.view;
    // The words are under the machine, or next to it on a phone that lies on its side.
    const words = f.box(text), beside = words.x > vw * .4, foot = beside ? tall * .93 : words.y - AIR - .8 * f.v;
    // As big as it can be with all of `view` in the window. If the window has another shape than that, there is more of the photo to see.
    const fits = Math.max(vw / m.w, tall / m.h), first = Math.max(fits * CLOSE, Math.min(vw / (m.w * (right - left)), tall / (m.h * (bottom - top))));
    // In a low window it ends up smaller, or its upper edge would be under the header.
    const full = it.end * f.v, high = foot - resting(it, full, foot, tall, S.D) + full * (m.h * .53 + 15), end = full * Math.min(1, (foot - HEAD[+f.phone]) / high);
    at.k = glide(span(f.s, ...AWAY));
    at.turn = smooth(span(at.k, TURN, 1));
    // The size changes by ratio, so every bit of scrolling shrinks the picture by the same share.
    const size = first * (end / first) ** at.k;
    at.size = size;
    at.end = end;
    at.over = size / fits;
    at.most = first / fits;

    const x = vw / 2 + aside((left + right) / 2, first * m.w, size * m.w, vw), y = tall / 2 + aside((top + bottom) / 2, first * m.h, size * m.h, tall);
    at.x = mix(x, beside ? words.x / 2 : vw / 2, smooth(at.k));
    at.y = mix(y, resting(it, end, foot, tall, S.D), smooth(at.k));

    // The chapter arrives like a black page that is lifted off the photo: the photo stands still in the window while the edge of the page moves up over it.
    at.hold = f.still ? 0 : Math.max(0, f.y0 - S.scroll);
    // (x, y) is the middle of the glass, and the machine turns around the middle of the floor under it.
    const rx = mix(m.facing, it.pitch, at.turn), ry = it.yaw * at.turn, back = m.back * Math.cos(ry);
    const up = m.rise * Math.cos(rx) + back * Math.sin(rx), near = m.rise * Math.sin(rx) - back * Math.cos(rx);
    it.set.scale.setScalar(size);
    it.set.rotation.set(rx + f.lean * .05 * at.turn, ry, 0);
    it.set.position.set(at.x, at.hold - at.y - size * up, -size * near);
    return at;
  };
};
