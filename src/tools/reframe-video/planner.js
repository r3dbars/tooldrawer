// Decides where the vertical crop goes at every moment of a wide video.
//
// prepare(analysis) once per video, planVideo(analysis, edits) once per edit,
// cameraAt(plan, t) once per displayed or saved frame. Pure: no page, no model,
// no clock, no randomness, and only + - * / min max, so every browser gives the
// same plan. Boxes are upright source pixels and times are source seconds.
import { closingReply } from "./closing-reply.js";

export const K = Object.freeze({
  DT: 0.04, EPS: 5e-4,
  // speech
  MEDIAN_N: 5, GAUSS: [0.0439, 0.1724, 0.4578, 0.8226, 1, 0.8226, 0.4578, 0.1724, 0.0439],
  ON: 0.5, OFF: 0.35, DELTA: 0.15, BOTH: 0.86, RISE: 0.65, VAD_ON: 0.5, VAD_HANG: 0.2,
  T_MIN_HOLD: 1.4, T_CONFIRM: 0.55, T_LEAK: 0.12, T_LEAD_IN: 0.10, T_LOOKBACK: 0.4,
  T_REMAIN: 0.5, T_INTERJECT: 1.0, T_RESUME: 0.6, T_TAIL: 0.7, T_QUIET: 3.0,
  T_FACE_LOSS: 1.0, T_BODY_HOLD: 4.0, T_CONFIRM_BLIND: 0.8, T_SEEN: 0.25, BLIND_SCORE: 0.6, VOICE_BONUS: 0.15,
  // layouts
  SAME_FRAME: 0.35, GROUP_EXTENT: 0.8, T_CROSSTALK: 1.5, T_RISE: 0.6, T_SPLIT_MIN: 2.5, T_SPLIT_EXIT: 1.0,
  RAPID_N: 4, RAPID_LEN: 2.2,
  // camera, in crop widths (x) or crop heights (y)
  DZ_X: 0.12, DZ_Y: 0.08, DZ_WIDE: 1.5, WIDE_SHARE: 0.2, LEAN_MAX: 0.30, LEAN_TIME: 2.5, MOVES_PER_MIN: 6,
  STILL_N: 23, HOLD_MIN: 0.8, HOLD_COST: 0.8, RDP: 0.06,
  V: 0.35, A: 0.8, GEARS: [1, 1.5, 2, 3, 4], EDGE: 0.04, TELEPORT_V: 3, SNAP: 0.06,
  // composition
  EYE: 0.32, EYE_SPLIT: 0.36, HAIR: 0.35, HEADROOM: 0.03, FACE_MIN: 0.14, ZOOM_MAX: 1.35, UPSCALE_MAX: 2.4,
  FACE_SPLIT: 0.28, SPLIT_GAP: 4, LOOK_GAIN: 0.35, LOOK_MAX: 0.06, PASS_AR: 0.01,
  // shots too short to be a section of their own
  FLASH: 0.35, FADE: 0.5,
  // a crowd: more than CROWD people in view for half the shot
  CROWD: 4, STEADY: 0.6, BACKGROUND: 1 / 3,
});
const clamp = (v, a, b) => a > b ? (a + b) / 2 : v < a ? a : v > b ? b : v;
const G_SUM = K.GAUSS.reduce((a, b) => a + b, 0);
const UNSET = {};

function kthSmallest(s, k) { // introselect: quickselect with linear work budget -> O(n log n) worst case
  let lo = 0, hi = s.length - 1, budget = s.length * 4;
  while (lo < hi) {
    budget -= hi - lo + 1;
    if (budget < 0) { s.subarray(lo, hi + 1).sort(); break; }
    let pivot = s[(lo + hi) >> 1];
    const a = s[lo], c = s[hi];
    if (a < pivot) { if (pivot > c) pivot = a < c ? c : a; } else if (pivot < c) pivot = a < c ? a : c;
    let i = lo, j = hi;
    while (i <= j) {
      while (s[i] < pivot) i++;
      while (s[j] > pivot) j--;
      if (i <= j) { const tmp = s[i]; s[i] = s[j]; s[j] = tmp; i++; j--; }
    }
    if (j < k) lo = i;
    if (k < i) hi = j;
  }
  return s[k];
}
function medianOwned(s, n) {
  if (!n) return NaN;
  const view = n === s.length ? s : s.subarray(0, n);
  let hasNaN = false;
  for (let i = 0; i < n; i++) if (view[i] !== view[i]) { hasNaN = true; break; }
  if (n <= 32 || hasNaN) { view.sort(); return (view[(n - 1) >> 1] + view[n >> 1]) / 2; }
  const hi = n >> 1;
  let upper = kthSmallest(view, hi), lt = 0, nz = 0;
  if (upper === 0) {
    for (let i = 0; i < n; i++) { const v = view[i]; if (v < 0) lt++; else if (v === 0 && 1 / v < 0) nz++; }
    upper = hi < lt + nz ? -0 : 0;
  }
  if (n & 1) return (upper + upper) / 2; // Match the sorted median even on overflow.
  let lower = -Infinity;
  for (let i = 0; i < hi; i++) if (view[i] > lower) lower = view[i];
  if (upper === 0 && lower === 0) lower = hi - 1 < lt + nz ? -0 : 0;
  return (lower + upper) / 2;
}
export const median = a => { const s = Float64Array.from(a); return medianOwned(s, s.length); };

// ---------- signals ----------
export function medianFilter(x, n) { // sorted sliding window; shrinks evenly at the ends, never below 3 samples
  const N = x.length, out = new Float64Array(N);
  if (!N) return out;
  const v0 = x[0];
  let same = typeof v0 === "number" && v0 === v0 && v0 !== 0, special = false;
  for (let i = 0; i < N; i++) {
    const v = x[i];
    if (typeof v !== "number" || v !== v || (v === 0 && 1 / v < 0)) { special = true; same = false; break; }
    if (v !== v0) same = false;
  }
  if (same) { out.fill((v0 + v0) / 2); return out; }
  const r = Math.min(n >> 1, N);
  if (special) {
    const w = [], find = v => { let a = 0, b = w.length; while (a < b) { const m = (a + b) >> 1; if (w[m] < v) a = m + 1; else b = m; } return a; };
    for (let i = 0, a = 0, b = -1; i < N; i++) {
      const q = Math.max(2, Math.min(r, i, N - 1 - i)), to = Math.min(N - 1, i + q), from = Math.max(0, i - q);
      while (b < to) { const v = x[++b]; w.splice(find(v), 0, v); }
      while (a < from) w.splice(find(x[a++]), 1);
      out[i] = (w[(w.length - 1) >> 1] + w[w.length >> 1]) / 2;
    }
    return out;
  }
  const Q = Math.max(2, Math.min(r, (N - 1) >> 1)), w = new Float64Array(Math.min(N, 2 * Q + 2));
  let len = 0, a = 0, b = -1;
  const pos = (v, hi) => { let lo = 0; while (lo < hi) { const m = (lo + hi) >> 1; if (w[m] < v) lo = m + 1; else hi = m; } return lo; };
  const step = i => {
    const q = Math.max(2, Math.min(r, i, N - 1 - i)), to = i + q < N - 1 ? i + q : N - 1, from = i - q > 0 ? i - q : 0;
    while (b < to) { const v = x[++b], lo = pos(v, len); for (let k = len; k > lo; k--) w[k] = w[k - 1]; w[lo] = v; len++; }
    while (a < from) { const lo = pos(x[a++], len); len--; for (let k = lo; k < len; k++) w[k] = w[k + 1]; }
    out[i] = (w[(len - 1) >> 1] + w[len >> 1]) / 2;
  };
  const midStart = Q + 1, midEnd = N - 1 - Q;
  if (midStart > midEnd) { for (let i = 0; i < N; i++) step(i); return out; }
  for (let i = 0; i < midStart; i++) step(i);
  for (let i = midStart, winLen = len; i <= midEnd; i++) {
    const oldV = x[a++], newV = x[++b];
    if (oldV !== newV) {
      let k = pos(oldV, winLen);
      if (newV > oldV) while (k + 1 < winLen && w[k + 1] < newV) { w[k] = w[k + 1]; k++; }
      else while (k > 0 && w[k - 1] > newV) { w[k] = w[k - 1]; k--; }
      w[k] = newV;
    }
    out[i] = (w[Q] + w[Q]) / 2;
  }
  for (let i = midEnd + 1; i < N; i++) step(i);
  return out;
}
// Symmetric smoothing that skips missing (NaN) samples instead of inventing them.
export function smoothScore(raw) {
  const n = raw.length, mid = new Float64Array(n), out = new Float64Array(n), g = K.GAUSS, r = g.length >> 1, m = K.MEDIAN_N >> 1;
  const w = new Float64Array(K.MEDIAN_N), typed = ArrayBuffer.isView(raw);
  const medAt = i => {
    let len = 0;
    const start = i > m ? i - m : 0, end = i + m < n ? i + m : n - 1;
    if (typed) for (let j = start; j <= end; j++) { const v = raw[j]; if (v !== v) continue; let k = len++; while (k > 0 && w[k - 1] > v) { w[k] = w[k - 1]; k--; } w[k] = v; }
    else { for (let j = start; j <= end; j++) if (raw[j] === raw[j]) w[len++] = raw[j]; w.subarray(0, len).sort(); }
    return (w[(len - 1) >> 1] + w[len >> 1]) / 2;
  };
  if (typed && n >= 5) {
    for (let i = 0; i < 2; i++) mid[i] = raw[i] !== raw[i] ? NaN : medAt(i);
    let ok = 0;
    for (let j = 0; j < 4; j++) ok = raw[j] === raw[j] ? ok + 1 : 0;
    for (let i = 2, lim = n - 2; i < lim; i++) {
      const r2 = raw[i + 2]; ok = r2 === r2 ? ok + 1 : 0;
      if (ok >= 5) {
        let a = raw[i - 2], b = raw[i - 1], c = raw[i], d = raw[i + 1], t;
        if (a > b) { t = a; a = b; b = t; } if (c > d) { t = c; c = d; d = t; }
        if (a > c) { t = a; a = c; c = t; t = b; b = d; d = t; }
        a = r2; if (a > b) { t = a; a = b; b = t; }
        const middle = a > c ? (a < d ? a : d) : (b < c ? b : c);
        mid[i] = (middle + middle) / 2;
      } else mid[i] = raw[i] !== raw[i] ? NaN : medAt(i);
    }
    for (let i = n - 2; i < n; i++) mid[i] = raw[i] !== raw[i] ? NaN : medAt(i);
  } else for (let i = 0; i < n; i++) mid[i] = raw[i] !== raw[i] ? NaN : medAt(i);
  const endI = n - r;
  for (let i = 0; i < n && i < r; i++) out[i] = NaN;
  for (let i = endI > r ? endI : r; i < n; i++) out[i] = NaN;
  if (endI > r) {
    const [g0, g1, g2, g3, g4, g5, g6, g7, g8] = g;
    let ok = 0;
    for (let j = 0; j < 2 * r; j++) ok = mid[j] === mid[j] ? ok + 1 : 0;
    for (let i = r; i < endI; i++) {
      const m4 = mid[i + 4]; ok = m4 === m4 ? ok + 1 : 0;
      if (ok >= 9) out[i] = (((((((((0 + mid[i - 4] * g0) + mid[i - 3] * g1) + mid[i - 2] * g2) + mid[i - 1] * g3) + mid[i] * g4) + mid[i + 1] * g5) + mid[i + 2] * g6) + mid[i + 3] * g7) + m4 * g8) / G_SUM;
      else if (mid[i] !== mid[i]) out[i] = NaN;
      else { let s = 0, wt = 0; for (let j = -r; j <= r; j++) { const v = mid[i + j]; if (v === v) { const gj = g[j + r]; s += v * gj; wt += gj; } } out[i] = s / wt; }
    }
  }
  return out;
}

// ---------- the path solver (one axis, one uncut span) ----------
const range = (x, a, b) => { let lo = Infinity, hi = -Infinity; for (let i = a; i < b; i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; } return [lo, hi]; };

// Longest total still time for the fewest holds. Works on 0.2 s bins.
export function findHolds(x, dz) {
  const B = 5, n = x.length, m = Math.ceil(n / B), lo = new Float64Array(m), hi = new Float64Array(m);
  for (let b = 0; b < m; b++) {
    let l = Infinity, h = -Infinity;
    for (let i = b * B, end = (b + 1) * B < n ? (b + 1) * B : n; i < end; i++) { const v = x[i]; if (v < l) l = v; if (v > h) h = v; }
    lo[b] = l; hi[b] = h;
  }
  const bt = B * K.DT, minBins = Math.ceil(K.HOLD_MIN / bt - 1e-9), best = new Float64Array(m + 1), from = new Int32Array(m + 1).fill(-1);
  // Min and max queues give the earliest start that fits the dead zone.
  // Rank possible starts by best[i] - i * bt, keeping later ties first.
  const minQ = new Int32Array(m), maxQ = new Int32Array(m), val = new Float64Array(m + 1), dq = new Int32Array(m + 1), maxSpan = 2 * dz;
  let minH = 0, minT = 0, maxH = 0, maxT = 0, left = 0, dqH = 0, dqT = 0;
  for (let j = 1; j <= m; j++) {
    const b = j - 1, lb = lo[b], hb = hi[b];
    while (minT > minH && lo[minQ[minT - 1]] >= lb) minT--; minQ[minT++] = b;
    while (maxT > maxH && hi[maxQ[maxT - 1]] <= hb) maxT--; maxQ[maxT++] = b;
    while (left <= b && hi[maxQ[maxH]] - lo[minQ[minH]] > maxSpan) { left++; if (minQ[minH] < left) minH++; if (maxQ[maxH] < left) maxH++; }
    const addI = j - minBins;
    if (addI >= 0) { const vi = val[addI]; while (dqT > dqH && val[dq[dqT - 1]] <= vi) dqT--; dq[dqT++] = addI; }
    while (dqH < dqT && dq[dqH] < left) dqH++;
    best[j] = best[j - 1];
    if (dqH < dqT) {
      // Only prune clear losers. Recompute gains in the original order near the tie tolerance.
      const baseOff = K.HOLD_COST - j * bt + 1e-9 - 1e-10, findR = (hiK, thr) => { let a = dqH, r = hiK; while (a < r) { const m = (a + r + 1) >> 1; if (val[dq[m]] > thr) a = m; else r = m - 1; } return a; };
      if (val[dq[dqH]] > best[j] + baseOff) for (let k = findR(dqT - 1, best[j] + baseOff); k >= dqH;) {
        const i = dq[k], gain = best[i] + (j - i) * bt - K.HOLD_COST;
        if (gain > best[j] + 1e-9) { best[j] = gain; from[j] = i; const nextNeed = best[j] + baseOff; if (val[dq[dqH]] <= nextNeed) break; k = findR(k - 1, nextNeed); } else k--;
      }
    }
    val[j] = best[j] - j * bt;
  }
  const holds = [];
  for (let j = m; j > 0;) {
    if (from[j] < 0) { j--; continue; }
    let l = Infinity, h = -Infinity;
    for (let b = from[j]; b < j; b++) { if (lo[b] < l) l = lo[b]; if (hi[b] > h) h = hi[b]; }
    holds.push({ a: from[j] * B, b: j * B < n ? j * B : n, at: (l + h) / 2 });
    j = from[j];
  }
  return holds.reverse();
}
function rdpRange(x, a0, b0, va0, vb0, eps, keep) { // iterative in-order RDP; avoids recursion overflow
  const stA = [a0], stB = [b0], stVa = [va0], stVb = [vb0];
  while (stA.length) {
    const a = stA.pop(), b = stB.pop(), va = stVa.pop(), vb = stVb.pop();
    if (a < 0) { keep.push(-1 - a); continue; }
    const dx = vb - va, span = b - a;
    let worst = eps, k = -1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(x[i] - (va + dx * (i - a) / span)); if (d > worst) { worst = d; k = i; } }
    if (k < 0) continue;
    const vk = x[k];
    stA.push(k, -1 - k, a); stB.push(b, 0, k); stVa.push(vk, 0, va); stVb.push(vb, 0, vk);
  }
}
// Someone leans out and comes back to the same place: keep one hold.
function joinLeans(holds, x, lean) {
  const out = [], H = holds.length;
  for (let idx = 0; idx < H;) {
    let a = holds[idx++], aLo = Infinity, aHi = -Infinity, haveRange = false;
    for (;;) {
      let end = idx;
      while (end < H && (holds[end].a - a.b) * K.DT <= K.LEAN_TIME) end++;
      let merged = false;
      for (let j = end - 1; j >= idx; j--) {
        const b = holds[j];
        if (Math.abs(a.at - b.at) > K.DZ_X) continue;
        const la = a.b - a.a, lb = b.b - b.a, at = (a.at * la + b.at * lb) / (la + lb);
        if (!haveRange) { [aLo, aHi] = range(x, a.a, a.b); haveRange = true; }
        const [gl, gh] = range(x, a.b, b.b), lo = gl < aLo ? gl : aLo, hi = gh > aHi ? gh : aHi;
        if (Math.max(hi - at, at - lo) > lean) continue;
        a = { a: a.a, b: b.b, at }; aLo = lo; aHi = hi; idx = j + 1; merged = true; break;
      }
      if (!merged) break;
    }
    out.push(a);
  }
  return out;
}
// Holds stay flat. Between them the subject's own path, reduced to straight runs.
export function rough(x, dz, lean = K.LEAN_MAX) {
  const holds = joinLeans(findHolds(x, dz), x, lean), n = x.length, q = new Float64Array(n), ptI = [], ptV = [], eps = K.RDP * dz / K.DZ_X;
  const add = (i, v) => { if (!ptI.length || ptI[ptI.length - 1] < i) { ptI.push(i); ptV.push(v); } };
  const walk = (a, b, va, vb) => { if (b - a < 2) return; const keep = []; rdpRange(x, a, b, va, vb, eps, keep); for (let m = 0; m < keep.length; m++) add(keep[m], x[keep[m]]); };
  if (!holds.length) { add(0, x[0]); walk(0, n - 1, x[0], x[n - 1]); add(n - 1, x[n - 1]); }
  for (let i = 0; i < holds.length; i++) {
    const h = holds[i];
    if (!i && h.a > 0) { add(0, x[0]); walk(0, h.a, x[0], h.at); }
    if (i) walk(holds[i - 1].b - 1, h.a, holds[i - 1].at, h.at);
    add(h.a, h.at); add(h.b - 1, h.at);
  }
  const last = holds.length ? holds[holds.length - 1] : null;
  if (last && last.b < n) { walk(last.b - 1, n - 1, last.at, x[n - 1]); add(n - 1, x[n - 1]); }
  for (let p = 0, i = 0, lastP = ptI.length - 1; i < n; i++) {
    while (p < lastP - 1 && i >= ptI[p + 1]) p++;
    const ia = ptI[p], va = ptV[p], p1 = p < lastP ? p + 1 : lastP, ib = ptI[p1], vb = ptV[p1];
    q[i] = ib > ia ? va + (vb - va) * (i - ia) / (ib - ia) : va;
  }
  return { q, moves: Math.max(0, holds.length - 1) + (holds.length ? 0 : 1) };
}
// Mean of the two slope-limited envelopes: the closest path (in worst-case
// distance) that never moves faster than v. One pass forward, one back.
function slopeLimitInto(up, lo, v, n) {
  const s = v * K.DT;
  for (let i = 1; i < n; i++) { up[i] = Math.min(up[i], up[i - 1] + s); lo[i] = Math.max(lo[i], lo[i - 1] - s); }
  for (let i = n - 2; i >= 0; i--) { up[i] = Math.min(up[i], up[i + 1] + s); lo[i] = Math.max(lo[i], lo[i + 1] - s); }
  for (let i = 0; i < up.length; i++) up[i] = (up[i] + lo[i]) / 2;
  return up;
}
export function slopeLimit(q, v) {
  return slopeLimitInto(Float64Array.from(q), Float64Array.from(q), v, q.length);
}
export const ROUND = 2 * K.V / K.A; // 0.875 s box: turns corners into parabolas, |a| <= 2v/ROUND
function toKnots(p, t0) {
  const n = p.length, out = [[t0, p[0]]];
  for (let i = 1; i < n - 1; i++) if (Math.abs(p[i + 1] - 2 * p[i] + p[i - 1]) > 1e-9) out.push([t0 + i * K.DT, p[i]]);
  if (n > 1) out.push([t0 + (n - 1) * K.DT, p[n - 1]]);
  for (let i = 1, v0 = out[0][1]; i < out.length; i++) if (!(Math.abs(out[i][1] - v0) < 1e-9)) return out;
  return [out[0]];
}
function exactWindowAt(knots, Klen, left, a, b, firstT, firstV, lastT, lastV, w) {
  let sum = 0;
  if (a < firstT) sum += (Math.min(b, firstT) - a) * firstV;
  if (b > lastT) sum += (b - Math.max(a, lastT)) * lastV;
  for (let j = left + 1; j < Klen; j++) {
    const ka = knots[j - 1], ta = ka[0]; if (!(ta < b)) break;
    const kb = knots[j], tb = kb[0], l = Math.max(a, ta), r = Math.min(b, tb);
    if (r <= l) continue;
    const va = ka[1], dv = kb[1] - va, dtSeg = tb - ta;
    sum += (r - l) * ((va + dv * (l - ta) / dtSeg) + (va + dv * (r - ta) / dtSeg)) / 2;
  }
  return sum / w;
}
// Mean of the polyline over [t - w/2, t + w/2]; it is flat beyond its ends.
export function pathAt(knots, t, w = ROUND) {
  const Klen = knots.length;
  if (Klen === 1) return knots[0][1];
  const first = knots[0], last = knots[Klen - 1], a = t - w / 2, b = t + w / 2;
  let lo = 0, hi = Klen - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (knots[m][0] <= a) lo = m; else hi = m - 1; }
  return exactWindowAt(knots, Klen, lo, a, b, first[0], first[1], last[0], last[1], w);
}
// Sweep worst |x[i] - pathAt(knots, t0 + i * DT, w)| using O(1) prefix-integral filtering
// and exact pathAt verification on candidates, with optional early exit past stopAt.
function worstPath(x, knots, t0, w = ROUND, stopAt = Infinity) {
  const n = x.length, Klen = knots.length;
  let worst = 0;
  if (Klen === 1) {
    const v = knots[0][1];
    for (let i = 0; i < n; i++) { const d = Math.abs(x[i] - v); if (d !== d) return NaN; if (d > worst) { worst = d; if (worst > stopAt) return worst; } }
    return worst;
  }
  const firstT = knots[0][0], firstV = knots[0][1], lastT = knots[Klen - 1][0], lastV = knots[Klen - 1][1], half = w / 2, dt = K.DT;
  let usePrefix = Klen > 8 && n >= 64 && w > 0, prefix, margin = 0;
  if (usePrefix) {
    prefix = new Float64Array(Klen);
    let acc = 0, absAcc = 0, maxV = Math.abs(firstV);
    for (let j = 1; j < Klen; j++) {
      const ka = knots[j - 1], kb = knots[j], area = (kb[0] - ka[0]) * (ka[1] + kb[1]) / 2, av = Math.abs(kb[1]);
      acc += area; absAcc += Math.abs(area); prefix[j] = acc; if (av > maxV) maxV = av;
    }
    margin = ((Klen + 64) * 1e-13 * (absAcc + maxV * w)) / w + 1e-11 * maxV;
    if (!Number.isFinite(margin)) usePrefix = false;
  }
  let left = 0, right = 0, lastArea = usePrefix ? prefix[Klen - 1] : 0;
  const evalF = (s, idx) => s <= firstT ? (s - firstT) * firstV : s >= lastT ? lastArea + (s - lastT) * lastV
    : prefix[idx] + (s - knots[idx][0]) * (knots[idx][1] + (knots[idx][1] + (knots[idx + 1][1] - knots[idx][1]) * (s - knots[idx][0]) / (knots[idx + 1][0] - knots[idx][0]))) / 2;
  for (let i = 0; i < n; i++) {
    const xi = x[i], t = t0 + i * dt, a = t - half, b = t + half;
    if (xi !== xi) return NaN;
    while (left + 1 < Klen && knots[left + 1][0] <= a) left++;
    if (usePrefix) {
      while (right + 1 < Klen && knots[right + 1][0] <= b) right++;
      if (Math.abs(xi - (evalF(b, right) - evalF(a, left)) / w) + margin <= worst) continue;
    }
    const d = Math.abs(xi - exactWindowAt(knots, Klen, left, a, b, firstT, firstV, lastT, lastV, w));
    if (d !== d) return NaN;
    if (d > worst) { worst = d; if (worst > stopAt) return worst; }
  }
  return worst;
}
const worstConst = (x, v) => { let w = 0; for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - v); if (d !== d) return NaN; if (d > w) w = d; } return w; };
/** x and half (half face size) in crop units, x already clamped to where the crop may go. */
export function solveAxis(x, { dz = K.DZ_X, half = 0, t0 = 0, lockAt = null } = {}) {
  if (lockAt !== null) return { knots: [[t0, lockAt]], kind: "lock", gear: 0, worst: worstConst(x, lockAt) };
  const calm = medianFilter(x, K.STILL_N), [lo, hi] = range(calm, 0, calm.length), mid = (lo + hi) / 2, room = Math.max(dz, 0.5 - half - K.EDGE);
  const lock = () => ({ knots: [[t0, mid]], kind: "lock", gear: 0, worst: worstConst(x, mid) });
  if (hi - lo <= 2 * dz) return lock();
  let out = 0; for (let i = 0; i < calm.length; i++) if (Math.abs(calm[i] - mid) > dz) out++;
  if (hi - lo <= 2 * dz * K.DZ_WIDE && out / calm.length <= K.WIDE_SHARE) return lock();
  const lean = Math.min(room, K.LEAN_MAX);
  let r = rough(calm, dz, lean);
  if (r.moves / (x.length * K.DT / 60) > K.MOVES_PER_MIN && x.length * K.DT > 10) r = rough(calm, dz * K.DZ_WIDE, lean);
  const up = new Float64Array(r.q.length), loBuf = new Float64Array(r.q.length);
  let res;
  for (let gi = 0; gi < K.GEARS.length; gi++) {
    const gear = K.GEARS[gi], v = K.V * gear;
    up.set(r.q); loBuf.set(r.q); slopeLimitInto(up, loBuf, 2 * v, up.length);
    loBuf.set(up); slopeLimitInto(up, loBuf, v, up.length);
    const knots = toKnots(up, t0), isLast = gi === K.GEARS.length - 1;
    res = { knots, kind: knots.length === 1 ? "lock" : "pan", gear, worst: worstPath(calm, knots, t0, ROUND, isLast ? Infinity : room) };
    if (res.worst <= room) return res;
  }
  return { ...res, lost: true };
}

// ---------- who is talking ----------
/** S: one Float64Array per track (NaN = no face). body: per track Uint8Array. voice: per track Uint8Array or null. */
export function resolveTurns({ S, vad, body, voice, rank, n }) {
  const dt = K.DT, N = S.length, at = s => Math.round(s / dt);
  if (!N) return [];
  const vadHang = at(K.VAD_HANG) + 1, offGap = at(0.3), leadIn = at(K.T_LEAD_IN), minHold = at(K.T_MIN_HOLD);
  const halfMinHold = at(K.T_MIN_HOLD / 2), resumeN = at(K.T_RESUME), confirmN = Math.min(n, at(K.T_CONFIRM)), openerEnd = Math.min(n, at(K.T_QUIET + K.T_CONFIRM));
  const speech = new Uint8Array(n);
  for (let k = 0, hang = 0; k < n; k++) { if (vad[k] >= K.VAD_ON) hang = vadHang; speech[k] = hang > 0 ? 1 : 0; hang--; }
  // Fill: gate by sound, add the voice match, carry a hidden face.
  const E = new Array(N);
  for (let i = 0; i < N; i++) {
    const s = S[i], bi = body?.[i], vi = voice?.[i], e = new Float64Array(n);
    for (let k = 0, seen = 0, last = 0; k < n; k++) {
      const sk = s[k], hasV = vi ? vi[k] : 0;
      if (sk === sk) { seen = k; last = sk; if (speech[k]) e[k] = Math.min(1, sk + (hasV ? K.VOICE_BONUS : 0)); continue; }
      if (speech[k] && k && (k - seen) * dt <= (hasV ? Infinity : bi[k] ? K.T_BODY_HOLD : K.T_FACE_LOSS))
        e[k] = hasV || last >= K.ON ? K.BLIND_SCORE : Math.min(last, K.BLIND_SCORE);
    }
    E[i] = e;
  }
  let cur = -1, first = Infinity;
  for (let i = 0; i < N; i++) for (let k = 0, run = 0, ei = E[i]; k < openerEnd; k++) {
    run = ei[k] >= K.ON ? run + 1 : 0;
    if (run >= confirmN) { const s = k - run + 1; if (s < first) { first = s; cur = i; } break; }
  }
  if (cur < 0) cur = rank[0];
  let lastCut = 0, chal = -1, lead = 0, miss = 0, skipTo = 0;
  const turns = [{ track: cur, from: 0 }], endCache = new Int32Array(N).fill(-1);
  for (let k = 0; k < n; k++) {
    if (k < skipTo) continue;
    const eCur = E[cur][k];
    if (chal >= 0 && chal !== cur && S[chal][k] === S[chal][k] && E[chal][k] >= K.OFF && E[chal][k] - eCur >= K.DELTA) miss = 0;
    else {
      let b = -1, bVal = -Infinity;
      for (let i = 0; i < N; i++) {
        if (i === cur || S[i][k] !== S[i][k]) continue;
        const ev = E[i][k];
        if (ev >= K.OFF && ev - eCur >= K.DELTA && (b < 0 || ev > bVal)) { b = i; bVal = ev; }
      }
      if (b >= 0 && b !== chal) { chal = b; lead = k; miss = 0; }
      else if (chal >= 0 && ++miss * dt > K.T_LEAK) chal = -1;
    }
    if (chal < 0 || miss) continue;
    if ((k - lead + 1) * dt < (S[cur][k] !== S[cur][k] ? K.T_CONFIRM_BLIND : K.T_CONFIRM) - 1e-9) continue;
    const eChal = E[chal], eCurArr = E[cur];
    let onset = lead;
    while (onset > 0 && (lead - onset) * dt < K.T_LOOKBACK && eChal[onset - 1] >= K.OFF && eChal[onset - 1] > eCurArr[onset - 1]) onset--;
    const cut = Math.max(onset - leadIn, turns.length > 1 || onset - leadIn >= halfMinHold ? lastCut + minHold : 0, 0);
    let end = k;
    if (k < endCache[chal] && eChal[k] >= K.OFF) end = endCache[chal];
    else { for (let j = k, off = 0; j < n; j++) { if (eChal[j] >= K.OFF) { end = j + 1; off = 0; } else if (++off > offGap) break; } endCache[chal] = end; }
    if ((end - Math.max(cut, onset)) * dt < K.T_REMAIN || (n - cut) * dt < K.T_TAIL) { skipTo = end; chal = -1; continue; }
    if ((end - onset) * dt < K.T_INTERJECT) {
      let b1 = false, b2 = false;
      for (let j = Math.max(0, onset - resumeN); j < Math.min(n, onset); j++) if (eCurArr[j] >= K.ON) { b1 = true; break; }
      if (b1) for (let j = Math.max(0, end); j < Math.min(n, end + resumeN); j++) if (eCurArr[j] >= K.ON) { b2 = true; break; }
      if (b1 && b2) { skipTo = end; chal = -1; continue; }
    }
    if (cut < halfMinHold && turns.length === 1) turns[0].track = chal; else turns.push({ track: chal, from: cut });
    cur = chal; lastCut = cut; chal = -1; skipTo = k > cut ? k : cut;
  }
  return turns.map((t, i) => ({ ...t, to: turns[i + 1]?.from ?? n, E })).filter(t => t.to > t.from);
}

// Stretches where two people talk over each other, or swap faster than cuts can follow.
export function banter(turns, E, n, S = E) {
  const at = s => Math.round(s / K.DT), out = [], N = E.length;
  const confirmN = at(K.T_CONFIRM), offGap = at(0.3), riseN = at(K.T_RISE), leadIn = at(K.T_LEAD_IN), exitN = at(K.T_SPLIT_EXIT), splitMin = at(K.T_SPLIT_MIN);
  let sortedDisjoint = turns.length > 0;
  for (let i = 0; i < turns.length; i++) if (!(turns[i].from <= turns[i].to) || (i && !(turns[i].from >= turns[i - 1].to))) { sortedDisjoint = false; break; }
  const cnt = new Uint16Array(n), firstB = new Int32Array(N).fill(n), lastB = new Int32Array(N).fill(-1);
  for (let a = 0; a < N; a++) { const Ea = E[a], Sa = S[a]; for (let k = 0; k < n; k++) if (Ea[k] >= K.BOTH && Sa[k] === Sa[k]) { cnt[k]++; if (firstB[a] === n) firstB[a] = k; lastB[a] = k; } }
  const multiK = []; for (let k = 0; k < n; k++) if (cnt[k] >= 2) multiK.push(k);
  const both = (a, b, k, least = K.BOTH) => E[a][k] >= least && E[b][k] >= least && S[a][k] === S[a][k] && S[b][k] === S[b][k];
  if (multiK.length) for (let a = 0; a < N; a++) if (lastB[a] >= 0) {
    const Ea = E[a], Sa = S[a], fa = firstB[a], la = lastB[a];
    for (let b = a + 1; b < N; b++) if (lastB[b] >= 0) {
      const loK = fa > firstB[b] ? fa : firstB[b], hiK = la < lastB[b] ? la : lastB[b];
      if (loK > hiK) continue;
      const Eb = E[b], Sb = S[b]; let from = -1, last = -1;
      const close = () => {
        if (from >= 0 && (last + 1 - from) * K.DT >= K.T_CROSSTALK - 1e-9) {
          let floor = null;
          if (sortedDisjoint) {
            let lo = 0, hi = turns.length - 1, target = from - confirmN;
            while (lo < hi) { const m = (lo + hi + 1) >> 1; if (turns[m].from <= target) lo = m; else hi = m - 1; }
            if (turns[lo].from + confirmN <= from && turns[lo].to >= last + 1 + confirmN) floor = turns[lo];
          } else floor = turns.find(t => t.from + confirmN <= from && t.to >= last + 1 + confirmN) ?? null;
          if (floor && (floor.track === a || floor.track === b)) {
            const other = floor.track === a ? b : a, Eo = E[other], Ef = E[floor.track];
            let lead = 0; for (let k = from; k <= last && lead < confirmN; k++) lead = Eo[k] > Ef[k] + K.DELTA / 2 ? lead + 1 : 0;
            if (lead < confirmN) { from = -1; return; }
          }
          const least = from - riseN > 0 ? from - riseN : 0;
          while (from > least && Ea[from - 1] >= K.RISE && Eb[from - 1] >= K.RISE && Sa[from - 1] === Sa[from - 1] && Sb[from - 1] === Sb[from - 1]) from--;
          out.push({ a, b, from, to: last + 1, why: "crosstalk" });
        }
        from = -1;
      };
      let mLo = 0, mHi = multiK.length;
      while (mLo < mHi) { const m = (mLo + mHi) >> 1; if (multiK[m] < loK) mLo = m + 1; else mHi = m; }
      for (let mi = mLo; mi < multiK.length && multiK[mi] <= hiK; mi++) {
        const k = multiK[mi];
        if (Ea[k] >= K.BOTH && Eb[k] >= K.BOTH && Sa[k] === Sa[k] && Sb[k] === Sb[k]) { if (from >= 0 && k - last > offGap + 1) close(); if (from < 0) from = k; last = k; }
      }
      close();
    }
  }
  for (let i = 0; i + K.RAPID_N <= turns.length;) {
    let j = i; const who = new Set();
    while (j < turns.length && (turns[j].to - turns[j].from) * K.DT < K.RAPID_LEN && (who.has(turns[j].track) || who.size < 2)) who.add(turns[j++].track);
    if (j - i >= K.RAPID_N && who.size === 2) { const [a, b] = [...who].sort((p, q) => p - q); out.push({ a, b, from: turns[i].from, to: turns[j - 1].to, why: "rapid" }); i = j; } else i++;
  }
  for (const s of out) {
    s.from = Math.max(0, s.from - leadIn);
    let solo = 0, k = s.to; for (; k < n && solo < exitN; k++) solo = Math.max(E[s.a][k], E[s.b][k]) >= K.ON && !both(s.a, s.b, k) ? solo + 1 : 0;
    s.to = Math.min(n, Math.max(solo >= exitN ? k - solo : s.to, s.from + splitMin));
  }
  out.sort((p, q) => p.from - q.from || q.to - p.to);
  const merged = [];
  for (const s of out) { const l = merged.at(-1); if (l && s.from <= l.to) { if (l.a === s.a && l.b === s.b) l.to = Math.max(l.to, s.to); } else merged.push({ ...s }); }
  return merged;
}

// ---------- composition ----------
export function cropSize(W, H, outW, outH, zoom = 1) { const ar = outW / outH, wide = W / H >= ar; return { w: (wide ? H * ar : W) / zoom, h: (wide ? H : W / ar) / zoom }; }
export function zoomFor(faceFrac, baseCropW, outW, { want = K.FACE_MIN, max = K.ZOOM_MAX } = {}) { return clamp(want / faceFrac, 1, Math.max(1, Math.min(max, K.UPSCALE_MAX * baseCropW / outW))); }
/** Highest allowed crop top that keeps hair in, then eyes at the wanted line. */
export function topFor({ eyeY, faceTop, faceH, chin }, cropH, H, line = K.EYE) {
  let top = eyeY - line * cropH;
  top = Math.min(top, faceTop - K.HAIR * faceH - K.HEADROOM * cropH);
  top = Math.max(top, chin + K.HEADROOM * cropH - cropH);
  return clamp(top, 0, H - cropH);
}
/** Zoom a split panel needs so the other person's face is not in it too. */
export function splitZoom(d, otherFaceW, baseW) { return baseW / (2 * Math.max(1, d - otherFaceW * 0.6)); }

// ---------- the whole video ----------
// Linear between samples, nearest across a leap, NaN past maxGap.
function fill(n, ts, vs, shotStart, maxGap, cw) {
  const out = new Float64Array(n), m = ts.length;
  if (!m) { out.fill(NaN); return out; }
  const dt = K.DT, same = K.SAME_FRAME, tv = K.TELEPORT_V, last = m - 1;
  for (let k = 0, j = 0; k < n; k++) {
    const t = shotStart + (k + 0.5) * dt;
    while (j < last && ts[j + 1] <= t) j++;
    const a = ts[j], vj = vs[j];
    if (j === last) out[k] = (t < a ? a - t : t - a) <= maxGap ? vj : NaN;
    else {
      const b = ts[j + 1], v1 = vs[j + 1];
      if (t < a) out[k] = a - t <= maxGap ? vj : NaN;
      else if (b - a <= maxGap) {
        const gap = b - a, lim = (tv * gap > same ? tv * gap : same) * cw;
        out[k] = Math.abs(v1 - vj) > lim ? (t - a <= b - t ? vj : v1) : vj + (v1 - vj) * (t - a) / gap;
      } else if (t - a <= dt || b - t <= dt) out[k] = t - a <= b - t ? vj : v1;
      else out[k] = NaN;
    }
  }
  return out;
}
function patchEnds(a) { // Carry the nearest known value over holes.
  let l = NaN, hasNaN = false;
  for (let i = 0; i < a.length; i++) { const v = a[i]; if (v === v) l = v; else { a[i] = l; hasNaN = true; } }
  if (!hasNaN) return a;
  l = NaN;
  for (let i = a.length - 1; i >= 0; i--) { const v = a[i]; if (v === v) l = v; else a[i] = l; }
  return a;
}
const mid = b => b.x + b.w / 2;
const eyeXOf = f => f.eyes ? (f.eyes[0].x + f.eyes[1].x) / 2 : mid(f.faceBox);
const eyeYOf = f => f.eyes ? (f.eyes[0].y + f.eyes[1].y) / 2 : f.faceBox.y + 0.4 * f.faceBox.h;

// One track on the shot's 40 ms grid. Mixed pictures inside a dissolve are left out.
function sample(track, shot, n, cw) {
  const cleanFrom = (shot.cleanFrom ?? shot.start) - K.EPS, cleanTo = shot.cleanTo ?? shot.end, shotStart = shot.start;
  const frames = [], F = [], P = [], both = [], scored = [];
  for (let i = 0; i < track.frames.length; i++) {
    const f = track.frames[i];
    if (!(f.t >= cleanFrom && f.t < cleanTo)) continue;
    frames.push(f);
    if (f.faceBox) { F.push(f); if (f.personBox) both.push(f); if (f.asdScore != null) scored.push(f); }
    if (f.personBox) P.push(f);
  }
  const fLen = F.length, pLen = P.length, bLen = both.length, sLen = scored.length, maxM = Math.max(fLen, pLen, bLen, sLen);
  const scratch = maxM ? new Float64Array(maxM) : null, tsF = fLen ? new Float64Array(fLen) : null, tsP = pLen ? new Float64Array(pLen) : null;
  for (let i = 0; i < fLen; i++) tsF[i] = F[i].t;
  for (let i = 0; i < pLen; i++) tsP[i] = P[i].t;
  const col = (list, ts, get, gap = 0.5) => { const m = list.length; if (!m) return new Float64Array(n).fill(NaN); for (let i = 0; i < m; i++) scratch[i] = get(list[i]); return fill(n, ts, scratch, shotStart, gap, cw); };
  const typical = (list, get, other) => { const m = list.length; if (!m) return other; for (let i = 0; i < m; i++) scratch[i] = get(list[i]); return medianOwned(scratch, m); };
  const face = col(F, tsF, f => mid(f.faceBox)), body = col(P, tsP, f => mid(f.personBox));
  const off = typical(both, f => mid(f.faceBox) - mid(f.personBox), 0), bw = typical(P, f => f.personBox.w, 0);
  const x = new Float64Array(n), bodyFlag = new Uint8Array(n);
  let seen = 0, xHasNaN = false;
  for (let k = 0; k < n; k++) {
    const fv = face[k], bv = body[k], hasF = fv === fv, hasB = bv === bv;
    if (hasF || hasB) seen++; if (hasB) bodyFlag[k] = 1;
    const xv = hasF ? fv : bv + off; if (xv !== xv) xHasNaN = true; x[k] = xv;
  }
  if (xHasNaN) patchEnds(x);
  const fw = typical(F, f => f.faceBox.w, bw * 0.4), fh = typical(F, f => f.faceBox.h, typical(P, f => f.personBox.h, 0) * 0.16);
  const tsS = sLen === fLen ? tsF : sLen ? Float64Array.from(scored, f => f.t) : null;
  return {
    id: track.id, kind: track.kind ?? "person", score: track.score ?? 1, frames, hasFace: fLen > 0, seen: seen / n, x,
    eyeY: patchEnds(fLen ? col(F, tsF, eyeYOf) : col(P, tsP, f => f.personBox.y + 0.1 * f.personBox.h)),
    fw, fh, yaw: typical(F, f => (eyeXOf(f) - mid(f.faceBox)) / f.faceBox.w, 0),
    S: smoothScore(col(scored, tsS, f => f.asdScore, 0.2)), body: bodyFlag,
    area: typical(P, f => f.personBox.w * f.personBox.h, 0), bw: bw || (fLen ? fw : 0),
  };
}

// Who can be picked in a crowded shot, or null when it is not one. Passers-by come and
// go too fast to tap, so a crowd lists only people who stay and are not far behind the
// rest, plus anyone the planner may frame by itself.
function crowdOf({ shot, n, c, all, people, turns, pair }) {
  let personCount = 0;
  for (let i = 0; i < all.length; i++) if (all[i].kind === "person") personCount++;
  if (personCount <= K.CROWD) return null;
  const busy = new Uint16Array(n), at = t => Math.floor((t - shot.start) / K.DT);
  for (const p of all) if (p.kind === "person") {
    let next = 0; // each person counts once per 40 ms, for as long as facesAt shows them
    for (const { t } of p.frames) for (let k = Math.max(next, at(t - K.T_SEEN)), end = Math.min(n - 1, at(t + K.T_SEEN)); k <= end; next = ++k) busy[k]++;
  }
  let crowded = 0;
  for (let k = 0; k < n; k++) if (busy[k] > K.CROWD) crowded++;
  if (crowded < n / 2) return null;
  const faces = people.filter(p => p.hasFace), largest = Math.max(0, ...(faces.length ? faces : people).map(p => p.fw));
  return new Set([c.webcam?.trackId, ...pair, ...turns.flatMap(t => t.targets), ...people.filter((p, i) => !i || p.seen >= K.STEADY && p.fw >= K.BACKGROUND * largest).map(p => p.id)]);
}

const PREPARED = new WeakMap();
/** Everything a person's edits cannot change. Runs once per analysis object. */
export function prepare(analysis) {
  if (PREPARED.has(analysis)) return PREPARED.get(analysis);
  const { width, height } = analysis, area = analysis.active ?? { x: 0, y: 0, w: width, h: height }, out = analysis.out ?? { w: 1080, h: 1920 };
  const base = cropSize(area.w, area.h, out.w, out.h), whole = Math.abs(area.w / area.h / (out.w / out.h) - 1) <= K.PASS_AR, memory = [];
  const ph = (out.h - K.SPLIT_GAP) / 2, panels = [0, 1].map(i => ({ x: 0, y: i * (ph + K.SPLIT_GAP), w: out.w, h: ph }));
  const pb = cropSize(area.w, area.h, out.w, ph), tall = { x: 0, y: 0, w: out.w, h: out.h }, sharp = K.UPSCALE_MAX * pb.w / out.w;
  const leftFirst = (a, b) => a.mx - b.mx || (a.id < b.id ? -1 : 1);
  const shotMeta = new Map(), tracksByShot = new Map(), shotsOfTrack = new Map();
  let shotsSorted = true, prevStart = -Infinity, prevMaxT = -Infinity;
  for (let i = 0; i < analysis.shots.length; i++) {
    const sh = analysis.shots[i], n = Math.max(1, Math.round((sh.end - sh.start) / K.DT)), maxT = sh.start + (n - 1) * K.DT;
    if (!(sh.start >= prevStart) || !(maxT >= prevMaxT)) shotsSorted = false;
    prevStart = sh.start; prevMaxT = maxT;
    if (sh.id !== sh.id) continue;
    const prev = shotMeta.get(sh.id);
    if (!prev) shotMeta.set(sh.id, { id: sh.id, start: sh.start, maxT, order: i });
    else { prev.start = Math.min(prev.start, sh.start); prev.maxT = Math.max(prev.maxT, maxT); shotsSorted = false; }
  }
  for (let i = 0; i < analysis.tracks.length; i++) {
    const t = analysis.tracks[i];
    if (t.shot !== t.shot) continue; // preserve === semantics when shot id is NaN
    let list = tracksByShot.get(t.shot); if (!list) tracksByShot.set(t.shot, list = []); list.push(t);
    const meta = shotMeta.get(t.shot);
    if (!meta) continue;
    const prev = shotsOfTrack.get(t.id);
    if (prev === undefined) shotsOfTrack.set(t.id, meta);
    else if (prev instanceof Set) prev.add(meta);
    else if (prev !== meta) shotsOfTrack.set(t.id, new Set([prev, meta]));
  }
  const rawSegs = analysis.audio?.speakerSegments, segsByShot = rawSegs?.length ? new Map() : null;
  // Bound the index when many shots share IDs and every segment spans the video.
  let indexed = 0, scanSegments = false;
  if (segsByShot) {
    for (const [id, group] of shotsOfTrack) if (group instanceof Set) {
      const list = [...group];
      if (shotsSorted) list.sort((a, b) => a.order - b.order);
      shotsOfTrack.set(id, list);
    }
    for (let si = 0; si < rawSegs.length; si++) {
      if (indexed > 4 * rawSegs.length) { segsByShot.clear(); scanSegments = true; break; }
      const seg = rawSegs[si], ids = seg?.trackIds;
      if (!ids?.length || !(seg.start < seg.end)) continue;
      let added = UNSET;
      const addFor = meta => {
        if (!(seg.end > meta.start && seg.start <= meta.maxT)) return;
        const sid = meta.id;
        if (added === sid || (added instanceof Set && added.has(sid))) return;
        if (added === UNSET) added = sid; else { if (!(added instanceof Set)) added = new Set([added]); added.add(sid); }
        let list = segsByShot.get(sid); if (!list) segsByShot.set(sid, list = []); list.push(seg); indexed++;
      };
      for (let ti = 0; ti < ids.length; ti++) {
        const sh = shotsOfTrack.get(ids[ti]);
        if (sh === undefined) continue;
        if (!Array.isArray(sh)) { addFor(sh); continue; }
        if (shotsSorted && sh.length > 4) {
          let lo = 0, hi = sh.length;
          while (lo < hi) { const m = (lo + hi) >> 1; if (sh[m].maxT < seg.start) lo = m + 1; else hi = m; }
          for (let j = lo; j < sh.length && sh[j].start < seg.end; j++) addFor(sh[j]);
        } else for (let j = 0; j < sh.length; j++) addFor(sh[j]);
      }
    }
  }
  const shots = analysis.shots.map(shot => {
    const n = Math.max(1, Math.round((shot.end - shot.start) / K.DT)), time = k => k >= n ? shot.end : shot.start + k * K.DT, c = shot.content ?? {};
    const shotTracks = shot.id === shot.id ? (tracksByShot.get(shot.id) ?? []) : [], all = [];
    for (let i = 0; i < shotTracks.length; i++) { const s = sample(shotTracks[i], shot, n, base.w); if (s.x[0] === s.x[0]) { s.mx = median(s.x); all.push(s); } }
    const byId = new Map(all.map(t => [t.id, t]));
    const people = all.filter(t => t.kind === "person" && (t.seen >= 0.2 || t.seen * n * K.DT >= 1) && t.id !== c.webcam?.trackId)
      .sort((a, b) => b.fh * b.seen - a.fh * a.seen || (a.id < b.id ? -1 : 1));
    const au = analysis.audio, rawVad = au?.vad, vad = new Float64Array(n);
    let vadEnd = 0;
    if (rawVad?.length) {
      for (; vadEnd < n; vadEnd++) {
        const idx = Math.floor((shot.start + vadEnd * K.DT + K.DT / 2) / au.hop);
        if (idx >= rawVad.length) { vad.fill(rawVad.at(-1) ?? 0, vadEnd); break; }
        vad[vadEnd] = rawVad[idx] ?? 0;
      }
    }
    const S = { shot, n, time, c, all, byId, people, vad, locks: new Map(), turns: [], splits: [] };
    const spoke = people.map((p, i) => { let v = 0, sc = p.S; for (let k = 0; k < n; k++) if (sc[k] >= K.ON && vad[k] >= K.VAD_ON) v++; return { p, i, v }; });
    S.pair = spoke.sort((a, b) => b.v - a.v || a.i - b.i).slice(0, 2).map(q => q.p).sort(leftFirst).map(p => p.id);

    // Speaker turns, then people who share one framing, then the talking-over stretches.
    if (people.length > 1 && !whole) {
      const voice = au?.speakerSegments ? people.map(() => new Uint8Array(n)) : people.map(() => null);
      const segs = scanSegments ? rawSegs : segsByShot?.get(shot.id);
      if (segs?.length) {
        const personIndex = new Map();
        for (let i = 0; i < people.length; i++) {
          const id = people[i].id, cur = personIndex.get(id);
          if (cur === undefined) personIndex.set(id, i); else if (Array.isArray(cur)) cur.push(i); else personIndex.set(id, [cur, i]);
        }
        const useDiff = segs.length > 4, diff = useDiff ? new Array(people.length) : null;
        for (let si = 0; si < segs.length; si++) {
          const seg = segs[si], ids = seg?.trackIds;
          if (!ids?.length || !(seg.start < seg.end && seg.end > shot.start && seg.start <= time(n - 1))) continue;
          let k0 = Math.floor((seg.start - shot.start) / K.DT); k0 = k0 < 0 ? 0 : k0 > n ? n : k0;
          while (k0 > 0 && time(k0 - 1) >= seg.start) k0--; while (k0 < n && time(k0) < seg.start) k0++;
          let k1 = Math.ceil((seg.end - shot.start) / K.DT); k1 = k1 < k0 ? k0 : k1 > n ? n : k1;
          while (k1 < n && time(k1) < seg.end) k1++; while (k1 > k0 && time(k1 - 1) >= seg.end) k1--;
          if (k1 <= k0) continue;
          const mark = pi => { if (useDiff) { const d = diff[pi] ?? (diff[pi] = new Int32Array(n + 1)); d[k0]++; d[k1]--; } else voice[pi].fill(1, k0, k1); };
          for (let ti = 0; ti < ids.length; ti++) {
            const pi = personIndex.get(ids[ti]); if (pi === undefined) continue;
            if (Array.isArray(pi)) for (let j = 0; j < pi.length; j++) mark(pi[j]); else mark(pi);
          }
        }
        if (useDiff) for (let pi = 0; pi < people.length; pi++) { const d = diff[pi]; if (!d) continue; for (let k = 0, acc = 0, v = voice[pi]; k < n; k++) { acc += d[k]; if (acc > 0) v[k] = 1; } }
      }
      const turns = resolveTurns({ S: people.map(p => p.S), vad, body: people.map(p => p.body), voice, rank: people.map((_, i) => i), n });
      const E = turns[0].E, heard = [...new Set(turns.map(t => t.track))], group = new Map(heard.map(i => [i, [i]]));
      const extent = l => (Math.max(...l.map(i => people[i].mx + people[i].fw / 2)) - Math.min(...l.map(i => people[i].mx - people[i].fw / 2))) / base.w;
      for (const i of heard) for (const j of heard) {
        if (j <= i || group.get(i) === group.get(j)) continue;
        const both = [...group.get(i), ...group.get(j)], d = Math.abs(people[i].mx - people[j].mx) / base.w;
        if (extent(both) <= K.GROUP_EXTENT || both.length === 2 && d <= K.SAME_FRAME) for (const k of both) group.set(k, both);
      }
      const why = vad.some(v => v >= K.VAD_ON) ? "speaker" : "no-speech";
      S.turns = turns.map(t => ({ from: t.from, to: t.to, layout: "single", targets: group.get(t.track).map(i => people[i].id), why }));
      const canSplit = (a, b) => { const z = splitZoom(Math.abs(a.mx - b.mx), Math.max(a.fw, b.fw), pb.w); return z <= sharp && z * Math.max(a.fh, b.fh) / pb.h <= 0.55; };
      const splits = banter(turns, E, n, people.map(p => p.S));
      if (!splits.length && turns.length === 1 && people.length === 2 && shot === analysis.shots.at(-1)) {
        const host = turns[0].track;
        const reply = closingReply(people[host].S, people[1 - host].S, vad, vadEnd, voice[host], K);
        if (reply) splits.push(reply);
      }
      S.splits = splits
        .filter(b => (!group.has(b.a) || group.get(b.a) !== group.get(b.b)) && canSplit(people[b.a], people[b.b]))
        .map(b => ({ from: b.from, to: b.to, layout: "split", targets: [people[b.a], people[b.b]].sort(leftFirst).map(p => p.id), why: b.why }));
    }

    // Subject to crop centre, in crop units. Offset is the person's own nudge.
    S.solve = (ids, dst, zoom, line, from, to, offset = 0, needY = true) => {
      const b0 = cropSize(area.w, area.h, dst.w, dst.h), w = b0.w / zoom, h = b0.h / zoom, l = ids.map(id => byId.get(id)).filter(Boolean);
      const len = to - from, X = new Float64Array(len), Y = needY ? new Float64Array(len) : null, fh = Math.max(0, ...l.map(p => p.fh));
      const look = l.length === 1 ? clamp(l[0].yaw * K.LOOK_GAIN, -K.LOOK_MAX, K.LOOK_MAX) * w : 0;
      const minX = area.x + w / 2, maxX = area.x + area.w - w / 2, offW = offset * w;
      const topY = y => (area.y + topFor({
        eyeY: y, faceTop: y - 0.4 * fh, faceH: fh, chin: y + 0.6 * fh,
      }, h, area.h, line) + h / 2) / h;
      let lo = Infinity, hi = -Infinity;
      if (l.length === 1) {
        const p = l[0], px = p.x, py = p.eyeY, halfFw = p.fw / 2;
        for (let k = from; k < to; k++) {
          const x = ((px[k] - halfFw) + (px[k] + halfFw)) / 2 + look, xOff = x + offW;
          lo = Math.min(lo, x); hi = Math.max(hi, x);
          X[k - from] = (minX > maxX ? (minX + maxX) / 2 : xOff < minX ? minX : xOff > maxX ? maxX : xOff) / w;
          if (needY) Y[k - from] = topY(py[k] - area.y);
        }
      } else {
        for (let k = from; k < to; k++) {
          let a = Infinity, b = -Infinity, e = 0;
          for (let i = 0; i < l.length; i++) { const p = l[i], lf = p.x[k] - p.fw / 2, rt = p.x[k] + p.fw / 2; a = Math.min(a, lf); b = Math.max(b, rt); e += p.eyeY[k] / l.length; }
          const x = l.length ? (a + b) / 2 + look : area.x + area.w / 2;
          lo = Math.min(lo, x); hi = Math.max(hi, x);
          X[k - from] = clamp(x + offW, minX, maxX) / w;
          if (needY) Y[k - from] = topY((l.length ? e : area.y + area.h * 0.4) - area.y);
        }
      }
      return { w, h, X, Y, half: l.length === 1 ? l[0].fw / 2 / w : 0, fh, reach: [(minX - hi) / w, (maxX - lo) / w] };
    };
    // One tripod position per person for the whole shot, when they stay put. Kept
    // from an earlier shot when the camera is clearly standing in the same place.
    S.lock = (kind, ids, dst, zoom, line, learn = false) => {
      const key = kind + ids.join("+"), known = S.locks.get(key);
      if (known) return known;
      const r = S.solve(ids, dst, zoom, line, 0, n);
      const rest = (v, dz) => { const [lo, hi] = range(medianFilter(v, K.STILL_N), 0, n); return hi - lo <= 2 * dz ? (lo + hi) / 2 : null; };
      let x = rest(r.X, K.DZ_X), y = rest(r.Y, K.DZ_Y), z = zoom;
      if (learn && x !== null && y !== null) {
        const old = memory.findLast(m => m.kind === kind && Math.abs(m.zoom / zoom - 1) <= 0.08 && Math.abs(m.x - x * r.w) <= K.SNAP * r.w
          && Math.abs(m.y - y * r.h) <= K.SNAP * r.h && Math.abs(m.fh / (r.fh || 1) - 1) <= 0.15);
        if (old) { z = old.zoom; x = old.x / r.w * z / zoom; y = old.y / r.h * z / zoom; }
        else { memory.push({ kind, zoom, x: x * r.w, y: y * r.h, fh: r.fh }); if (memory.length > 24) memory.shift(); }
      }
      const got = { x, y, zoom: z };
      S.locks.set(key, got);
      return got;
    };
    S.zoomSingle = ids => { const p = ids.length === 1 && byId.get(ids[0]); return p?.hasFace ? zoomFor(p.fh / base.h, base.w, out.w) : 1; };
    S.zoomPanel = (id, other) => { const p = byId.get(id), o = byId.get(other); return clamp(Math.max(K.FACE_SPLIT * pb.h / p.fh, splitZoom(Math.abs(p.mx - o.mx), o.fw, pb.w)), 1, Math.max(1, sharp)); };
    // Learn every likely framing now, so one edit can never shift another part.
    if (!whole) {
      for (const g of new Set([...people.map(p => p.id), ...S.turns.map(t => t.targets.join("+"))])) { const ids = g.split("+"); S.lock("single", ids, tall, S.zoomSingle(ids), K.EYE, true); }
      if (S.pair.length === 2) S.pair.forEach((id, i) => S.lock("split" + i, [id], panels[i], S.zoomPanel(id, S.pair[1 - i]), K.EYE_SPLIT, true));
    }
    const size = area.w * area.h, [first, second] = all.filter(t => t.kind !== "person" && t.score >= 0.5 && t.seen >= 0.7
      && t.area >= 0.02 * size && t.area <= 0.6 * size && t.bw <= 1.15 * base.w).sort((a, b) => b.score * b.area - a.score * a.area);
    S.object = first && (!second || first.score * first.area >= 1.6 * second.score * second.area) ? first.id : null;
    S.crowd = crowdOf(S);
    return S;
  });
  const done = { source: { width, height }, area, out, base, whole, tall, panels, shots };
  PREPARED.set(analysis, done);
  return done;
}

/** The whole edit. `edits` is the state kept by edits.js. */
export function planVideo(analysis, edits = {}) {
  const P = prepare(analysis), { area, out, base, whole, tall, source } = P, { mode = "auto", autoSplit = true, overrides = [] } = edits, segments = [];
  const contain = (src, dst) => ({ kind: "contain", src: overlap(src, { x: 0, y: 0, w: source.width, h: source.height }), dst });
  for (const S of P.shots) {
    const { shot, n, time, c, byId, people } = S, all = (layout, targets, why) => [{ from: 0, to: n, layout, targets, why }];
    // 1. What this shot is on its own.
    const follow = () => people.length > 1 ? S.turns.map(t => ({ ...t })) : people.length ? all("single", [people[0].id], "person") : S.object ? all("single", [S.object], "object") : null;
    const auto = () => {
      if (c.screen) return c.webcam ? all("slides", [c.webcam.trackId], "slides") : all("fit", [], "slides");
      const l = follow() ?? all("fit", [], "no-subject");
      if (autoSplit && mode === "auto") for (const s of S.splits) paintSpan(l, { ...s });
      return l;
    };
    const as = (layout, s) => { // this span in another layout, or the nearest thing the shot allows
      if (layout === "fit") return { ...s, layout, targets: [], why: "chosen" };
      if (layout === "split") return S.pair.length === 2 ? { ...s, layout, targets: S.pair, why: "chosen" } : { ...s, why: "split-needs-two" };
      if (layout === "slides") return c.screen && c.webcam ? { ...s, layout, targets: [c.webcam.trackId], why: "chosen" } : s;
      return s;
    };
    let spans = whole ? all("whole", [], "already-vertical") : mode === "fit" ? all("fit", [], "chosen") : auto().map(s => mode === "auto" ? s : as(mode, s));
    // 2. The person's own choices win.
    if (!whole) for (const o of overrides) {
      const a = Math.max(0, Math.round((o.from - shot.start) / K.DT)), b = Math.min(n, Math.round((o.to - shot.start) / K.DT));
      if (b <= a) continue;
      cutAt(spans, a); cutAt(spans, b);
      spans = spans.flatMap(s => {
        if (s.from < a || s.to > b) return s;
        let parts = [o.layout ? as(o.layout, s) : s];
        if (byId.has(o.targetTrackId) && (o.layout ?? s.layout) === "single") parts = [{ ...s, layout: "single", targets: [o.targetTrackId], why: "chosen" }];
        else if (o.layout === "single" && s.layout !== "single") parts = (follow() ?? all("single", c.webcam ? [c.webcam.trackId] : []))
          .filter(q => q.from < s.to && q.to > s.from).map(q => ({ ...q, from: Math.max(q.from, s.from), to: Math.min(q.to, s.to), why: "chosen" }));
        return parts.map(q => ({ ...q, offsetX: o.offsetX ?? 0, offsetX2: o.offsetX2 ?? 0, edited: true }));
      });
    }
    const same = (a, b) => a.layout === b.layout && a.targets.join() === b.targets.join() && (a.offsetX ?? 0) === (b.offsetX ?? 0) && (a.offsetX2 ?? 0) === (b.offsetX2 ?? 0);
    spans = spans.reduce((l, s) => { const p = l.at(-1); if (p && same(p, s)) { p.to = s.to; p.edited ||= s.edited; } else l.push({ ...s }); return l; }, []);
    // 3. Frame each span.
    const view = (kind, ids, s, dst, line, zoom, offset = 0, joint = true) => {
      const k = joint ? S.lock(kind, ids, dst, zoom, line) : { x: null, y: null, zoom }, r = S.solve(ids, dst, k.zoom, line, s.from, s.to, offset), t0 = time(s.from);
      const least = (area.x + r.w / 2) / r.w, most = (area.x + area.w - r.w / 2) / r.w, px = (knots, u) => knots.map(([t, v]) => [t, v * u]);
      let x = solveAxis(r.X, { half: r.half, t0, lockAt: k.x === null ? null : clamp(k.x + offset, least, most) });
      // A close-up's box can stop at the cheeks. Leave room for a head as wide as the face is tall.
      if (kind === "single" && !offset && r.half > 0.5 - 2 * K.DZ_X && byId.get(ids[0]).hasFace) {
        const face = byId.get(ids[0]).x.slice(s.from, s.to).map(v => clamp(v / r.w, least, most));
        const room = 0.5 - r.half - K.EDGE, headRoom = Math.max(K.EDGE, 0.5 - r.fh / (2 * r.w));
        const current = x.lost ? Infinity : worstPath(face, x.knots, t0, ROUND);
        if (current > Math.min(room, headRoom)) {
          const gear = K.GEARS.at(-1), round = 2 * K.MEDIAN_N * K.DT;
          const knots = toKnots(slopeLimit(medianFilter(face, K.MEDIAN_N), K.V * gear), t0), worst = worstPath(face, knots, t0, round);
          if (worst <= Math.max(K.DZ_X, room) && worst < current) x = { knots, kind: knots.length === 1 ? "lock" : "pan", gear, worst, round };
        }
      }
      const y = r.h >= area.h - 1e-6 ? { knots: [[t0, (area.y + area.h / 2) / r.h]] } : solveAxis(r.Y, { dz: K.DZ_Y, half: 0.2, t0, lockAt: k.y });
      return { kind: "crop", dst, w: r.w, h: r.h, zoom: k.zoom, x: px(x.knots, r.w), y: px(y.knots, r.h), ...(x.round && { round: x.round }), move: x.kind, gear: x.gear, worst: x.worst, lost: !!x.lost,
        offsetRange: k.x === null ? r.reach : [least - k.x, most - k.x] };
    };
    for (const s of spans) {
      const add = (a, b, more) => segments.push({ id: `t${Math.round(time(a) * 1000)}`, shot: shot.id, start: time(a), end: time(b), layout: s.layout, targets: s.targets, why: s.why, ...(s.edited && { edited: true }), ...more });
      if (s.layout === "whole") add(s.from, s.to, { views: [contain({ x: area.x + (area.w - base.w) / 2, y: area.y + (area.h - base.h) / 2, ...base }, tall)] });
      else if (s.layout === "fit") add(s.from, s.to, { backdrop: "blur", views: [contain(area, tall)] });
      else if (s.layout === "slides") {
        const cam = c.webcam.rect, bottom = Math.round(clamp(3 * cam.h, 0.35 * out.h, 0.6 * out.h) / 2) * 2, top = out.h - bottom;
        const dst = { x: 0, y: top, w: out.w, h: bottom }, z = cropSize(cam.w, cam.h, dst.w, dst.h), p = byId.get(c.webcam.trackId), t0 = time(s.from);
        const x = clamp(p ? p.mx : mid(cam), cam.x + z.w / 2, cam.x + cam.w - z.w / 2);
        const y = clamp((p ? median(p.eyeY) : cam.y + cam.h * 0.4) + 0.12 * z.h, cam.y + z.h / 2, cam.y + cam.h - z.h / 2);
        add(s.from, s.to, { backdrop: "blur", views: [contain(c.screen.rect ?? area, { ...tall, h: top }),
          { kind: "crop", dst, w: z.w, h: z.h, zoom: 1, x: [[t0, x]], y: [[t0, y]], move: "lock", gear: 0, worst: 0, lost: false }] });
      } else if (s.layout === "split") {
        add(s.from, s.to, { divider: K.SPLIT_GAP, views: s.targets.map((id, i) =>
          view("split" + i, [id], s, P.panels[i], K.EYE_SPLIT, S.zoomPanel(id, s.targets[1 - i]), i ? s.offsetX2 : s.offsetX)) });
      } else {
        const zoom = S.zoomSingle(s.targets), parts = jumps(S.solve(s.targets, tall, 1, K.EYE, s.from, s.to, 0, false).X, s.from);
        parts.forEach(([a, b], i) => {
          const v = view("single", s.targets, { from: a, to: b }, tall, K.EYE, zoom, s.offsetX, parts.length === 1), jump = i > 0 && { jump: true };
          add(a, b, v.lost && s.why !== "chosen" ? { ...jump, layout: "fit", why: "too-fast", backdrop: "blur", views: [contain(area, tall)] } : { ...jump, views: [v] });
        });
      }
    }
  }
  return { v: 1, source, out, round: ROUND, segments: joinFlashes(segments, P.shots) };
}
// A shot too short to pick or judge joins the section before it. The video still cuts
// there, so the shot keeps its own framing as an insert: the crop before it was set for
// another picture. `own` is where the section's own picture ends, and how far edits reach.
function joinFlashes(segments, shots) {
  const parts = new Map(), empty = new Set(shots.filter(S => !S.people.length && !S.object && !S.c.screen).map(S => S.shot.id)), list = [];
  for (const s of segments) parts.set(s.shot, (parts.get(s.shot) ?? 0) + 1);
  for (const s of segments) {
    const p = list.at(-1), last = p?.inserts?.at(-1), fade = s === segments.at(-1) && empty.has(s.shot);
    if (!p || parts.get(s.shot) > 1 || s.end - s.start >= (fade ? K.FADE : K.FLASH) - K.EPS || s.edited && !p.edited) { list.push(s); continue; }
    const { start, end, layout, targets, backdrop, divider, views } = s;
    const whole = p.layout === "whole" || p.layout === "fit" && (layout === "fit" || p.edited && !s.edited);
    if (fade && !s.edited) { if (last?.end > start - K.EPS) last.end = end; }
    else if (!whole) (p.inserts ??= []).push({ start, end, layout, targets, backdrop, divider, views });
    p.own ??= p.end; p.end = end;
  }
  return list;
}
function overlap(a, b) { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }; }
// A jump too fast for any body is a missed cut or a swapped track.
function jumps(x, from) {
  const marks = [0], d = 3, far = Math.max(K.SAME_FRAME, K.TELEPORT_V * d * K.DT);
  for (let k = d; k < x.length; k++) if (Math.abs(x[k] - x[k - d]) > far) {
    let j = k - d + 1;
    for (let i = j; i <= k; i++) if (Math.abs(x[i] - x[i - 1]) > Math.abs(x[j] - x[j - 1]) + 1e-9) j = i;
    if (j - marks.at(-1) >= 12 && x.length - j >= 12) marks.push(j);
    k += d;
  }
  marks.push(x.length);
  return marks.slice(1).map((b, i) => [marks[i] + from, b + from]);
}
function cutAt(spans, k) { const i = spans.findIndex(s => s.from < k && s.to > k); if (i >= 0) spans.splice(i, 1, { ...spans[i], to: k }, { ...spans[i], from: k }); }
function paintSpan(spans, s) {
  cutAt(spans, s.from); cutAt(spans, s.to);
  const i = spans.findIndex(q => q.from >= s.from), n = spans.filter(q => q.from >= s.from && q.to <= s.to).length;
  spans.splice(i, n, s);
  const j = spans.indexOf(s), min = K.T_MIN_HOLD / K.DT;
  if (spans[j + 1] && spans[j + 1].to - spans[j + 1].from < min) { s.to = spans[j + 1].to; spans.splice(j + 1, 1); }
  if (spans[j - 1] && spans[j - 1].to - spans[j - 1].from < min) { s.from = spans[j - 1].from; spans.splice(j - 1, 1); }
}

// ---------- reading a plan ----------
function indexAt(list, t, start = s => s.start, epsilon = K.EPS) {
  let lo = 0, hi = list.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (start(list[m]) <= t + epsilon) lo = m; else hi = m - 1; }
  return lo;
}
function shownAt(segment, t) {
  const ins = segment.inserts;
  if (!ins) return segment;
  const lim = t + K.EPS;
  for (let i = ins.length - 1; i >= 0; i--) { const it = ins[i]; if (it.start <= lim) return it.end > lim || it.end === segment.end ? it : segment; }
  return segment;
}
/**
 * The picture at `t`. Preview and export both draw exactly this. `src` is in
 * source pixels, never rounded and always inside the picture. A crop fills its
 * `dst`. A contain view fits inside its `dst`, with the backdrop around it.
 * `segment` is the section to pick and edit. `shown` is what is on screen: the
 * same section, or a flash inside it that keeps its own framing.
 */
export function cameraAt(plan, t) {
  const { source: { width, height }, out, round, segments } = plan, lim = t + K.EPS;
  let lo = 0, hi = segments.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segments[m].start <= lim) lo = m; else hi = m - 1; }
  const segment = segments[lo], shown = shownAt(segment, t), sv = shown.views, views = new Array(sv.length);
  for (let i = 0; i < sv.length; i++) {
    const v = sv[i], r = v.src;
    const rx = r ? r.x : pathAt(v.x, t, v.round ?? round) - v.w / 2, ry = r ? r.y : pathAt(v.y, t, round) - v.h / 2;
    const rw = r ? r.w : v.w, rh = r ? r.h : v.h, w = Math.min(rw, width), h = Math.min(rh, height);
    views[i] = { kind: v.kind, dst: v.dst, src: { x: clamp(rx, 0, width - w), y: clamp(ry, 0, height - h), w, h } };
  }
  return { segment, shown, layout: shown.layout, backdrop: shown.backdrop, divider: shown.divider, width, height, outW: out.w, outH: out.h, views };
}
/** Whether the framing changes while one source frame stays up from `from` to `to`. */
export function planMoves(plan, from, to) {
  const first = indexAt(plan.segments, from), segment = plan.segments[first], r = plan.round / 2, within = t => t > from + K.EPS && t < to - K.EPS;
  if (plan.segments[first + 1]?.start < to - K.EPS || segment.inserts?.some(i => within(i.start) || within(i.end))) return true;
  // The camera averages its path over round seconds, so it rests only where all of that is flat.
  const moving = path => path.some(([t, v], i) => i && t > from - r && path[i - 1][0] < to + r && Math.abs(v - path[i - 1][1]) > 1e-6);
  return shownAt(segment, from).views.some(v => v.kind === "crop" && (moving(v.x) || moving(v.y)));
}
/** Who can be picked at `t`, left to right. `active` means heard speaking, not framed. A crowd lists only its main people. */
export function facesAt(analysis, t) {
  const { area, shots } = prepare(analysis), S = shots[indexAt(shots, t, s => s.shot.start)], k = clamp(Math.floor((t - S.shot.start) / K.DT), 0, S.n - 1);
  const faces = S.all.filter(p => p.kind === "person" && (!S.crowd || S.crowd.has(p.id))).flatMap(p => {
    const i = indexAt(p.frames, t, f => f.t), a = p.frames[i], b = p.frames[i + 1] ?? a;
    const u = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0, near = u > 0.5 ? b : a;
    if (Math.abs(near.t - t) > K.T_SEEN) return [];
    const box = key => { const ak = a[key], bk = b[key]; return ak && bk ? { x: ak.x + (bk.x - ak.x) * u, y: ak.y + (bk.y - ak.y) * u, w: ak.w + (bk.w - ak.w) * u, h: ak.h + (bk.h - ak.h) * u } : near[key] ?? null; };
    const personBox = box("personBox"), face = box("faceBox") ?? personBox;
    return face ? [{ trackId: p.id, box: face, personBox, active: p.S[k] >= K.ON && S.vad[k] >= K.VAD_ON }] : [];
  }).sort((a, b) => mid(a.box) - mid(b.box) || (a.trackId < b.trackId ? -1 : 1));
  const place = i => faces.length > 1 ? i / (faces.length - 1) : (mid(faces[0].box) - area.x) / area.w;
  return faces.map((f, i) => ({ ...f, side: place(i) < 1 / 3 ? "left" : place(i) > 2 / 3 ? "right" : "center" }));
}
/** Where the framing cuts. A jump inside a shot is a camera cut the scene finder missed. */
export function cutMarks(plan) {
  return plan.segments.slice(1).map((s, i) => ({
    time: s.start, kind: s.jump || s.shot !== plan.segments[i].shot ? "shot" : "speaker", edited: !!s.edited, segmentIndex: i + 1,
  }));
}
const LAYOUTS = { single: "follow", split: "split", fit: "fit", whole: "fit", slides: "mixed" };
/** Counts for the command line and chat. Whole scenes the person asked for are not counted. */
export function summarizePlan(plan) {
  const { segments } = plan, used = new Set(segments.map(s => LAYOUTS[s.layout])), marks = cutMarks(plan);
  const newFace = ({ kind, segmentIndex: i }) => kind === "speaker" && segments[i - 1].targets.length && segments[i].targets.some(id => !segments[i - 1].targets.includes(id));
  return {
    shots: 1 + marks.filter(m => m.kind === "shot").length,
    speakerCuts: marks.filter(newFace).length,
    layout: used.size === 1 ? [...used][0] : "mixed",
    wholePictureScenes: segments.filter(s => s.layout === "fit" && s.why !== "chosen").length,
  };
}
