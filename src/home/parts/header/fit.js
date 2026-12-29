// Lays the tray out: how big a cell of the pattern is, which sheet of pictures fits the slots best, and where everything lies.
// The style sheet decides how many slots stand next to each other and whether a name stands under its tool or beside it. The rest is measured here.
import { SHEETS, use } from './sheet.js';

const WALL = 3, LIP = 2; // in cells: how thick a wall is, and the white edge of the bar
const LEAN = .027; // how much of the walls' sides you see, see tray.js

const px = (el, name) => parseFloat(getComputedStyle(el).getPropertyValue(name));

// A cell is a whole number of screen pixels, like on the stage, and never smaller than the page's own. On a wide screen the whole tray gets bigger ones.
// slot: how wide one is, with its wall. beside: what a tool has to itself when its name stands next to it, or 0. under: the height of a name with its air.
// room: how deep the tray may be. All in px.
const fit = ({ slot, rows, beside, under, room, page }) => {
  const dot = window.devicePixelRatio || 1, least = Math.max(1, Math.round(page * dot));
  const sized = (sheet, dots) => {
    const cell = dots / dot;
    if (beside) return { sheet, cell, up: 2, row: sheet.high + 2 };
    return { sheet, cell, up: sheet.up, row: sheet.high - sheet.up + Math.ceil(under / cell) + 2 * WALL };
  };
  const biggest = sheet => {
    const widest = beside ? beside / sheet.wide : slot / (sheet.wide + WALL + .4);
    for (let dots = Math.floor(widest * dot); dots >= least; dots--) {
      const size = sized(sheet, dots);
      if (rows * size.row * size.cell <= room) return size;
    }
  };
  // The finer pictures, unless the others get a good deal bigger. A window that is too low for both gets the small ones.
  const [fine, coarse] = SHEETS.map(biggest);
  if (fine && !(coarse && coarse.sheet.wide * coarse.cell > 1.2 * fine.sheet.wide * fine.cell)) return fine;
  return coarse ?? sized(SHEETS[1], least);
};

export const layOut = (hd, drawer, links) => {
  const set = (name, value) => hd.style.setProperty(name, value);
  set('--sink', '0px');
  const width = drawer.clientWidth, cols = px(hd, '--cols'), rows = links.length / cols, edge = px(drawer.querySelector('ul'), 'padding-left');
  // A name that starts far in stands beside its tool, and not under it.
  const indent = px(links[0], 'padding-left'), beside = indent > 40 ? indent : 0;
  // Two lines of a name, sometimes the small print, and a little air.
  const noted = getComputedStyle(drawer.querySelector('small')).display !== 'none', under = 2.26 * px(links[0], 'font-size') + (noted ? px(hd, '--note') : 0) + 10;
  // The open drawer should leave you about half of the window.
  const bar = hd.offsetHeight, room = innerHeight / 2 + 30 - bar - px(drawer, '--catalog-height');
  const { sheet, cell, up, row } = fit({ slot: (width - 2 * edge) / cols, rows, beside, under, room, page: px(document.documentElement, '--cell') });

  const across = Math.ceil(width / cell);
  use(hd, sheet);
  for (const [name, value] of Object.entries({ cell: cell + 'px', up, row, across })) set('--' + name, value);
  // Names and tools go in the middle of the floor you can see. A wall takes away some at the left of each slot, and its side some more.
  set('--sink', (WALL * cell + (width / 2 - edge) * LEAN * cols / (cols - 1)) / 2 + 'px');

  // First everything is read and then the tools are moved, or the browser would lay the page out eight times.
  const slots = links.map(a => ({ box: a.getBoundingClientRect(), top: a.offsetTop }));
  const size = {
    sheet, cell, cols, rows, bar, deep: drawer.getBoundingClientRect().height, // the last two in px
    wide: sheet.wide * cell, // a picture, in px
    scrolls: drawer.scrollHeight > drawer.clientHeight + 1, // in a very low window the tray is deeper than the room there is
    lamps: slots.map(({ box, top }) => ({ x: (box.left + box.width / 2) / cell, y: top / cell - 10 })), // where the lamp hangs over each slot, in cells
    // For tray.js, in cells.
    walls: { wide: across, high: row * rows, left: Math.round(edge / cell), right: Math.round((width - edge) / cell), cols, rows, wall: WALL, lip: LIP, lean: LEAN, eye: innerHeight / 2 / cell },
  };
  // A tool lies on the same grid of cells as the walls.
  slots.forEach(({ box }, i) => {
    const middle = box.left + (beside || box.width) / 2;
    links[i].querySelector('.tool').style.left = Math.round(middle / cell - sheet.wide / 2) * cell - box.left + 'px';
  });
  return size;
};
