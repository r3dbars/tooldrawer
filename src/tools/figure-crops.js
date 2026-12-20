// Charts' crops from PP-DocLayout-S rows, shared by the panel and the benchmark. Each row is
// [label, score, x0, y0, x1, y1] in page pixels. Returns { kind, box: [left, top, width, height] }
// for figures, tables and charts scoring 0.4 or more, padded by 1.6% of the page width and
// clipped to it. A crop mostly inside an earlier one is skipped.
export const FIGURE_KINDS = { 1: "Figure", 8: "Table", 18: "Chart" };
export function figureCrops(rows, width, height) {
  const found = [];
  for (let i = 0; i < rows.length; i += 6) {
    const [label, score, x, y, r, b] = rows.slice(i, i + 6),
      kind = FIGURE_KINDS[label];
    if (!kind || score < 0.4) continue;
    const pad = Math.ceil(width * 0.016);
    const left = Math.max(0, Math.floor(x) - pad),
      top = Math.max(0, Math.floor(y) - pad),
      w = Math.min(width, Math.ceil(r) + pad) - left,
      h = Math.min(height, Math.ceil(b) + pad) - top;
    if (
      w < 16 ||
      h < 16 ||
      found.some(
        ({ box: [a, b, d, e] }) =>
          Math.max(0, Math.min(left + w, a + d) - Math.max(a, left)) *
            Math.max(0, Math.min(top + h, b + e) - Math.max(b, top)) >
          0.85 * Math.min(w * h, d * e),
      )
    )
      continue;
    found.push({ kind, box: [left, top, w, h] });
  }
  return found;
}
