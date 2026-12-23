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

// Makes RGBA pixels -> planar floats at `w` x `h`, in the top left of a `padW` x
// `padH` picture. Smooth in both directions, since the two are often different sizes.
// The tables are made once for a pair of sizes, and every call writes the same array.
// So finish with one picture before the next: the runtime copies what it is given.
export function createPlanar(width, height, { w = width, h = height, padW = w, padH = h, bgr = false, scale = 1 } = {}) {
  const G = padW * padH, B = 2 * G, out = new Float32Array(3 * G), first = bgr ? 2 : 0, last = bgr ? 0 : 2;
  const axis = (size, from) => {
    const lo = new Int32Array(size), hi = new Int32Array(size), part = new Float64Array(size);
    let plain = size === from;
    for (let i = 0; i < size; i++) {
      const at = Math.min(from - 1, Math.max(0, (i + 0.5) * from / size - 0.5));
      lo[i] = Math.floor(at);
      hi[i] = Math.min(from - 1, lo[i] + 1);
      part[i] = at - lo[i];
      if (part[i]) plain = false;
    }
    return { lo, hi, part, plain };
  };
  const X = axis(w, width), Y = axis(h, height);
  // A look is usually as wide as YuNet's input already, so only the order changes.
  if (X.plain && Y.plain) return rgba => {
    for (let y = 0; y < h; y++) for (let x = 0, p = y * width * 4, o = y * padW; x < w; x++, p += 4, o++) {
      out[o] = rgba[p + first] * scale;
      out[G + o] = rgba[p + 1] * scale;
      out[B + o] = rgba[p + last] * scale;
    }
    return out;
  };
  // Source rows, already stretched sideways. Each serves several rows of the result,
  // so the last two are kept.
  let upper = { y: -1, v: new Float64Array(3 * w) }, lower = { y: -1, v: new Float64Array(3 * w) };
  const read = (rgba, y, row) => {
    if (row.y === y) return row.v;
    row.y = y;
    const { v } = row, { lo, hi, part } = X, base = y * width * 4;
    for (let x = 0; x < w; x++) {
      const a = base + lo[x] * 4, b = base + hi[x] * 4, k = part[x], c0 = rgba[a + first], c1 = rgba[a + 1], c2 = rgba[a + last];
      v[x] = c0 + (rgba[b + first] - c0) * k;
      v[x + w] = c1 + (rgba[b + 1] - c1) * k;
      v[x + 2 * w] = c2 + (rgba[b + last] - c2) * k;
    }
    return v;
  };
  return rgba => {
    upper.y = lower.y = -1; // A new picture.
    for (let y = 0; y < h; y++) {
      if (lower.y === Y.lo[y]) [upper, lower] = [lower, upper];
      const a = read(rgba, Y.lo[y], upper), b = read(rgba, Y.hi[y], lower), k = Y.part[y], o = y * padW;
      for (let x = 0; x < w; x++) {
        const c0 = a[x], c1 = a[x + w], c2 = a[x + 2 * w];
        out[o + x] = (c0 + (b[x] - c0) * k) * scale;
        out[G + o + x] = (c1 + (b[x + w] - c1) * k) * scale;
        out[B + o + x] = (c2 + (b[x + 2 * w] - c2) * k) * scale;
      }
    }
    return out;
  };
}
export const toPlanar = (rgba, width, height, options) => createPlanar(width, height, options)(rgba);
// Keeps the maker for the sizes in use, which stay the same through a video.
function keepPlanar() {
  let sizes, make;
  return (rgba, width, height, options) => {
    const now = [width, height, options.w, options.h].join();
    if (now !== sizes) { sizes = now; make = createPlanar(width, height, options); }
    return make(rgba);
  };
}

// Runs a model, reads its answer and lets go of both sides at once. On a graphics
// card they would hold its memory until the browser gets round to cleaning up, so
// read() must copy what it keeps.
export async function runOnce(session, feeds, read) {
  let out;
  try {
    out = await session.run(feeds);
    return read(out);
  } finally {
    for (const tensor of [...Object.values(feeds), ...Object.values(out ?? {})]) tensor.dispose?.();
  }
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
  const session = await ort.InferenceSession.create(bytes, sessionOpts), planar = keepPlanar();
  return {
    async detect(rgba, width, height, source = { width, height }) {
      const size = faceInput(source.width, source.height), { w, h, padW, padH } = size;
      const input = new ort.Tensor("float32", planar(rgba, width, height, { ...size, bgr: true }), [1, 3, padH, padW]);
      return runOnce(session, { input }, out => decodeFaces(out, padW, padH, { scaleX: source.width / w, scaleY: source.height / h }));
    },
    release: () => session.release(),
  };
}

export async function createPersonObjectDetector(ort, bytes, sessionOpts) {
  const session = await ort.InferenceSession.create(bytes, sessionOpts), side = DFINE_SIDE, planar = keepPlanar();
  return {
    async detect(rgba, width, height, source = { width, height }) {
      const input = new ort.Tensor("float32", planar(rgba, width, height, { w: side, h: side, scale: 1 / 255 }), [1, 3, side, side]);
      return runOnce(session, { pixel_values: input }, out => decodeThings(out, source.width, source.height));
    },
    release: () => session.release(),
  };
}
