// Product photos: where the cut-out subject sits on its white square. Pure and DOM free, so the
// panel (workflow-images.js) and the quality benchmark share it.
export const PRODUCT_SIDE = 1200;
// The subject's longer side fills this much of the square, leaving an even margin.
export const PRODUCT_FILL = 1056;

// The box around pixels whose alpha is over 70 in an RGBA cutout, or null when none is.
export function productBox(data, w, h) {
  let l = w,
    t = h,
    r = 0,
    b = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[(y * w + x) * 4 + 3] > 70) {
        l = Math.min(x, l);
        r = Math.max(x, r);
        t = Math.min(y, t);
        b = Math.max(y, b);
      }
  return r <= l || b <= t ? null : { l, t, r, b };
}

// Where to draw the whole w by h cutout so the box is centred at the fill size.
export function productPlacement({ l, t, r, b }, w, h) {
  const scale = PRODUCT_FILL / Math.max(r - l, b - t), mid = PRODUCT_SIDE / 2;
  return { x: mid - ((l + r) * scale) / 2, y: mid - ((t + b) * scale) / 2, width: w * scale, height: h * scale, scale };
}
