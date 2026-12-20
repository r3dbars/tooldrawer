// Erase: the keep mask MI-GAN reads and how its fill goes back into the photo. Pure and DOM
// free, so the panel (photos.js) and the quality benchmark share it.
const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

// Extra brush width, in pixels, for the area the model may repaint around the marks.
export const eraseGrow = (width, height) => Math.max(6, Math.ceil(Math.max(width, height) / 512) * 6);

// Paint brush marks ({ path, r }: a Path2D and its width) on the mask canvas's context, each
// widened by extra pixels.
export function paintMarks(m, strokes, width, height, extra = 0) {
  m.clearRect(0, 0, width, height);
  m.strokeStyle = "#ff582f";
  m.lineCap = m.lineJoin = "round";
  for (const { path, r } of strokes) {
    m.lineWidth = r + extra;
    m.stroke(path);
  }
}

// MI-GAN's mask from the widened marks (RGBA): 255 keeps a pixel, 0 asks the model to fill it.
export function keepMask(expanded) {
  const n = expanded.length >>> 2;
  const keep = new Uint8Array(n);
  keep.fill(255);
  if (LE && expanded.buffer instanceof ArrayBuffer && (expanded.byteOffset & 3) === 0) {
    const exp32 = new Uint32Array(expanded.buffer, expanded.byteOffset, n);
    for (let i = 0; i < n; i++) if (exp32[i] >>> 24) keep[i] = 0;
  } else {
    for (let i = 0, p = 3; i < n; i++, p += 4) if (expanded[p]) keep[i] = 0;
  }
  return keep;
}

// MI-GAN uses a white keep mask. Expand its working area but apply the
// generated pixels only to the user's original selection, including taps.
export function composite(data, output, mask, measure) {
  const n = mask.length >>> 2;
  const n2 = n + n;
  const mask32 =
    LE && mask.buffer instanceof ArrayBuffer && (mask.byteOffset & 3) === 0
      ? new Uint32Array(mask.buffer, mask.byteOffset, n)
      : null;
  if (measure) {
    let marked = 0, changed = 0;
    if (mask32) {
      for (let i = 0; i < n; i++) {
        if (!(mask32[i] >>> 24)) continue;
        marked++;
        const p = i << 2;
        const v0 = output[i], v1 = output[i + n], v2 = output[i + n2];
        const d0 = data[p] - v0, d1 = data[p + 1] - v1, d2 = data[p + 2] - v2;
        if (d0 > 1 || d0 < -1 || d1 > 1 || d1 < -1 || d2 > 1 || d2 < -1) changed++;
        data[p] = v0;
        data[p + 1] = v1;
        data[p + 2] = v2;
      }
    } else {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        if (!mask[p + 3]) continue;
        marked++;
        const v0 = output[i], v1 = output[i + n], v2 = output[i + n2];
        const d0 = data[p] - v0, d1 = data[p + 1] - v1, d2 = data[p + 2] - v2;
        if (d0 > 1 || d0 < -1 || d1 > 1 || d1 < -1 || d2 > 1 || d2 < -1) changed++;
        data[p] = v0;
        data[p + 1] = v1;
        data[p + 2] = v2;
      }
    }
    measure("erase_unchanged_selection", 1, marked && changed / marked < 0.05 ? 1 : 0);
  } else if (mask32) {
    for (let i = 0; i < n; i++) {
      if (!(mask32[i] >>> 24)) continue;
      const p = i << 2;
      data[p] = output[i];
      data[p + 1] = output[i + n];
      data[p + 2] = output[i + n2];
    }
  } else {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (!mask[p + 3]) continue;
      data[p] = output[i];
      data[p + 1] = output[i + n];
      data[p + 2] = output[i + n2];
    }
  }
}
