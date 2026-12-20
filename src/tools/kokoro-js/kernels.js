import { accelerated, CACHE_ROWS, CACHE_COLS } from "./accelerator.js";
// Row-major, single-utterance kernels for Kokoro-82M v1.0.
export function product(s) {
  let p = 1;
  for (let i = 0; i < s.length; i++) p *= s[i];
  return p;
}
export function tensor(s, d) {
  const n = product(s);
  if (!Number.isSafeInteger(n) || n < 0 || n > 32000000 || (d && d.length !== n))
    throw Object.assign(Error("Invalid Kokoro tensor " + s + " length " + d?.length), { code: "inference_failed" });
  return { s, d: d || new Float32Array(n) };
}

const shiftedWeights = new WeakMap();
function shiftSignedWeights(w) {
  let u = shiftedWeights.get(w);
  if (u) return u;
  const len = w.length;
  u = new Uint8Array(len);
  let i = 0;
  if ((w.byteOffset & 3) === 0) {
    const n4 = len >> 2;
    const src32 = new Uint32Array(w.buffer, w.byteOffset, n4);
    const dst32 = new Uint32Array(u.buffer, 0, n4);
    for (let j = 0; j < n4; j++) dst32[j] = src32[j] ^ 0x80808080;
    i = n4 << 2;
  }
  for (; i < len; i++) u[i] = w[i] + 128;
  shiftedWeights.set(w, u);
  return u;
}

const GEMM_KC = 256;
const GEMM_NC = 64;
const gemmARows = [];
const gemmBCols = Array.from({ length: GEMM_NC }, () => new Float64Array(GEMM_KC));
let gemmAcc = new Float64Array(0);

function ensureF64(buf, len) {
  return buf.length >= len ? buf : new Float64Array(len);
}

function ensureARows(m) {
  while (gemmARows.length < m) gemmARows.push(new Float64Array(GEMM_KC));
  return gemmARows;
}

function packA(x, xBase, m, k, p0, kp, transposed, zero, aRows) {
  if (transposed) {
    let i = 0;
    for (; i + 3 < m; i += 4) {
      const a0 = aRows[i],
        a1 = aRows[i + 1],
        a2 = aRows[i + 2],
        a3 = aRows[i + 3];
      for (let p = 0; p < kp; p++) {
        const row = xBase + (p0 + p) * m + i;
        a0[p] = x[row] - zero;
        a1[p] = x[row + 1] - zero;
        a2[p] = x[row + 2] - zero;
        a3[p] = x[row + 3] - zero;
      }
    }
    for (; i < m; i++) {
      const a0 = aRows[i];
      for (let p = 0; p < kp; p++) a0[p] = x[xBase + (p0 + p) * m + i] - zero;
    }
  } else if (zero === 0) {
    for (let i = 0; i < m; i++) {
      const dst = aRows[i];
      const r0 = xBase + i * k + p0;
      for (let p = 0; p < kp; p++) dst[p] = x[r0 + p];
    }
  } else {
    for (let i = 0; i < m; i++) {
      const dst = aRows[i];
      const r0 = xBase + i * k + p0;
      for (let p = 0; p < kp; p++) dst[p] = x[r0 + p] - zero;
    }
  }
}

function packB(w, wBase, n, p0, kp, j0, np, bCols) {
  let j = 0;
  for (; j + 3 < np; j += 4) {
    const b0 = bCols[j],
      b1 = bCols[j + 1],
      b2 = bCols[j + 2],
      b3 = bCols[j + 3];
    let src = wBase + p0 * n + j0 + j;
    for (let p = 0; p < kp; p++, src += n) {
      b0[p] = w[src];
      b1[p] = w[src + 1];
      b2[p] = w[src + 2];
      b3[p] = w[src + 3];
    }
  }
  for (; j < np; j++) {
    const b0 = bCols[j];
    let src = wBase + p0 * n + j0 + j;
    for (let p = 0; p < kp; p++, src += n) b0[p] = w[src];
  }
}

function gemmKernel(aRows, bCols, c, cBase, ldc, m, kp, np, initZero) {
  const m3 = m - (m % 3);
  const n4 = np & ~3;
  for (let i = 0; i < m3; i += 3) {
    const a0a = aRows[i],
      a1a = aRows[i + 1],
      a2a = aRows[i + 2];
    const r0 = cBase + i * ldc;
    const r1 = r0 + ldc,
      r2 = r1 + ldc;
    for (let j = 0; j < n4; j += 4) {
      const b0a = bCols[j],
        b1a = bCols[j + 1],
        b2a = bCols[j + 2],
        b3a = bCols[j + 3];
      let c00 = 0,
        c01 = 0,
        c02 = 0,
        c03 = 0;
      let c10 = 0,
        c11 = 0,
        c12 = 0,
        c13 = 0;
      let c20 = 0,
        c21 = 0,
        c22 = 0,
        c23 = 0;
      if (!initZero) {
        c00 = c[r0 + j];
        c01 = c[r0 + j + 1];
        c02 = c[r0 + j + 2];
        c03 = c[r0 + j + 3];
        c10 = c[r1 + j];
        c11 = c[r1 + j + 1];
        c12 = c[r1 + j + 2];
        c13 = c[r1 + j + 3];
        c20 = c[r2 + j];
        c21 = c[r2 + j + 1];
        c22 = c[r2 + j + 2];
        c23 = c[r2 + j + 3];
      }
      for (let p = 0; p < kp; p++) {
        const a0 = a0a[p],
          a1 = a1a[p],
          a2 = a2a[p];
        const b0 = b0a[p],
          b1 = b1a[p],
          b2 = b2a[p],
          b3 = b3a[p];
        c00 += a0 * b0;
        c01 += a0 * b1;
        c02 += a0 * b2;
        c03 += a0 * b3;
        c10 += a1 * b0;
        c11 += a1 * b1;
        c12 += a1 * b2;
        c13 += a1 * b3;
        c20 += a2 * b0;
        c21 += a2 * b1;
        c22 += a2 * b2;
        c23 += a2 * b3;
      }
      c[r0 + j] = c00;
      c[r0 + j + 1] = c01;
      c[r0 + j + 2] = c02;
      c[r0 + j + 3] = c03;
      c[r1 + j] = c10;
      c[r1 + j + 1] = c11;
      c[r1 + j + 2] = c12;
      c[r1 + j + 3] = c13;
      c[r2 + j] = c20;
      c[r2 + j + 1] = c21;
      c[r2 + j + 2] = c22;
      c[r2 + j + 3] = c23;
    }
    for (let j = n4; j < np; j++) {
      const b0a = bCols[j];
      let c0 = initZero ? 0 : c[r0 + j];
      let c1 = initZero ? 0 : c[r1 + j];
      let c2 = initZero ? 0 : c[r2 + j];
      for (let p = 0; p < kp; p++) {
        const b0 = b0a[p];
        c0 += a0a[p] * b0;
        c1 += a1a[p] * b0;
        c2 += a2a[p] * b0;
      }
      c[r0 + j] = c0;
      c[r1 + j] = c1;
      c[r2 + j] = c2;
    }
  }
  const mRem = m - m3;
  if (mRem === 2) {
    const a0a = aRows[m3],
      a1a = aRows[m3 + 1];
    const r0 = cBase + m3 * ldc,
      r1 = r0 + ldc;
    for (let j = 0; j < n4; j += 4) {
      const b0a = bCols[j],
        b1a = bCols[j + 1],
        b2a = bCols[j + 2],
        b3a = bCols[j + 3];
      let c00 = 0,
        c01 = 0,
        c02 = 0,
        c03 = 0;
      let c10 = 0,
        c11 = 0,
        c12 = 0,
        c13 = 0;
      if (!initZero) {
        c00 = c[r0 + j];
        c01 = c[r0 + j + 1];
        c02 = c[r0 + j + 2];
        c03 = c[r0 + j + 3];
        c10 = c[r1 + j];
        c11 = c[r1 + j + 1];
        c12 = c[r1 + j + 2];
        c13 = c[r1 + j + 3];
      }
      for (let p = 0; p < kp; p++) {
        const a0 = a0a[p],
          a1 = a1a[p];
        const b0 = b0a[p],
          b1 = b1a[p],
          b2 = b2a[p],
          b3 = b3a[p];
        c00 += a0 * b0;
        c01 += a0 * b1;
        c02 += a0 * b2;
        c03 += a0 * b3;
        c10 += a1 * b0;
        c11 += a1 * b1;
        c12 += a1 * b2;
        c13 += a1 * b3;
      }
      c[r0 + j] = c00;
      c[r0 + j + 1] = c01;
      c[r0 + j + 2] = c02;
      c[r0 + j + 3] = c03;
      c[r1 + j] = c10;
      c[r1 + j + 1] = c11;
      c[r1 + j + 2] = c12;
      c[r1 + j + 3] = c13;
    }
    for (let j = n4; j < np; j++) {
      const b0a = bCols[j];
      let c0 = initZero ? 0 : c[r0 + j];
      let c1 = initZero ? 0 : c[r1 + j];
      for (let p = 0; p < kp; p++) {
        const b0 = b0a[p];
        c0 += a0a[p] * b0;
        c1 += a1a[p] * b0;
      }
      c[r0 + j] = c0;
      c[r1 + j] = c1;
    }
  } else if (mRem === 1) {
    const a0a = aRows[m3];
    const r0 = cBase + m3 * ldc;
    for (let j = 0; j < n4; j += 4) {
      const b0a = bCols[j],
        b1a = bCols[j + 1],
        b2a = bCols[j + 2],
        b3a = bCols[j + 3];
      let c0 = initZero ? 0 : c[r0 + j];
      let c1 = initZero ? 0 : c[r0 + j + 1];
      let c2 = initZero ? 0 : c[r0 + j + 2];
      let c3 = initZero ? 0 : c[r0 + j + 3];
      for (let p = 0; p < kp; p++) {
        const a0 = a0a[p];
        c0 += a0 * b0a[p];
        c1 += a0 * b1a[p];
        c2 += a0 * b2a[p];
        c3 += a0 * b3a[p];
      }
      c[r0 + j] = c0;
      c[r0 + j + 1] = c1;
      c[r0 + j + 2] = c2;
      c[r0 + j + 3] = c3;
    }
    for (let j = n4; j < np; j++) {
      const b0a = bCols[j];
      let c0 = initZero ? 0 : c[r0 + j];
      for (let p = 0; p < kp; p++) c0 += a0a[p] * b0a[p];
      c[r0 + j] = c0;
    }
  }
}

function matvecRow(x, xBase, w, wBase, y, yBase, k, n, zero) {
  gemmAcc = ensureF64(gemmAcc, n);
  const acc = gemmAcc;
  acc.fill(0, 0, n);
  const n4 = n & ~3;
  let p = 0;
  for (; p + 3 < k; p += 4) {
    const v0 = x[xBase + p] - zero;
    const v1 = x[xBase + p + 1] - zero;
    const v2 = x[xBase + p + 2] - zero;
    const v3 = x[xBase + p + 3] - zero;
    const o0 = wBase + p * n;
    const o1 = o0 + n,
      o2 = o1 + n,
      o3 = o2 + n;
    let j = 0;
    for (; j < n4; j += 4) {
      acc[j] += v0 * w[o0 + j] + v1 * w[o1 + j] + v2 * w[o2 + j] + v3 * w[o3 + j];
      acc[j + 1] +=
        v0 * w[o0 + j + 1] + v1 * w[o1 + j + 1] + v2 * w[o2 + j + 1] + v3 * w[o3 + j + 1];
      acc[j + 2] +=
        v0 * w[o0 + j + 2] + v1 * w[o1 + j + 2] + v2 * w[o2 + j + 2] + v3 * w[o3 + j + 2];
      acc[j + 3] +=
        v0 * w[o0 + j + 3] + v1 * w[o1 + j + 3] + v2 * w[o2 + j + 3] + v3 * w[o3 + j + 3];
    }
    for (; j < n; j++) acc[j] += v0 * w[o0 + j] + v1 * w[o1 + j] + v2 * w[o2 + j] + v3 * w[o3 + j];
  }
  for (; p < k; p++) {
    const v = x[xBase + p] - zero;
    if (v === 0) continue;
    const o0 = wBase + p * n;
    for (let j = 0; j < n; j++) acc[j] += v * w[o0 + j];
  }
  for (let j = 0; j < n; j++) y[yBase + j] = acc[j];
}

export function multiply(a, b, transposed, zero = 0) {
  const m = a.s.at(transposed ? -1 : -2),
    k = b.s.at(-2),
    n = b.s.at(-1);
  const batches = a.d.length / (m * k);
  const out = tensor([...a.s.slice(0, -2), m, n]);
  const y = out.d,
    x = a.d,
    w = b.d;
  if (m === 0 || k === 0 || n === 0) return out;
  if (
    batches === 1 &&
    !transposed &&
    x instanceof Uint8Array &&
    w instanceof Int8Array &&
    n % 4 === 0 &&
    // x is a quantized activation the graph may refill; only the weights are cacheable.
    accelerated(x, () => shiftSignedWeights(w), zero, 128, y, m, k, n, CACHE_COLS)
  )
    return out;
  const wLen = w.length;
  const kn = k * n;
  const mk = m * k;
  const mn = m * n;
  if (m < 4 && !transposed) {
    for (let batch = 0; batch < batches; batch++) {
      const wBatch = (batch * kn) % wLen;
      const xBatch = batch * mk;
      const yBatch = batch * mn;
      for (let i = 0; i < m; i++) {
        matvecRow(x, xBatch + i * k, w, wBatch, y, yBatch + i * n, k, n, zero);
      }
    }
    return out;
  }
  const pa = ensureARows(m);
  const pb = gemmBCols;
  gemmAcc = ensureF64(gemmAcc, mn);
  const acc = gemmAcc;
  for (let batch = 0; batch < batches; batch++) {
    const xBatch = batch * mk;
    const wBatch = (batch * kn) % wLen;
    const yBatch = batch * mn;
    for (let p0 = 0; p0 < k; p0 += GEMM_KC) {
      const kp = Math.min(GEMM_KC, k - p0);
      const initZero = p0 === 0;
      packA(x, xBatch, m, k, p0, kp, transposed, zero, pa);
      for (let j0 = 0; j0 < n; j0 += GEMM_NC) {
        const np = Math.min(GEMM_NC, n - j0);
        packB(w, wBatch, n, p0, kp, j0, np, pb);
        gemmKernel(pa, pb, acc, j0, n, m, kp, np, initZero);
      }
    }
    for (let t = 0; t < mn; t++) y[yBatch + t] = acc[t];
  }
  return out;
}

const lstmStateA = new Float64Array(256);
const lstmStateB = new Float64Array(256);
const lstmCell = new Float64Array(256);
const lstmBias = new Float64Array(1024);
const lstmRCols = Array.from({ length: 1024 }, () => new Float64Array(256));

function packAScaled(x, m, k, p0, kp, scale, aRows) {
  for (let i = 0; i < m; i++) {
    const dst = aRows[i];
    const r0 = i * k + p0;
    for (let p = 0; p < kp; p++) dst[p] = x[r0 + p] * scale;
  }
}

function packBSub(w, wBase, n, p0, kp, j0, np, zero, bCols) {
  let j = 0;
  for (; j + 3 < np; j += 4) {
    const b0 = bCols[j],
      b1 = bCols[j + 1],
      b2 = bCols[j + 2],
      b3 = bCols[j + 3];
    let src = wBase + p0 * n + j0 + j;
    for (let p = 0; p < kp; p++, src += n) {
      b0[p] = w[src] - zero;
      b1[p] = w[src + 1] - zero;
      b2[p] = w[src + 2] - zero;
      b3[p] = w[src + 3] - zero;
    }
  }
  for (; j < np; j++) {
    const b0 = bCols[j];
    let src = wBase + p0 * n + j0 + j;
    for (let p = 0; p < kp; p++, src += n) b0[p] = w[src] - zero;
  }
}

export function recurrent([a, w, r, b, , , , , ws, wz, rs, rz]) {
  const [length, , width] = a.s,
    h = 256,
    gates = 1024;
  const out = tensor([length, 2, 1, h]);
  if (length === 0) return out;
  const ad = a.d,
    wd = w.d,
    rd = r.d,
    bd = b.d,
    outd = out.d;
  const cell = lstmCell,
    bias = lstmBias,
    rCols = lstmRCols;
  const pa = ensureARows(length),
    pb = gemmBCols;
  gemmAcc = ensureF64(gemmAcc, length * gates);
  const inProj = gemmAcc;
  for (let dir = 0; dir < 2; dir++) {
    const b0 = dir * 2 * gates,
      b1 = (dir * 2 + 1) * gates;
    for (let j = 0; j < gates; j++) bias[j] = bd[b0 + j] + bd[b1 + j];
    const wScale = ws.d[dir],
      wZero = wz.d[dir],
      rScale = rs.d[dir],
      rZero = rz.d[dir];
    const wDirBase = dir * width * gates;
    if (width > 0) {
      for (let p0 = 0; p0 < width; p0 += GEMM_KC) {
        const kp = Math.min(GEMM_KC, width - p0);
        const initZero = p0 === 0;
        packAScaled(ad, length, width, p0, kp, wScale, pa);
        for (let j0 = 0; j0 < gates; j0 += GEMM_NC) {
          const np = Math.min(GEMM_NC, gates - j0);
          packBSub(wd, wDirBase, gates, p0, kp, j0, np, wZero, pb);
          gemmKernel(pa, pb, inProj, j0, gates, length, kp, np, initZero);
        }
      }
    } else {
      inProj.fill(0, 0, length * gates);
    }
    if (length > 1) {
      const rDirBase = dir * h * gates;
      for (let j = 0; j < gates; j += 4) {
        const c0 = rCols[j],
          c1 = rCols[j + 1],
          c2 = rCols[j + 2],
          c3 = rCols[j + 3];
        let s = rDirBase + j;
        for (let p = 0; p < h; p++, s += gates) {
          c0[p] = rd[s] - rZero;
          c1[p] = rd[s + 1] - rZero;
          c2[p] = rd[s + 2] - rZero;
          c3[p] = rd[s + 3] - rZero;
        }
      }
    }
    let state = lstmStateA,
      nextState = lstmStateB;
    cell.fill(0);
    for (let step = 0; step < length; step++) {
      const i = dir ? length - 1 - step : step;
      const inBase = i * gates;
      const outBase = (i * 2 + dir) * h;
      if (step === 0) {
        for (let j = 0; j < h; j++) {
          const ig = 1 / (1 + Math.exp(-(inProj[inBase + j] + bias[j])));
          const og = 1 / (1 + Math.exp(-(inProj[inBase + j + 256] + bias[j + 256])));
          const cg = Math.tanh(inProj[inBase + j + 768] + bias[j + 768]);
          const cVal = ig * cg;
          cell[j] = cVal;
          const hVal = og * Math.tanh(cVal);
          outd[outBase + j] = hVal;
          nextState[j] = hVal * rScale;
        }
      } else {
        for (let j = 0; j < h; j++) {
          const r0 = rCols[j],
            r1 = rCols[j + 256],
            r2 = rCols[j + 512],
            r3 = rCols[j + 768];
          let z0 = inProj[inBase + j] + bias[j];
          let z1 = inProj[inBase + j + 256] + bias[j + 256];
          let z2 = inProj[inBase + j + 512] + bias[j + 512];
          let z3 = inProj[inBase + j + 768] + bias[j + 768];
          let y0 = 0,
            y1 = 0,
            y2 = 0,
            y3 = 0;
          for (let p = 0; p < h; p += 2) {
            const v0 = state[p],
              v1 = state[p + 1];
            z0 += v0 * r0[p];
            z1 += v0 * r1[p];
            z2 += v0 * r2[p];
            z3 += v0 * r3[p];
            y0 += v1 * r0[p + 1];
            y1 += v1 * r1[p + 1];
            y2 += v1 * r2[p + 1];
            y3 += v1 * r3[p + 1];
          }
          const ig = 1 / (1 + Math.exp(-(z0 + y0)));
          const og = 1 / (1 + Math.exp(-(z1 + y1)));
          const fg = 1 / (1 + Math.exp(-(z2 + y2)));
          const cg = Math.tanh(z3 + y3);
          const cVal = fg * cell[j] + ig * cg;
          cell[j] = cVal;
          const hVal = og * Math.tanh(cVal);
          outd[outBase + j] = hVal;
          nextState[j] = hVal * rScale;
        }
      }
      const tmp = state;
      state = nextState;
      nextState = tmp;
    }
  }
  return out;
}

let convWindowPool = new Uint8Array(0);
let convOffsets = new Int32Array(32);
let convStarts = new Int32Array(32);
let convEnds = new Int32Array(32);

function ensureConvScratch(kernel) {
  if (convOffsets.length < kernel) {
    convOffsets = new Int32Array(kernel);
    convStarts = new Int32Array(kernel);
    convEnds = new Int32Array(kernel);
  }
}

function packIm2ColB(x, time, c0, chCount, kernel, dilation, pad, stride, j0, np, az, bCols) {
  ensureConvScratch(kernel);
  const offsets = convOffsets;
  for (let ki = 0; ki < kernel; ki++) offsets[ki] = ki * dilation - pad;
  const maxOff = (kernel - 1) * dilation - pad;
  const n4 = np & ~3;
  if (stride === 1) {
    for (let j = 0; j < n4; j += 4) {
      const b0 = bCols[j],
        b1 = bCols[j + 1],
        b2 = bCols[j + 2],
        b3 = bCols[j + 3];
      const jAbs = j0 + j;
      let p = 0;
      if (jAbs - pad >= 0 && jAbs + 3 + maxOff < time) {
        if (az === 0) {
          for (let ch = c0, chEnd = c0 + chCount; ch < chEnd; ch++) {
            const base = ch * time + jAbs;
            for (let ki = 0; ki < kernel; ki++, p++) {
              const s = base + offsets[ki];
              b0[p] = x[s];
              b1[p] = x[s + 1];
              b2[p] = x[s + 2];
              b3[p] = x[s + 3];
            }
          }
        } else {
          for (let ch = c0, chEnd = c0 + chCount; ch < chEnd; ch++) {
            const base = ch * time + jAbs;
            for (let ki = 0; ki < kernel; ki++, p++) {
              const s = base + offsets[ki];
              b0[p] = x[s] - az;
              b1[p] = x[s + 1] - az;
              b2[p] = x[s + 2] - az;
              b3[p] = x[s + 3] - az;
            }
          }
        }
      } else {
        for (let ch = c0, chEnd = c0 + chCount; ch < chEnd; ch++) {
          const chBase = ch * time;
          for (let ki = 0; ki < kernel; ki++, p++) {
            const u0 = jAbs + offsets[ki];
            if (u0 >= 0 && u0 + 3 < time) {
              const s = chBase + u0;
              b0[p] = x[s] - az;
              b1[p] = x[s + 1] - az;
              b2[p] = x[s + 2] - az;
              b3[p] = x[s + 3] - az;
            } else {
              b0[p] = u0 >= 0 && u0 < time ? x[chBase + u0] - az : 0;
              b1[p] = u0 + 1 >= 0 && u0 + 1 < time ? x[chBase + u0 + 1] - az : 0;
              b2[p] = u0 + 2 >= 0 && u0 + 2 < time ? x[chBase + u0 + 2] - az : 0;
              b3[p] = u0 + 3 >= 0 && u0 + 3 < time ? x[chBase + u0 + 3] - az : 0;
            }
          }
        }
      }
    }
  } else {
    const s2 = stride * 2,
      s3 = stride * 3;
    for (let j = 0; j < n4; j += 4) {
      const b0 = bCols[j],
        b1 = bCols[j + 1],
        b2 = bCols[j + 2],
        b3 = bCols[j + 3];
      const jBase = (j0 + j) * stride;
      let p = 0;
      if (jBase - pad >= 0 && jBase + s3 + maxOff < time) {
        for (let ch = c0, chEnd = c0 + chCount; ch < chEnd; ch++) {
          const base = ch * time + jBase;
          for (let ki = 0; ki < kernel; ki++, p++) {
            const s = base + offsets[ki];
            b0[p] = x[s] - az;
            b1[p] = x[s + stride] - az;
            b2[p] = x[s + s2] - az;
            b3[p] = x[s + s3] - az;
          }
        }
      } else {
        for (let ch = c0, chEnd = c0 + chCount; ch < chEnd; ch++) {
          const chBase = ch * time;
          for (let ki = 0; ki < kernel; ki++, p++) {
            const u0 = jBase + offsets[ki];
            const u1 = u0 + stride,
              u2 = u1 + stride,
              u3 = u2 + stride;
            b0[p] = u0 >= 0 && u0 < time ? x[chBase + u0] - az : 0;
            b1[p] = u1 >= 0 && u1 < time ? x[chBase + u1] - az : 0;
            b2[p] = u2 >= 0 && u2 < time ? x[chBase + u2] - az : 0;
            b3[p] = u3 >= 0 && u3 < time ? x[chBase + u3] - az : 0;
          }
        }
      }
    }
  }
  for (let j = n4; j < np; j++) {
    const b0 = bCols[j];
    const jBase = (j0 + j) * stride;
    let p = 0;
    for (let ch = c0, chEnd = c0 + chCount; ch < chEnd; ch++) {
      const chBase = ch * time;
      for (let ki = 0; ki < kernel; ki++, p++) {
        const u = jBase + offsets[ki];
        b0[p] = u >= 0 && u < time ? x[chBase + u] - az : 0;
      }
    }
  }
}

export function conv([a, w, b, c], attr, buffers) {
  const [, channels, time] = a.s,
    [filters, , kernel] = w.s;
  const stride = attr.strides[0],
    dilation = attr.dilations[0],
    pad = attr.pads[0];
  const length = Math.floor((time + 2 * pad - dilation * (kernel - 1) - 1) / stride) + 1;
  // Only the dense and accelerated paths overwrite all output values.
  // The additive fallback and empty reductions require a zeroed tensor.
  const reuse = channels > 0 && kernel > 0 && kernel <= GEMM_KC
    ? buffers?.get(filters * length)?.pop() : undefined;
  const out = tensor([1, filters, length], reuse);
  const x = a.d,
    y = out.d,
    weights = w.d;
  const az = c ? b.d[0] : 0,
    wz = c ? c.d[0] : 0;
  function windows() {
    const width = Math.ceil(length / 4) * 4;
    const size = channels * kernel * width;
    if (convWindowPool.length < size) convWindowPool = new Uint8Array(size);
    const cols = convWindowPool.subarray(0, size);
    ensureConvScratch(kernel);
    const offs = convOffsets,
      starts = convStarts,
      ends = convEnds;
    for (let ki = 0; ki < kernel; ki++) {
      const offset = ki * dilation - pad;
      offs[ki] = offset;
      starts[ki] = Math.max(0, -offset);
      ends[ki] = Math.min(time - offset, length);
    }
    let dst = 0;
    for (let ch = 0; ch < channels; ch++) {
      const chBase = ch * time;
      for (let ki = 0; ki < kernel; ki++, dst += width) {
        const start = starts[ki],
          end = ends[ki];
        if (start >= end) {
          cols.fill(az, dst, dst + width);
          continue;
        }
        if (start > 0) cols.fill(az, dst, dst + start);
        const base = chBase + offs[ki];
        cols.set(x.subarray(base + start, base + end), dst + start);
        if (end < width) cols.fill(az, dst + end, dst + width);
      }
    }
    return cols;
  }
  if (
    c &&
    stride === 1 &&
    weights instanceof Uint8Array &&
    // windows() refills a shared scratch buffer; only the weights are cacheable.
    accelerated(weights, windows, wz, az, y, filters, channels * kernel, length, CACHE_ROWS)
  )
    return out;
  if (filters === 0 || length === 0) return out;
  const kTotal = channels * kernel;
  if (kTotal === 0) {
    if (!c && b) {
      for (let f = 0; f < filters; f++) y.fill(b.d[f], f * length, (f + 1) * length);
    }
    return out;
  }
  if (kernel <= GEMM_KC) {
    const chStep = Math.max(1, Math.floor(GEMM_KC / kernel));
    const isPointwise = kernel === 1 && stride === 1 && pad === 0;
    const pa = ensureARows(filters),
      pb = gemmBCols;
    gemmAcc = ensureF64(gemmAcc, filters * length);
    const acc = gemmAcc;
    for (let c0 = 0; c0 < channels; c0 += chStep) {
      const chCount = Math.min(chStep, channels - c0);
      const p0 = c0 * kernel;
      const kp = chCount * kernel;
      const initZero = c0 === 0;
      packA(weights, 0, filters, kTotal, p0, kp, false, wz, pa);
      for (let j0 = 0; j0 < length; j0 += GEMM_NC) {
        const np = Math.min(GEMM_NC, length - j0);
        if (isPointwise) {
          if (az === 0) packB(x, 0, time, c0, chCount, j0, np, pb);
          else packBSub(x, 0, time, c0, chCount, j0, np, az, pb);
        } else {
          packIm2ColB(x, time, c0, chCount, kernel, dilation, pad, stride, j0, np, az, pb);
        }
        gemmKernel(pa, pb, acc, j0, length, filters, kp, np, initZero);
      }
    }
    if (!c && b) {
      const bd = b.d;
      for (let f = 0; f < filters; f++) {
        const bf = bd[f],
          row = f * length;
        for (let j = 0; j < length; j++) y[row + j] = acc[row + j] + bf;
      }
    } else {
      const total = filters * length;
      for (let t = 0; t < total; t++) y[t] = acc[t];
    }
    return out;
  }
  // Fallback for unusually large kernel > GEMM_KC
  const starts = new Int32Array(kernel);
  const ends = new Int32Array(kernel);
  const offs = new Int32Array(kernel);
  for (let ki = 0; ki < kernel; ki++) {
    const offset = ki * dilation - pad;
    offs[ki] = offset;
    starts[ki] = Math.max(0, Math.ceil(-offset / stride));
    ends[ki] = Math.min(length, Math.ceil((time - offset) / stride));
  }
  for (let f = 0; f < filters; f++) {
    const row = f * length;
    const fBase = f * kTotal;
    if (!c && b) y.fill(b.d[f], row, row + length);
    for (let ch = 0; ch < channels; ch++) {
      const chBase = ch * time;
      const wChBase = fBase + ch * kernel;
      for (let ki = 0; ki < kernel; ki++) {
        const val = weights[wChBase + ki] - wz;
        if (val === 0) continue;
        const end = ends[ki];
        let j = starts[ki];
        let u = chBase + offs[ki] + j * stride;
        if (stride === 1) {
          for (; j + 7 < end; j += 8, u += 8) {
            y[row + j] += val * (x[u] - az);
            y[row + j + 1] += val * (x[u + 1] - az);
            y[row + j + 2] += val * (x[u + 2] - az);
            y[row + j + 3] += val * (x[u + 3] - az);
            y[row + j + 4] += val * (x[u + 4] - az);
            y[row + j + 5] += val * (x[u + 5] - az);
            y[row + j + 6] += val * (x[u + 6] - az);
            y[row + j + 7] += val * (x[u + 7] - az);
          }
        }
        for (; j < end; j++, u += stride) y[row + j] += val * (x[u] - az);
      }
    }
  }
  return out;
}

function packATransposedSlice(w, strideM, colStart, mBlk, p0, kp, aRows) {
  let i = 0;
  for (; i + 3 < mBlk; i += 4) {
    const a0 = aRows[i],
      a1 = aRows[i + 1],
      a2 = aRows[i + 2],
      a3 = aRows[i + 3];
    let src = p0 * strideM + colStart + i;
    for (let p = 0; p < kp; p++, src += strideM) {
      a0[p] = w[src];
      a1[p] = w[src + 1];
      a2[p] = w[src + 2];
      a3[p] = w[src + 3];
    }
  }
  for (; i < mBlk; i++) {
    const a0 = aRows[i];
    let src = p0 * strideM + colStart + i;
    for (let p = 0; p < kp; p++, src += strideM) a0[p] = w[src];
  }
}

export function upsample([a, w, b], attr) {
  const [, channels, time] = a.s,
    [, count, kernel] = w.s;
  const stride = attr.strides[0],
    pad = attr.pads[0],
    groups = attr.group;
  const length = (time - 1) * stride - 2 * pad + kernel + (attr.output_padding?.[0] || 0);
  const outChannels = count * groups;
  const out = tensor([1, outChannels, length]);
  const y = out.d,
    ad = a.d,
    wd = w.d,
    bd = b?.d;
  if (outChannels === 0 || length === 0) return out;
  if (time === 0 || channels === 0 || kernel === 0) {
    if (bd) {
      for (let f = 0; f < outChannels; f++) y.fill(bd[f], f * length, (f + 1) * length);
    }
    return out;
  }
  ensureConvScratch(kernel);
  const iStarts = convStarts,
    iEnds = convEnds,
    jStarts = convOffsets;
  for (let k = 0; k < kernel; k++) {
    const offset = k - pad;
    const iStart = offset < 0 ? Math.ceil(-offset / stride) : 0;
    const iEnd = Math.min(time, Math.ceil((length - offset) / stride));
    iStarts[k] = iStart;
    iEnds[k] = iEnd;
    jStarts[k] = offset + iStart * stride;
  }
  if (groups === 1 && channels >= 4) {
    const totalM = count * kernel;
    // Tile filters so packed A and accumulator stay cache-friendly
    const fStep = Math.max(1, Math.min(count, Math.floor(256 / kernel) || 1));
    const maxMBlk = fStep * kernel;
    const pa = ensureARows(maxMBlk),
      pb = gemmBCols;
    gemmAcc = ensureF64(gemmAcc, maxMBlk * time);
    const acc = gemmAcc;
    const s2 = stride * 2,
      s3 = stride * 3,
      s4 = stride * 4;
    for (let f0 = 0; f0 < count; f0 += fStep) {
      const fCount = Math.min(fStep, count - f0);
      const mBlk = fCount * kernel;
      const colStart = f0 * kernel;
      for (let p0 = 0; p0 < channels; p0 += GEMM_KC) {
        const kp = Math.min(GEMM_KC, channels - p0);
        const initZero = p0 === 0;
        packATransposedSlice(wd, totalM, colStart, mBlk, p0, kp, pa);
        for (let j0 = 0; j0 < time; j0 += GEMM_NC) {
          const np = Math.min(GEMM_NC, time - j0);
          packB(ad, 0, time, p0, kp, j0, np, pb);
          gemmKernel(pa, pb, acc, j0, time, mBlk, kp, np, initZero);
        }
      }
      // Overlap-add acc[fLoc, k, i] into y[(f0 + fLoc) * length + j]
      for (let fl = 0; fl < fCount; fl++) {
        const f = f0 + fl;
        const row = f * length;
        if (bd) y.fill(bd[f], row, row + length);
        const accFBase = fl * kernel * time;
        for (let k = 0; k < kernel; k++) {
          const iEnd = iEnds[k];
          let i = iStarts[k];
          if (i >= iEnd) continue;
          const accRow = accFBase + k * time;
          let j = row + jStarts[k];
          for (; i + 3 < iEnd; i += 4, j += s4) {
            y[j] += acc[accRow + i];
            y[j + stride] += acc[accRow + i + 1];
            y[j + s2] += acc[accRow + i + 2];
            y[j + s3] += acc[accRow + i + 3];
          }
          for (; i < iEnd; i++, j += stride) y[j] += acc[accRow + i];
        }
      }
    }
    return out;
  }
  const pCount = channels / groups;
  const s2 = stride * 2,
    s3 = stride * 3,
    s4 = stride * 4;
  for (let f = 0; f < outChannels; f++) {
    const row = f * length;
    if (bd) y.fill(bd[f], row, row + length);
    const fMod = f % count;
    for (let p = 0; p < pCount; p++) {
      const ch = groups === 1 ? p : f;
      const aBase = ch * time;
      const wBase = (ch * count + fMod) * kernel;
      for (let k = 0; k < kernel; k++) {
        const v = wd[wBase + k];
        if (v === 0) continue;
        const iEnd = iEnds[k];
        let i = iStarts[k];
        if (i >= iEnd) continue;
        let j = row + jStarts[k];
        let u = aBase + i;
        for (; i + 3 < iEnd; i += 4, j += s4, u += 4) {
          y[j] += v * ad[u];
          y[j + stride] += v * ad[u + 1];
          y[j + s2] += v * ad[u + 2];
          y[j + s3] += v * ad[u + 3];
        }
        for (; i < iEnd; i++, j += stride, u++) y[j] += v * ad[u];
      }
    }
  }
  return out;
}

// Precomputed constants for Kokoro's 20-point real STFT (4x5 radix decomposition).
const C5_D = Math.sqrt(5) * 0.25;
const S5_1 = Math.sin((2 * Math.PI) / 5);
const S5_2 = Math.sin((4 * Math.PI) / 5);
const C20_1 = Math.cos(Math.PI / 10);
const S20_1 = Math.sin(Math.PI / 10);
const C20_2 = Math.cos((2 * Math.PI) / 10);
const S20_2 = Math.sin((2 * Math.PI) / 10);

const fftPlans = new Map();
const dftPlans = new Map();

function getPow2Plan(n) {
  let plan = fftPlans.get(n);
  if (plan) return plan;
  const m = n >> 1;
  const bitrev = new Int32Array(m);
  const bits = Math.round(Math.log2(m));
  for (let i = 0; i < m; i++) {
    let r = 0,
      v = i;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (v & 1);
      v >>= 1;
    }
    bitrev[i] = r;
  }
  // Twiddles for complex FFT of size m: W_m^k for k = 0..m/2-1
  const cCos = new Float64Array(m >> 1);
  const cSin = new Float64Array(m >> 1);
  for (let k = 0; k < m >> 1; k++) {
    const a = (2 * Math.PI * k) / m;
    cCos[k] = Math.cos(a);
    cSin[k] = Math.sin(a);
  }
  // Unpack twiddles for real FFT of size n: W_n^k for k = 0..m/2
  const halfM = m >> 1;
  const uCos = new Float64Array(halfM + 1);
  const uSin = new Float64Array(halfM + 1);
  for (let k = 0; k <= halfM; k++) {
    const a = (2 * Math.PI * k) / n;
    uCos[k] = Math.cos(a);
    uSin[k] = Math.sin(a);
  }
  plan = {
    m,
    bitrev,
    cCos,
    cSin,
    uCos,
    uSin,
    re: new Float64Array(m),
    im: new Float64Array(m),
  };
  fftPlans.set(n, plan);
  return plan;
}

function getEvenDftPlan(n) {
  let plan = dftPlans.get(n);
  if (plan) return plan;
  const m = n >> 1;
  const halfF = (m - 1) >> 1; // f = 1..halfF paired with m - f
  const evenCount = (m - 1) >> 1; // k = 2, 4, ..., <= m - 1
  const oddCount = m >> 1; // k = 1, 3, ..., <= m - 1
  const cosE = new Float64Array(halfF * evenCount);
  const sinE = new Float64Array(halfF * evenCount);
  const cosO = new Float64Array(halfF * oddCount);
  const sinO = new Float64Array(halfF * oddCount);
  const twoPiOverN = (2 * Math.PI) / n;
  for (let f = 1; f <= halfF; f++) {
    const feBase = (f - 1) * evenCount;
    const foBase = (f - 1) * oddCount;
    for (let idx = 0; idx < evenCount; idx++) {
      const k = (idx + 1) * 2;
      const a = twoPiOverN * f * k;
      cosE[feBase + idx] = Math.cos(a);
      sinE[feBase + idx] = Math.sin(a);
    }
    for (let idx = 0; idx < oddCount; idx++) {
      const k = idx * 2 + 1;
      const a = twoPiOverN * f * k;
      cosO[foBase + idx] = Math.cos(a);
      sinO[foBase + idx] = Math.sin(a);
    }
  }
  plan = {
    m,
    halfF,
    evenCount,
    oddCount,
    cosE,
    sinE,
    cosO,
    sinO,
    eE: new Float64Array(evenCount),
    oE: new Float64Array(evenCount),
    eO: new Float64Array(oddCount),
    oO: new Float64Array(oddCount),
  };
  dftPlans.set(n, plan);
  return plan;
}

function spectrum20(sig, hop, win, frames, out) {
  const w0 = win[0],
    w1 = win[1],
    w2 = win[2],
    w3 = win[3],
    w4 = win[4],
    w5 = win[5],
    w6 = win[6],
    w7 = win[7],
    w8 = win[8],
    w9 = win[9],
    w10 = win[10],
    w11 = win[11],
    w12 = win[12],
    w13 = win[13],
    w14 = win[14],
    w15 = win[15],
    w16 = win[16],
    w17 = win[17],
    w18 = win[18],
    w19 = win[19];
  for (let j = 0, base = 0, dest = 0; j < frames; j++, base += hop, dest += 22) {
    const x0 = sig[base] * w0,
      x1 = sig[base + 1] * w1,
      x2 = sig[base + 2] * w2,
      x3 = sig[base + 3] * w3,
      x4 = sig[base + 4] * w4,
      x5 = sig[base + 5] * w5,
      x6 = sig[base + 6] * w6,
      x7 = sig[base + 7] * w7,
      x8 = sig[base + 8] * w8,
      x9 = sig[base + 9] * w9,
      x10 = sig[base + 10] * w10,
      x11 = sig[base + 11] * w11,
      x12 = sig[base + 12] * w12,
      x13 = sig[base + 13] * w13,
      x14 = sig[base + 14] * w14,
      x15 = sig[base + 15] * w15,
      x16 = sig[base + 16] * w16,
      x17 = sig[base + 17] * w17,
      x18 = sig[base + 18] * w18,
      x19 = sig[base + 19] * w19;

    // Radix-2 split into u (even bins) and v (odd bins)
    const u0 = x0 + x10,
      v0 = x0 - x10;
    const u1 = x1 + x11,
      v1 = x1 - x11;
    const u2 = x2 + x12,
      v2 = x2 - x12;
    const u3 = x3 + x13,
      v3 = x3 - x13;
    const u4 = x4 + x14,
      v4 = x4 - x14;
    const u5 = x5 + x15,
      v5 = x5 - x15;
    const u6 = x6 + x16,
      v6 = x6 - x16;
    const u7 = x7 + x17,
      v7 = x7 - x17;
    const u8 = x8 + x18,
      v8 = x8 - x18;
    const u9 = x9 + x19,
      v9 = x9 - x19;

    // Even bins f = 0, 4, 8 via 5-point real DFT of p[r] = u[r] + u[r+5]
    const p0 = u0 + u5,
      p1 = u1 + u6,
      p2 = u2 + u7,
      p3 = u3 + u8,
      p4 = u4 + u9;
    const ps1 = p1 + p4,
      pd1 = p1 - p4,
      ps2 = p2 + p3,
      pd2 = p2 - p3;
    const pt0 = ps1 + ps2;
    const pa = p0 - 0.25 * pt0;
    const pb = C5_D * (ps1 - ps2);
    out[dest] = p0 + pt0; // bin 0 re (im = 0)
    out[dest + 8] = pa + pb; // bin 4 re
    out[dest + 9] = -(S5_1 * pd1 + S5_2 * pd2); // bin 4 im
    out[dest + 16] = pa - pb; // bin 8 re
    out[dest + 17] = -(S5_2 * pd1 - S5_1 * pd2); // bin 8 im

    // Even bins f = 10, 6, 2 via 5-point real DFT of m[r] = (-1)^r * (u[r] - u[r+5])
    const m0 = u0 - u5,
      m1 = u6 - u1,
      m2 = u2 - u7,
      m3 = u8 - u3,
      m4 = u4 - u9;
    const ms1 = m1 + m4,
      md1 = m1 - m4,
      ms2 = m2 + m3,
      md2 = m2 - m3;
    const mt0 = ms1 + ms2;
    const ma = m0 - 0.25 * mt0;
    const mb = C5_D * (ms1 - ms2);
    out[dest + 20] = m0 + mt0; // bin 10 re (im = 0)
    out[dest + 12] = ma + mb; // bin 6 re
    out[dest + 13] = S5_1 * md1 + S5_2 * md2; // bin 6 im (conj of bin 14)
    out[dest + 4] = ma - mb; // bin 2 re
    out[dest + 5] = S5_2 * md1 - S5_1 * md2; // bin 2 im (conj of bin 18)

    // Odd bins f = 1, 5, 9, 7(conj of 13), 3(conj of 17) via 5-point complex DFT
    // z[r] = (v[r] - i * v[r+5]) * exp(-i * pi * r / 10)
    const z0r = v0,
      z0i = -v5;
    const z1r = v1 * C20_1 - v6 * S20_1,
      z1i = -v1 * S20_1 - v6 * C20_1;
    const z2r = v2 * C20_2 - v7 * S20_2,
      z2i = -v2 * S20_2 - v7 * C20_2;
    const z3r = v3 * S20_2 - v8 * C20_2,
      z3i = -v3 * C20_2 - v8 * S20_2;
    const z4r = v4 * S20_1 - v9 * C20_1,
      z4i = -v4 * C20_1 - v9 * S20_1;

    const sr1 = z1r + z4r,
      dr1 = z1r - z4r,
      sr2 = z2r + z3r,
      dr2 = z2r - z3r;
    const si1 = z1i + z4i,
      di1 = z1i - z4i,
      si2 = z2i + z3i,
      di2 = z2i - z3i;

    const str = sr1 + sr2,
      sti = si1 + si2;
    out[dest + 2] = z0r + str; // bin 1 re
    out[dest + 3] = z0i + sti; // bin 1 im

    const ar0 = z0r - 0.25 * str,
      ard = C5_D * (sr1 - sr2);
    const ai0 = z0i - 0.25 * sti,
      aid = C5_D * (si1 - si2);
    const ar1 = ar0 + ard,
      ar2 = ar0 - ard;
    const ai1 = ai0 + aid,
      ai2 = ai0 - aid;

    const br1 = S5_1 * di1 + S5_2 * di2;
    const bi1 = -(S5_1 * dr1 + S5_2 * dr2);
    const br2 = S5_2 * di1 - S5_1 * di2;
    const bi2 = -(S5_2 * dr1 - S5_1 * dr2);

    out[dest + 10] = ar1 + br1; // bin 5 re = Z[1] re
    out[dest + 11] = ai1 + bi1; // bin 5 im = Z[1] im
    out[dest + 6] = ar1 - br1; // bin 3 re = conj(Z[4]) re
    out[dest + 7] = bi1 - ai1; // bin 3 im = conj(Z[4]) im
    out[dest + 18] = ar2 + br2; // bin 9 re = Z[2] re
    out[dest + 19] = ai2 + bi2; // bin 9 im = Z[2] im
    out[dest + 14] = ar2 - br2; // bin 7 re = conj(Z[3]) re
    out[dest + 15] = bi2 - ai2; // bin 7 im = conj(Z[3]) im
  }
}

export function spectrum([a, step, win, size]) {
  const n = size.d[0],
    hop = step.d[0],
    bins = n / 2 + 1,
    frames = Math.floor((a.d.length - n) / hop) + 1;
  const out = tensor([1, frames, bins, 2]);
  const sig = a.d,
    wd = win.d,
    yd = out.d;
  if (frames <= 0) return out;
  if (n === 20) {
    spectrum20(sig, hop, wd, frames, yd);
    return out;
  }
  if (n >= 8 && (n & (n - 1)) === 0) {
    const plan = getPow2Plan(n);
    const { m, bitrev, cCos, cSin, uCos, uSin, re, im } = plan;
    const halfM = m >> 1;
    const outStride = bins * 2;
    for (let j = 0, base = 0, dest = 0; j < frames; j++, base += hop, dest += outStride) {
      for (let k = 0; k < m; k++) {
        const rev = bitrev[k];
        const idx = k << 1;
        re[rev] = sig[base + idx] * wd[idx];
        im[rev] = sig[base + idx + 1] * wd[idx + 1];
      }
      for (let i = 0; i < m; i += 4) {
        const r0 = re[i],
          i0 = im[i],
          r1 = re[i + 1],
          i1 = im[i + 1];
        const r2 = re[i + 2],
          i2 = im[i + 2],
          r3 = re[i + 3],
          i3 = im[i + 3];
        const a0r = r0 + r1,
          a0i = i0 + i1,
          a1r = r0 - r1,
          a1i = i0 - i1;
        const a2r = r2 + r3,
          a2i = i2 + i3,
          a3r = r2 - r3,
          a3i = i2 - i3;
        re[i] = a0r + a2r;
        im[i] = a0i + a2i;
        re[i + 2] = a0r - a2r;
        im[i + 2] = a0i - a2i;
        re[i + 1] = a1r + a3i;
        im[i + 1] = a1i - a3r;
        re[i + 3] = a1r - a3i;
        im[i + 3] = a1i + a3r;
      }
      for (let len = 8; len <= m; len <<= 1) {
        const half = len >> 1;
        const stepTw = m / len;
        for (let i = 0; i < m; i += len) {
          const p0 = i,
            q0 = i + half;
          const pr0 = re[p0],
            pi0 = im[p0],
            qr0 = re[q0],
            qi0 = im[q0];
          re[p0] = pr0 + qr0;
          im[p0] = pi0 + qi0;
          re[q0] = pr0 - qr0;
          im[q0] = pi0 - qi0;
          for (let k = 1, tw = stepTw; k < half; k++, tw += stepTw) {
            const p = i + k,
              q = p + half;
            const wr = cCos[tw],
              wi = cSin[tw];
            const qr = re[q],
              qi = im[q];
            const tr = qr * wr + qi * wi;
            const ti = qi * wr - qr * wi;
            const pr = re[p],
              pi = im[p];
            re[p] = pr + tr;
            im[p] = pi + ti;
            re[q] = pr - tr;
            im[q] = pi - ti;
          }
        }
      }
      yd[dest] = re[0] + im[0];
      yd[dest + m * 2] = re[0] - im[0];
      for (let k = 1; k <= halfM; k++) {
        const jk = m - k;
        const rk = re[k],
          ik = im[k],
          rj = re[jk],
          ij = im[jk];
        const evenR = 0.5 * (rk + rj);
        const evenI = 0.5 * (ik - ij);
        const oddR = 0.5 * (ik + ij);
        const oddI = 0.5 * (rj - rk);
        const wr = uCos[k],
          wi = uSin[k];
        const twR = oddR * wr + oddI * wi;
        const twI = oddI * wr - oddR * wi;
        yd[dest + k * 2] = evenR + twR;
        yd[dest + k * 2 + 1] = evenI + twI;
        yd[dest + jk * 2] = evenR - twR;
        yd[dest + jk * 2 + 1] = twI - evenI;
      }
    }
    return out;
  }
  if ((n & 1) === 0 && n >= 4) {
    const plan = getEvenDftPlan(n);
    const { m, halfF, evenCount, oddCount, cosE, sinE, cosO, sinO, eE, oE, eO, oO } = plan;
    const outStride = bins * 2;
    const mEven = (m & 1) === 0;
    const mid = m >> 1;
    for (let j = 0, base = 0, dest = 0; j < frames; j++, base += hop, dest += outStride) {
      const x0 = sig[base] * wd[0];
      const xm = sig[base + m] * wd[m];
      let sumE = mEven ? x0 + xm : x0,
        sumO = mEven ? 0 : xm;
      for (let idx = 0; idx < evenCount; idx++) {
        const k = (idx + 1) * 2;
        const a1 = sig[base + k] * wd[k];
        const a2 = sig[base + n - k] * wd[n - k];
        const e = a1 + a2;
        eE[idx] = e;
        oE[idx] = a1 - a2;
        sumE += e;
      }
      for (let idx = 0; idx < oddCount; idx++) {
        const k = idx * 2 + 1;
        const a1 = sig[base + k] * wd[k];
        const a2 = sig[base + n - k] * wd[n - k];
        const e = a1 + a2;
        eO[idx] = e;
        oO[idx] = a1 - a2;
        sumO += e;
      }
      yd[dest] = sumE + sumO;
      yd[dest + m * 2] = sumE - sumO;
      if (mEven) {
        let midR = x0 + (mid & 1 ? -xm : xm);
        for (let idx = 0; idx < evenCount; idx++) midR += idx & 1 ? eE[idx] : -eE[idx];
        let midI = 0;
        for (let idx = 0; idx < oddCount; idx++) midI += idx & 1 ? oO[idx] : -oO[idx];
        yd[dest + mid * 2] = midR;
        yd[dest + mid * 2 + 1] = midI;
      }
      const eLim = evenCount & ~3,
        oLim = oddCount & ~3;
      for (let f = 1; f <= halfF; f++) {
        const feBase = (f - 1) * evenCount;
        const foBase = (f - 1) * oddCount;
        const xmTerm = f & 1 ? -xm : xm;
        let aR = mEven ? x0 + xmTerm : x0;
        let cI = 0;
        let idx = 0;
        for (; idx < eLim; idx += 4) {
          const fi = feBase + idx;
          aR +=
            eE[idx] * cosE[fi] +
            eE[idx + 1] * cosE[fi + 1] +
            eE[idx + 2] * cosE[fi + 2] +
            eE[idx + 3] * cosE[fi + 3];
          cI -=
            oE[idx] * sinE[fi] +
            oE[idx + 1] * sinE[fi + 1] +
            oE[idx + 2] * sinE[fi + 2] +
            oE[idx + 3] * sinE[fi + 3];
        }
        for (; idx < evenCount; idx++) {
          aR += eE[idx] * cosE[feBase + idx];
          cI -= oE[idx] * sinE[feBase + idx];
        }
        let bR = mEven ? 0 : xmTerm;
        let dI = 0;
        idx = 0;
        for (; idx < oLim; idx += 4) {
          const fi = foBase + idx;
          bR +=
            eO[idx] * cosO[fi] +
            eO[idx + 1] * cosO[fi + 1] +
            eO[idx + 2] * cosO[fi + 2] +
            eO[idx + 3] * cosO[fi + 3];
          dI -=
            oO[idx] * sinO[fi] +
            oO[idx + 1] * sinO[fi + 1] +
            oO[idx + 2] * sinO[fi + 2] +
            oO[idx + 3] * sinO[fi + 3];
        }
        for (; idx < oddCount; idx++) {
          bR += eO[idx] * cosO[foBase + idx];
          dI -= oO[idx] * sinO[foBase + idx];
        }
        const mf = m - f;
        yd[dest + f * 2] = aR + bR;
        yd[dest + f * 2 + 1] = cI + dI;
        yd[dest + mf * 2] = aR - bR;
        yd[dest + mf * 2 + 1] = dI - cI;
      }
    }
    return out;
  }
  for (let f = 0; f < bins; f++)
    for (let k = 0; k < n; k++) {
      const phase = (2 * Math.PI * f * k) / n;
      const re = Math.cos(phase) * wd[k],
        im = -Math.sin(phase) * wd[k];
      for (let j = 0; j < frames; j++) {
        const v = sig[j * hop + k],
          dest = (j * bins + f) * 2;
        yd[dest] += v * re;
        yd[dest + 1] += v * im;
      }
    }
  return out;
}
