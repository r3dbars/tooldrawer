// Decides where the vertical crop goes at every moment of a wide video.
//
// prepare(analysis) once per video, planVideo(analysis, edits) once per edit,
// cameraAt(plan, t) once per displayed or saved frame. Pure: no page, no model,
// no clock, no randomness, and only + - * / min max, so every browser gives the
// same plan. Boxes are upright source pixels and times are source seconds.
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
export const median = a => { const s = Float64Array.from(a).sort(), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : NaN; };

// ---------- signals ----------
export function medianFilter(x, n) { // sorted sliding window; shrinks evenly at the ends, never below 3 samples
  const r = n >> 1, N = x.length, out = new Float64Array(N), w = [];
  const find = v => { let a = 0, b = w.length; while (a < b) { const m = (a + b) >> 1; if (w[m] < v) a = m + 1; else b = m; } return a; };
  for (let i = 0, a = 0, b = -1; i < N; i++) {
    const q = Math.max(2, Math.min(r, i, N - 1 - i)), to = Math.min(N - 1, i + q), from = Math.max(0, i - q);
    while (b < to) { const v = x[++b]; w.splice(find(v), 0, v); }
    while (a < from) w.splice(find(x[a++]), 1);
    out[i] = (w[(w.length - 1) >> 1] + w[w.length >> 1]) / 2;
  }
  return out;
}
// Symmetric smoothing that skips missing (NaN) samples instead of inventing them.
export function smoothScore(raw) {
  const n = raw.length, mid = new Float64Array(n), out = new Float64Array(n), g = K.GAUSS, r = g.length >> 1, m = K.MEDIAN_N >> 1;
  for (let i = 0; i < n; i++) {
    if (raw[i] !== raw[i]) { mid[i] = NaN; continue; }
    const w = [];
    for (let j = Math.max(0, i - m); j <= Math.min(n - 1, i + m); j++) if (raw[j] === raw[j]) w.push(raw[j]);
    mid[i] = median(w);
  }
  for (let i = 0; i < n; i++) {
    if (mid[i] !== mid[i]) { out[i] = NaN; continue; }
    let s = 0, w = 0;
    for (let j = -r; j <= r; j++) { const v = mid[i + j]; if (v === v) { s += v * g[j + r]; w += g[j + r]; } }
    out[i] = s / w;
  }
  return out;
}

// ---------- the path solver (one axis, one uncut span) ----------
const range = (x, a, b) => { let lo = Infinity, hi = -Infinity; for (let i = a; i < b; i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; } return [lo, hi]; };

// Longest total still time for the fewest holds. Works on 0.2 s bins.
export function findHolds(x, dz) {
  const B = 5, m = Math.ceil(x.length / B), lo = [], hi = [];
  for (let b = 0; b < m; b++) [lo[b], hi[b]] = range(x, b * B, Math.min(x.length, b * B + B));
  const bt = B * K.DT, minBins = Math.ceil(K.HOLD_MIN / bt - 1e-9), best = new Float64Array(m + 1), from = new Int32Array(m + 1).fill(-1);
  for (let j = 1; j <= m; j++) {
    best[j] = best[j - 1];
    let l = Infinity, h = -Infinity;
    for (let i = j - 1; i >= 0; i--) {
      l = Math.min(l, lo[i]); h = Math.max(h, hi[i]);
      if (h - l > 2 * dz) break;
      const gain = best[i] + (j - i) * bt - K.HOLD_COST;
      if (j - i >= minBins && gain > best[j] + 1e-9) { best[j] = gain; from[j] = i; }
    }
  }
  const holds = [];
  for (let j = m; j > 0;) {
    if (from[j] < 0) { j--; continue; }
    const a = from[j] * B, b = Math.min(x.length, j * B), [l, h] = range(x, a, b);
    holds.unshift({ a, b, at: (l + h) / 2 });
    j = from[j];
  }
  return holds;
}
function rdp(x, a, b, eps, keep) {
  let worst = eps, k = -1;
  for (let i = a + 1; i < b; i++) {
    const d = Math.abs(x[i] - (x[a] + (x[b] - x[a]) * (i - a) / (b - a)));
    if (d > worst) { worst = d; k = i; }
  }
  if (k < 0) return;
  rdp(x, a, k, eps, keep); keep.push(k); rdp(x, k, b, eps, keep);
}
// Someone leans out and comes back to the same place: keep one hold.
function joinLeans(holds, x, lean) {
  for (let i = 0; i < holds.length; i++) for (let j = holds.length - 1; j > i; j--) {
    const a = holds[i], b = holds[j];
    if ((b.a - a.b) * K.DT > K.LEAN_TIME || Math.abs(a.at - b.at) > K.DZ_X) continue;
    const la = a.b - a.a, lb = b.b - b.a, at = (a.at * la + b.at * lb) / (la + lb), [lo, hi] = range(x, a.a, b.b);
    if (Math.max(hi - at, at - lo) > lean) continue;
    holds.splice(i, j - i + 1, { a: a.a, b: b.b, at }); j = holds.length;
  }
  return holds;
}
// Holds stay flat. Between them the subject's own path, reduced to straight runs.
export function rough(x, dz, lean = K.LEAN_MAX) {
  const holds = joinLeans(findHolds(x, dz), x, lean), n = x.length, q = new Float64Array(n), pts = [];
  const add = (i, v) => { if (!pts.length || pts.at(-1)[0] < i) pts.push([i, v]); };
  const walk = (a, b, va, vb) => { // fill the open gap (a, b)
    if (b - a < 2) return;
    const y = Float64Array.from({ length: b - a + 1 }, (_, i) => i === 0 ? va : i === b - a ? vb : x[a + i]), keep = [];
    rdp(y, 0, b - a, K.RDP * dz / K.DZ_X, keep);
    for (const k of keep) add(a + k, y[k]);
  };
  if (!holds.length) { add(0, x[0]); walk(0, n - 1, x[0], x[n - 1]); add(n - 1, x[n - 1]); }
  holds.forEach((h, i) => {
    if (!i && h.a > 0) { add(0, x[0]); walk(0, h.a, x[0], h.at); }
    if (i) walk(holds[i - 1].b - 1, h.a, holds[i - 1].at, h.at);
    add(h.a, h.at); add(h.b - 1, h.at);
  });
  const last = holds.at(-1);
  if (last && last.b < n) { walk(last.b - 1, n - 1, last.at, x[n - 1]); add(n - 1, x[n - 1]); }
  for (let p = 0, i = 0; i < n; i++) {
    while (p < pts.length - 2 && i >= pts[p + 1][0]) p++;
    const [ia, va] = pts[p], [ib, vb] = pts[Math.min(p + 1, pts.length - 1)];
    q[i] = ib > ia ? va + (vb - va) * (i - ia) / (ib - ia) : va;
  }
  return { q, moves: Math.max(0, holds.length - 1) + (holds.length ? 0 : 1) };
}
// Mean of the two slope-limited envelopes: the closest path (in worst-case
// distance) that never moves faster than v. One pass forward, one back.
export function slopeLimit(q, v) {
  const n = q.length, s = v * K.DT, up = Float64Array.from(q), lo = Float64Array.from(q);
  for (let i = 1; i < n; i++) { up[i] = Math.min(up[i], up[i - 1] + s); lo[i] = Math.max(lo[i], lo[i - 1] - s); }
  for (let i = n - 2; i >= 0; i--) { up[i] = Math.min(up[i], up[i + 1] + s); lo[i] = Math.max(lo[i], lo[i + 1] - s); }
  return up.map((u, i) => (u + lo[i]) / 2);
}
export const ROUND = 2 * K.V / K.A; // 0.875 s box: turns corners into parabolas, |a| <= 2v/ROUND
function toKnots(p, t0) {
  const out = [[t0, p[0]]];
  for (let i = 1; i < p.length - 1; i++) if (Math.abs(p[i + 1] - 2 * p[i] + p[i - 1]) > 1e-9) out.push([t0 + i * K.DT, p[i]]);
  if (p.length > 1) out.push([t0 + (p.length - 1) * K.DT, p[p.length - 1]]);
  if (out.every(k => Math.abs(k[1] - out[0][1]) < 1e-9)) return [out[0]];
  return out;
}
// Mean of the polyline over [t - w/2, t + w/2]; it is flat beyond its ends.
export function pathAt(knots, t, w = ROUND) {
  if (knots.length === 1) return knots[0][1];
  const first = knots[0], last = knots.at(-1), a = t - w / 2, b = t + w / 2;
  let sum = 0;
  if (a < first[0]) sum += (Math.min(b, first[0]) - a) * first[1];
  if (b > last[0]) sum += (b - Math.max(a, last[0])) * last[1];
  // Close-ups may have one knot per sample. Only integrate the visible window.
  const left = indexAt(knots, a, k => k[0], 0);
  for (let i = left + 1; i < knots.length && knots[i - 1][0] < b; i++) {
    const [ta, va] = knots[i - 1], [tb, vb] = knots[i], l = Math.max(a, ta), r = Math.min(b, tb);
    if (r <= l) continue;
    const at = s => va + (vb - va) * (s - ta) / (tb - ta);
    sum += (r - l) * (at(l) + at(r)) / 2;
  }
  return sum / w;
}
/** x and half (half face size) in crop units, x already clamped to where the crop may go. */
export function solveAxis(x, { dz = K.DZ_X, half = 0, t0 = 0, lockAt = null } = {}) {
  const calm = medianFilter(x, K.STILL_N), [lo, hi] = range(calm, 0, calm.length), mid = (lo + hi) / 2;
  const room = Math.max(dz, 0.5 - half - K.EDGE);
  if (lockAt !== null) return { knots: [[t0, lockAt]], kind: "lock", gear: 0, worst: worstOf(x, () => lockAt) };
  const lock = () => ({ knots: [[t0, mid]], kind: "lock", gear: 0, worst: worstOf(x, () => mid) });
  if (hi - lo <= 2 * dz) return lock();
  let out = 0; for (const v of calm) if (Math.abs(v - mid) > dz) out++;
  if (hi - lo <= 2 * dz * K.DZ_WIDE && out / calm.length <= K.WIDE_SHARE) return lock();
  const lean = Math.min(room, K.LEAN_MAX);
  let r = rough(calm, dz, lean);
  if (r.moves / (x.length * K.DT / 60) > K.MOVES_PER_MIN && x.length * K.DT > 10) r = rough(calm, dz * K.DZ_WIDE, lean);
  let res;
  for (const gear of K.GEARS) {
    const v = K.V * gear, p = slopeLimit(slopeLimit(r.q, 2 * v), v), knots = toKnots(p, t0);
    res = { knots, kind: knots.length === 1 ? "lock" : "pan", gear, worst: worstOf(calm, i => pathAt(knots, t0 + i * K.DT)) };
    if (res.worst <= room) return res;
  }
  return { ...res, lost: true };
}
const worstOf = (x, at) => { let w = 0; for (let i = 0; i < x.length; i++) w = Math.max(w, Math.abs(x[i] - at(i))); return w; };

// ---------- who is talking ----------
/** S: one Float64Array per track (NaN = no face). body: per track Uint8Array. voice: per track Uint8Array or null. */
export function resolveTurns({ S, vad, body, voice, rank, n }) {
  const dt = K.DT, N = S.length, at = s => Math.round(s / dt);
  if (!N) return [];
  const speech = new Uint8Array(n);
  for (let k = 0, hang = 0; k < n; k++) { if (vad[k] >= K.VAD_ON) hang = at(K.VAD_HANG) + 1; speech[k] = hang > 0 ? 1 : 0; hang--; }
  // Fill: gate by sound, add the voice match, carry a hidden face.
  const E = S.map((s, i) => {
    const e = new Float64Array(n); let seen = 0, last = 0;
    for (let k = 0; k < n; k++) {
      const v = voice?.[i]?.[k] ? K.VOICE_BONUS : 0;
      if (s[k] === s[k]) { seen = k; last = s[k]; e[k] = speech[k] ? Math.min(1, s[k] + v) : 0; continue; }
      const gone = (k - seen) * dt, keep = voice?.[i]?.[k] ? Infinity : body[i][k] ? K.T_BODY_HOLD : K.T_FACE_LOSS;
      e[k] = speech[k] && k > 0 && gone <= keep ? (v || last >= K.ON ? K.BLIND_SCORE : Math.min(last, K.BLIND_SCORE)) : 0;
    }
    return e;
  });
  const blind = (i, k) => S[i][k] !== S[i][k];
  // End of the utterance that contains k: OFF for longer than 0.3 s.
  const endOf = (i, k) => { let end = k, off = 0; for (let j = k; j < n; j++) { if (E[i][j] >= K.OFF) { end = j + 1; off = 0; } else if (++off > at(0.3)) break; } return end; };
  // Longest run of i at or above ON that starts within the first `s` seconds.
  const opener = () => {
    let pick = -1, first = Infinity;
    for (let i = 0; i < N; i++) for (let k = 0, run = 0; k < Math.min(n, at(K.T_QUIET + K.T_CONFIRM)); k++) {
      run = E[i][k] >= K.ON ? run + 1 : 0;
      if (run >= Math.min(n, at(K.T_CONFIRM))) { const s = k - run + 1; if (s < first) { first = s; pick = i; } break; }
    }
    return pick >= 0 ? pick : rank[0];
  };
  let cur = opener(), lastCut = 0, chal = -1, lead = 0, miss = 0, skipTo = 0;
  const turns = [{ track: cur, from: 0 }];
  for (let k = 0; k < n; k++) {
    if (k < skipTo) continue;
    // A new voice often scores just under ON for its first words. Being ahead of the
    // person on screen says more than the score alone.
    const good = i => i !== cur && !blind(i, k) && E[i][k] >= K.OFF && E[i][k] - E[cur][k] >= K.DELTA;
    if (chal >= 0 && good(chal)) miss = 0;
    else {
      let b = -1; for (let i = 0; i < N; i++) if (good(i) && (b < 0 || E[i][k] > E[b][k])) b = i;
      if (b >= 0 && b !== chal) { chal = b; lead = k; miss = 0; }
      else if (chal >= 0 && ++miss * dt > K.T_LEAK) chal = -1;
    }
    if (chal < 0 || miss) continue;
    const need = blind(cur, k) ? K.T_CONFIRM_BLIND : K.T_CONFIRM;
    if ((k - lead + 1) * dt < need - 1e-9) continue;
    let onset = lead;
    while (onset > 0 && (lead - onset) * dt < K.T_LOOKBACK && E[chal][onset - 1] >= K.OFF && E[chal][onset - 1] > E[cur][onset - 1]) onset--;
    const cut = Math.max(onset - at(K.T_LEAD_IN), turns.length > 1 || onset - at(K.T_LEAD_IN) >= at(K.T_MIN_HOLD / 2) ? lastCut + at(K.T_MIN_HOLD) : 0, 0), end = endOf(chal, k);
    const drop = () => { skipTo = end; chal = -1; };
    // Too little left to see once the minimum hold has run out.
    if ((end - Math.max(cut, onset)) * dt < K.T_REMAIN || (n - cut) * dt < K.T_TAIL) { drop(); continue; }
    // A short remark inside someone else's sentence.
    if ((end - onset) * dt < K.T_INTERJECT) {
      const r = at(K.T_RESUME), busy = (a, b) => { for (let j = Math.max(0, a); j < Math.min(n, b); j++) if (E[cur][j] >= K.ON) return true; return false; };
      if (busy(onset - r, onset) && busy(end, end + r)) { drop(); continue; }
    }
    if (cut < at(K.T_MIN_HOLD / 2) && turns.length === 1) turns[0].track = chal; // never open on a flash
    else turns.push({ track: chal, from: cut });
    cur = chal; lastCut = cut; chal = -1; skipTo = Math.max(k, cut);
  }
  return turns.map((t, i) => ({ ...t, to: turns[i + 1]?.from ?? n, E })).filter(t => t.to > t.from);
}

// Stretches where two people talk over each other, or swap faster than cuts can follow.
export function banter(turns, E, n, S = E) {
  const at = s => Math.round(s / K.DT), out = [];
  // A listener who smiles or nods can pass ON for seconds, so both must be clear.
  const both = (a, b, k, least = K.BOTH) => E[a][k] >= least && E[b][k] >= least && S[a][k] === S[a][k] && S[b][k] === S[b][k];
  for (let a = 0; a < E.length; a++) for (let b = a + 1; b < E.length; b++) {
    let from = -1, last = -1;
    const close = () => {
      if (from >= 0 && (last + 1 - from) * K.DT >= K.T_CROSSTALK - 1e-9) {
        // A reaction inside one uninterrupted turn can score almost as highly
        // as the speaker. Require a sustained lead from the listener in that
        // case. Overlaps at a handoff or a shot boundary stand on their own.
        const floor = turns.find(t => t.from + at(K.T_CONFIRM) <= from && t.to >= last + 1 + at(K.T_CONFIRM));
        if (floor && (floor.track === a || floor.track === b)) {
          const other = floor.track === a ? b : a;
          // Both scores already exceed BOTH, leaving less than DELTA to spare.
          let lead = 0;
          for (let k = from; k <= last && lead < at(K.T_CONFIRM); k++)
            lead = E[other][k] > E[floor.track][k] + K.DELTA / 2 ? lead + 1 : 0;
          if (lead < at(K.T_CONFIRM)) { from = -1; return; }
        }
        // The second voice takes a moment to become clear. Start where it rose.
        const least = from - at(K.T_RISE);
        while (from > Math.max(0, least) && both(a, b, from - 1, K.RISE)) from--;
        out.push({ a, b, from, to: last + 1, why: "crosstalk" });
      }
      from = -1;
    };
    for (let k = 0; k < n; k++) {
      if (both(a, b, k)) { if (from < 0) from = k; last = k; }
      else if (from >= 0 && k - last > at(0.3)) close();
    }
    close();
  }
  for (let i = 0; i + K.RAPID_N <= turns.length;) {
    let j = i; const who = new Set();
    while (j < turns.length && (turns[j].to - turns[j].from) * K.DT < K.RAPID_LEN && (who.has(turns[j].track) || who.size < 2)) who.add(turns[j++].track);
    if (j - i >= K.RAPID_N && who.size === 2) { const [a, b] = [...who].sort((p, q) => p - q); out.push({ a, b, from: turns[i].from, to: turns[j - 1].to, why: "rapid" }); i = j; } else i++;
  }
  for (const s of out) {
    s.from = Math.max(0, s.from - at(K.T_LEAD_IN));
    // Leave once one voice has had the floor to itself for a second.
    let solo = 0, k = s.to; for (; k < n && solo < at(K.T_SPLIT_EXIT); k++) solo = Math.max(E[s.a][k], E[s.b][k]) >= K.ON && !both(s.a, s.b, k) ? solo + 1 : 0;
    s.to = Math.min(n, Math.max(solo >= at(K.T_SPLIT_EXIT) ? k - solo : s.to, s.from + at(K.T_SPLIT_MIN)));
  }
  out.sort((p, q) => p.from - q.from || q.to - p.to);
  const merged = [];
  for (const s of out) { const l = merged.at(-1); if (l && s.from <= l.to) { if (l.a === s.a && l.b === s.b) l.to = Math.max(l.to, s.to); } else merged.push({ ...s }); }
  return merged;
}

// ---------- composition ----------
export function cropSize(W, H, outW, outH, zoom = 1) {
  const ar = outW / outH, wide = W / H >= ar;
  return { w: (wide ? H * ar : W) / zoom, h: (wide ? H : W / ar) / zoom };
}
export function zoomFor(faceFrac, baseCropW, outW, { want = K.FACE_MIN, max = K.ZOOM_MAX } = {}) {
  const sharp = K.UPSCALE_MAX * baseCropW / outW; // past this the picture goes soft
  return clamp(want / faceFrac, 1, Math.max(1, Math.min(max, sharp)));
}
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
function fill(n, ts, vs, at, maxGap, leap) {
  const out = new Float64Array(n).fill(NaN);
  for (let k = 0, j = 0; k < n && ts.length; k++) {
    const t = at(k);
    while (j < ts.length - 1 && ts[j + 1] <= t) j++;
    const a = ts[j], b = ts[j + 1], near = t - a <= b - t ? vs[j] : vs[j + 1];
    if (t < a) { if (a - t <= maxGap) out[k] = vs[j]; }
    else if (b === undefined) { if (t - a <= maxGap) out[k] = vs[j]; }
    else if (b - a <= maxGap) out[k] = Math.abs(vs[j + 1] - vs[j]) > leap(b - a) ? near : vs[j] + (vs[j + 1] - vs[j]) * (t - a) / (b - a);
    else if (t - a <= K.DT || b - t <= K.DT) out[k] = near;
  }
  return out;
}
// Carry the nearest known value over holes.
function patchEnds(a) {
  let l = NaN;
  for (let i = 0; i < a.length; i++) if (a[i] === a[i]) l = a[i]; else a[i] = l;
  l = NaN;
  for (let i = a.length - 1; i >= 0; i--) if (a[i] === a[i]) l = a[i]; else a[i] = l;
  return a;
}
const mid = b => b.x + b.w / 2;
const eyesOf = ({ eyes, faceBox }) => eyes
  ? { x: (eyes[0].x + eyes[1].x) / 2, y: (eyes[0].y + eyes[1].y) / 2 }
  : { x: mid(faceBox), y: faceBox.y + 0.4 * faceBox.h };

// One track on the shot's 40 ms grid. Mixed pictures inside a dissolve are left out.
function sample(track, shot, n, cw) {
  const leap = gap => Math.max(K.SAME_FRAME, K.TELEPORT_V * gap) * cw, at = k => shot.start + (k + 0.5) * K.DT;
  const frames = track.frames.filter(f => f.t >= (shot.cleanFrom ?? shot.start) - K.EPS && f.t < (shot.cleanTo ?? shot.end));
  const F = frames.filter(f => f.faceBox), P = frames.filter(f => f.personBox), both = F.filter(f => f.personBox);
  const col = (list, get, gap = 0.5) => fill(n, list.map(f => f.t), list.map(get), at, gap, leap);
  const typical = (list, get, other) => list.length ? median(list.map(get)) : other;
  const face = col(F, f => mid(f.faceBox)), body = col(P, f => mid(f.personBox));
  const off = typical(both, f => mid(f.faceBox) - mid(f.personBox), 0), bw = typical(P, f => f.personBox.w, 0);
  const seen = face.reduce((sum, v, k) => sum + (v === v || body[k] === body[k] ? 1 : 0), 0);
  return {
    id: track.id, kind: track.kind ?? "person", score: track.score ?? 1, frames, hasFace: F.length > 0, seen: seen / n,
    x: patchEnds(face.map((v, k) => v === v ? v : body[k] + off)),
    eyeY: patchEnds(F.length ? col(F, f => eyesOf(f).y) : col(P, f => f.personBox.y + 0.1 * f.personBox.h)),
    fw: typical(F, f => f.faceBox.w, bw * 0.4), fh: typical(F, f => f.faceBox.h, typical(P, f => f.personBox.h, 0) * 0.16),
    yaw: typical(F, f => (eyesOf(f).x - mid(f.faceBox)) / f.faceBox.w, 0),
    S: smoothScore(col(F.filter(f => f.asdScore != null), f => f.asdScore, 0.2)), body: Uint8Array.from(body, v => v === v ? 1 : 0),
    area: typical(P, f => f.personBox.w * f.personBox.h, 0), bw: bw || typical(F, f => f.faceBox.w, 0),
  };
}

// Who can be picked in a crowded shot, or null when it is not one. Passers-by come and
// go too fast to tap, so a crowd lists only people who stay and are not far behind the
// rest, plus anyone the planner may frame by itself.
function crowdOf({ shot, n, c, all, people, turns, pair }) {
  const busy = new Uint16Array(n), at = t => Math.floor((t - shot.start) / K.DT);
  for (const p of all) if (p.kind === "person") {
    let next = 0; // each person counts once per 40 ms, for as long as facesAt shows them
    for (const { t } of p.frames) for (let k = Math.max(next, at(t - K.T_SEEN)), end = Math.min(n - 1, at(t + K.T_SEEN)); k <= end; next = ++k) busy[k]++;
  }
  if (busy.reduce((sum, v) => sum + (v > K.CROWD ? 1 : 0), 0) < n / 2) return null;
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
  const shots = analysis.shots.map(shot => {
    const n = Math.max(1, Math.round((shot.end - shot.start) / K.DT)), time = k => k >= n ? shot.end : shot.start + k * K.DT, c = shot.content ?? {};
    const all = analysis.tracks.filter(t => t.shot === shot.id).map(t => sample(t, shot, n, base.w)).filter(t => t.x[0] === t.x[0]);
    for (const p of all) p.mx = median(p.x);
    const byId = new Map(all.map(t => [t.id, t]));
    const people = all.filter(t => t.kind === "person" && (t.seen >= 0.2 || t.seen * n * K.DT >= 1) && t.id !== c.webcam?.trackId)
      .sort((a, b) => b.fh * b.seen - a.fh * a.seen || (a.id < b.id ? -1 : 1));
    const au = analysis.audio, vad = Float64Array.from({ length: n }, (_, k) => au?.vad?.[Math.min(au.vad.length - 1, Math.floor((time(k) + K.DT / 2) / au.hop))] ?? 0);
    const S = { shot, n, time, c, all, byId, people, vad, locks: new Map(), turns: [], splits: [] };
    const spoke = people.map((p, i) => ({ p, i, v: p.S.reduce((a, v, k) => a + (v >= K.ON && vad[k] >= K.VAD_ON ? 1 : 0), 0) }));
    S.pair = spoke.sort((a, b) => b.v - a.v || a.i - b.i).slice(0, 2).map(q => q.p).sort(leftFirst).map(p => p.id);

    // Speaker turns, then people who share one framing, then the talking-over stretches.
    if (people.length > 1 && !whole) {
      const voice = people.map(p => au?.speakerSegments ? Uint8Array.from({ length: n }, (_, k) =>
        au.speakerSegments.some(s => s.trackIds?.includes(p.id) && time(k) >= s.start && time(k) < s.end) ? 1 : 0) : null);
      const turns = resolveTurns({ S: people.map(p => p.S), vad, body: people.map(p => p.body), voice, rank: people.map((_, i) => i), n });
      const E = turns[0].E, heard = [...new Set(turns.map(t => t.track))], group = new Map(heard.map(i => [i, [i]]));
      const extent = l => (Math.max(...l.map(i => people[i].mx + people[i].fw / 2)) - Math.min(...l.map(i => people[i].mx - people[i].fw / 2))) / base.w;
      for (const i of heard) for (const j of heard) {
        if (j <= i || group.get(i) === group.get(j)) continue;
        const both = [...group.get(i), ...group.get(j)], d = Math.abs(people[i].mx - people[j].mx) / base.w;
        if (extent(both) <= K.GROUP_EXTENT || both.length === 2 && d <= K.SAME_FRAME) for (const k of both) group.set(k, both);
      }
      // Without speech the existing framing holds on a person. No speaker was identified.
      const why = vad.some(v => v >= K.VAD_ON) ? "speaker" : "no-speech";
      S.turns = turns.map(t => ({ from: t.from, to: t.to, layout: "single", targets: group.get(t.track).map(i => people[i].id), why }));
      const canSplit = (a, b) => {
        const z = splitZoom(Math.abs(a.mx - b.mx), Math.max(a.fw, b.fw), pb.w);
        return z <= sharp && z * Math.max(a.fh, b.fh) / pb.h <= 0.55;
      };
      S.splits = banter(turns, E, n, people.map(p => p.S))
        .filter(b => (!group.has(b.a) || group.get(b.a) !== group.get(b.b)) && canSplit(people[b.a], people[b.b]))
        .map(b => ({ from: b.from, to: b.to, layout: "split", targets: [people[b.a], people[b.b]].sort(leftFirst).map(p => p.id), why: b.why }));
    }

    // Subject to crop centre, in crop units. Offset is the person's own nudge.
    S.solve = (ids, dst, zoom, line, from, to, offset = 0) => {
      const b0 = cropSize(area.w, area.h, dst.w, dst.h), w = b0.w / zoom, h = b0.h / zoom, l = ids.map(id => byId.get(id)).filter(Boolean);
      const X = new Float64Array(to - from), Y = new Float64Array(to - from), fh = Math.max(0, ...l.map(p => p.fh));
      const look = l.length === 1 ? clamp(l[0].yaw * K.LOOK_GAIN, -K.LOOK_MAX, K.LOOK_MAX) * w : 0;
      let lo = Infinity, hi = -Infinity;
      for (let k = from; k < to; k++) {
        let a = Infinity, b = -Infinity, e = 0;
        for (const p of l) { a = Math.min(a, p.x[k] - p.fw / 2); b = Math.max(b, p.x[k] + p.fw / 2); e += p.eyeY[k] / l.length; }
        const x = l.length ? (a + b) / 2 + look : area.x + area.w / 2, y = (l.length ? e : area.y + area.h * 0.4) - area.y;
        lo = Math.min(lo, x); hi = Math.max(hi, x);
        X[k - from] = clamp(x + offset * w, area.x + w / 2, area.x + area.w - w / 2) / w;
        Y[k - from] = (area.y + topFor({ eyeY: y, faceTop: y - 0.4 * fh, faceH: fh, chin: y + 0.6 * fh }, h, area.h, line) + h / 2) / h;
      }
      return { w, h, X, Y, half: l.length === 1 ? l[0].fw / 2 / w : 0, fh, reach: [(area.x + w / 2 - hi) / w, (area.x + area.w - w / 2 - lo) / w] };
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
    S.zoomPanel = (id, other) => {
      const p = byId.get(id), o = byId.get(other);
      return clamp(Math.max(K.FACE_SPLIT * pb.h / p.fh, splitZoom(Math.abs(p.mx - o.mx), o.fw, pb.w)), 1, Math.max(1, sharp));
    };
    // Learn every likely framing now, so one edit can never shift another part.
    if (!whole) {
      for (const g of new Set([...people.map(p => p.id), ...S.turns.map(t => t.targets.join("+"))])) {
        const ids = g.split("+");
        S.lock("single", ids, tall, S.zoomSingle(ids), K.EYE, true);
      }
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
    const follow = () => people.length > 1 ? S.turns.map(t => ({ ...t }))
      : people.length ? all("single", [people[0].id], "person")
      : S.object ? all("single", [S.object], "object") : null;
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
    let spans = whole ? all("whole", [], "already-vertical")
      : mode === "fit" ? all("fit", [], "chosen")
      : auto().map(s => mode === "auto" ? s : as(mode, s));
    // 2. The person's own choices win.
    if (!whole) for (const o of overrides) {
      const a = Math.max(0, Math.round((o.from - shot.start) / K.DT)), b = Math.min(n, Math.round((o.to - shot.start) / K.DT));
      if (b <= a) continue;
      cutAt(spans, a); cutAt(spans, b);
      spans = spans.flatMap(s => {
        if (s.from < a || s.to > b) return s;
        let parts = [o.layout ? as(o.layout, s) : s];
        if (byId.has(o.targetTrackId) && (o.layout ?? s.layout) === "single") parts = [{ ...s, layout: "single", targets: [o.targetTrackId], why: "chosen" }];
        // Back from Split or Fit to following: every speaker turn returns, not just one person.
        else if (o.layout === "single" && s.layout !== "single") parts = (follow() ?? all("single", c.webcam ? [c.webcam.trackId] : []))
          .filter(q => q.from < s.to && q.to > s.from).map(q => ({ ...q, from: Math.max(q.from, s.from), to: Math.min(q.to, s.to), why: "chosen" }));
        return parts.map(q => ({ ...q, offsetX: o.offsetX ?? 0, offsetX2: o.offsetX2 ?? 0, edited: true }));
      });
    }
    const same = (a, b) => a.layout === b.layout && a.targets.join() === b.targets.join() && (a.offsetX ?? 0) === (b.offsetX ?? 0) && (a.offsetX2 ?? 0) === (b.offsetX2 ?? 0);
    spans = spans.reduce((l, s) => {
      const p = l.at(-1);
      if (p && same(p, s)) { p.to = s.to; p.edited ||= s.edited; } else l.push({ ...s });
      return l;
    }, []);
    // 3. Frame each span.
    const view = (kind, ids, s, dst, line, zoom, offset = 0, joint = true) => {
      const k = joint ? S.lock(kind, ids, dst, zoom, line) : { x: null, y: null, zoom }, r = S.solve(ids, dst, k.zoom, line, s.from, s.to, offset), t0 = time(s.from);
      const least = (area.x + r.w / 2) / r.w, most = (area.x + area.w - r.w / 2) / r.w, px = (knots, u) => knots.map(([t, v]) => [t, v * u]);
      let x = solveAxis(r.X, { half: r.half, t0, lockAt: k.x === null ? null : clamp(k.x + offset, least, most) });
      // A close-up can have less clearance than the tripod dead zone.
      // Follow the face centre without look room when a hold would clip it.
      if (kind === "single" && !offset && r.half > 0.5 - 2 * K.DZ_X && byId.get(ids[0]).hasFace) {
        const face = byId.get(ids[0]).x.slice(s.from, s.to).map(v => clamp(v / r.w, least, most));
        const error = (knots, round) => worstOf(face, i => pathAt(knots, t0 + i * K.DT, round));
        const room = 0.5 - r.half - K.EDGE;
        if (x.lost || error(x.knots, ROUND) > room) {
          const gear = K.GEARS.at(-1), round = 2 * K.MEDIAN_N * K.DT;
          const knots = toKnots(slopeLimit(medianFilter(face, K.MEDIAN_N), K.V * gear), t0);
          const worst = error(knots, round);
          if (worst <= Math.max(K.DZ_X, room)) x = { knots, kind: knots.length === 1 ? "lock" : "pan", gear, worst, round };
        }
      }
      const y = r.h >= area.h - 1e-6 ? { knots: [[t0, (area.y + area.h / 2) / r.h]] } : solveAxis(r.Y, { dz: K.DZ_Y, half: 0.2, t0, lockAt: k.y });
      return { kind: "crop", dst, w: r.w, h: r.h, zoom: k.zoom, x: px(x.knots, r.w), y: px(y.knots, r.h), ...(x.round && { round: x.round }), move: x.kind, gear: x.gear, worst: x.worst, lost: !!x.lost,
        offsetRange: k.x === null ? r.reach : [least - k.x, most - k.x] };
    };
    for (const s of spans) {
      const add = (a, b, more) => segments.push({ id: `t${Math.round(time(a) * 1000)}`, shot: shot.id, start: time(a), end: time(b), layout: s.layout, targets: s.targets, why: s.why, ...(s.edited && { edited: true }), ...more });
      if (s.layout === "whole") { // within 1% of the shape: trim the sliver instead of showing thin bars
        add(s.from, s.to, { views: [contain({ x: area.x + (area.w - base.w) / 2, y: area.y + (area.h - base.h) / 2, ...base }, tall)] });
      } else if (s.layout === "fit") add(s.from, s.to, { backdrop: "blur", views: [contain(area, tall)] });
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
        const zoom = S.zoomSingle(s.targets), parts = jumps(S.solve(s.targets, tall, 1, K.EYE, s.from, s.to).X, s.from);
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
    // The first shot has nothing before it, and one that was framed by itself stays a section.
    if (!p || parts.get(s.shot) > 1 || s.end - s.start >= (fade ? K.FADE : K.FLASH) - K.EPS || s.edited && !p.edited) { list.push(s); continue; }
    const { start, end, layout, targets, backdrop, divider, views } = s;
    // A fade with nobody in it goes on as it was. A whole picture stays whole when the
    // flash is whole too, or when someone chose that for the section.
    const whole = p.layout === "whole" || p.layout === "fit" && (layout === "fit" || p.edited && !s.edited);
    if (fade && !s.edited) { if (last?.end > start - K.EPS) last.end = end; }
    else if (!whole) (p.inserts ??= []).push({ start, end, layout, targets, backdrop, divider, views });
    p.own ??= p.end;
    p.end = end;
  }
  return list;
}
function overlap(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
}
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
function cutAt(spans, k) {
  const i = spans.findIndex(s => s.from < k && s.to > k);
  if (i >= 0) spans.splice(i, 1, { ...spans[i], to: k }, { ...spans[i], from: k });
}
function paintSpan(spans, s) {
  cutAt(spans, s.from); cutAt(spans, s.to);
  const i = spans.findIndex(q => q.from >= s.from), n = spans.filter(q => q.from >= s.from && q.to <= s.to).length;
  spans.splice(i, n, s);
  // Leave no flash on either side of the split.
  const j = spans.indexOf(s), min = K.T_MIN_HOLD / K.DT;
  if (spans[j + 1] && spans[j + 1].to - spans[j + 1].from < min) { s.to = spans[j + 1].to; spans.splice(j + 1, 1); }
  if (spans[j - 1] && spans[j - 1].to - spans[j - 1].from < min) { s.from = spans[j - 1].from; spans.splice(j - 1, 1); }
}

// ---------- reading a plan ----------
// The last item that has started by `t`, or the first one.
function indexAt(list, t, start = s => s.start, epsilon = K.EPS) {
  let lo = 0, hi = list.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (start(list[m]) <= t + epsilon) lo = m; else hi = m - 1; }
  return lo;
}
// What a section shows at `t`: its own picture, or a flash that joined it. The last
// picture of the video holds after its end.
function shownAt(segment, t) {
  const insert = segment.inserts?.findLast(i => i.start <= t + K.EPS);
  return insert && (insert.end > t + K.EPS || insert.end === segment.end) ? insert : segment;
}
/**
 * The picture at `t`. Preview and export both draw exactly this. `src` is in
 * source pixels, never rounded and always inside the picture. A crop fills its
 * `dst`. A contain view fits inside its `dst`, with the backdrop around it.
 * `segment` is the section to pick and edit. `shown` is what is on screen: the
 * same section, or a flash inside it that keeps its own framing.
 */
export function cameraAt(plan, t) {
  const { source: { width, height }, out, round } = plan, segment = plan.segments[indexAt(plan.segments, t)], shown = shownAt(segment, t);
  const inside = r => {
    const w = Math.min(r.w, width), h = Math.min(r.h, height);
    return { x: clamp(r.x, 0, width - w), y: clamp(r.y, 0, height - h), w, h };
  };
  return {
    segment, shown, layout: shown.layout, backdrop: shown.backdrop, divider: shown.divider, width, height, outW: out.w, outH: out.h,
    views: shown.views.map(v => ({ kind: v.kind, dst: v.dst, src: inside(v.src ?? { x: pathAt(v.x, t, v.round ?? round) - v.w / 2, y: pathAt(v.y, t, round) - v.h / 2, w: v.w, h: v.h }) })),
  };
}
/** Whether the framing changes while one source frame stays up from `from` to `to`. */
export function planMoves(plan, from, to) {
  const first = indexAt(plan.segments, from), segment = plan.segments[first], r = plan.round / 2, within = t => t > from + K.EPS && t < to - K.EPS;
  if (plan.segments[first + 1]?.start < to - K.EPS || segment.inserts?.some(i => within(i.start) || within(i.end))) return true;
  // The camera averages its path over `round` seconds, so it rests only where all of that is flat.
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
    const box = key => a[key] && b[key] ? Object.fromEntries(["x", "y", "w", "h"].map(c => [c, a[key][c] + (b[key][c] - a[key][c]) * u])) : near[key] ?? null;
    const personBox = box("personBox"), face = box("faceBox") ?? personBox;
    return face ? [{ trackId: p.id, box: face, personBox, active: p.S[k] >= K.ON && S.vad[k] >= K.VAD_ON }] : [];
  }).sort((a, b) => mid(a.box) - mid(b.box) || (a.trackId < b.trackId ? -1 : 1));
  // Two people are always left and right, so their labels differ wherever they sit.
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
