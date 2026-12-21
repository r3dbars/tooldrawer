// Pure pixel steps shared by the Image Upscaler and Trace My Toy panels and by the quality
// benchmark (scripts/bench), so the benchmark scores what the panel shows. No imports.

// Upscale: the model returns luminance only. The panel keeps the smoothly enlarged photo's
// chroma and transparency and adds the luminance correction, faded at translucent pixels so
// edges get no dark fringe. base is RGBA at 3x, luma one value per pixel.
export const UPSCALE_DETAIL = 50;
export function lumaDiff(base, luma) {
  const n = base.length >>> 2, diff = new Float32Array(n);
  for (let i = 0, k = 0; i < n; i++, k += 4)
    diff[i] = ((luma[i] - (0.299 * base[k] + 0.587 * base[k + 1] + 0.114 * base[k + 2])) * base[k + 3]) / 255;
  return diff;
}
// Writes base plus strength (0 to 1) times diff into out, a Uint8ClampedArray of base's size.
export function applyDetail(base, diff, strength, out) {
  if (strength === 0) return out.set(base), out;
  const n = diff.length;
  for (let i = 0, k = 0; i < n; i++, k += 4) {
    const d = diff[i] * strength;
    out[k] = base[k] + d;
    out[k + 1] = base[k + 1] + d;
    out[k + 2] = base[k + 2] + d;
    out[k + 3] = base[k + 3];
  }
  return out;
}

// Trace: a pixel gets ink where the edge strength is above this, for the Detail slider value
// (1 to 95). Ink fades in over the next 0.2 of edge strength.
export const TRACE_DETAIL = 55;
export const traceThreshold = (detail = TRACE_DETAIL) => 0.86 - detail * 0.006;
