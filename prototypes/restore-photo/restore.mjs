// CPU-only trial for near-black or near-white dust and hairline scratches.
// Use the original pixels throughout so a repair cannot spread along a row.
export function checkSize(width, height) {
  if (![width, height].every(n => Number.isInteger(n) && n >= 3 && n <= 4096) ||
      width * height > 4_000_000) throw Error("Expected a 3–4096 px scan up to 4 MP.");
}

export function restore({ width, height, rgba }) {
  checkSize(width, height);
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4) throw Error("Expected RGBA pixels.");
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 255) throw Error("Choose an opaque scan.");
  }

  const output = new Uint8Array(rgba);
  const directions = [4, width * 4, (width + 1) * 4, (width - 1) * 4];
  const difference = (a, b) => Math.max(Math.abs(rgba[a] - rgba[b]),
    Math.abs(rgba[a + 1] - rgba[b + 1]), Math.abs(rgba[a + 2] - rgba[b + 2]));
  let changed = 0;
  for (let y = 1; y < height - 1; y++) {
    pixel: for (let x = 1; x < width - 1; x++) {
      const i = 4 * (y * width + x);
      const lo = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
      const hi = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]);
      if (hi - lo > 12 || (hi > 40 && lo < 215)) continue;

      // Two neighbors may follow a scratch. Demand stronger contrast for
      // tinted pixels to protect shadows and highlights in textured areas.
      const threshold = 14 + 4 * (hi - lo);
      let similar = 0, pairs = 0, weight = 0, red = 0, green = 0, blue = 0;
      for (const step of directions) {
        const a = i - step, b = i + step;
        const da = difference(i, a), db = difference(i, b);
        // Protect solid strokes, even at the cost of a perfectly flat scratch.
        if (da === 0 || db === 0) continue pixel;
        const nearA = da <= threshold, nearB = db <= threshold;
        similar += Number(nearA) + Number(nearB);
        if (similar > 2) continue pixel;
        const gradient = difference(a, b);
        if (nearA || nearB || gradient > 40) continue;
        // Prefer interpolation along an edge to interpolation across it.
        const w = 1 / (64 + gradient * gradient);
        red += w * (rgba[a] + rgba[b]);
        green += w * (rgba[a + 1] + rgba[b + 1]);
        blue += w * (rgba[a + 2] + rgba[b + 2]);
        weight += w;
        pairs++;
      }
      // A single agreeing pair may straddle fine lettering or texture.
      if (pairs < 2) continue;
      output[i] = Math.round(red / (2 * weight));
      output[i + 1] = Math.round(green / (2 * weight));
      output[i + 2] = Math.round(blue / (2 * weight));
      if (output[i] !== rgba[i] || output[i + 1] !== rgba[i + 1] || output[i + 2] !== rgba[i + 2]) changed++;
    }
  }
  return { width, height, rgba: output, changed };
}
