// Serialized into the browser worker and also run directly by the local CLI.
// Both functions must stay self-contained: no imports or outside variables.

// The compact 4x model (Real-ESRGAN general v3) enlarges RGB. Each input
// pixel's 4x4 block of model output is area-averaged into a 3x3 block, so the
// result is 3x with pixel corners aligned like a canvas resize.
// Returns RGB bytes, 3 per pixel, of a 3x image. The caller adds alpha.
//
// Tiles have a fixed size and overlap by the network's whole receptive radius
// (34 convolutions of 3x3), so each output pixel sees the same input as in one
// whole-image pass: tile edges leave no seams. A tile at the image border is
// moved inward instead of padded, so the model's own zero padding sees the
// real border, as it would for the whole image.
export async function enhanceTiles({ width, height, rgb }, ort, session, progress, tile = 512) {
  const halo = 34, n = width * height;
  // Planar RGB in 0..1. Fully transparent pixels take the mean color of their
  // visible neighbors, layer by layer, so hidden black does not bleed into
  // edges. Past the receptive radius a hidden color cannot reach a visible pixel.
  const plane = new Float32Array(3 * n), known = new Uint8Array(n);
  let frontier = [];
  for (let i = 0; i < n; i++) {
    if (rgb[4 * i + 3] === 0) continue;
    known[i] = 1;
    for (let c = 0; c < 3; c++) plane[c * n + i] = rgb[4 * i + c] / 255;
  }
  for (let i = 0; i < n; i++) {
    if (known[i]) continue;
    const x = i % width, y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const u = x + dx, v = y + dy;
        if (u >= 0 && v >= 0 && u < width && v < height && known[v * width + u] === 1) { frontier.push(i); dy = dx = 2; }
      }
  }
  for (let layer = 0; layer <= halo && frontier.length; layer++) {
    const sums = new Float64Array(3 * frontier.length);
    for (let f = 0; f < frontier.length; f++) {
      const i = frontier[f], x = i % width, y = (i - x) / width;
      let count = 0;
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const j = v * width + u;
          if (known[j] !== 1) continue;
          count++;
          for (let c = 0; c < 3; c++) sums[3 * f + c] += plane[c * n + j];
        }
      for (let c = 0; c < 3; c++) plane[c * n + i] = sums[3 * f + c] / count;
    }
    const next = [];
    for (const i of frontier) known[i] = 1;
    for (const i of frontier) {
      const x = i % width, y = (i - x) / width;
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const j = v * width + u;
          if (!known[j]) { known[j] = 2; next.push(j); }
        }
    }
    frontier = next;
  }
  // Tiles along one axis: [core start, core end, input start, input length].
  // Split the axis evenly into cores of at most `tile` pixels, so little work
  // repeats, and give every tile on the axis the same length.
  const spans = (size) => {
    const step = Math.ceil(size / Math.ceil(size / tile)), length = Math.min(size, step + 2 * halo), list = [];
    for (let core = 0; core < size; core += step)
      list.push([core, Math.min(core + step, size), Math.min(Math.max(core - halo, 0), size - length), length]);
    return list;
  };
  const rows = spans(height), cols = spans(width), W = 3 * width;
  const result = new Uint8ClampedArray(9 * n * 3);
  // Area weights from four model pixels to three output pixels.
  const weight = [[0.75, 0.25, 0, 0], [0, 0.5, 0.5, 0], [0, 0, 0.25, 0.75]];
  const block = new Float64Array(12);
  let done = 0;
  for (const [y0, y1, sy, h] of rows) {
    for (const [x0, x1, sx, w] of cols) {
      progress(++done, rows.length * cols.length);
      const input = new Float32Array(3 * w * h);
      for (let c = 0; c < 3; c++)
        for (let j = 0; j < h; j++)
          input.set(plane.subarray(c * n + (sy + j) * width + sx, c * n + (sy + j) * width + sx + w), (c * h + j) * w);
      const { output } = await session.run({ input: new ort.Tensor("float32", input, [1, 3, h, w]) });
      const data = output.data, ow = 4 * w, oh = 4 * h;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const top = 4 * (y - sy), left = 4 * (x - sx);
          for (let c = 0; c < 3; c++) {
            const base = c * oh * ow;
            // Columns first: three rows of four, then three by three.
            for (let i = 0; i < 4; i++) {
              const row = base + (top + i) * ow + left;
              // Clamp first: the model overshoots past 0 and 1 at sharp edges.
              const p0 = Math.min(1, Math.max(0, data[row])), p1 = Math.min(1, Math.max(0, data[row + 1]));
              const p2 = Math.min(1, Math.max(0, data[row + 2])), p3 = Math.min(1, Math.max(0, data[row + 3]));
              block[i * 3] = 0.75 * p0 + 0.25 * p1;
              block[i * 3 + 1] = 0.5 * p1 + 0.5 * p2;
              block[i * 3 + 2] = 0.25 * p2 + 0.75 * p3;
            }
            for (let a = 0; a < 3; a++) {
              const [w0, w1, w2, w3] = weight[a], out = ((3 * y + a) * W + 3 * x) * 3 + c;
              for (let b = 0; b < 3; b++)
                result[out + 3 * b] = 255 * (w0 * block[b] + w1 * block[3 + b] + w2 * block[6 + b] + w3 * block[9 + b]);
            }
          }
        }
      }
    }
  }
  return result;
}

// Fallback: the small 2016 model (ESPCN) that adds luma detail at 3x. Returns
// luma bytes, one per pixel of the 3x image, for the caller to blend.
export async function upscaleTiles({ width, height, rgb }, ort, session, progress) {
  // The graph fixes the input at 224 square. Replicate the outer edge
  // and discard a halo wider than the CNN receptive radius on every tile.
  const halo = 8, step = 224 - 2 * halo;
  const tile = new Float32Array(224 * 224);
  const result = new Uint8ClampedArray(width * height * 9);
  const total = Math.ceil(width / step) * Math.ceil(height / step);
  let done = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      progress(++done, total);
      for (let j = 0; j < 224; j++) {
        const row = Math.min(height - 1, Math.max(0, y + j - halo)) * width;
        for (let i = 0; i < 224; i++) {
          const k = 4 * (row + Math.min(width - 1, Math.max(0, x + i - halo)));
          tile[j * 224 + i] = (0.299 * rgb[k] + 0.587 * rgb[k + 1] + 0.114 * rgb[k + 2]) / 255;
        }
      }
      const { output } = await session.run({ input: new ort.Tensor("float32", tile, [1, 1, 224, 224]) });
      for (let j = 0; j < 3 * Math.min(step, height - y); j++) {
        const start = (j + halo * 3) * 672 + halo * 3;
        const offset = (3 * y + j) * width * 3 + x * 3;
        for (let i = 0; i < 3 * Math.min(step, width - x); i++)
          result[offset + i] = output.data[start + i] * 255;
      }
    }
  }
  return result;
}
