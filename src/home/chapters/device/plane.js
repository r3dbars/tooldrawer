// A flat picture seen at an angle: where its points are in the window, and which point of it lies under the pointer.

// The transform that puts the unit square (0,0 top left, 1,1 bottom right) onto four corners, given in the order round the square.
// It comes back as [a, b, c, d, e, f, g, h]: x = (a u + b v + c) / (g u + h v + 1), and y the same with d, e and f.
export const onto = (x0, y0, x1, y1, x2, y2, x3, y3) => {
  const ax = x1 - x2, bx = x3 - x2, sx = x0 - x1 + x2 - x3;
  const ay = y1 - y2, by = y3 - y2, sy = y0 - y1 + y2 - y3;
  const det = ax * by - bx * ay || 1e-6, g = (sx * by - bx * sy) / det, h = (ax * sy - sx * ay) / det;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
};

// Where a point of the square ends up.
export const put = ([a, b, c, d, e, f, g, h], u, v) => {
  const w = g * u + h * v + 1;
  return [(a * u + b * v + c) / w, (d * u + e * v + f) / w];
};

// The other way round: which point of the square lies under (x, y). Beside the square it goes on below 0 and above 1.
export const under = ([a, b, c, d, e, f, g, h], x, y) => {
  const p = a - g * x, q = b - h * x, r = d - g * y, s = e - h * y, det = p * s - q * r || 1e-6;
  return [((x - c) * s - q * (y - f)) / det, (p * (y - f) - (x - c) * r) / det];
};
