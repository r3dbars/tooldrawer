// Quality metrics for tools beyond the first five benchmark tasks. Pure functions with no
// imports, so the benchmark page and Node tests load the same file. Inputs are synthetic
// fixtures and model outputs; nothing here keeps or reports text, only numbers.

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

// Nearest-rank percentile of a list of numbers. Null for an empty list.
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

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

// Word timing error. reference and words are [{ text, start, end }] in seconds. Words are
// aligned by text; only matched words count toward the offsets, and matchRate says how many
// reference words were found. Offsets are absolute, in milliseconds.
export function wordTiming(reference, words) {
  if (!reference.length) throw Error("Empty reference");
  const ref = reference.map((w) => ({ ...w, key: wordKey(w.text) })).filter((w) => w.key);
  const hyp = words.flatMap((w) => {
    const parts = String(w.text ?? "").split(/\s+/).map(wordKey).filter(Boolean);
    // A chunk holding several words keeps its span on the first and last.
    return parts.map((key, i) => ({ key, start: i ? null : w.start, end: i === parts.length - 1 ? w.end : null }));
  });
  const starts = [], ends = [], pairs = alignTokens(ref.map((w) => w.key), hyp.map((w) => w.key));
  for (const [i, j] of pairs) {
    if (hyp[j].start != null && Number.isFinite(hyp[j].start)) starts.push(Math.abs(hyp[j].start - ref[i].start) * 1000);
    if (hyp[j].end != null && Number.isFinite(hyp[j].end)) ends.push(Math.abs(hyp[j].end - ref[i].end) * 1000);
  }
  const matched = pairs.length;
  const both = [...starts, ...ends];
  return {
    count: ref.length, matched, matchRate: matched / ref.length,
    startMeanMs: mean(starts), startP95Ms: percentile(starts, 95),
    endMeanMs: mean(ends), endP95Ms: percentile(ends, 95),
    meanMs: mean(both), p95Ms: percentile(both, 95),
  };
}

// A 0/1 mask from [x, y, w, h] boxes, clipped to the image.
export function boxMask(boxes, width, height) {
  const mask = new Uint8Array(width * height);
  for (const [x, y, w, h] of boxes) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.ceil(x + w)), y1 = Math.min(height, Math.ceil(y + h));
    for (let r = y0; r < y1; r++) mask.fill(1, r * width + x0, r * width + Math.max(x0, x1));
  }
  return mask;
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

// How many objects a mask covers. objects is a list of 0/1 masks, one per object; an object is
// covered when at least `share` of its pixels are set in actual. For privacy masks a missed
// face matters more than a loose edge.
export function coverage(objects, actual, share = 0.95) {
  let covered = 0;
  for (const object of objects) {
    let total = 0, hit = 0;
    for (let i = 0; i < object.length; i++) if (object[i]) { total++; if (actual[i]) hit++; }
    if (total && hit / total >= share) covered++;
  }
  return { objects: objects.length, covered, recall: objects.length ? covered / objects.length : 1 };
}

// A cell as a person would compare it: trimmed, inner whitespace collapsed, case ignored. A
// leading quote that a CSV export adds before = + - @ is dropped.
export const cellKey = (value) => String(value ?? "").normalize("NFKC").replace(/^'(?=[=+\-@])/, "")
  .trim().replace(/\s+/g, " ").toLowerCase();

function clean(rows) {
  return rows.map((row) => {
    const cells = row.map(cellKey);
    while (cells.length && !cells.at(-1)) cells.pop();
    return cells;
  }).filter((row) => row.length);
}

// Cell-level precision and recall of a table, and the share of reference rows read exactly.
// Rows are aligned in order (a split or merged row costs its cells, not every later row); a
// cell matches when its row is aligned and the same column holds the same text.
export function tableScores(reference, actual) {
  const ref = clean(reference), out = clean(actual);
  if (!ref.length) throw Error("Empty reference");
  const same = (a, b) => a.reduce((n, cell, k) => n + (cell && cell === b[k] ? 1 : 0), 0);
  const m = ref.length, n = out.length;
  const dp = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++) {
      const s = same(ref[i - 1], out[j - 1]);
      dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1], s ? dp[i - 1][j - 1] + s : 0);
    }
  let matched = 0, exact = 0;
  for (let i = m, j = n; i > 0 && j > 0;) {
    const s = same(ref[i - 1], out[j - 1]);
    if (s && dp[i][j] === dp[i - 1][j - 1] + s) {
      matched += s;
      if (ref[i - 1].length === out[j - 1].length && ref[i - 1].every((c, k) => c === out[j - 1][k])) exact++;
      i--; j--;
    } else if (dp[i][j] === dp[i - 1][j]) i--;
    else j--;
  }
  const count = (rows) => rows.reduce((t, r) => t + r.filter(Boolean).length, 0);
  const refCells = count(ref), outCells = count(out);
  const precision = outCells ? matched / outCells : 0, recall = matched / refCells;
  return {
    rows: m, refCells, outCells, matched, precision, recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    exactRows: exact, exactRowRate: exact / m,
  };
}

// RFC 4180 rows from CSV text, as the tools save it (optional BOM, quoted cells, CRLF).
export function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = String(text).replace(/^\ufeff/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// Character n-gram counts with whitespace removed, as chrF counts them.
function grams(text, n) {
  const chars = [...String(text).replace(/\s+/g, "")];
  const counts = new Map();
  for (let i = 0; i + n <= chars.length; i++) {
    const g = chars.slice(i, i + n).join("");
    counts.set(g, (counts.get(g) || 0) + 1);
  }
  return counts;
}

// chrF (character n-gram F-score, n = 1..6, beta = 2) over a corpus, on a 0-100 scale. Same
// definition as sacreBLEU's default chrF: statistics are summed over segments, then precision
// and recall are averaged over the orders both sides have.
export function chrF(hypotheses, references, { order = 6, beta = 2 } = {}) {
  if (hypotheses.length !== references.length || !references.length) throw Error("Segment count mismatch");
  const stats = Array.from({ length: order }, () => ({ hyp: 0, ref: 0, match: 0 }));
  hypotheses.forEach((hypothesis, k) => {
    for (let n = 1; n <= order; n++) {
      const h = grams(hypothesis ?? "", n), r = grams(references[k], n), s = stats[n - 1];
      for (const v of h.values()) s.hyp += v;
      for (const [g, v] of r) { s.ref += v; s.match += Math.min(v, h.get(g) || 0); }
    }
  });
  let precision = 0, recall = 0, orders = 0;
  for (const s of stats) {
    if (!s.hyp || !s.ref) continue;
    precision += s.match / s.hyp;
    recall += s.match / s.ref;
    orders++;
  }
  if (!orders) return 0;
  precision /= orders;
  recall /= orders;
  const f = beta * beta;
  return precision + recall ? (100 * (1 + f) * precision * recall) / (f * precision + recall) : 0;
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

// Line art against a reference outline, both 0/1 masks. Precision: share of inked pixels within
// `tolerance` of the outline. Recall: share of outline pixels within `tolerance` of ink.
export function lineScores(reference, ink, width, height, tolerance = 3) {
  if (reference.length !== width * height || ink.length !== reference.length) throw Error("Mask size mismatch");
  const toRef = distance(reference, width, height, tolerance + 1), toInk = distance(ink, width, height, tolerance + 1);
  let rn = 0, an = 0, rHit = 0, aHit = 0;
  for (let i = 0; i < reference.length; i++) {
    if (reference[i]) { rn++; if (toInk[i] <= tolerance) rHit++; }
    if (ink[i]) { an++; if (toRef[i] <= tolerance) aHit++; }
  }
  const precision = an ? aHit / an : rn ? 0 : 1, recall = rn ? rHit / rn : 1;
  return { inked: an, outline: rn, precision, recall, f: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
}

// Pixels where a label map changes: each pixel whose right or lower neighbour has another label.
export function labelEdges(labels, width, height) {
  const out = new Uint8Array(labels.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if ((x < width - 1 && labels[i] !== labels[i + 1]) || (y < height - 1 && labels[i] !== labels[i + width])) out[i] = 1;
    }
  return out;
}

// Share of speech labelled with the right speaker, as a person reading the labels would judge
// it. reference is [{ id, start, end }] in seconds; labelAt(t) gives the label shown for speech
// at t and is called in time order. Scored in 10 ms frames inside reference turns, leaving out
// `collar` seconds at each turn edge, under the best one-to-one match of labels to speakers.
export function speakerAccuracy(reference, labelAt, { collar = 0.25, step = 0.01 } = {}) {
  if (!reference.length) throw Error("Empty reference");
  const refIds = [...new Set(reference.map((t) => t.id))], counts = new Map();
  let frames = 0;
  for (const turn of [...reference].sort((a, b) => a.start - b.start))
    for (let t = turn.start + collar; t < turn.end - collar; t += step) {
      const key = refIds.indexOf(turn.id) + "|" + labelAt(t);
      counts.set(key, (counts.get(key) || 0) + 1);
      frames++;
    }
  const labels = [...new Set([...counts.keys()].map((k) => k.split("|")[1]))];
  let best = 0;
  const assign = (a, used, total) => {
    if (a === refIds.length) return void (best = Math.max(best, total));
    assign(a + 1, used, total);
    for (const l of labels) if (!used.has(l)) { used.add(l); assign(a + 1, used, total + (counts.get(a + "|" + l) || 0)); used.delete(l); }
  };
  assign(0, new Set(), 0);
  return { speakers: refIds.length, seconds: frames * step, accuracy: frames ? best / frames : 1 };
}

// Duplicate suggestions against the true person behind each row. pairs are the [i, j] pairs a
// rule flags. Precision: share of flagged pairs that are one person. Recall: share of the merges
// a list needs (rows minus people) that a reviewer accepting only true pairs could make.
export function pairScores(person, pairs) {
  const parent = person.map((_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  let right = 0;
  for (const [i, j] of pairs) {
    if (person[i] !== person[j]) continue;
    right++;
    parent[root(i)] = root(j);
  }
  const needed = person.length - new Set(person).size;
  const made = person.length - new Set(person.map((_, i) => root(i))).size;
  const precision = pairs.length ? right / pairs.length : 1, recall = needed ? made / needed : 1;
  return { pairs: pairs.length, right, needed, made, precision, recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
}

// Search results: hits are [{ mode, rank }], rank 1 for the first result, 0 when the wanted item
// is not returned. Per mode: share found first, and mean reciprocal rank.
export function rankScores(hits) {
  const out = {};
  for (const mode of [...new Set(hits.map((h) => h.mode))]) {
    const list = hits.filter((h) => h.mode === mode);
    out[mode] = { queries: list.length, top1: list.filter((h) => h.rank === 1).length / list.length,
      mrr: list.reduce((t, h) => t + (h.rank ? 1 / h.rank : 0), 0) / list.length };
  }
  return out;
}
