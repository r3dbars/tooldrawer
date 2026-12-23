// Paints the drawer behind the header's bar: low orange walls round black slots, seen from straight above, the white edge of the bar in
// front of them, and the pull. It is painted here and not on the stage, because it has to work without 3D too. All lengths are in cells.
import { clamp, damp, smooth, span } from '../../engine/ease.js';
import { cool, paper, threshold, warm } from './ink.js';

const DARK = 15; // the back of the tray is under the edge of the window: that many cells of it come out of the dark

// What you see along one direction: 0 on top of a wall, 1 on the floor, in between on the side of a wall, and which way that side faces.
// `eye` is where you look from. `lean` is how far your line of sight moves on its way down to the floor, for every cell away from the eye.
const profile = (count, walls, eye, lean) => Array.from({ length: count }, (_, i) => {
  const at = i + .5, shift = (at - eye) * lean;
  for (const [a, b] of walls) {
    if (at >= a && at < b) return { deep: 0, faces: 0 };
    if (shift < 0 && at >= b && at + shift < b) return { deep: (b - at) / shift, faces: 1 };
    if (shift > 0 && at < a && at + shift > a) return { deep: (a - at) / shift, faces: -1 };
  }
  return { deep: 1, faces: 0 };
});

// The walls and the edge of the bar, for one size. The tray runs from `left` to `right`, with `rows` rows of `cols` slots.
export const makeTray = (walls, front, { wide, high, left, right, cols, rows, wall, lip, eye, lean }) => {
  const step = (right - left - wall) / cols, line = i => Math.round(left + i * step), foot = i => Math.round(high * (i + 1) / rows);
  const across = profile(wide, Array.from({ length: cols + 1 }, (_, i) => [line(i), line(i) + wall]), wide / 2, lean);
  const down = profile(high, Array.from({ length: rows }, (_, i) => [foot(i) - wall, foot(i)]), eye, lean); // the last one is behind the bar
  // Only the walls are painted. The floor is the black behind them.
  const cells = [];
  for (let y = 0; y < high; y++) {
    for (let x = Math.max(0, left); x < Math.min(wide, right); x++) {
      const a = across[x], b = down[y], side = a.deep < b.deep ? a : b;
      if (side.deep < 1) cells.push({ x, y, i: y * wide + x, t: threshold(x, y), sideways: side === a, out: smooth(span(y, -2, DARK)), ...side });
    }
  }

  // One small lamp over the left third, so most of the tray falls off into dots. It goes to the tool you point at.
  // A tray with one row has it above the edge of the window. A deep one has it hanging inside and lower, or the last rows would be brown.
  const deep = rows > 1, height = deep ? 70 : clamp(wide * .2, 55, 100);
  const home = { x: left + (right - left) * .3, y: deep ? high * .25 : -10 }, lamp = { ...home };
  const near = (dx, dy) => (height * height / (dx * dx + dy * dy + height * height)) ** .7;
  let to = home;

  const tray = paper(walls, wide, high), edge = paper(front, wide, lip);
  const shine = () => {
    for (const c of cells) {
      const dx = lamp.x - c.x, dy = lamp.y - c.y, k = near(dx, dy), top = .13 + .74 * k;
      // Sides that look away from the lamp are dark, and darker further down.
      const side = top * (.45 + .6 * clamp((c.sideways ? dx : dy) * c.faces / height * k)) * (1 - .4 * c.deep);
      tray.out[c.i] = warm((c.deep ? side : top) * c.out, c.t);
    }
    for (let y = 0; y < lip; y++) for (let x = 0; x < wide; x++) edge.out[y * wide + x] = cool(.72 + .4 * near(lamp.x - x, height), threshold(x, y));
    tray.show();
    edge.show();
  };
  shine();

  return {
    // Sends the lamp to a place, or back to where it hangs.
    aim(place = home) { to = place; },
    // Returns whether the lamp still moves.
    step(dt) {
      if (Math.abs(to.x - lamp.x) + Math.abs(to.y - lamp.y) < 1) return false;
      lamp.x = damp(lamp.x, to.x, 7, dt);
      lamp.y = damp(lamp.y, to.y, 7, dt);
      shine();
      return true;
    },
  };
};

// The pull: a round bar, lit from above and from the left. As big as #grab in style.css.
export const paintPull = (canvas, wide = 40, high = 6) => {
  const { out, show } = paper(canvas, wide, high);
  for (let y = 0; y < high; y++) {
    for (let x = 0; x < wide; x++) {
      const n = (y + .5) / high * 2 - 1, end = Math.max(0, high / 2 - Math.min(x + .5, wide - x - .5)) / (high / 2);
      out[y * wide + x] = n * n + end * end > 1.05 ? 0 : warm(.76 - .3 * n - .3 * x / wide, threshold(x, y));
    }
  }
  show();
};
