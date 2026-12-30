// Soft edges keep the photo's own colors, so a cutout of dark hair from a
// bright room carries a pale rim onto any dark page. Work out what the subject
// itself looks like there. Only for an evenly dark subject on a bright, even
// backdrop: beside shiny metal, a second color or busy ground it would be a
// guess, and a wrong guess eats into the subject.
// Shared with the CLI (scripts/sync-cli-shared.mjs) and serialized into the
// cutout workers with toString(): self-contained, no imports.
//
// px is RGBA with the photo's color still in its clear pixels. Changes
// half-clear pixels only, and never makes one more solid.
export function cleanEdges(px, width, height) {
  // Subject and backdrop color change slowly, so a small copy is enough: at
  // most 512 cells on the long side, whatever the photo's size.
  const cell = Math.max(1, Math.ceil(Math.max(width, height) / 512));
  const w = Math.ceil(width / cell), h = Math.ceil(height / cell), n = w * h;
  // Red, green, blue and weight of the solid subject, then of the clear backdrop.
  // Last, the squared brightness of each, which tells how even they are.
  const sums = Array.from({ length: 10 }, () => new Float32Array(n));
  const bright = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;
  let soft = 0;
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor(y / cell) * w;
    for (let x = 0; x < width; x++, i += 4) {
      const a = px[i + 3], at = row + Math.floor(x / cell);
      if (a > 0 && a < 255) soft++;
      const side = a >= 250 ? 0 : a <= 5 ? 4 : -1;
      if (side < 0) continue;
      sums[side][at] += px[i];
      sums[side + 1][at] += px[i + 1];
      sums[side + 2][at] += px[i + 2];
      sums[side + 3][at]++;
      sums[side ? 9 : 8][at] += bright(px[i], px[i + 1], px[i + 2]) ** 2;
    }
  }
  if (!soft) return;
  // One pass of a moving average along each line, twice for a rounder shape.
  const line = new Float32Array(Math.max(w, h));
  function blur(map, radius) {
    const pass = (count, length, step, next) => {
      for (let k = 0; k < count; k++) {
        const from = k * next;
        let sum = 0;
        for (let i = 0; i < length; i++) line[i] = map[from + i * step];
        for (let i = 0; i < Math.min(radius, length); i++) sum += line[i];
        for (let i = 0; i < length; i++) {
          if (i + radius < length) sum += line[i + radius];
          if (i - radius > 0) sum -= line[i - radius - 1];
          map[from + i * step] = Math.max(0, sum) / (2 * radius + 1);
        }
      }
    };
    for (let k = 0; k < 2; k++) { pass(h, w, 1, w); pass(w, h, w, 1); }
  }
  // Mostly the nearest colors. Wider averages only count where nothing is near.
  const near = sums.map(() => new Float32Array(n));
  for (const [radius, share] of [[2, 1], [6, 0.03]]) sums.forEach((map, k) => {
    blur(map, radius);
    for (let i = 0; i < n; i++) near[k][i] += share * map[i];
  });
  // How sure this is an edge: solid subject on one side, clear backdrop on the
  // other. Glass and half-clear patches inside a subject keep their colors.
  const edge = new Float32Array(n);
  for (let i = 0; i < n; i++) edge[i] = Math.min(1, 12 * Math.min(sums[3][i], sums[7][i]) / (cell * cell));
  const mix = new Float32Array(10);
  for (let y = 0, i = 0; y < height; y++) {
    const v = Math.min(h - 1, Math.max(0, (y + 0.5) / cell - 0.5)), top = Math.floor(v), fy = v - top, below = top + 1 < h ? w : 0;
    for (let x = 0; x < width; x++, i += 4) {
      const level = px[i + 3];
      if (!level || level === 255) continue;
      const u = Math.min(w - 1, Math.max(0, (x + 0.5) / cell - 0.5)), left = Math.floor(u), fx = u - left, right = left + 1 < w ? 1 : 0;
      const at = top * w + left;
      for (let k = 0; k < 10; k++) {
        const m = near[k];
        mix[k] = (m[at] * (1 - fx) + m[at + right] * fx) * (1 - fy) + (m[at + below] * (1 - fx) + m[at + below + right] * fx) * fy;
      }
      if (mix[3] < 1e-6 || mix[7] < 1e-6) continue;
      const a = level / 255, limit = v => Math.min(1, Math.max(0, v));
      const subject = bright(mix[0], mix[1], mix[2]) / mix[3], behind = bright(mix[4], mix[5], mix[6]) / mix[7];
      const spread = (square, mean) => Math.sqrt(Math.max(0, square - mean * mean));
      let sure = limit((80 - subject) / 25) * limit((behind - 120) / 40) *
        limit((45 - spread(mix[8] / mix[3], subject)) / 20) * limit((18 - spread(mix[9] / mix[7], behind)) / 6) *
        ((edge[at] * (1 - fx) + edge[at + right] * fx) * (1 - fy) + (edge[at + below] * (1 - fx) + edge[at + below + right] * fx) * fy);
      if (!sure) continue;
      let apart = 0, toward = 0;
      for (let c = 0; c < 3; c++) {
        const front = mix[c] / mix[3], back = mix[c + 4] / mix[7];
        apart += (front - back) ** 2;
        toward += (px[i + c] - back) * (front - back);
      }
      const seen = limit(toward / Math.max(1, apart));
      // The model was fairly sure of this pixel and it looks like the backdrop: a
      // pale part of the subject, such as a claw. Leave it.
      sure *= 1 - limit((a - 0.45) / 0.35) * limit(1 - 2 * seen);
      // A half-clear pixel in the backdrop's own color is wall seen between hairs.
      // Clear it too, or its new color would leave a haze. Only where subject and
      // backdrop differ plainly, and less the surer the model was.
      const plain = sure * limit((Math.sqrt(apart) - 60) / 80) * limit(2 - 2 * a);
      const kept = a + plain * (Math.min(a, seen) - a);
      px[i + 3] = Math.round(255 * kept);
      for (let c = 0; c < 3; c++) {
        const front = mix[c] / mix[3], back = mix[c + 4] / mix[7];
        // The photo's pixel is a mix of both. Keep what the mix does not explain: it is detail.
        const own = front + kept * (px[i + c] - kept * front - (1 - kept) * back);
        // Never much darker than the subject, which would draw a dark line round it.
        px[i + c] += sure * (Math.max(own, Math.min(px[i + c], front - 10)) - px[i + c]);
      }
    }
  }
}
