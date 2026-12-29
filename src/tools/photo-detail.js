// Pure pixel steps shared by the Image Upscaler panel and the quality benchmark
// (scripts/bench), so the benchmark scores what the panel shows. No imports.

// Real-ESRGAN returns RGB. Mix it over the smoothly enlarged photo, less where
// the photo is see-through, and keep the photo's own transparency.
export function blend(base, rgb, amount, out) {
  for (let k = 0, i = 0; k < base.length; k += 4, i += 3) {
    const r = base[k], g = base[k + 1], b = base[k + 2], a = base[k + 3], weight = amount * a / 255;
    out[k] = r + weight * (rgb[i] - r);
    out[k + 1] = g + weight * (rgb[i + 1] - g);
    out[k + 2] = b + weight * (rgb[i + 2] - b);
    out[k + 3] = a;
  }
  return out;
}

// Where chat's Detail slider starts: full strength, like the website.
export const UPSCALE_DETAIL = 100;

// Older ESPCN score rows: the model returned luminance only. base is RGBA, luma
// one value per pixel. Kept so stored 3× scores still decode.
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
