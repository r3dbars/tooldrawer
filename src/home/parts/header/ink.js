// The stage's colours and its pattern, for pictures that are painted cell by cell: the walls and the pull of the tray, and the words and
// photos in the pictures of the tools. The same numbers as DITHER in engine/stage.js.
import { mix } from '../../engine/ease.js';
import { PALETTE } from '../../engine/stage.js';

// A colour the way a canvas keeps it: solid, then blue, green and red.
const ink = ([r, g, b]) => (255 << 24 | Math.round(b) << 16 | Math.round(g) << 8 | Math.round(r)) >>> 0;
const [, deep, blue, hot, pale, white] = PALETTE.map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
export const BLACK = ink([5, 5, 6]), DEEP = ink(deep), BLUE = ink(blue), HOT = ink(hot), PALE = ink(pale), WHITE = ink(white);
const BURNT = ink(hot.map(v => v * .42)), PEACH = ink(hot.map(v => mix(v, 255, .62))); // orange in the shade, and in full light

// How bright it has to be before the cell at (x, y) lights up, from 0 to 1. It repeats every 8 cells.
const b2 = (x, y) => { const v = Math.floor(x) / 2 + Math.floor(y) * Math.floor(y) * .75; return v - Math.floor(v); };
const PATTERN = Array.from({ length: 64 }, (_, i) => {
  const x = i % 8, y = i >> 3;
  return b2(x / 4, y / 4) * .0625 + b2(x / 2, y / 2) * .25 + b2(x, y) + .008;
});
export const threshold = (x, y) => PATTERN[(y & 7) * 8 + (x & 7)];

// The colour for brightness l where the pattern has the threshold t. Warm things go from black over burnt and orange to peach.
export const warm = (l, t) => {
  if (l > .72) return (l - .72) / .3 > t ? PEACH : HOT;
  if (l > .2) return (l - .2) / .22 > t ? HOT : BURNT;
  return l / .2 > t ? BURNT : BLACK;
};
// White things go from black over two blues and a pale one to white.
export const cool = (l, t) => {
  if (l > .75) return (l - .75) / .2 > t ? WHITE : PALE;
  if (l > .48) return (l - .48) / .27 > t ? PALE : BLUE;
  if (l > .22) return (l - .22) / .26 > t ? BLUE : DEEP;
  return l / .22 > t ? DEEP : BLACK;
};

// A canvas with one pixel per cell. Fill `out`, then show().
export const paper = (canvas, wide, high) => {
  canvas.width = wide;
  canvas.height = high;
  const g = canvas.getContext('2d'), px = g.createImageData(wide, high);
  return { out: new Uint32Array(px.data.buffer), show: () => g.putImageData(px, 0, 0) };
};
