// Reads the finished cutout and finds the shapes in it: the headphones, their metal parts, and the lines round them.
// Nothing here is drawn by hand, it all comes from the picture the tool made.
//
// If you change the picture, measure these again: NECK, the metal rule and the two starting points in this file; hook, low, lift, rest and way
// in posters.js; and in style.css how far above the line .hang starts, so that the band touches the letters.
//
// Places are in photo units: 0 to 1, x to the right, y down.
import { decoded } from '../../parts/decoded.js';

export const N = 412;                                     // the mask is read at this size, which is still finer than the pattern on screen
// The narrow place between the cups. The scissors go straight across it, from cup to cup.
export const NECK = { y: .777, from: .395, to: .505 };

const place = (x, y) => Math.floor(y * N) * N + Math.floor(x * N);

// How many of the 25 pixels round one pixel are part of a shape.
const around = (shape, i) => {
  let n = 0;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) n += shape[i + y * N + x] ?? 0;
  return n;
};

// Everything that can be reached from one pixel without leaving what `inside` allows.
const flood = (start, inside) => {
  const found = new Uint8Array(N * N), todo = [];
  const go = i => { if (!found[i] && inside(i)) { found[i] = 1; todo.push(i); } };
  go(start);
  while (todo.length) {
    const i = todo.pop(), x = i % N;
    if (x > 0) go(i - 1);
    if (x < N - 1) go(i + 1);
    if (i >= N) go(i - N);
    if (i < N * (N - 1)) go(i + N);
  }
  return found;
};

// Walks once round a shape along the edges of its pixels, clockwise from the top, keeping the shape on its right.
const STEPS = [[1, 0], [0, 1], [-1, 0], [0, -1]];         // the four ways to go: right, down, left, up
const LEFT = [[0, -1], [0, 0], [-1, 0], [-1, -1]];        // for each of them, the pixel ahead on the left
const RIGHT = [[0, 0], [-1, 0], [-1, -1], [0, -1]];       // and the one ahead on the right
const walk = shape => {
  const on = (x, y) => x >= 0 && y >= 0 && x < N && y < N && shape[y * N + x];
  const first = shape.indexOf(1), points = [];
  let x = first % N, y = Math.floor(first / N), way = 0;
  const startX = x, startY = y;
  do {
    if (on(x + LEFT[way][0], y + LEFT[way][1])) way = (way + 3) % 4;
    else if (!on(x + RIGHT[way][0], y + RIGHT[way][1])) way = (way + 1) % 4;
    x += STEPS[way][0];
    y += STEPS[way][1];
    points.push([x / N, y / N]);
  } while (x !== startX || y !== startY);
  return points;
};

// Takes the staircase out of a closed line: every point moves to the middle of its nine nearest.
const soften = points => points.map((_, i) => {
  let x = 0, y = 0;
  for (let k = -4; k <= 4; k++) { const p = points[(i + k + points.length) % points.length]; x += p[0]; y += p[1]; }
  return [x / 9, y / 9];
});
const lineRound = shape => soften(soften(walk(shape)));

const pixelsOf = async img => {
  // The browser makes the picture small on a thread of its own, so nothing on the page stops for it.
  await decoded(img);
  const small = await createImageBitmap(img, { resizeWidth: N, resizeHeight: N, resizeQuality: 'high' });
  const board = document.createElement('canvas');
  board.width = board.height = N;
  const ink = board.getContext('2d', { willReadFrequently: true });
  ink.drawImage(small, 0, 0, N, N);
  return ink.getImageData(0, 0, N, N).data;
};

// thing: the headphones. metal: the parts of them that are not orange. round: once round the outside. inside: once round the space under the band.
export const readPicture = async img => {
  const px = await pixelsOf(img);
  const thing = flood(place(.5, .1), i => px[i * 4 + 3] > 127);
  // Some browsers don't let a page read a picture and hand out white or noise instead. The headphones cover .295 of it.
  const share = thing.reduce((sum, on) => sum + on, 0) / thing.length;
  if (share < .2 || share > .4) throw new Error('this browser hides the pixels of a picture');

  // Metal is where blue is nearly as strong as red. All of it is below the band, and a pixel counts if most of the pixels round it do.
  const orange = i => 1 - px[i * 4 + 2] / Math.max(1, px[i * 4]);
  const pale = thing.map((on, i) => +(on && i > place(0, .34) && orange(i) < .7));
  const metal = pale.map((_, i) => +(thing[i] && around(pale, i) * 2 > around(thing, i)));

  const closed = thing.slice();
  for (let x = NECK.from; x <= NECK.to; x += 1 / N) for (const row of [-1, 0, 1]) closed[place(x, NECK.y) + row * N] = 1;
  return { thing, metal, round: lineRound(closed), inside: lineRound(flood(place(.5, .3), i => !closed[i])) };
};

// Is this place on the thing we keep, or no further from it than `slack`?
export const isOn = ({ thing }, x, y, slack = 0) => {
  const at = (x, y) => x >= 0 && y >= 0 && x < 1 && y < 1 && thing[place(x, y)] === 1;
  if (at(x, y)) return true;
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    if (at(x + Math.cos(a) * slack, y + Math.sin(a) * slack)) return true;
  }
  return false;
};
