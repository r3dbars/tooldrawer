// Where the scissors go, and what the photo has to know about it. Places are in photo units: 0 to 1, x to the right, y down.
import { clamp, mix } from '../../engine/ease.js';
import { N, NECK, isOn } from './outline.js';

const STEP = 1 / 824;                                     // the distance between two points of the path: half a mask pixel
const BLADE = 52;                                         // the length of a blade in such steps, about
const REACH = 5;                                          // how far from the cut the photo knows about it, in mask pixels: just more than the cut is wide
export const OPENS = .14;                                 // how far behind the scissors the cut has opened all the way

// The same line with points at even distances.
const even = points => {
  const out = [points[0]];
  let left = STEP;
  for (let i = 1; i < points.length; i++) {
    let [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    let d = Math.hypot(bx - ax, by - ay);
    while (d >= left) {
      ax = mix(ax, bx, left / d);
      ay = mix(ay, by, left / d);
      out.push([ax, ay]);
      d -= left;
      left = STEP;
    }
    left -= d;
  }
  return out;
};

// Which way the path is heading at every point. It is averaged over the length of a blade, so the scissors turn like something with weight,
// and it goes on counting past a full turn, so they never spin back.
const headings = points => {
  const last = points.length - 1, turn = 2 * Math.PI;
  const angles = points.map((_, i) => {
    const a = points[Math.max(0, i - BLADE)], b = points[Math.min(last, i + BLADE)];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  for (let i = 1; i <= last; i++) angles[i] -= Math.round((angles[i] - angles[i - 1]) / turn) * turn;
  return angles;
};

// In from the edge of the photo along a curve, then once round. `way` has three points: the cut starts at `from`, bends toward `bend`, and meets
// the outline where that is nearest to `join`.
export const makePath = (round, { from, bend, join }) => {
  const far = ([x, y]) => Math.hypot(x - join[0], y - join[1]);
  const near = round.reduce((best, p, i) => far(p) < far(round[best]) ? i : best, 0);
  const loop = [...round.slice(near), ...round.slice(0, near + 1)], curve = [];
  for (let i = 0; i < 60; i++) {
    const t = i / 60, on = k => mix(mix(from[k], bend[k], t), mix(bend[k], loop[0][k], t), t);
    curve.push([on(0), on(1)]);
  }
  const points = even([...curve, ...loop]), angles = headings(points), last = points.length - 1;
  return {
    points,
    length: last * STEP,
    // Writes the place `d` along the path into `out`: x, y and heading.
    at: (d, out) => {
      const q = clamp(d / STEP, 0, last), i = Math.min(last - 1, Math.floor(q)), k = q - i;
      out.x = mix(points[i][0], points[i + 1][0], k);
      out.y = mix(points[i][1], points[i + 1][1], k);
      out.angle = mix(angles[i], angles[i + 1], k);
      return out;
    },
  };
};

// What the shader needs to know about every pixel of the photo, four numbers each:
// is it the thing we keep, is it metal, how far along the path is the nearest cut, and how far away is that cut.
export const makeMarks = ({ thing, metal, inside }, path) => {
  const marks = new Float32Array(N * N * 4);
  const put = (x, y) => ((N - 1 - y) * N + x) * 4;        // textures start at the bottom
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const o = put(x, y);
    marks[o] = thing[y * N + x];
    marks[o + 1] = metal[y * N + x];
    marks[o + 3] = 1;
  }

  // Nothing is cut across the neck. The background is all one piece, and what lies under the band hangs on to the rest of it there.
  const onNeck = ([x, y]) => Math.abs(y - NECK.y) < .015 && x > NECK.from && x < NECK.to && !isOn({ thing }, x, y, 3 / N);
  const cut = (point, along) => {
    if (onNeck(point)) return;
    const cx = point[0] * N, cy = point[1] * N, right = Math.min(N - 1, cx + REACH), low = Math.min(N - 1, cy + REACH);
    for (let y = Math.max(0, Math.floor(cy - REACH)); y <= low; y++) for (let x = Math.max(0, Math.floor(cx - REACH)); x <= right; x++) {
      const o = put(x, y), d = Math.hypot(x + .5 - cx, y + .5 - cy) / N;
      if (d < marks[o + 3]) { marks[o + 3] = d; marks[o + 2] = along; }
    }
  };
  path.points.forEach((p, n) => { if (n % 2 === 0) cut(p, n * STEP); });      // two steps are one pixel, so every other point is plenty

  // The scissors don't fit under the band. From the moment the blades pass the neck the cut runs on by itself there: up both sides, twice as fast as they go,
  // until the two ends meet at the top.
  const from = inside.findIndex(onNeck), to = inside.findLastIndex(onNeck), side = Math.max(from, inside.length - to) / N / 2;
  const start = path.points.findIndex(onNeck) * STEP;
  inside.forEach((p, i) => cut(p, start + side * (1 - (i < from ? i / from : 1 - (i - to) / (inside.length - to)))));
  // end: how far the cut has to get until it is open everywhere. That is further than the scissors go.
  return { marks, size: N, end: Math.max(path.length, start + side) + OPENS };
};
