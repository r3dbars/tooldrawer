// Word times for the reader and bar heights for the wave, before and after
// speech exists. The same input always gives the same numbers.
const CPS = 17.8;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function mulberry32(a) {
  a = ((a | 0) + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function wordLen(w) {
  let n = 0;
  for (let i = 0; i < w.length; i++) {
    const c = w.charCodeAt(i);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 39) n++;
  }
  return n || 1;
}

function noise(i, s) {
  const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// Estimated times for sentences `sents` in voice `v`, until speech exists.
export function previewTimeline(sents, v) {
  const segs = new Array(sents.length);
  const invRate = 1 / (CPS * v.rate);
  const seedBase = v.seed * 7919;
  let t = 0.14;
  for (let i = 0; i < sents.length; i++) {
    const s = sents[i];
    const words = s.split(" ");
    const start = t;
    const ws = new Array(words.length);
    const sentSeed = seedBase + i * 131;
    for (let j = 0; j < words.length; j++) {
      const w = words[j];
      const len = wordLen(w);
      const d = (len + 2.4) * invRate;
      const r = mulberry32(sentSeed + j * 17 + len);
      const amp = clamp(v.base * (1 - v.varr + 2 * v.varr * r) * (0.86 + Math.min(len, 9) * 0.02), 0.16, 1);
      ws[j] = { start: t, end: t + d, amp, syl: Math.max(1, Math.round(len / 3)), text: w };
      const last = w.charCodeAt(w.length - 1);
      t += d + (last === 44 || last === 59 || last === 58 ? 0.16 : 0);
    }
    segs[i] = { start, end: t, words: ws, text: s };
    t += i < sents.length - 1 ? 0.42 : 0.2;
  }
  return { segs, total: segs.length ? t : 0 };
}

// One spoken sentence, with its words spread over its real start and end.
export function timedSegment(seg) {
  const words = seg.text.split(" ");
  const n = words.length;
  const weights = new Float64Array(n);
  let totalWeight = 0;
  for (let i = 0; i < n; i++) {
    const wt = wordLen(words[i]) + 1.8;
    weights[i] = wt;
    totalWeight += wt;
  }
  // `rest`: seconds of silence added after the last word.
  const scale = Math.max(0.05, seg.end - (seg.rest || 0) - seg.start) / (totalWeight || 1);
  let cursor = seg.start;
  const ws = new Array(n);
  for (let i = 0; i < n; i++) {
    const wd = weights[i] * scale;
    ws[i] = { start: cursor, end: cursor + wd, text: words[i] };
    cursor += wd;
  }
  return { ...seg, words: ws };
}

// `barCount` bar heights from a finished take's compact waveform.
export function takeBars(pcm, barCount) {
  const peaks = new Float32Array(barCount);
  const len = pcm ? pcm.length : 0;
  if (!len) return peaks;
  const samplesPerBar = len / barCount;
  let maxVal = 0.001;
  for (let i = 0; i < barCount; i++) {
    const start = (i * samplesPerBar) | 0;
    const end = Math.min(len, Math.max(start + 1, ((i + 1) * samplesPerBar) | 0));
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const v = pcm[j];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / (end - start));
    peaks[i] = rms;
    if (rms > maxVal) maxVal = rms;
  }
  const invMax = 1 / maxVal;
  for (let i = 0; i < barCount; i++) {
    const norm = peaks[i] * invMax;
    peaks[i] = norm < 0.02 ? 0.03 : clamp(norm ** 0.72, 0.04, 1);
  }
  return peaks;
}

// `n` bar heights drawn from the estimated times, until speech exists.
export function previewBars(segs, T, v, n) {
  const next = new Float32Array(n);
  if (!T) {
    for (let i = 0; i < n; i++) next[i] = 0.02 + noise(i, 3) * 0.015;
  } else {
    const segCount = segs.length;
    const dt = T / n;
    let si = 0, wi = 0;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) * dt;
      const nv = noise(i, v.seed);
      while (si < segCount && t >= segs[si].end) { si++; wi = 0; }
      const seg = si < segCount && t >= segs[si].start ? segs[si] : null;
      if (!seg) { next[i] = 0.02 + nv * 0.02; continue; }
      const words = seg.words, wLen = words.length;
      while (wi < wLen && t >= words[wi].end) wi++;
      const w = wi < wLen && t >= words[wi].start ? words[wi] : null;
      if (!w) { next[i] = 0.035 + nv * 0.03; continue; }
      const q = (t - w.start) / (Math.max(0.01, w.end - w.start) * 0.86);
      if (q >= 1) { next[i] = 0.04 + nv * 0.03; continue; }
      const body = Math.sin(Math.PI * q) ** 0.6;
      const syl = 1 - v.syl + v.syl * Math.abs(Math.sin(Math.PI * q * w.syl));
      const prog = (t - seg.start) / Math.max(0.01, seg.end - seg.start);
      const contour = 1 - v.fall * prog + 0.08 * Math.sin(prog * Math.PI);
      const jitter = 1 - v.rough + v.rough * 2 * nv;
      next[i] = clamp(w.amp * body * syl * contour * jitter, 0.035, 1);
    }
  }
  return next;
}
