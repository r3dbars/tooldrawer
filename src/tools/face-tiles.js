// Find faces that are small in a large photo. The face detector shrinks the whole image to a small
// square input, so a face a few dozen pixels wide disappears. Running it again on overlapping tiles
// gives small faces enough pixels, and overlapping boxes are merged. Self-contained (no imports) so
// the app and the model bench (scripts/bench/models.mjs) run the same code.

// Overlapping tile rectangles: a k by k grid for each k in `grids`, each tile grown by `overlap`.
// The app uses one 3x3 grid: on the bench it found more faces than 2x2 plus 3x3, at two thirds of the time.
export function tileRects(width, height, grids = [2, 3], overlap = 0.25) {
  const rects = [];
  for (const k of grids) {
    const cw = width / k, ch = height / k;
    const tw = Math.min(width, cw * (1 + overlap)), th = Math.min(height, ch * (1 + overlap));
    const w = Math.min(width, Math.max(1, Math.round(tw)));
    const h = Math.min(height, Math.max(1, Math.round(th)));
    for (let r = 0; r < k; r++) {
      for (let c = 0; c < k; c++) {
        const x = Math.max(0, Math.min(width - w, Math.round(c * cw - (tw - cw) / 2)));
        const y = Math.max(0, Math.min(height - h, Math.round(r * ch - (th - ch) / 2)));
        rects.push({ x, y, w, h });
      }
    }
  }
  return rects;
}

const area = b => Math.max(0, b.width) * Math.max(0, b.height);
function overlapOf(a, b) {
  const w = Math.min(a.originX + a.width, b.originX + b.width) - Math.max(a.originX, b.originX);
  const h = Math.min(a.originY + a.height, b.originY + b.height) - Math.max(a.originY, b.originY);
  return w > 0 && h > 0 ? w * h : 0;
}

// Keep the highest-scoring box of each overlapping group: a box is dropped when it overlaps a kept
// box by more than `iou`, or lies mostly inside one (the same face seen whole and cut by a tile edge).
export function mergeBoxes(boxes, { iou = 0.3, inside = 0.6 } = {}) {
  const kept = [];
  for (const b of [...boxes].sort((p, q) => (q.score ?? 0) - (p.score ?? 0))) {
    const clash = kept.some(k => {
      const o = overlapOf(k, b);
      if (!o) return false;
      return o / (area(k) + area(b) - o) > iou || o / Math.min(area(k), area(b)) > inside;
    });
    if (!clash) kept.push(b);
  }
  return kept;
}

// detect(image) returns MediaPipe-style { detections: [{ boundingBox, categories }] }.
// Returns boxes { originX, originY, width, height, score } in the image's pixels.
export function detectTiled(detect, image, { grids = [3], overlap = 0.25, minSide = 256, tileScore = 0.6, makeCanvas } = {}) {
  const width = image.width, height = image.height;
  const boxesOf = (found, dx, dy, min) => found.detections
    .map(({ boundingBox: b, categories }) => ({ originX: b.originX + dx, originY: b.originY + dy, width: b.width, height: b.height,
      score: categories?.[0]?.score ?? 0 }))
    .filter(b => b.score >= min);
  const all = boxesOf(detect(image), 0, 0, 0);
  if (Math.min(width, height) >= minSide && makeCanvas) {
    let canvas = null, ctx = null;
    try {
      for (const t of tileRects(width, height, grids, overlap)) {
        if (!canvas || canvas.width !== t.w || canvas.height !== t.h) {
          if (canvas) { canvas.width = 0; canvas.height = 0; }
          canvas = makeCanvas(t.w, t.h);
          ctx = canvas.getContext("2d");
        }
        ctx.clearRect?.(0, 0, t.w, t.h);
        ctx.drawImage(image, t.x, t.y, t.w, t.h, 0, 0, t.w, t.h);
        // Tiles see more texture up close; a higher bar keeps them from adding false faces.
        all.push(...boxesOf(detect(canvas), t.x, t.y, tileScore));
      }
    } finally {
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
  }
  return mergeBoxes(all);
}

export const canvasMaker = (w, h) => {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};
