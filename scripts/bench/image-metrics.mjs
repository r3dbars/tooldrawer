// Seeded layouts and scores for the image tool quality tasks (Erase, Dumpling, Product Photos,
// Attention, Grab, Whiteboard, Takes). Pure and DOM free: the benchmark page draws inputs from
// these layouts (scripts/bench/tasks/images.mjs) and Node tests check them. Scores are numbers
// only; no pixels or text leave the page.
import { rng } from "./quality.mjs";

const pick = (r, list) => list[Math.floor(r() * list.length)];
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

// Erase: a scene and one object to remove. The brush covers the object with a margin, as a
// person paints over it.
export function eraseLayout(seed, { width, height, size, busy }) {
  const r = rng(seed), hue = Math.floor(r() * 360);
  const cx = width * (0.3 + r() * 0.4), cy = height * (0.45 + r() * 0.3);
  const object = { kind: pick(r, busy ? ["sign", "mug"] : ["ball", "mug"]), cx, cy, size, hue: (hue + 150 + r() * 60) % 360 };
  // Horizontal sweeps over the object, overlapping like a person's brush marks. Each stroke is
  // [x0, y0, x1, y1, line width]; round caps reach half a width past each end.
  const rows = Math.max(1, Math.ceil(size / 48)), lw = size / rows + 18, strokes = [];
  const half = Math.max(0, size / 2 + 9 - lw / 2);
  for (let k = 0; k < rows; k++) {
    const y = cy - size / 2 + ((k + 0.5) * size) / rows;
    strokes.push([cx - half, y, cx + half, y, lw]);
  }
  return { hue, busy, object, strokes, texture: Math.floor(r() * 1e9) };
}

// Product Photos: one product off centre in a room-like photo. The box is in input pixels.
export function productScene(seed, { width, height, pale }) {
  const r = rng(seed), h = height * (0.35 + r() * 0.2), w = h * (0.45 + r() * 0.25);
  const cx = width * (0.25 + r() * 0.5), cy = height * (0.45 + r() * 0.15);
  return { pale, kind: pick(r, ["bottle", "box", "jar"]), hue: Math.floor(r() * 360), box: [cx - w / 2, cy - h / 2, w, h] };
}

// Attention: a page of grey text bars with one planted focal element, a colour singleton far
// above everything else in contrast. With rivals, other elements compete at lower contrast.
export function attentionLayout(seed, { width, height, rivals }) {
  const r = rng(seed), size = Math.min(width, height) * (0.12 + r() * 0.06);
  // Keep the target off the exact centre so a centre-biased guess does not score for free.
  let tx, ty;
  do {
    tx = size + r() * (width - 2 * size);
    ty = size + r() * (height - 2 * size);
  } while (Math.hypot(tx / width - 0.5, ty / height - 0.5) < 0.2);
  const target = { x: tx, y: ty, size, shape: pick(r, ["circle", "square"]), hue: pick(r, [0, 12, 350]) };
  const others = [];
  for (let tries = 0; others.length < rivals && tries < 400; tries++) {
    const s = size * (0.7 + r() * 0.5), x = s + r() * (width - 2 * s), y = s + r() * (height - 2 * s);
    if (Math.hypot(x - tx, y - ty) < (s + size) * 0.9 || others.some((o) => Math.hypot(x - o.x, y - o.y) < (s + o.size) * 0.8)) continue;
    others.push({ x, y, size: s, shape: pick(r, ["circle", "square", "bar"]), hue: Math.floor(r() * 360) });
  }
  const lines = Array.from({ length: 14 }, (_, i) => ({ y: 30 + i * ((height - 60) / 14), x: 30 + r() * 40, w: width * (0.4 + r() * 0.45) }));
  return { target, others, lines };
}

// Grab: objects drawn back to front, each tapped once at a seeded point inside its visible part.
export function grabLayout(seed, { width, height, count, touching, thin }) {
  const r = rng(seed), objects = [];
  for (let tries = 0; objects.length < count && tries < 500; tries++) {
    const size = Math.min(width, height) * (0.18 + r() * 0.12);
    const x = size + r() * (width - 2 * size), y = size + r() * (height - 2 * size);
    const gap = touching ? 0.55 : 1.15;
    if (objects.some((o) => Math.hypot(x - o.x, y - o.y) < (size + o.size) * 0.5 * gap)) continue;
    const kinds = thin ? ["lollipop", "fork", "ellipse", "box"] : ["ellipse", "box", "star", "cup"];
    objects.push({ x, y, size, kind: kinds[objects.length % kinds.length], hue: touching ? 20 + Math.floor(r() * 40) : Math.floor(r() * 360),
      angle: (r() - 0.5) * 0.8, light: 35 + Math.floor(r() * 25) });
  }
  return objects;
}

// Whiteboard: board corners in the photo, clockwise from top left, in pixels.
export function boardLayout(seed, { width, height, tilt, shadow, clutter }) {
  const r = rng(seed), j = (k) => (r() - 0.5) * 2 * k;
  const left = 0.1 + r() * 0.05, right = 0.9 - r() * 0.05, top = 0.1 + r() * 0.05, bottom = 0.9 - r() * 0.05;
  // Perspective: one side shorter than the other, then a jitter on every corner.
  const squeeze = tilt * (0.6 + r() * 0.4), side = r() < 0.5 ? -1 : 1;
  const pts = [
    [left + j(tilt * 0.3), top + (side < 0 ? squeeze : 0) + j(tilt * 0.2)],
    [right + j(tilt * 0.3), top + (side > 0 ? squeeze : 0) + j(tilt * 0.2)],
    [right + j(tilt * 0.3), bottom - (side > 0 ? squeeze : 0) + j(tilt * 0.2)],
    [left + j(tilt * 0.3), bottom - (side < 0 ? squeeze : 0) + j(tilt * 0.2)],
  ].map(([x, y]) => [x * width, y * height]);
  const words = ["plan", "ship", "review", "tests", "launch", "notes", "ideas", "budget", "design", "metrics", "goals", "draft"];
  const lines = Array.from({ length: 6 }, (_, i) => ({
    text: Array.from({ length: 2 + Math.floor(r() * 3) }, () => pick(r, words)).join(" "),
    color: pick(r, ["#1b2a6b", "#202020", "#a3201c", "#1f6b2a"]), y: 0.14 + i * 0.13, x: 0.06 + r() * 0.1,
  }));
  return { corners: pts, lines, shadow: { strength: shadow, angle: r() * Math.PI * 2 }, clutter: clutter ? Math.floor(r() * 1e9) : 0 };
}

// Takes: seconds of recording with a thumbs-up held at each marker, ending each take.
export function takeSchedule(seed, { takes, decoys }) {
  const r = rng(seed), markers = [], other = [];
  let t = 0;
  for (let k = 0; k < takes; k++) {
    t += 2 + r() * 2.5;
    const hold = 0.75 + r() * 0.75;
    markers.push([t, t + hold]);
    t += hold;
  }
  const duration = t + 1 + r();
  // Decoy hands that are not a thumbs-up, inside takes.
  for (let k = 0; k < decoys; k++) {
    const m = markers[k % markers.length], from = k % markers.length ? markers[(k % markers.length) - 1][1] : 0;
    const start = from + 0.5 + r() * Math.max(0, m[0] - from - 1.6);
    other.push([start, Math.min(m[0] - 0.5, start + 0.75)]);
  }
  return { duration, markers, decoys: other.filter(([a, b]) => b > a) };
}
// Thumb_Up scores at the panel's frame times (every `step` seconds) for a seeded recording, as
// the recognizer gives them for a real hand: high while a thumbs-up is held, near zero
// otherwise. dropout is the chance a held frame is missed; spikes adds one-frame false
// positives inside takes (another hand pose); edge puts held frames at either end of a hold
// near the cut-off.
export function thumbScores(seed, { takes, dropout = 0, spikes = 0, edge = false, step = 0.25 }) {
  const S = takeSchedule(seed, { takes, decoys: spikes }), r = rng(seed + 1), scores = [];
  for (let t = 0; t < S.duration; t += step) {
    const hold = S.markers.find(([a, b]) => t >= a && t <= b), decoy = S.decoys.find(([a]) => t >= a && t < a + step);
    let v = r() * 0.1;
    if (hold) {
      const end = t - hold[0] < step || hold[1] - t < step;
      v = r() < dropout ? 0.2 + r() * 0.3 : end && edge ? 0.45 + r() * 0.2 : 0.8 + r() * 0.17;
    } else if (decoy) v = 0.56 + r() * 0.14;
    scores.push(v);
  }
  return { schedule: S, scores };
}
// The true takes: from the end of one marker to the start of the next, as the panel cuts them.
export const trueTakes = ({ markers }) => {
  let from = 0;
  return markers.map(([a, b]) => {
    const take = [from, a];
    from = b;
    return take;
  });
};

// Mean signed-free PSNR in dB on luminance over the pixels a 0/1 mask selects.
export function maskedPsnr(reference, actual, mask) {
  let sum = 0, count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const k = 4 * i, y = (d) => 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
    const e = y(reference) - y(actual);
    sum += e * e;
    count++;
  }
  if (!count) throw Error("Empty mask");
  return sum ? 10 * Math.log10((255 * 255 * count) / sum) : 99;
}

// Pixels outside a 0/1 mask whose RGB changed at all.
export function changedOutside(before, after, mask) {
  let changed = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) continue;
    const k = 4 * i;
    if (before[k] !== after[k] || before[k + 1] !== after[k + 1] || before[k + 2] !== after[k + 2]) changed++;
  }
  return changed;
}

// Saliency against a known target (both on one grid). NSS: mean z-scored saliency inside the
// target. AUC: chance that a target cell outranks a cell outside it (ties count half).
export function saliencyScores(values, target) {
  const n = values.length, m = mean(Array.from(values));
  const sd = Math.sqrt(values.reduce((t, v) => t + (v - m) ** 2, 0) / n) || 1;
  const inside = [], outside = [];
  for (let i = 0; i < n; i++) (target[i] ? inside : outside).push(values[i]);
  if (!inside.length || !outside.length) throw Error("Target must be part of the map");
  const all = [...inside.map((v) => [v, 1]), ...outside.map((v) => [v, 0])].sort((a, b) => a[0] - b[0]);
  let rankSum = 0;
  for (let i = 0; i < all.length;) {
    let j = i;
    while (j < all.length && all[j][0] === all[i][0]) j++;
    const rank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (all[k][1]) rankSum += rank;
    i = j;
  }
  const auc = (rankSum - (inside.length * (inside.length + 1)) / 2) / (inside.length * outside.length);
  return { nss: (mean(inside) - m) / sd, auc };
}

// Mean and largest distance in pixels between found and true corners, in order.
export function cornerError(found, truth) {
  const d = found.map(([x, y], i) => Math.hypot(x - truth[i][0], y - truth[i][1]));
  return { meanPx: mean(d), maxPx: Math.max(...d) };
}

// Takes found against true takes, both [[start, end]] in seconds. A found take matches a true
// one when both ends are within `tolerance` seconds; each true take matches at most once.
export function takeScores(truth, found, tolerance = 0.5) {
  const used = new Set(), errors = [];
  let right = 0;
  for (const [a, b] of found) {
    let best = -1, err = Infinity;
    truth.forEach(([c, d], i) => {
      const e = Math.max(Math.abs(a - c), Math.abs(b - d));
      if (!used.has(i) && e < err) [best, err] = [i, e];
    });
    if (best >= 0 && err <= tolerance) {
      used.add(best);
      right++;
      errors.push(err);
    }
  }
  const precision = found.length ? right / found.length : truth.length ? 0 : 1, recall = truth.length ? right / truth.length : 1;
  return { takes: truth.length, found: found.length, right, precision, recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, boundaryS: errors.length ? mean(errors) : null };
}

// Solve the 3x3 homography mapping four src points onto four dst points (h33 = 1).
export function homography(src, dst) {
  const A = [], b = [];
  src.forEach(([x, y], i) => {
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  });
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}
export function project(H, x, y) {
  const z = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z];
}

// Paper evenness: standard deviation of luminance over pixels a 0/1 mask selects.
export function lumaSpread(rgba, mask) {
  const ys = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) ys.push(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
  // No paper left to measure (the corners missed the board): no value, so its gate fails.
  if (!ys.length) return null;
  const m = mean(ys);
  return Math.sqrt(ys.reduce((t, v) => t + (v - m) ** 2, 0) / ys.length);
}

// Dumpling: a held-out set the eight easy faces never show. Two of every three faces wink (one
// eye shut, the expression the landmarker reads worst), half have an open mouth, and some smile
// with it open.
export function heldOutFaces(seed, count) {
  const r = rng(seed), faces = [];
  for (let k = 0; k < count; k++) {
    const both = r() < 0.5 ? 1 : 0, eyes = k % 3 === 0 ? [1, 0] : k % 3 === 1 ? [0, 1] : [both, both];
    faces.push({ eyes, smile: r() < 0.5 ? 1 : 0, open: k % 2 });
  }
  for (let i = faces.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [faces[i], faces[j]] = [faces[j], faces[i]];
  }
  return faces;
}
