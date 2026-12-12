// M-LSD predicts center logits, then four planes of endpoint offsets.
// Rank the longest near-horizontal or vertical segments on each side.
export function corners(t) {
  const edges = [null, null, null, null],
    n = 65536;
  for (let i = 257; i < n - 257; i++) {
    if (t[i] < -2.197 || [-257, -256, -255, -1, 1, 255, 256, 257].some((d) => t[i + d] > t[i])) continue;
    let x = ((i % 256) + t[i + n]) / 256,
      y = ((i >> 8) + t[i + n * 2]) / 256;
    let dx = (t[i + n * 3] - t[i + n]) / 256,
      dy = (t[i + n * 4] - t[i + n * 2]) / 256;
    const vertical = Math.abs(dy) > Math.abs(dx);
    if (vertical) {
      [x, y] = [y, x];
      [dx, dy] = [dy, dx];
    }
    if (Math.abs(dx) < 0.24 || Math.abs(dy / dx) > 0.55) continue;
    const m = dy / dx,
      b = y - m * x,
      mid = b + 0.5 * m;
    if (Math.abs(0.5 - mid) < 0.15) continue;
    const slot = (vertical ? 2 : 0) + Number(mid > 0.5);
    const score = (Math.abs(dx) * (0.2 + Math.abs(mid - 0.5)) ** 2) / (1 + 0.05 * Math.exp(-t[i]));
    if (!edges[slot] || edges[slot].score < score) edges[slot] = { m, b, score };
  }
  return [
    [0, 2],
    [0, 3],
    [1, 3],
    [1, 2],
  ].map(([row, col]) => {
    const a = edges[row] || { m: 0, b: row ? 0.96 : 0.04 },
      b = edges[col] || { m: 0, b: col === 3 ? 0.96 : 0.04 };
    const x = (b.m * a.b + b.b) / (1 - b.m * a.m);
    return [x, a.m * x + a.b].map((v) => Math.max(0, Math.min(1, v)));
  });
}

// Unit square to source quadrilateral. Reject folded or degenerate selections.
export function rectify(src, points, dst, clean) {
  const p = points.map(([x, y]) => [x * (src.width - 1), y * (src.height - 1)]);
  const lengths = p.map(([x, y], i) => {
    const [a, b] = p[(i + 1) % 4],
      [c, d] = p[(i + 2) % 4];
    if ((a - x) * (d - y) - (b - y) * (c - x) < 4)
      throw Error("Keep corners in clockwise order with space between them.");
    return Math.hypot(a - x, b - y);
  });
  const [[x, y], [a, b], [c, d], [e, f]] = p;
  const det = (a - c) * (f - d) - (e - c) * (b - d),
    u = x - a + c - e,
    v = y - b + d - f;
  const g = (u * (f - d) - v * (e - c)) / det,
    h = (v * (a - c) - u * (b - d)) / det;
  const width = Math.max(lengths[0], lengths[2]),
    height = Math.max(lengths[1], lengths[3]);
  const scale = Math.min(1, 2400 / Math.max(width, height));
  const w = (dst.width = Math.max(2, Math.round(width * scale))),
    k = (dst.height = Math.max(2, Math.round(height * scale)));
  const data = src.getContext("2d").getImageData(0, 0, src.width, src.height).data,
    ctx = dst.getContext("2d"),
    out = ctx.createImageData(w, k);
  // Use local paper brightness to normalize uneven lighting while retaining colored ink.
  const stride = Math.ceil(w / 48),
    rows = Math.ceil(k / 48),
    light = new Uint8Array(stride * rows);
  for (let j = 0; j < k; j++)
    for (let i = 0; i < w; i++) {
      const s = i / (w - 1),
        t = j / (k - 1),
        z = 1 + g * s + h * t;
      const px = Math.round((x + ((1 + g) * a - x) * s + ((1 + h) * e - x) * t) / z),
        py = Math.round((y + ((1 + g) * b - y) * s + ((1 + h) * f - y) * t) / z);
      const index = 4 * (j * w + i),
        offset = 4 * (py * src.width + px);
      for (let ch = 0; ch < 4; ch++) out.data[index + ch] = data[offset + ch];
      const cell = Math.floor(j / 48) * stride + Math.floor(i / 48);
      light[cell] = Math.max(light[cell], Math.min(data[offset], data[offset + 1], data[offset + 2]));
    }
  if (clean)
    for (let j = 0; j < k; j++)
      for (let i = 0; i < w; i++) {
        // Interpolate between tile centers so a shadow does not turn into visible blocks.
        const sx = Math.max(0, i / 48 - 0.5),
          sy = Math.max(0, j / 48 - 0.5);
        const l = Math.floor(sx),
          r = Math.min(l + 1, stride - 1),
          top = Math.floor(sy),
          bottom = Math.min(top + 1, rows - 1);
        const fx = sx - l,
          fy = sy - top;
        const bg =
          (light[top * stride + l] * (1 - fx) + light[top * stride + r] * fx) * (1 - fy) +
          (light[bottom * stride + l] * (1 - fx) + light[bottom * stride + r] * fx) * fy;
        const index = 4 * (j * w + i);
        for (let ch = 0; ch < 3; ch++)
          out.data[index + ch] = ((out.data[index + ch] * 266) / Math.max(100, bg) - 30) * 1.1;
      }
  ctx.putImageData(out, 0, 0);
}
