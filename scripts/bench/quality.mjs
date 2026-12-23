// Mask, image and word-matching measures for the benchmark tasks. Pure functions with no imports,
// so the benchmark page and Node tests load the same file. Inputs are synthetic fixtures and model
// outputs; nothing here keeps or reports text, only numbers.

// Seeded generator (mulberry32). The same seed always draws the same fixture.
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Lowercase letters and digits only, so "Friday." matches "friday".
export const wordKey = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

// Indices [i, j] of equal tokens on one minimum-edit alignment of a and b. Small inputs only.
export function alignTokens(a, b) {
  const m = a.length, n = b.length;
  if (m * n > 4e6) throw Error("Too many tokens to align");
  const cost = new Uint32Array((m + 1) * (n + 1));
  const at = (i, j) => i * (n + 1) + j;
  for (let i = 0; i <= m; i++) cost[at(i, 0)] = i;
  for (let j = 0; j <= n; j++) cost[at(0, j)] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      cost[at(i, j)] = Math.min(cost[at(i - 1, j - 1)] + (a[i - 1] === b[j - 1] ? 0 : 1),
        cost[at(i - 1, j)] + 1, cost[at(i, j - 1)] + 1);
  const pairs = [];
  for (let i = m, j = n; i > 0 && j > 0;) {
    const same = a[i - 1] === b[j - 1];
    if (cost[at(i, j)] === cost[at(i - 1, j - 1)] + (same ? 0 : 1)) {
      if (same) pairs.push([i - 1, j - 1]);
      i--; j--;
    } else if (cost[at(i, j)] === cost[at(i - 1, j)] + 1) i--;
    else j--;
  }
  return pairs.reverse();
}

// A 0/1 mask from an alpha plane (0-255) at the same threshold as maskScores.
export const binaryMask = (alpha, threshold = 128) => Uint8Array.from(alpha, (a) => (a >= threshold ? 1 : 0));

// Pixels on a mask's edge: set, with an unset 4-neighbour. The image border is not an edge.
function edge(mask, width, height) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      if ((x > 0 && !mask[i - 1]) || (x < width - 1 && !mask[i + 1]) ||
        (y > 0 && !mask[i - width]) || (y < height - 1 && !mask[i + width])) out[i] = 1;
    }
  return out;
}

// Chessboard distance to the nearest set pixel, capped at cap.
function distance(set, width, height, cap) {
  const d = new Uint16Array(set.length).fill(cap);
  for (let i = 0; i < set.length; i++) if (set[i]) d[i] = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, d[i - width] + 1);
        if (x > 0) v = Math.min(v, d[i - width - 1] + 1);
        if (x < width - 1) v = Math.min(v, d[i - width + 1] + 1);
      }
      d[i] = v;
    }
  for (let y = height - 1; y >= 0; y--)
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      let v = d[i];
      if (x < width - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < height - 1) {
        v = Math.min(v, d[i + width] + 1);
        if (x < width - 1) v = Math.min(v, d[i + width + 1] + 1);
        if (x > 0) v = Math.min(v, d[i + width - 1] + 1);
      }
      d[i] = v;
    }
  return d;
}

// IoU and boundary F-score of two 0/1 masks. A boundary pixel counts as matched when the other
// mask's boundary lies within `tolerance` pixels. Two empty masks agree fully.
export function regionScores(reference, actual, width, height, tolerance = 2) {
  if (reference.length !== width * height || actual.length !== reference.length) throw Error("Mask size mismatch");
  let inter = 0, union = 0;
  for (let i = 0; i < reference.length; i++) {
    const r = reference[i] ? 1 : 0, a = actual[i] ? 1 : 0;
    inter += r & a;
    union += r | a;
  }
  const re = edge(reference, width, height), ae = edge(actual, width, height);
  const rd = distance(re, width, height, tolerance + 1), ad = distance(ae, width, height, tolerance + 1);
  let rn = 0, an = 0, rHit = 0, aHit = 0;
  for (let i = 0; i < re.length; i++) {
    if (re[i]) { rn++; if (ad[i] <= tolerance) rHit++; }
    if (ae[i]) { an++; if (rd[i] <= tolerance) aHit++; }
  }
  const precision = an ? aHit / an : rn ? 0 : 1;
  const recall = rn ? rHit / rn : an ? 0 : 1;
  return {
    iou: union ? inter / union : 1,
    boundaryPrecision: precision, boundaryRecall: recall,
    boundaryF: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
  };
}

// Holes a cutout punches through its subject. A hole is a connected clear region (4-neighbour)
// of a 0/1 mask that touches no image edge, so it is enclosed by the subject. It is real when
// the reference is clear there too (a mug handle, the gap between spokes) and false when at
// least half of it is reference subject (an eye or a nose cut out). Holes smaller than
// `minShare` of the reference subject's area are speckle and ignored. `filled` counts the
// reference's own holes that the actual mask covers by at least half.
export function enclosedHoles(reference, actual, width, height, minShare = 0.0005) {
  if (reference.length !== width * height || actual.length !== reference.length) throw Error("Mask size mismatch");
  let subject = 0;
  for (let i = 0; i < reference.length; i++) if (reference[i]) subject++;
  const min = Math.max(4, subject * minShare);
  const holes = (mask, other) => {
    const seen = new Uint8Array(mask.length), stack = new Int32Array(mask.length), found = [];
    for (let start = 0; start < mask.length; start++) {
      if (mask[start] || seen[start]) continue;
      let top = 0, area = 0, covered = 0, edge = false;
      stack[top++] = start;
      seen[start] = 1;
      while (top) {
        const i = stack[--top], x = i % width, y = (i - x) / width;
        area++;
        if (other[i]) covered++;
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true;
        if (x > 0 && !mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[top++] = i - 1; }
        if (x < width - 1 && !mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[top++] = i + 1; }
        if (y > 0 && !mask[i - width] && !seen[i - width]) { seen[i - width] = 1; stack[top++] = i - width; }
        if (y < height - 1 && !mask[i + width] && !seen[i + width]) { seen[i + width] = 1; stack[top++] = i + width; }
      }
      if (!edge && area >= min) found.push({ area, covered });
    }
    return found;
  };
  const cut = holes(actual, reference), own = holes(reference, actual);
  const wrong = cut.filter(h => h.covered * 2 >= h.area);
  return {
    falseHoles: wrong.length,
    falseHoleShare: subject ? wrong.reduce((a, h) => a + h.covered, 0) / subject : 0,
    realHoles: cut.length - wrong.length,
    filledHoles: own.filter(h => h.covered * 2 >= h.area).length,
  };
}

// Peak signal-to-noise ratio in dB of two RGBA images of the same size, on luminance (BT.601),
// ignoring `border` pixels on every side. Infinity when identical.
export function psnr(reference, actual, width, height, border = 0) {
  if (reference.length !== width * height * 4 || actual.length !== reference.length) throw Error("Image size mismatch");
  let sum = 0, count = 0;
  const y = (d, k) => 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
  for (let r = border; r < height - border; r++)
    for (let c = border; c < width - border; c++) {
      const k = 4 * (r * width + c), e = y(reference, k) - y(actual, k);
      sum += e * e;
      count++;
    }
  if (!count) throw Error("Empty image");
  return sum ? 10 * Math.log10((255 * 255 * count) / sum) : Infinity;
}
