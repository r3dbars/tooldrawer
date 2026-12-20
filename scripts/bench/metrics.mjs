const WORD_RE = /[a-z0-9]+/g;
const WS_RE = /\s+/g;
const INV_2_31 = 1 / 2147483648;

function wordTokens(text) {
  const matches = text.toLowerCase().match(WORD_RE);
  if (!matches) return [];
  for (let i = 0; i < matches.length; i++) {
    const token = matches[i];
    if (token === "12") matches[i] = "twelve";
    else if (token === "3") matches[i] = "three";
  }
  return matches;
}

function charTokens(text) {
  const norm = text.trim().replace(WS_RE, " ");
  const len = norm.length;
  const out = new Int32Array(len);
  let k = 0;
  for (let i = 0; i < len; i++) {
    const cp = norm.codePointAt(i);
    out[k++] = cp;
    if (cp > 0xffff) i++;
  }
  return k === len ? out : out.subarray(0, k);
}

// Myers' bit-parallel Levenshtein distance (exact O(n * ceil(m / 32)), m <= n).
function myersEditDistance(a, aOff, m, b, bOff, n, isCodePoints) {
  if (m <= 32) {
    const lastBit = 1 << (m - 1);
    let pv = -1, mv = 0, score = m;
    if (isCodePoints) {
      const ascii = new Int32Array(128);
      let extra = null;
      for (let i = 0; i < m; i++) {
        const sym = a[aOff + i];
        if (sym < 128) ascii[sym] |= 1 << i;
        else {
          if (!extra) extra = new Map();
          extra.set(sym, (extra.get(sym) || 0) | (1 << i));
        }
      }
      for (let j = 0; j < n; j++) {
        const sym = b[bOff + j];
        const eq = sym < 128 ? ascii[sym] : (extra ? (extra.get(sym) || 0) : 0);
        const xv = eq | mv;
        const xh = (((eq & pv) + pv) ^ pv) | eq;
        let ph = mv | ~(xh | pv);
        let mh = pv & xh;
        if (ph & lastBit) score++;
        else if (mh & lastBit) score--;
        ph = (ph << 1) | 1;
        mh = mh << 1;
        pv = mh | ~(xv | ph);
        mv = ph & xv;
      }
      return score;
    }
    const peq = new Map();
    for (let i = 0; i < m; i++) {
      const sym = a[aOff + i];
      peq.set(sym, (peq.get(sym) || 0) | (1 << i));
    }
    for (let j = 0; j < n; j++) {
      const eq = peq.get(b[bOff + j]) || 0;
      const xv = eq | mv;
      const xh = (((eq & pv) + pv) ^ pv) | eq;
      let ph = mv | ~(xh | pv);
      let mh = pv & xh;
      if (ph & lastBit) score++;
      else if (mh & lastBit) score--;
      ph = (ph << 1) | 1;
      mh = mh << 1;
      pv = mh | ~(xv | ph);
      mv = ph & xv;
    }
    return score;
  }

  const W = (m + 31) >>> 5;
  const lastWord = W - 1;
  const lastBit = 1 << ((m - 1) & 31);
  const Pv = new Int32Array(W);
  const Mv = new Int32Array(W);
  Pv.fill(-1);
  let score = m;

  if (isCodePoints) {
    const ascii = new Array(128);
    let extra = null;
    for (let i = 0; i < m; i++) {
      const sym = a[aOff + i];
      let arr;
      if (sym < 128) {
        arr = ascii[sym];
        if (!arr) ascii[sym] = (arr = new Int32Array(W));
      } else {
        if (!extra) extra = new Map();
        arr = extra.get(sym);
        if (!arr) { arr = new Int32Array(W); extra.set(sym, arr); }
      }
      arr[i >>> 5] |= 1 << (i & 31);
    }
    for (let j = 0; j < n; j++) {
      const sym = b[bOff + j];
      const eqArr = sym < 128 ? ascii[sym] : (extra ? extra.get(sym) : undefined);
      let phIn = 1, mhIn = 0;
      for (let w = 0; w < W; w++) {
        const pv = Pv[w];
        const mv = Mv[w];
        const eq = eqArr ? eqArr[w] : 0;
        const xv = eq | mv;
        const eqMh = eq | mhIn;
        const xh = (((eqMh & pv) + pv) ^ pv) | eqMh;
        let ph = mv | ~(xh | pv);
        let mh = pv & xh;
        if (w === lastWord) {
          if (ph & lastBit) score++;
          else if (mh & lastBit) score--;
        }
        const phOut = ph >>> 31;
        const mhOut = mh >>> 31;
        ph = (ph << 1) | phIn;
        mh = (mh << 1) | mhIn;
        Pv[w] = mh | ~(xv | ph);
        Mv[w] = ph & xv;
        phIn = phOut;
        mhIn = mhOut;
      }
    }
    return score;
  }

  const peq = new Map();
  for (let i = 0; i < m; i++) {
    const sym = a[aOff + i];
    let arr = peq.get(sym);
    if (!arr) { arr = new Int32Array(W); peq.set(sym, arr); }
    arr[i >>> 5] |= 1 << (i & 31);
  }
  for (let j = 0; j < n; j++) {
    const eqArr = peq.get(b[bOff + j]);
    let phIn = 1, mhIn = 0;
    for (let w = 0; w < W; w++) {
      const pv = Pv[w];
      const mv = Mv[w];
      const eq = eqArr ? eqArr[w] : 0;
      const xv = eq | mv;
      const eqMh = eq | mhIn;
      const xh = (((eqMh & pv) + pv) ^ pv) | eqMh;
      let ph = mv | ~(xh | pv);
      let mh = pv & xh;
      if (w === lastWord) {
        if (ph & lastBit) score++;
        else if (mh & lastBit) score--;
      }
      const phOut = ph >>> 31;
      const mhOut = mh >>> 31;
      ph = (ph << 1) | phIn;
      mh = (mh << 1) | mhIn;
      Pv[w] = mh | ~(xv | ph);
      Mv[w] = ph & xv;
      phIn = phOut;
      mhIn = mhOut;
    }
  }
  return score;
}

// Small fixtures only. Keep O(m) state so a bad transcript cannot allocate a matrix.
export function errors(reference, actual, unit = "word") {
  // Spoken numerals in the fixture must score the same as ASR's digit formatting.
  const isWord = unit === "word";
  const a = isWord ? wordTokens(reference) : charTokens(reference);
  const count = a.length;
  if (!count) throw Error("Empty reference");
  const b = isWord ? wordTokens(actual) : charTokens(actual);

  // Strip common prefix and suffix before edit distance.
  let start = 0;
  let endA = count;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const m = endA - start;
  const n = endB - start;
  if (m === 0) return { edits: n, count, rate: n / count };
  if (n === 0) return { edits: m, count, rate: m / count };

  const edits = m <= n
    ? myersEditDistance(a, start, m, b, start, n, !isWord)
    : myersEditDistance(b, start, n, a, start, m, !isWord);
  return { edits, count, rate: edits / count };
}

export function maskScores(reference, actual) {
  const len = reference.length;
  if (len !== actual.length || !len) throw Error("Mask size mismatch");
  let intersection = 0, union = 0, error = 0;
  if (reference instanceof Uint8Array && actual instanceof Uint8Array) {
    let i = 0;
    const len4 = len - 3;
    for (; i < len4; i += 4) {
      const r0 = reference[i], a0 = actual[i];
      const r1 = reference[i + 1], a1 = actual[i + 1];
      const r2 = reference[i + 2], a2 = actual[i + 2];
      const r3 = reference[i + 3], a3 = actual[i + 3];
      const d0 = r0 - a0, d1 = r1 - a1, d2 = r2 - a2, d3 = r3 - a3;
      error += (d0 < 0 ? -d0 : d0) + (d1 < 0 ? -d1 : d1) + (d2 < 0 ? -d2 : d2) + (d3 < 0 ? -d3 : d3);
      intersection += ((r0 & a0) >> 7) + ((r1 & a1) >> 7) + ((r2 & a2) >> 7) + ((r3 & a3) >> 7);
      union += ((r0 | a0) >> 7) + ((r1 | a1) >> 7) + ((r2 | a2) >> 7) + ((r3 | a3) >> 7);
    }
    for (; i < len; i++) {
      const r = reference[i], a = actual[i];
      const d = r - a;
      error += d < 0 ? -d : d;
      intersection += (r & a) >> 7;
      union += (r | a) >> 7;
    }
  } else {
    for (let i = 0; i < len; i++) {
      const r = reference[i];
      const a = actual[i];
      const rb = r >= 128 ? 1 : 0;
      const ab = a >= 128 ? 1 : 0;
      intersection += rb & ab;
      union += rb | ab;
      error += Math.abs(r - a);
    }
  }
  if (!union) throw Error("Empty mask pair");
  return { iou: intersection / union, alphaMAE: error / (255 * len) };
}

export function audioStats(samples, rate) {
  const len = samples.length;
  let energy = 0, peak = 0, clipped = 0;
  for (let i = 0; i < len; i++) {
    const v = samples[i];
    energy += v * v;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    if (a >= 1) clipped++;
  }
  if (!Number.isFinite(energy) || !energy) throw Error("Invalid or silent audio");
  return { seconds: len / rate, peak, rms: Math.sqrt(energy / len), clipped: clipped / len };
}

export function snr(clean, output) {
  const len = clean.length;
  if (len !== output.length) throw Error("Audio size mismatch");
  let signal = 0, residual = 0;
  for (let i = 0; i < len; i++) {
    const c = clean[i];
    const d = c - output[i];
    signal += c * c;
    residual += d * d;
  }
  if (!signal || !Number.isFinite(residual)) throw Error("Invalid audio pair");
  return 10 * Math.log10(signal / Math.max(residual, Number.EPSILON));
}

// The seed of the white noise every noisy fixture adds. Cases that use it carry it, so their
// score records name it.
export const NOISE_SEED = 73;
export function noisy(clean, db, start = NOISE_SEED) {
  const len = clean.length;
  const out = new clean.constructor(len);
  let seed = start, energy = 0, cleanEnergy = 0;
  for (let i = 0; i < len; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    out[i] = seed * INV_2_31 - 1;
    const ns = out[i];
    energy += ns * ns;
    const c = clean[i];
    cleanEnergy += c * c;
  }
  if (!Number.isFinite(cleanEnergy) || !cleanEnergy) throw Error("Invalid or silent audio");
  const scale = Math.sqrt(cleanEnergy / len) * Math.sqrt(len / energy) * 10 ** (-db / 20);
  for (let i = 0; i < len; i++) {
    out[i] = clean[i] + scale * out[i];
  }
  return out;
}

// Keep raw SNR and separately test residual frame latency after ToolDrawer's one-frame flush.
// Compare every lag over the same reference window. Never fit level or warp the signal.
export function cleanupScores(clean, input, output, frame = 480) {
  const len = clean.length;
  if (len !== input.length || len !== output.length) throw Error("Audio size mismatch");
  const twoFrame = 2 * frame;
  if (len <= twoFrame) {
    // Still validate SNR error checks identically before throwing "Too short for alignment".
    snr(clean, input);
    snr(clean, output);
    throw Error("Too short for alignment");
  }
  const refLen = len - twoFrame;
  // Single fused pass over [0, refLen) computes refSignal, refInputResidual, and all 3 lags
  // in exact left-to-right IEEE-754 summation order, then extends to [refLen, len) for full SNR.
  let refSignal = 0, refInputResidual = 0, lag0Residual = 0, lag1Residual = 0, lag2Residual = 0;
  for (let i = 0; i < refLen; i++) {
    const c = clean[i];
    const di = c - input[i];
    const d0 = c - output[i];
    const d1 = c - output[i + frame];
    const d2 = c - output[i + twoFrame];
    refSignal += c * c;
    refInputResidual += di * di;
    lag0Residual += d0 * d0;
    lag1Residual += d1 * d1;
    lag2Residual += d2 * d2;
  }
  let fullSignal = refSignal, inputResidual = refInputResidual, outputResidual = lag0Residual;
  for (let i = refLen; i < len; i++) {
    const c = clean[i];
    const di = c - input[i];
    const d0 = c - output[i];
    fullSignal += c * c;
    inputResidual += di * di;
    outputResidual += d0 * d0;
  }
  if (!fullSignal || !Number.isFinite(inputResidual) || !Number.isFinite(outputResidual)) throw Error("Invalid audio pair");
  const inputDb = 10 * Math.log10(fullSignal / Math.max(inputResidual, Number.EPSILON));
  const outputDb = 10 * Math.log10(fullSignal / Math.max(outputResidual, Number.EPSILON));
  if (!refSignal || !Number.isFinite(lag0Residual) || !Number.isFinite(lag1Residual) ||
      !Number.isFinite(lag2Residual) || !Number.isFinite(refInputResidual)) throw Error("Invalid audio pair");
  const db0 = 10 * Math.log10(refSignal / Math.max(lag0Residual, Number.EPSILON));
  const db1 = 10 * Math.log10(refSignal / Math.max(lag1Residual, Number.EPSILON));
  const db2 = 10 * Math.log10(refSignal / Math.max(lag2Residual, Number.EPSILON));
  let alignedDb = db0, lagSamples = 0;
  if (db1 > alignedDb) { alignedDb = db1; lagSamples = frame; }
  if (db2 > alignedDb) { alignedDb = db2; lagSamples = twoFrame; }
  const refInputDb = 10 * Math.log10(refSignal / Math.max(refInputResidual, Number.EPSILON));
  return { inputDb, outputDb, gainDb: outputDb - inputDb, lagSamples, alignedDb, alignedGainDb: alignedDb - refInputDb };
}
