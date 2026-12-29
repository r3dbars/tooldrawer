// Black artwork on transparency can look completely black to an RGB model.
// When it finds nothing, trust an existing outline only if all visible
// pixels share one color. Fully transparent pixels can store any RGB.
export function isAlphaSilhouette(blocks) {
  let color = -1, clear = false, solid = false;
  for (const px of blocks) {
    for (let i = 0; i < px.length; i += 4) {
      const alpha = px[i + 3];
      if (!alpha) {
        clear = true;
        continue;
      }
      const rgb = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
      if (color < 0) color = rgb;
      else if (color !== rgb) return false;
      if (alpha === 255) solid = true;
    }
  }
  return clear && solid;
}

// A close crop can leave even the interior translucent. Only intervene
// when two clear corners and the model's background agree on a flat,
// saturated backdrop. Keep the inferred feather along the silhouette.
export function restoreInterior(px, width, height) {
  const count = width * height;
  const corners = [0, width - 1, count - width, count - 1].filter(p => !px[p * 4 + 3]);
  if (corners.length < 2) return;
  const first = corners[0] * 4;
  const r = px[first], g = px[first + 1], b = px[first + 2];
  if (Math.max(r, g, b) - Math.min(r, g, b) < 64) return;
  const distance = p => Math.max(Math.abs(px[p * 4] - r), Math.abs(px[p * 4 + 1] - g), Math.abs(px[p * 4 + 2] - b));
  if (corners.filter(p => distance(p) <= 12).length < 2) return;
  let clear = 0, mismatch = 0, solid = 0, partial = 0;
  for (let p = 0; p < count; p++) {
    const a = px[p * 4 + 3];
    if (!a) {
      clear++;
      if (distance(p) > 12) mismatch++;
    } else if (a === 255) solid++;
    else partial++;
  }
  if (clear < count / 20 || mismatch > clear / 100 || solid < count / 4 || partial < count / 3) return;
  for (let p = 0; p < count; p++) {
    const i = p * 4 + 3;
    if (px[i] === 255) continue;
    if (distance(p) <= 12 && px[i] < 128) px[i] = 0;
    else if (distance(p) > 64 && !nearBackdrop(p)) px[i] = 255;
  }
  function nearBackdrop(p) {
    const x = p % width, y = Math.floor(p / width);
    for (let row = Math.max(0, y - 2); row <= Math.min(height - 1, y + 2); row++)
      for (let col = Math.max(0, x - 2); col <= Math.min(width - 1, x + 2); col++)
        if (distance(row * width + col) <= 32) return true;
    return false;
  }
}
