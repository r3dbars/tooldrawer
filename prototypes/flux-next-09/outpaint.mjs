import { formats } from "../../src/tools/image-composition.js";

function checkPixels({ width, height, data }) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
      data.length !== width * height * 4)
    throw Error("Expected one RGBA byte array matching the image dimensions.");
}

// A local preparation step. The caller may transfer both buffers to a worker.
// Keep a private 1:1 copy even if that worker changes every pixel or detaches the buffers.
export function extend(source, { width, height, x, y }) {
  if (!formats.some(([w, h]) => width === w && height === h))
    throw Error("Choose a supported image size.");
  checkPixels(source);
  const { width: w, height: h } = source;
  x ??= Math.floor((width - w) / 2);
  y ??= Math.floor((height - h) / 2);
  if (![x, y].every(Number.isSafeInteger) || x < 0 || y < 0 || x + w > width || y + h > height)
    throw Error("Choose a canvas and placement that fit the entire original.");
  if (w === width && h === height) throw Error("Choose a larger canvas to extend the image.");

  const original = new Uint8ClampedArray(source.data);
  const mask = new Uint8Array(width * height).fill(255);
  const reference = new Uint8ClampedArray(width * height * 4);
  function restore(data) {
    for (let row = 0; row < h; row++) {
      const start = row * w * 4;
      data.set(original.subarray(start, start + w * 4), ((y + row) * width + x) * 4);
    }
  }
  restore(reference);
  for (let row = y; row < y + h; row++) {
    const start = row * width + x;
    mask.fill(0, start, start + w);
  }

  const first = y * width + x;
  const edges = {
    left: { start: first, stride: width, step: -1, count: h, depth: w, margin: x },
    right: { start: first + w - 1, stride: width, step: 1, count: h, depth: w, margin: width - x - w },
    top: { start: first, stride: 1, step: -width, count: w, depth: h, margin: y },
    bottom: { start: first + (h - 1) * width, stride: 1, step: width, count: w, depth: h, margin: height - y - h },
  };

  function composite(candidate) {
    checkPixels(candidate);
    if (candidate.width !== width || candidate.height !== height)
      throw Error("The candidate must match the extended canvas.");
    const data = new Uint8ClampedArray(candidate.data);
    restore(data);
    // Reject an unfinished margin, even far away from the seam. Alpha inside
    // the original is independent of mask membership and stays untouched.
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        if (row >= y && row < y + h && col >= x && col < x + w) continue;
        if (data[(row * width + col) * 4 + 3] !== 255)
          throw Error("The extension contains unfilled pixels.");
      }
    }

    const seams = {};
    for (const [name, edge] of Object.entries(edges))
      if (edge.margin) seams[name] = inspect(data, edge);
    return { width, height, data, seams };
  }

  // Extend the sides first, then continue the top and bottom across the
  // corners too. Always estimate the lighting from the protected area alone.
  function fillEdges() {
    const data = new Uint8ClampedArray(width * height * 4);
    restore(data);
    for (const edge of [edges.left, edges.right]) fill(data, edge);
    for (const edge of [edges.top, edges.bottom]) fill(data, edge, x, width);
    return composite({ width, height, data });
  }
  return { width, height, x, y, reference, mask, composite, fillEdges };
}

// One median slope per channel along each side. Estimating each row
// separately can turn a small shadow near the edge into a long bright streak.
function fill(data, { start, stride, step, count, depth, margin }, before = 0, span = count) {
  if (!margin) return;
  const distance = Math.min(64, depth - 1);
  const differences = [[], [], []];
  for (let i = 0; i < count; i++) {
    const a = (start + i * stride) * 4, b = a - distance * step * 4;
    if (data[a + 3] !== 255)
      throw Error("Choose an opaque edge or supply a candidate with filled margins.");
    if (distance && data[b + 3] === 255)
      for (let c = 0; c < 3; c++) differences[c].push(data[a + c] - data[b + c]);
  }
  const slope = differences.map(values => {
    if (!values.length) return 0;
    values.sort((a, b) => a - b);
    const rate = values[Math.floor(values.length / 2)] / distance;
    return Math.abs(rate) <= 0.5 ? rate : 0;
  });
  for (let i = 0; i < span; i++) {
    const a = (start + (i - before) * stride) * 4;
    for (let j = 1; j <= margin; j++) {
      const p = a + j * step * 4;
      for (let c = 0; c < 3; c++)
        data[p + c] = data[a + c] + Math.min(32, Math.max(-32, j * slope[c]));
      data[p + 3] = 255;
    }
  }
}

// Maximum channel jump on black and white mattes. The margin is opaque.
function contrast(data, a, b) {
  const alpha = data[a + 3] / 255;
  let jump = 0;
  for (let c = 0; c < 3; c++) {
    const delta = data[a + c] * alpha - data[b + c];
    jump = Math.max(jump, Math.abs(delta), Math.abs(delta + 255 * (1 - alpha)));
  }
  return jump;
}

// Also sample a short distance either side. A diagonal that flattens
// abruptly at the join can have a perfect adjacent-pixel score.
function inspect(data, { start, stride, step, count, depth, margin }) {
  let sum = 0, peak = 0, peakOffset = 0, nearbyPeak = 0, nearbyOffset = 0;
  for (let i = 0; i < count; i++) {
    const a = (start + i * stride) * 4;
    const jump = contrast(data, a, a + step * 4);
    const nearby = contrast(data, a - Math.min(8, depth - 1) * step * 4, a + Math.min(8, margin) * step * 4);
    sum += jump;
    if (jump > peak) {
      peak = jump;
      peakOffset = i;
    }
    if (nearby > nearbyPeak) {
      nearbyPeak = nearby;
      nearbyOffset = i;
    }
  }
  return { count, mean: sum / count, peak, peakOffset, nearbyPeak, nearbyOffset };
}
