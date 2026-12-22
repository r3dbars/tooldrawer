// Finds faces (YuNet) and people and things (D-FINE) in one picture. Every box
// comes back in upright source pixels as { x, y, w, h }.
const STRIDES = [8, 16, 32], WIDE = 640;
export const FACE_SCORE = 0.6, THING_SCORE = 0.3;
const FACE_OVERLAP = 0.3, DFINE_SIDE = 640;
const clamp01 = v => Math.min(1, Math.max(0, v));
export const sigmoid = x => 1 / (1 + Math.exp(-x));

export function iou(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h / (a.w * a.h + b.w * b.h - w * h) : 0;
}
// Keeps the strongest of the boxes that cover the same place.
export function nms(found, limit) {
  const kept = [];
  for (const d of [...found].sort((a, b) => b.score - a.score)) if (kept.every(k => iou(k.box, d.box) <= limit)) kept.push(d);
  return kept;
}

// RGBA pixels -> planar floats at `w` x `h`, in the top left of a `padW` x `padH`
// picture. Smooth in both directions, since the two are often different sizes.
export function toPlanar(rgba, width, height, { w = width, h = height, padW = w, padH = h, bgr = false, scale = 1 } = {}) {
  const n = padW * padH, out = new Float32Array(3 * n), planes = bgr ? [2, 1, 0] : [0, 1, 2];
  const axis = (size, from) => Array.from({ length: size }, (_, i) => {
    const at = Math.min(from - 1, Math.max(0, (i + 0.5) * from / size - 0.5)), a = Math.floor(at);
    return [a, Math.min(from - 1, a + 1), at - a];
  });
  const xs = axis(w, width);
  axis(h, height).forEach(([y0, y1, fy], y) => {
    const top = y0 * width, low = y1 * width;
    for (let x = 0; x < w; x++) {
      const [x0, x1, fx] = xs[x], a = (top + x0) * 4, b = (top + x1) * 4, c = (low + x0) * 4, d = (low + x1) * 4, o = y * padW + x;
      for (let p = 0; p < 3; p++) {
        const s = planes[p], upper = rgba[a + s] + (rgba[b + s] - rgba[a + s]) * fx, lower = rgba[c + s] + (rgba[d + s] - rgba[c + s]) * fx;
        out[p * n + o] = (upper + (lower - upper) * fy) * scale;
      }
    }
  });
  return out;
}

// `out` holds cls_S [1,A,1], obj_S [1,A,1], bbox_S [1,A,4] and kps_S [1,A,10] for
// each stride S. scaleX and scaleY turn network pixels into source pixels.
export function decodeFaces(out, padW, padH, { scaleX = 1, scaleY = 1, score = FACE_SCORE, overlap = FACE_OVERLAP } = {}) {
  const found = [];
  for (const s of STRIDES) {
    const cls = out["cls_" + s].data, obj = out["obj_" + s].data, bbox = out["bbox_" + s].data, points = out["kps_" + s].data;
    for (let r = 0, i = 0; r < padH / s; r++) for (let c = 0; c < padW / s; c++, i++) {
      const sure = Math.sqrt(clamp01(cls[i]) * clamp01(obj[i]));
      if (!(sure >= score)) continue;
      const w = Math.exp(bbox[4 * i + 2]) * s, h = Math.exp(bbox[4 * i + 3]) * s;
      // The subject's right eye, left eye, nose, right and left mouth corner.
      const kps = Array.from({ length: 5 }, (_, k) => ({ x: (points[10 * i + 2 * k] + c) * s * scaleX, y: (points[10 * i + 2 * k + 1] + r) * s * scaleY }));
      found.push({
        score: sure, kps, eyes: [kps[0], kps[1]],
        box: { x: ((c + bbox[4 * i]) * s - w / 2) * scaleX, y: ((r + bbox[4 * i + 1]) * s - h / 2) * scaleY, w: w * scaleX, h: h * scaleY },
      });
    }
  }
  return nms(found, overlap);
}

// logits [1,Q,80] and pred_boxes [1,Q,4], as centre and size in 0..1. The model
// gives one box for each thing, so nothing needs to be merged.
export function decodeThings({ logits, pred_boxes }, width, height, { score = THING_SCORE } = {}) {
  const [, queries, classes] = logits.dims, found = [];
  for (let i = 0; i < queries; i++) {
    let classId = 0, best = -Infinity;
    for (let k = 0; k < classes; k++) if (logits.data[i * classes + k] > best) best = logits.data[i * classes + (classId = k)];
    const sure = sigmoid(best);
    if (!(sure >= score)) continue;
    const [cx, cy, w, h] = pred_boxes.data.subarray(4 * i, 4 * i + 4);
    const x0 = clamp01(cx - w / 2), y0 = clamp01(cy - h / 2), x1 = clamp01(cx + w / 2), y1 = clamp01(cy + h / 2);
    if (x1 > x0 && y1 > y0) found.push({ classId, isPerson: classId === 0, score: sure, box: { x: x0 * width, y: y0 * height, w: (x1 - x0) * width, h: (y1 - y0) * height } });
  }
  return found.sort((a, b) => b.score - a.score);
}

// Size the face network should see: the picture's true shape, 640 on its long side.
// The reader stretches every video to 16:9, which would squash other shapes.
export function faceInput(sourceW, sourceH) {
  const k = WIDE / Math.max(sourceW, sourceH), w = Math.max(1, Math.round(sourceW * k)), h = Math.max(1, Math.round(sourceH * k));
  return { w, h, padW: Math.ceil(w / 32) * 32, padH: Math.ceil(h / 32) * 32 };
}

// detect(rgba, width, height, source): the picture may be stretched, `source` is
// the upright size it stands for.
export async function createFaceDetector(ort, bytes, sessionOpts) {
  const session = await ort.InferenceSession.create(bytes, sessionOpts);
  return {
    async detect(rgba, width, height, source = { width, height }) {
      const size = faceInput(source.width, source.height), { w, h, padW, padH } = size;
      const input = new ort.Tensor("float32", toPlanar(rgba, width, height, { ...size, bgr: true }), [1, 3, padH, padW]);
      return decodeFaces(await session.run({ input }), padW, padH, { scaleX: source.width / w, scaleY: source.height / h });
    },
    release: () => session.release(),
  };
}

export async function createPersonObjectDetector(ort, bytes, sessionOpts) {
  const session = await ort.InferenceSession.create(bytes, sessionOpts), side = DFINE_SIDE;
  return {
    async detect(rgba, width, height, source = { width, height }) {
      const input = new ort.Tensor("float32", toPlanar(rgba, width, height, { w: side, h: side, scale: 1 / 255 }), [1, 3, side, side]);
      return decodeThings(await session.run({ pixel_values: input }), source.width, source.height);
    },
    release: () => session.release(),
  };
}
