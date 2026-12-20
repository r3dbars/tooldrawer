import { tensor, multiply, conv, upsample, recurrent, spectrum } from "./kernels.js";

const axisAt = (axis, n) => (axis < 0 ? n + axis : axis);

function sameShape(a, b) {
  const n = a.length;
  if (n !== b.length) return false;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

function padOnes(s, n) {
  const out = new Array(n);
  const pad = n - s.length;
  for (let i = 0; i < pad; i++) out[i] = 1;
  for (let i = 0; i < s.length; i++) out[pad + i] = s[i];
  return out;
}

function allocF32(shape, len, pool) {
  if (!Number.isSafeInteger(len) || len < 0 || len > 32000000)
    throw Object.assign(Error("Invalid Kokoro tensor " + shape + " length undefined"), { code: "inference_failed" });
  if (pool !== null && len > 0) {
    const bucket = pool.f32.get(len);
    if (bucket !== undefined && bucket.length > 0) return { s: shape, d: bucket.pop() };
  }
  return { s: shape, d: new Float32Array(len) };
}

function allocU8(shape, len, pool) {
  if (!Number.isSafeInteger(len) || len < 0 || len > 32000000)
    throw Object.assign(Error("Invalid Kokoro tensor " + shape + " length undefined"), { code: "inference_failed" });
  if (pool !== null && len > 0) {
    const bucket = pool.u8.get(len);
    if (bucket !== undefined && bucket.length > 0) return { s: shape, d: bucket.pop() };
  }
  return { s: shape, d: new Uint8Array(len) };
}

function scalar(n, pool) {
  const out = allocF32([], 1, pool);
  out.d[0] = n;
  return out;
}

function releaseBuffer(pool, view) {
  const len = view.length;
  if (len === 0) return;
  const map = view instanceof Float32Array ? pool.f32 : view instanceof Uint8Array ? pool.u8 : null;
  if (map === null) return;
  const bucket = map.get(len);
  if (bucket === undefined) map.set(len, [view]);
  else bucket.push(view);
}

// Reusable scratch buffers (safe: synthesize() executes synchronously on one thread).
let bDims = new Int32Array(16);
let bXs = new Int32Array(16);
let bYs = new Int32Array(16);
let bZs = new Int32Array(16);
let bCoord = new Int32Array(16);
let reduceScratch = new Float64Array(1024);
let resizeLeft = new Int32Array(1024);
let resizeRight = new Int32Array(1024);
let resizeWeight = new Float64Array(1024);
const dequantLut = new Float32Array(256);

function ensureScratch(n) {
  if (n > bDims.length) {
    bDims = new Int32Array(n);
    bXs = new Int32Array(n);
    bYs = new Int32Array(n);
    bZs = new Int32Array(n);
    bCoord = new Int32Array(n);
  }
}

function ensureReduceScratch(n) {
  if (n > reduceScratch.length) reduceScratch = new Float64Array(n);
}

function ensureResizeScratch(n) {
  if (n > resizeLeft.length) {
    resizeLeft = new Int32Array(n);
    resizeRight = new Int32Array(n);
    resizeWeight = new Float64Array(n);
  }
}

function planBroadcast2(as, bs) {
  const na = as.length;
  const nb = bs.length;
  const n = na > nb ? na : nb;
  ensureScratch(n);
  const outShape = new Array(n);
  let sa = 1;
  let sb = 1;
  let outLen = 1;
  let count = 0;
  for (let i = n - 1; i >= 0; i--) {
    const ia = i - (n - na);
    const ib = i - (n - nb);
    const da = ia >= 0 ? as[ia] : 1;
    const db = ib >= 0 ? bs[ib] : 1;
    const dim = da === 1 ? db : da;
    outShape[i] = dim;
    outLen *= dim;
    const xa = da === 1 ? 0 : sa;
    const yb = db === 1 ? 0 : sb;
    sa *= da;
    sb *= db;
    if (dim === 1) continue;
    if (count > 0) {
      const prevDim = bDims[count - 1];
      if (xa === prevDim * bXs[count - 1] && yb === prevDim * bYs[count - 1]) {
        bDims[count - 1] = prevDim * dim;
        continue;
      }
    }
    bDims[count] = dim;
    bXs[count] = xa;
    bYs[count] = yb;
    count++;
  }
  return { outShape, outLen, count };
}

const OP_CODE = {
  Add: 1,
  Sub: 2,
  Mul: 3,
  Div: 4,
  Pow: 5,
  Equal: 6,
  Less: 7,
  Greater: 8,
  GreaterOrEqual: 9,
  And: 10,
  FastGelu: 11,
  Atan: 12,
  Exp: 13,
  Sqrt: 14,
  Tanh: 15,
  Sin: 16,
  Cos: 17,
  Floor: 18,
  Round: 19,
  Sigmoid: 20,
  MatMul: 21,
  FusedMatMul: 22,
  MatMulInteger: 23,
  Conv: 24,
  ConvInteger: 25,
  ConvTranspose: 26,
  STFT: 27,
  DynamicQuantizeLSTM: 28,
  DequantizeLinear: 29,
  DynamicQuantizeLinear: 30,
  LayerNormalization: 31,
  SkipLayerNormalization: 32,
  Clip: 33,
  Cast: 34,
  LeakyRelu: 35,
  Shape: 36,
  ConstantOfShape: 37,
  Range: 38,
  Where: 39,
  Expand: 40,
  Gather: 41,
  Slice: 42,
  Split: 43,
  Concat: 44,
  Reshape: 45,
  Unsqueeze: 46,
  Squeeze: 47,
  Transpose: 48,
  ReduceSum: 49,
  ReduceMean: 50,
  CumSum: 51,
  Softmax: 52,
  Resize: 53,
  Pad: 54,
  NonZero: 55,
  ScatterND: 56,
};

// 0-offset 8x-unrolled flat kernels for the hottest binary ops (V8 hoists bounds checks).
function flatAddVV(dst, ad, bd, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = ad[i] + bd[i];
    dst[i + 1] = ad[i + 1] + bd[i + 1];
    dst[i + 2] = ad[i + 2] + bd[i + 2];
    dst[i + 3] = ad[i + 3] + bd[i + 3];
    dst[i + 4] = ad[i + 4] + bd[i + 4];
    dst[i + 5] = ad[i + 5] + bd[i + 5];
    dst[i + 6] = ad[i + 6] + bd[i + 6];
    dst[i + 7] = ad[i + 7] + bd[i + 7];
  }
  for (; i < n; i++) dst[i] = ad[i] + bd[i];
}
function flatAddVS(dst, ad, bv, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = ad[i] + bv;
    dst[i + 1] = ad[i + 1] + bv;
    dst[i + 2] = ad[i + 2] + bv;
    dst[i + 3] = ad[i + 3] + bv;
    dst[i + 4] = ad[i + 4] + bv;
    dst[i + 5] = ad[i + 5] + bv;
    dst[i + 6] = ad[i + 6] + bv;
    dst[i + 7] = ad[i + 7] + bv;
  }
  for (; i < n; i++) dst[i] = ad[i] + bv;
}
function flatSubVV(dst, ad, bd, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = ad[i] - bd[i];
    dst[i + 1] = ad[i + 1] - bd[i + 1];
    dst[i + 2] = ad[i + 2] - bd[i + 2];
    dst[i + 3] = ad[i + 3] - bd[i + 3];
    dst[i + 4] = ad[i + 4] - bd[i + 4];
    dst[i + 5] = ad[i + 5] - bd[i + 5];
    dst[i + 6] = ad[i + 6] - bd[i + 6];
    dst[i + 7] = ad[i + 7] - bd[i + 7];
  }
  for (; i < n; i++) dst[i] = ad[i] - bd[i];
}
function flatSubVS(dst, ad, bv, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = ad[i] - bv;
    dst[i + 1] = ad[i + 1] - bv;
    dst[i + 2] = ad[i + 2] - bv;
    dst[i + 3] = ad[i + 3] - bv;
    dst[i + 4] = ad[i + 4] - bv;
    dst[i + 5] = ad[i + 5] - bv;
    dst[i + 6] = ad[i + 6] - bv;
    dst[i + 7] = ad[i + 7] - bv;
  }
  for (; i < n; i++) dst[i] = ad[i] - bv;
}
function flatSubSV(dst, av, bd, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = av - bd[i];
    dst[i + 1] = av - bd[i + 1];
    dst[i + 2] = av - bd[i + 2];
    dst[i + 3] = av - bd[i + 3];
    dst[i + 4] = av - bd[i + 4];
    dst[i + 5] = av - bd[i + 5];
    dst[i + 6] = av - bd[i + 6];
    dst[i + 7] = av - bd[i + 7];
  }
  for (; i < n; i++) dst[i] = av - bd[i];
}
function flatMulVV(dst, ad, bd, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = ad[i] * bd[i];
    dst[i + 1] = ad[i + 1] * bd[i + 1];
    dst[i + 2] = ad[i + 2] * bd[i + 2];
    dst[i + 3] = ad[i + 3] * bd[i + 3];
    dst[i + 4] = ad[i + 4] * bd[i + 4];
    dst[i + 5] = ad[i + 5] * bd[i + 5];
    dst[i + 6] = ad[i + 6] * bd[i + 6];
    dst[i + 7] = ad[i + 7] * bd[i + 7];
  }
  for (; i < n; i++) dst[i] = ad[i] * bd[i];
}
function flatMulVS(dst, ad, bv, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = ad[i] * bv;
    dst[i + 1] = ad[i + 1] * bv;
    dst[i + 2] = ad[i + 2] * bv;
    dst[i + 3] = ad[i + 3] * bv;
    dst[i + 4] = ad[i + 4] * bv;
    dst[i + 5] = ad[i + 5] * bv;
    dst[i + 6] = ad[i + 6] * bv;
    dst[i + 7] = ad[i + 7] * bv;
  }
  for (; i < n; i++) dst[i] = ad[i] * bv;
}
function flatDivVV(dst, ad, bd, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = ad[i] / bd[i];
    dst[i + 1] = ad[i + 1] / bd[i + 1];
    dst[i + 2] = ad[i + 2] / bd[i + 2];
    dst[i + 3] = ad[i + 3] / bd[i + 3];
    dst[i + 4] = ad[i + 4] / bd[i + 4];
    dst[i + 5] = ad[i + 5] / bd[i + 5];
    dst[i + 6] = ad[i + 6] / bd[i + 6];
    dst[i + 7] = ad[i + 7] / bd[i + 7];
  }
  for (; i < n; i++) dst[i] = ad[i] / bd[i];
}
function flatDivVS(dst, ad, bv, n) {
  const inv = 1 / bv;
  if (Number.isFinite(inv) && inv !== 0) {
    flatMulVS(dst, ad, inv, n);
    return;
  }
  for (let i = 0; i < n; i++) dst[i] = ad[i] / bv;
}
function flatDivSV(dst, av, bd, n) {
  let i = 0;
  const end = n - 7;
  for (; i < end; i += 8) {
    dst[i] = av / bd[i];
    dst[i + 1] = av / bd[i + 1];
    dst[i + 2] = av / bd[i + 2];
    dst[i + 3] = av / bd[i + 3];
    dst[i + 4] = av / bd[i + 4];
    dst[i + 5] = av / bd[i + 5];
    dst[i + 6] = av / bd[i + 6];
    dst[i + 7] = av / bd[i + 7];
  }
  for (; i < n; i++) dst[i] = av / bd[i];
}
function flatPowVS(dst, ad, bv, n) {
  if (bv === 2) {
    let i = 0;
    const end = n - 7;
    for (; i < end; i += 8) {
      const v0 = ad[i], v1 = ad[i + 1], v2 = ad[i + 2], v3 = ad[i + 3];
      const v4 = ad[i + 4], v5 = ad[i + 5], v6 = ad[i + 6], v7 = ad[i + 7];
      dst[i] = v0 * v0;
      dst[i + 1] = v1 * v1;
      dst[i + 2] = v2 * v2;
      dst[i + 3] = v3 * v3;
      dst[i + 4] = v4 * v4;
      dst[i + 5] = v5 * v5;
      dst[i + 6] = v6 * v6;
      dst[i + 7] = v7 * v7;
    }
    for (; i < n; i++) { const v = ad[i]; dst[i] = v * v; }
  } else if (bv === 3) {
    let i = 0;
    const end = n - 3;
    for (; i < end; i += 4) {
      const v0 = ad[i], v1 = ad[i + 1], v2 = ad[i + 2], v3 = ad[i + 3];
      dst[i] = v0 * v0 * v0;
      dst[i + 1] = v1 * v1 * v1;
      dst[i + 2] = v2 * v2 * v2;
      dst[i + 3] = v3 * v3 * v3;
    }
    for (; i < n; i++) { const v = ad[i]; dst[i] = v * v * v; }
  } else if (bv === 0.5) {
    for (let i = 0; i < n; i++) { const v = ad[i]; dst[i] = v > 0 ? Math.sqrt(v) : v ** 0.5; }
  } else {
    for (let i = 0; i < n; i++) dst[i] = ad[i] ** bv;
  }
}
function flatGreaterVS(dst, ad, bv, n) {
  let i = 0;
  const end = n - 3;
  for (; i < end; i += 4) {
    dst[i] = ad[i] > bv ? 1 : 0;
    dst[i + 1] = ad[i + 1] > bv ? 1 : 0;
    dst[i + 2] = ad[i + 2] > bv ? 1 : 0;
    dst[i + 3] = ad[i + 3] > bv ? 1 : 0;
  }
  for (; i < n; i++) dst[i] = ad[i] > bv ? 1 : 0;
}
function flatFastGeluVV(dst, ad, bd, n) {
  for (let i = 0; i < n; i++) {
    const z = ad[i] + bd[i];
    dst[i] = z / (1 + Math.exp(-1.5957691216 * (z + 0.044715 * z * z * z)));
  }
}
function flatFastGeluVS(dst, ad, bv, n) {
  for (let i = 0; i < n; i++) {
    const z = ad[i] + bv;
    dst[i] = z / (1 + Math.exp(-1.5957691216 * (z + 0.044715 * z * z * z)));
  }
}

// Specialized row kernels indexed by OP_CODE 1..11:
// [0] vv: dx=1, dy=1; [1] vs: dx=1, dy=0 (b scalar); [2] sv: dx=0, dy=1 (a scalar)
const rowKernels = [
  null,
  [ // 1: Add
    (dst, di, ad, pi, bd, qi, n) => {
      let d = di, p = pi, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4, q += 4) {
        dst[d] = ad[p] + bd[q];
        dst[d + 1] = ad[p + 1] + bd[q + 1];
        dst[d + 2] = ad[p + 2] + bd[q + 2];
        dst[d + 3] = ad[p + 3] + bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, p++, q++) dst[d] = ad[p] + bd[q];
    },
    (dst, di, ad, pi, bv, n) => {
      let d = di, p = pi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4) {
        dst[d] = ad[p] + bv;
        dst[d + 1] = ad[p + 1] + bv;
        dst[d + 2] = ad[p + 2] + bv;
        dst[d + 3] = ad[p + 3] + bv;
      }
      const fin = di + n;
      for (; d < fin; d++, p++) dst[d] = ad[p] + bv;
    },
    (dst, di, av, bd, qi, n) => {
      let d = di, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, q += 4) {
        dst[d] = av + bd[q];
        dst[d + 1] = av + bd[q + 1];
        dst[d + 2] = av + bd[q + 2];
        dst[d + 3] = av + bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, q++) dst[d] = av + bd[q];
    },
  ],
  [ // 2: Sub
    (dst, di, ad, pi, bd, qi, n) => {
      let d = di, p = pi, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4, q += 4) {
        dst[d] = ad[p] - bd[q];
        dst[d + 1] = ad[p + 1] - bd[q + 1];
        dst[d + 2] = ad[p + 2] - bd[q + 2];
        dst[d + 3] = ad[p + 3] - bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, p++, q++) dst[d] = ad[p] - bd[q];
    },
    (dst, di, ad, pi, bv, n) => {
      let d = di, p = pi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4) {
        dst[d] = ad[p] - bv;
        dst[d + 1] = ad[p + 1] - bv;
        dst[d + 2] = ad[p + 2] - bv;
        dst[d + 3] = ad[p + 3] - bv;
      }
      const fin = di + n;
      for (; d < fin; d++, p++) dst[d] = ad[p] - bv;
    },
    (dst, di, av, bd, qi, n) => {
      let d = di, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, q += 4) {
        dst[d] = av - bd[q];
        dst[d + 1] = av - bd[q + 1];
        dst[d + 2] = av - bd[q + 2];
        dst[d + 3] = av - bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, q++) dst[d] = av - bd[q];
    },
  ],
  [ // 3: Mul
    (dst, di, ad, pi, bd, qi, n) => {
      let d = di, p = pi, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4, q += 4) {
        dst[d] = ad[p] * bd[q];
        dst[d + 1] = ad[p + 1] * bd[q + 1];
        dst[d + 2] = ad[p + 2] * bd[q + 2];
        dst[d + 3] = ad[p + 3] * bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, p++, q++) dst[d] = ad[p] * bd[q];
    },
    (dst, di, ad, pi, bv, n) => {
      let d = di, p = pi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4) {
        dst[d] = ad[p] * bv;
        dst[d + 1] = ad[p + 1] * bv;
        dst[d + 2] = ad[p + 2] * bv;
        dst[d + 3] = ad[p + 3] * bv;
      }
      const fin = di + n;
      for (; d < fin; d++, p++) dst[d] = ad[p] * bv;
    },
    (dst, di, av, bd, qi, n) => {
      let d = di, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, q += 4) {
        dst[d] = av * bd[q];
        dst[d + 1] = av * bd[q + 1];
        dst[d + 2] = av * bd[q + 2];
        dst[d + 3] = av * bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, q++) dst[d] = av * bd[q];
    },
  ],
  [ // 4: Div
    (dst, di, ad, pi, bd, qi, n) => {
      let d = di, p = pi, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4, q += 4) {
        dst[d] = ad[p] / bd[q];
        dst[d + 1] = ad[p + 1] / bd[q + 1];
        dst[d + 2] = ad[p + 2] / bd[q + 2];
        dst[d + 3] = ad[p + 3] / bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, p++, q++) dst[d] = ad[p] / bd[q];
    },
    (dst, di, ad, pi, bv, n) => {
      let d = di, p = pi;
      const end = di + n - 3;
      for (; d < end; d += 4, p += 4) {
        dst[d] = ad[p] / bv;
        dst[d + 1] = ad[p + 1] / bv;
        dst[d + 2] = ad[p + 2] / bv;
        dst[d + 3] = ad[p + 3] / bv;
      }
      const fin = di + n;
      for (; d < fin; d++, p++) dst[d] = ad[p] / bv;
    },
    (dst, di, av, bd, qi, n) => {
      let d = di, q = qi;
      const end = di + n - 3;
      for (; d < end; d += 4, q += 4) {
        dst[d] = av / bd[q];
        dst[d + 1] = av / bd[q + 1];
        dst[d + 2] = av / bd[q + 2];
        dst[d + 3] = av / bd[q + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, q++) dst[d] = av / bd[q];
    },
  ],
  [ // 5: Pow
    (dst, di, ad, pi, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] ** bd[qi + j]; },
    (dst, di, ad, pi, bv, n) => {
      if (bv === 2) {
        for (let j = 0; j < n; j++) { const v = ad[pi + j]; dst[di + j] = v * v; }
      } else if (bv === 3) {
        for (let j = 0; j < n; j++) { const v = ad[pi + j]; dst[di + j] = v * v * v; }
      } else if (bv === 0.5) {
        for (let j = 0; j < n; j++) { const v = ad[pi + j]; dst[di + j] = v > 0 ? Math.sqrt(v) : v ** 0.5; }
      } else {
        for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] ** bv;
      }
    },
    (dst, di, av, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = av ** bd[qi + j]; },
  ],
  [ // 6: Equal
    (dst, di, ad, pi, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] === bd[qi + j] ? 1 : 0; },
    (dst, di, ad, pi, bv, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] === bv ? 1 : 0; },
    (dst, di, av, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = av === bd[qi + j] ? 1 : 0; },
  ],
  [ // 7: Less
    (dst, di, ad, pi, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] < bd[qi + j] ? 1 : 0; },
    (dst, di, ad, pi, bv, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] < bv ? 1 : 0; },
    (dst, di, av, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = av < bd[qi + j] ? 1 : 0; },
  ],
  [ // 8: Greater
    (dst, di, ad, pi, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] > bd[qi + j] ? 1 : 0; },
    (dst, di, ad, pi, bv, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] > bv ? 1 : 0; },
    (dst, di, av, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = av > bd[qi + j] ? 1 : 0; },
  ],
  [ // 9: GreaterOrEqual
    (dst, di, ad, pi, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] >= bd[qi + j] ? 1 : 0; },
    (dst, di, ad, pi, bv, n) => { for (let j = 0; j < n; j++) dst[di + j] = ad[pi + j] >= bv ? 1 : 0; },
    (dst, di, av, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = av >= bd[qi + j] ? 1 : 0; },
  ],
  [ // 10: And
    (dst, di, ad, pi, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = +(ad[pi + j] && bd[qi + j]); },
    (dst, di, ad, pi, bv, n) => { for (let j = 0; j < n; j++) dst[di + j] = +(ad[pi + j] && bv); },
    (dst, di, av, bd, qi, n) => { for (let j = 0; j < n; j++) dst[di + j] = +(av && bd[qi + j]); },
  ],
  [ // 11: FastGelu: 0.5*z*(1+tanh(u)) === z / (1 + exp(-2*u))
    (dst, di, ad, pi, bd, qi, n) => {
      for (let j = 0; j < n; j++) {
        const z = ad[pi + j] + bd[qi + j];
        dst[di + j] = z / (1 + Math.exp(-1.5957691216 * (z + 0.044715 * z * z * z)));
      }
    },
    (dst, di, ad, pi, bv, n) => {
      for (let j = 0; j < n; j++) {
        const z = ad[pi + j] + bv;
        dst[di + j] = z / (1 + Math.exp(-1.5957691216 * (z + 0.044715 * z * z * z)));
      }
    },
    (dst, di, av, bd, qi, n) => {
      for (let j = 0; j < n; j++) {
        const z = av + bd[qi + j];
        dst[di + j] = z / (1 + Math.exp(-1.5957691216 * (z + 0.044715 * z * z * z)));
      }
    },
  ],
];

function b2AddVV(dst, ad, bd, n0, n1, x1, y1) {
  for (let i = 0, di = 0, p = 0, q = 0; i < n1; i++, di += n0, p += x1, q += y1) {
    let d = di, a0 = p, b0 = q;
    const end = di + n0 - 3;
    for (; d < end; d += 4, a0 += 4, b0 += 4) {
      dst[d] = ad[a0] + bd[b0];
      dst[d + 1] = ad[a0 + 1] + bd[b0 + 1];
      dst[d + 2] = ad[a0 + 2] + bd[b0 + 2];
      dst[d + 3] = ad[a0 + 3] + bd[b0 + 3];
    }
    const fin = di + n0;
    for (; d < fin; d++, a0++, b0++) dst[d] = ad[a0] + bd[b0];
  }
}
function b2MulVV(dst, ad, bd, n0, n1, x1, y1) {
  for (let i = 0, di = 0, p = 0, q = 0; i < n1; i++, di += n0, p += x1, q += y1) {
    let d = di, a0 = p, b0 = q;
    const end = di + n0 - 3;
    for (; d < end; d += 4, a0 += 4, b0 += 4) {
      dst[d] = ad[a0] * bd[b0];
      dst[d + 1] = ad[a0 + 1] * bd[b0 + 1];
      dst[d + 2] = ad[a0 + 2] * bd[b0 + 2];
      dst[d + 3] = ad[a0 + 3] * bd[b0 + 3];
    }
    const fin = di + n0;
    for (; d < fin; d++, a0++, b0++) dst[d] = ad[a0] * bd[b0];
  }
}
function b2AddVS(dst, ad, bd, n0, n1, x1, y1) {
  for (let i = 0, di = 0, p = 0, q = 0; i < n1; i++, di += n0, p += x1, q += y1) {
    const bv = bd[q];
    let d = di, a0 = p;
    const end = di + n0 - 3;
    for (; d < end; d += 4, a0 += 4) {
      dst[d] = ad[a0] + bv;
      dst[d + 1] = ad[a0 + 1] + bv;
      dst[d + 2] = ad[a0 + 2] + bv;
      dst[d + 3] = ad[a0 + 3] + bv;
    }
    const fin = di + n0;
    for (; d < fin; d++, a0++) dst[d] = ad[a0] + bv;
  }
}
function b2MulVS(dst, ad, bd, n0, n1, x1, y1) {
  for (let i = 0, di = 0, p = 0, q = 0; i < n1; i++, di += n0, p += x1, q += y1) {
    const bv = bd[q];
    let d = di, a0 = p;
    const end = di + n0 - 3;
    for (; d < end; d += 4, a0 += 4) {
      dst[d] = ad[a0] * bv;
      dst[d + 1] = ad[a0 + 1] * bv;
      dst[d + 2] = ad[a0 + 2] * bv;
      dst[d + 3] = ad[a0 + 3] * bv;
    }
    const fin = di + n0;
    for (; d < fin; d++, a0++) dst[d] = ad[a0] * bv;
  }
}

function runBroadcast(a, b, code, pool) {
  const as = a.s, bs = b.s, ad = a.d, bd = b.d;
  const al = ad.length, bl = bd.length;

  // Fast path 1: identical shapes (0-offset 8x-unrolled flat loops for hot ops)
  if (sameShape(as, bs)) {
    const out = allocF32(as, al, pool);
    if (al > 0) {
      const dst = out.d;
      if (code === 1) flatAddVV(dst, ad, bd, al);
      else if (code === 2) flatSubVV(dst, ad, bd, al);
      else if (code === 3) flatMulVV(dst, ad, bd, al);
      else if (code === 4) flatDivVV(dst, ad, bd, al);
      else if (code === 11) flatFastGeluVV(dst, ad, bd, al);
      else rowKernels[code][0](dst, 0, ad, 0, bd, 0, al);
    }
    return out;
  }

  // Fast path 2: scalar b
  if (bl === 1) {
    const outShape = bs.length <= as.length ? as : padOnes(as, bs.length);
    const out = allocF32(outShape, al, pool);
    if (al > 0) {
      const dst = out.d, bv = bd[0];
      if (code === 1) flatAddVS(dst, ad, bv, al);
      else if (code === 2) flatSubVS(dst, ad, bv, al);
      else if (code === 3) flatMulVS(dst, ad, bv, al);
      else if (code === 4) flatDivVS(dst, ad, bv, al);
      else if (code === 5) flatPowVS(dst, ad, bv, al);
      else if (code === 8) flatGreaterVS(dst, ad, bv, al);
      else if (code === 11) flatFastGeluVS(dst, ad, bv, al);
      else rowKernels[code][1](dst, 0, ad, 0, bv, al);
    }
    return out;
  }

  // Fast path 3: scalar a
  if (al === 1) {
    const outShape = as.length <= bs.length ? bs : padOnes(bs, as.length);
    const out = allocF32(outShape, bl, pool);
    if (bl > 0) {
      const dst = out.d, av = ad[0];
      if (code === 1) flatAddVS(dst, bd, av, bl);
      else if (code === 2) flatSubSV(dst, av, bd, bl);
      else if (code === 3) flatMulVS(dst, bd, av, bl);
      else if (code === 4) flatDivSV(dst, av, bd, bl);
      else if (code === 11) flatFastGeluVS(dst, bd, av, bl);
      else rowKernels[code][2](dst, 0, av, bd, 0, bl);
    }
    return out;
  }

  const { outShape, outLen, count } = planBroadcast2(as, bs);
  const out = allocF32(outShape, outLen, pool);
  if (outLen === 0) return out;
  const dst = out.d;
  const kernels = rowKernels[code];
  const vv = kernels[0], vs = kernels[1], sv = kernels[2];
  if (count === 0) {
    vv(dst, 0, ad, 0, bd, 0, 1);
    return out;
  }

  const n0 = bDims[0], dx = bXs[0], dy = bYs[0];

  if (count === 1) {
    if (dx === 1 && dy === 1) vv(dst, 0, ad, 0, bd, 0, n0);
    else if (dx === 1) vs(dst, 0, ad, 0, bd[0], n0);
    else sv(dst, 0, ad[0], bd, 0, n0);
    return out;
  }
  if (count === 2) {
    const n1 = bDims[1], x1 = bXs[1], y1 = bYs[1];
    if (dx === 1 && dy === 1) {
      if (code === 1) b2AddVV(dst, ad, bd, n0, n1, x1, y1);
      else if (code === 3) b2MulVV(dst, ad, bd, n0, n1, x1, y1);
      else for (let i = 0, di = 0, p = 0, q = 0; i < n1; i++, di += n0, p += x1, q += y1)
        vv(dst, di, ad, p, bd, q, n0);
    } else if (dx === 1) {
      if (code === 1) b2AddVS(dst, ad, bd, n0, n1, x1, y1);
      else if (code === 3) b2MulVS(dst, ad, bd, n0, n1, x1, y1);
      else for (let i = 0, di = 0, p = 0, q = 0; i < n1; i++, di += n0, p += x1, q += y1)
        vs(dst, di, ad, p, bd[q], n0);
    } else {
      for (let i = 0, di = 0, p = 0, q = 0; i < n1; i++, di += n0, p += x1, q += y1)
        sv(dst, di, ad[p], bd, q, n0);
    }
    return out;
  }
  if (count === 3) {
    const n1 = bDims[1], n2 = bDims[2];
    const x1 = bXs[1], y1 = bYs[1];
    const x2 = bXs[2], y2 = bYs[2];
    if (dx === 1 && dy === 1) {
      for (let i2 = 0, di = 0, p2 = 0, q2 = 0; i2 < n2; i2++, p2 += x2, q2 += y2)
        for (let i1 = 0, p1 = p2, q1 = q2; i1 < n1; i1++, di += n0, p1 += x1, q1 += y1)
          vv(dst, di, ad, p1, bd, q1, n0);
    } else if (dx === 1) {
      for (let i2 = 0, di = 0, p2 = 0, q2 = 0; i2 < n2; i2++, p2 += x2, q2 += y2)
        for (let i1 = 0, p1 = p2, q1 = q2; i1 < n1; i1++, di += n0, p1 += x1, q1 += y1)
          vs(dst, di, ad, p1, bd[q1], n0);
    } else {
      for (let i2 = 0, di = 0, p2 = 0, q2 = 0; i2 < n2; i2++, p2 += x2, q2 += y2)
        for (let i1 = 0, p1 = p2, q1 = q2; i1 < n1; i1++, di += n0, p1 += x1, q1 += y1)
          sv(dst, di, ad[p1], bd, q1, n0);
    }
    return out;
  }

  for (let k = 1; k < count; k++) bCoord[k] = 0;
  let di = 0, p = 0, q = 0;
  for (;;) {
    if (dx === 1 && dy === 1) vv(dst, di, ad, p, bd, q, n0);
    else if (dx === 1) vs(dst, di, ad, p, bd[q], n0);
    else sv(dst, di, ad[p], bd, q, n0);
    di += n0;
    let k = 1;
    for (; k < count; k++) {
      const next = bCoord[k] + 1;
      if (next < bDims[k]) {
        bCoord[k] = next;
        p += bXs[k];
        q += bYs[k];
        break;
      }
      bCoord[k] = 0;
      p -= (bDims[k] - 1) * bXs[k];
      q -= (bDims[k] - 1) * bYs[k];
    }
    if (k === count) break;
  }
  return out;
}

// Standalone unary helpers so V8 TurboFan compiles each tight loop cleanly.
function opAtan(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  for (let i = 0; i < len; i++) dst[i] = Math.atan(data[i]);
  return out;
}
function opExp(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  for (let i = 0; i < len; i++) dst[i] = Math.exp(data[i]);
  return out;
}
function opSqrt(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  let i = 0;
  const end = len - 3;
  for (; i < end; i += 4) {
    dst[i] = Math.sqrt(data[i]);
    dst[i + 1] = Math.sqrt(data[i + 1]);
    dst[i + 2] = Math.sqrt(data[i + 2]);
    dst[i + 3] = Math.sqrt(data[i + 3]);
  }
  for (; i < len; i++) dst[i] = Math.sqrt(data[i]);
  return out;
}
function opTanh(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  for (let i = 0; i < len; i++) {
    const x = data[i];
    if (x >= 10) dst[i] = 1;
    else if (x <= -10) dst[i] = -1;
    else {
      const e = Math.exp(2 * x);
      dst[i] = (e - 1) / (e + 1);
    }
  }
  return out;
}
function opSin(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  for (let i = 0; i < len; i++) dst[i] = Math.sin(data[i]);
  return out;
}
function opCos(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  for (let i = 0; i < len; i++) dst[i] = Math.cos(data[i]);
  return out;
}
function opFloor(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  let i = 0;
  const end = len - 3;
  for (; i < end; i += 4) {
    dst[i] = Math.floor(data[i]);
    dst[i + 1] = Math.floor(data[i + 1]);
    dst[i + 2] = Math.floor(data[i + 2]);
    dst[i + 3] = Math.floor(data[i + 3]);
  }
  for (; i < len; i++) dst[i] = Math.floor(data[i]);
  return out;
}
function opRound(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  let i = 0;
  const end = len - 3;
  for (; i < end; i += 4) {
    dst[i] = Math.round(data[i]);
    dst[i + 1] = Math.round(data[i + 1]);
    dst[i + 2] = Math.round(data[i + 2]);
    dst[i + 3] = Math.round(data[i + 3]);
  }
  for (; i < len; i++) dst[i] = Math.round(data[i]);
  return out;
}
function opSigmoid(a, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  for (let i = 0; i < len; i++) dst[i] = 1 / (1 + Math.exp(-data[i]));
  return out;
}

function opDequantize(a, b, c, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  const zero = c.d[0], scale = b.d[0];
  if (len >= 512 && data instanceof Uint8Array) {
    for (let k = 0; k < 256; k++) dequantLut[k] = (k - zero) * scale;
    let i = 0;
    const end = len - 7;
    for (; i < end; i += 8) {
      dst[i] = dequantLut[data[i]];
      dst[i + 1] = dequantLut[data[i + 1]];
      dst[i + 2] = dequantLut[data[i + 2]];
      dst[i + 3] = dequantLut[data[i + 3]];
      dst[i + 4] = dequantLut[data[i + 4]];
      dst[i + 5] = dequantLut[data[i + 5]];
      dst[i + 6] = dequantLut[data[i + 6]];
      dst[i + 7] = dequantLut[data[i + 7]];
    }
    for (; i < len; i++) dst[i] = dequantLut[data[i]];
    return out;
  }
  if (len >= 512 && data instanceof Int8Array) {
    for (let k = 0; k < 256; k++) dequantLut[k] = (k - 128 - zero) * scale;
    let i = 0;
    const end = len - 7;
    for (; i < end; i += 8) {
      dst[i] = dequantLut[data[i] + 128];
      dst[i + 1] = dequantLut[data[i + 1] + 128];
      dst[i + 2] = dequantLut[data[i + 2] + 128];
      dst[i + 3] = dequantLut[data[i + 3] + 128];
      dst[i + 4] = dequantLut[data[i + 4] + 128];
      dst[i + 5] = dequantLut[data[i + 5] + 128];
      dst[i + 6] = dequantLut[data[i + 6] + 128];
      dst[i + 7] = dequantLut[data[i + 7] + 128];
    }
    for (; i < len; i++) dst[i] = dequantLut[data[i] + 128];
    return out;
  }
  if (zero === 0) {
    flatMulVS(dst, data, scale, len);
  } else {
    let i = 0;
    const end = len - 7;
    for (; i < end; i += 8) {
      dst[i] = (data[i] - zero) * scale;
      dst[i + 1] = (data[i + 1] - zero) * scale;
      dst[i + 2] = (data[i + 2] - zero) * scale;
      dst[i + 3] = (data[i + 3] - zero) * scale;
      dst[i + 4] = (data[i + 4] - zero) * scale;
      dst[i + 5] = (data[i + 5] - zero) * scale;
      dst[i + 6] = (data[i + 6] - zero) * scale;
      dst[i + 7] = (data[i + 7] - zero) * scale;
    }
    for (; i < len; i++) dst[i] = (data[i] - zero) * scale;
  }
  return out;
}

function opDynamicQuantize(a, pool) {
  const data = a.d, len = data.length;
  let lo0 = 0, hi0 = 0, lo1 = 0, hi1 = 0;
  let i = 0;
  const end2 = len - 1;
  for (; i < end2; i += 2) {
    const v0 = data[i], v1 = data[i + 1];
    lo0 = Math.min(lo0, v0);
    hi0 = Math.max(hi0, v0);
    lo1 = Math.min(lo1, v1);
    hi1 = Math.max(hi1, v1);
  }
  let lo = Math.min(lo0, lo1);
  let hi = Math.max(hi0, hi1);
  if (i < len) {
    lo = Math.min(lo, data[i]);
    hi = Math.max(hi, data[i]);
  }
  const scale = Math.fround((hi - lo) / 255) || 1;
  const zero = Math.round(-lo / scale);
  const invScale = 1 / scale;
  const zeroHalf = zero + 0.5;
  const out = allocU8(a.s, len, pool);
  const dst = out.d;
  i = 0;
  const end8 = len - 7;
  for (; i < end8; i += 8) {
    dst[i] = Math.min(255, Math.max(0, data[i] * invScale + zeroHalf)) | 0;
    dst[i + 1] = Math.min(255, Math.max(0, data[i + 1] * invScale + zeroHalf)) | 0;
    dst[i + 2] = Math.min(255, Math.max(0, data[i + 2] * invScale + zeroHalf)) | 0;
    dst[i + 3] = Math.min(255, Math.max(0, data[i + 3] * invScale + zeroHalf)) | 0;
    dst[i + 4] = Math.min(255, Math.max(0, data[i + 4] * invScale + zeroHalf)) | 0;
    dst[i + 5] = Math.min(255, Math.max(0, data[i + 5] * invScale + zeroHalf)) | 0;
    dst[i + 6] = Math.min(255, Math.max(0, data[i + 6] * invScale + zeroHalf)) | 0;
    dst[i + 7] = Math.min(255, Math.max(0, data[i + 7] * invScale + zeroHalf)) | 0;
  }
  for (; i < len; i++) dst[i] = Math.min(255, Math.max(0, data[i] * invScale + zeroHalf)) | 0;
  return [out, scalar(scale, pool), scalar(zero, pool)];
}

function opClip(a, b, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d, lo = b.d[0];
  let i = 0;
  const end = len - 7;
  for (; i < end; i += 8) {
    dst[i] = Math.max(data[i], lo);
    dst[i + 1] = Math.max(data[i + 1], lo);
    dst[i + 2] = Math.max(data[i + 2], lo);
    dst[i + 3] = Math.max(data[i + 3], lo);
    dst[i + 4] = Math.max(data[i + 4], lo);
    dst[i + 5] = Math.max(data[i + 5], lo);
    dst[i + 6] = Math.max(data[i + 6], lo);
    dst[i + 7] = Math.max(data[i + 7], lo);
  }
  for (; i < len; i++) dst[i] = Math.max(data[i], lo);
  return out;
}

function opCast(a, attr, pool) {
  if (attr.to === 1) return a;
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d;
  if (attr.to === 9) {
    for (let i = 0; i < len; i++) dst[i] = data[i] !== 0 ? 1 : 0;
  } else {
    for (let i = 0; i < len; i++) dst[i] = Math.trunc(data[i]);
  }
  return out;
}

function opLeakyRelu(a, attr, pool) {
  const data = a.d, len = data.length, out = allocF32(a.s, len, pool), dst = out.d, alpha = attr.alpha;
  let i = 0;
  if (alpha <= 1) {
    const end = len - 7;
    for (; i < end; i += 8) {
      const v0 = data[i], v1 = data[i + 1], v2 = data[i + 2], v3 = data[i + 3];
      const v4 = data[i + 4], v5 = data[i + 5], v6 = data[i + 6], v7 = data[i + 7];
      dst[i] = Math.max(v0, alpha * v0);
      dst[i + 1] = Math.max(v1, alpha * v1);
      dst[i + 2] = Math.max(v2, alpha * v2);
      dst[i + 3] = Math.max(v3, alpha * v3);
      dst[i + 4] = Math.max(v4, alpha * v4);
      dst[i + 5] = Math.max(v5, alpha * v5);
      dst[i + 6] = Math.max(v6, alpha * v6);
      dst[i + 7] = Math.max(v7, alpha * v7);
    }
    for (; i < len; i++) {
      const v = data[i];
      dst[i] = Math.max(v, alpha * v);
    }
  } else {
    const end = len - 3;
    for (; i < end; i += 4) {
      const v0 = data[i], v1 = data[i + 1], v2 = data[i + 2], v3 = data[i + 3];
      dst[i] = v0 < 0 ? alpha * v0 : v0;
      dst[i + 1] = v1 < 0 ? alpha * v1 : v1;
      dst[i + 2] = v2 < 0 ? alpha * v2 : v2;
      dst[i + 3] = v3 < 0 ? alpha * v3 : v3;
    }
    for (; i < len; i++) {
      const v = data[i];
      dst[i] = v < 0 ? alpha * v : v;
    }
  }
  return out;
}

function opSoftmax(a, pool) {
  const shape = a.s, data = a.d, len = data.length;
  const n = shape[shape.length - 1];
  const out = allocF32(shape, len, pool);
  const dst = out.d;
  if (n > 0) {
    for (let i = 0; i < len; i += n) {
      const end = i + n;
      const end4 = end - 3;
      let high = data[i];
      let j = i + 1;
      for (; j < end4; j += 4) {
        high = Math.max(high, data[j], data[j + 1], data[j + 2], data[j + 3]);
      }
      for (; j < end; j++) high = Math.max(high, data[j]);
      let sum = 0;
      for (j = i; j < end; j++) {
        const e = Math.exp(data[j] - high);
        dst[j] = e;
        sum += e;
      }
      const invSum = 1 / sum;
      j = i;
      for (; j < end4; j += 4) {
        dst[j] *= invSum;
        dst[j + 1] *= invSum;
        dst[j + 2] *= invSum;
        dst[j + 3] *= invSum;
      }
      for (; j < end; j++) dst[j] *= invSum;
    }
  }
  return out;
}

function whereRow(dst, di, ad, p, dx, bd, q, dy, cd, r, dz, n) {
  if (dx === 1) {
    if (dy === 1 && dz === 1) {
      let d = di, i0 = p, i1 = q, i2 = r;
      const end = di + n - 3;
      for (; d < end; d += 4, i0 += 4, i1 += 4, i2 += 4) {
        dst[d] = ad[i0] ? bd[i1] : cd[i2];
        dst[d + 1] = ad[i0 + 1] ? bd[i1 + 1] : cd[i2 + 1];
        dst[d + 2] = ad[i0 + 2] ? bd[i1 + 2] : cd[i2 + 2];
        dst[d + 3] = ad[i0 + 3] ? bd[i1 + 3] : cd[i2 + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, i0++, i1++, i2++) dst[d] = ad[i0] ? bd[i1] : cd[i2];
    } else if (dy === 1) {
      const cv = cd[r];
      let d = di, i0 = p, i1 = q;
      const end = di + n - 3;
      for (; d < end; d += 4, i0 += 4, i1 += 4) {
        dst[d] = ad[i0] ? bd[i1] : cv;
        dst[d + 1] = ad[i0 + 1] ? bd[i1 + 1] : cv;
        dst[d + 2] = ad[i0 + 2] ? bd[i1 + 2] : cv;
        dst[d + 3] = ad[i0 + 3] ? bd[i1 + 3] : cv;
      }
      const fin = di + n;
      for (; d < fin; d++, i0++, i1++) dst[d] = ad[i0] ? bd[i1] : cv;
    } else if (dz === 1) {
      const bv = bd[q];
      let d = di, i0 = p, i2 = r;
      const end = di + n - 3;
      for (; d < end; d += 4, i0 += 4, i2 += 4) {
        dst[d] = ad[i0] ? bv : cd[i2];
        dst[d + 1] = ad[i0 + 1] ? bv : cd[i2 + 1];
        dst[d + 2] = ad[i0 + 2] ? bv : cd[i2 + 2];
        dst[d + 3] = ad[i0 + 3] ? bv : cd[i2 + 3];
      }
      const fin = di + n;
      for (; d < fin; d++, i0++, i2++) dst[d] = ad[i0] ? bv : cd[i2];
    } else {
      const bv = bd[q], cv = cd[r];
      let d = di, i0 = p;
      const end = di + n - 3;
      for (; d < end; d += 4, i0 += 4) {
        dst[d] = ad[i0] ? bv : cv;
        dst[d + 1] = ad[i0 + 1] ? bv : cv;
        dst[d + 2] = ad[i0 + 2] ? bv : cv;
        dst[d + 3] = ad[i0 + 3] ? bv : cv;
      }
      const fin = di + n;
      for (; d < fin; d++, i0++) dst[d] = ad[i0] ? bv : cv;
    }
  } else {
    if (ad[p]) {
      if (dy === 1) dst.set(bd.subarray(q, q + n), di);
      else dst.fill(bd[q], di, di + n);
    } else {
      if (dz === 1) dst.set(cd.subarray(r, r + n), di);
      else dst.fill(cd[r], di, di + n);
    }
  }
}

function runWhere(a, b, c, pool) {
  const as = a.s, bs = b.s, cs = c.s;
  const ad = a.d, bd = b.d, cd = c.d;
  const al = ad.length, bl = bd.length, cl = cd.length;

  if (sameShape(as, bs)) {
    if (sameShape(as, cs)) {
      const out = allocF32(as, al, pool), dst = out.d;
      let i = 0;
      const end = al - 3;
      for (; i < end; i += 4) {
        dst[i] = ad[i] ? bd[i] : cd[i];
        dst[i + 1] = ad[i + 1] ? bd[i + 1] : cd[i + 1];
        dst[i + 2] = ad[i + 2] ? bd[i + 2] : cd[i + 2];
        dst[i + 3] = ad[i + 3] ? bd[i + 3] : cd[i + 3];
      }
      for (; i < al; i++) dst[i] = ad[i] ? bd[i] : cd[i];
      return out;
    }
    if (cl === 1 && cs.length <= as.length) {
      const out = allocF32(as, al, pool), dst = out.d, cv = cd[0];
      let i = 0;
      const end = al - 3;
      for (; i < end; i += 4) {
        dst[i] = ad[i] ? bd[i] : cv;
        dst[i + 1] = ad[i + 1] ? bd[i + 1] : cv;
        dst[i + 2] = ad[i + 2] ? bd[i + 2] : cv;
        dst[i + 3] = ad[i + 3] ? bd[i + 3] : cv;
      }
      for (; i < al; i++) dst[i] = ad[i] ? bd[i] : cv;
      return out;
    }
  } else if (bl === 1 && bs.length <= as.length) {
    if (sameShape(as, cs)) {
      const out = allocF32(as, al, pool), dst = out.d, bv = bd[0];
      let i = 0;
      const end = al - 3;
      for (; i < end; i += 4) {
        dst[i] = ad[i] ? bv : cd[i];
        dst[i + 1] = ad[i + 1] ? bv : cd[i + 1];
        dst[i + 2] = ad[i + 2] ? bv : cd[i + 2];
        dst[i + 3] = ad[i + 3] ? bv : cd[i + 3];
      }
      for (; i < al; i++) dst[i] = ad[i] ? bv : cd[i];
      return out;
    }
    if (cl === 1 && cs.length <= as.length) {
      const out = allocF32(as, al, pool), dst = out.d, bv = bd[0], cv = cd[0];
      let i = 0;
      const end = al - 3;
      for (; i < end; i += 4) {
        dst[i] = ad[i] ? bv : cv;
        dst[i + 1] = ad[i + 1] ? bv : cv;
        dst[i + 2] = ad[i + 2] ? bv : cv;
        dst[i + 3] = ad[i + 3] ? bv : cv;
      }
      for (; i < al; i++) dst[i] = ad[i] ? bv : cv;
      return out;
    }
  }

  const na = as.length, nb = bs.length, nc = cs.length;
  const n = Math.max(na, nb, nc);
  ensureScratch(n);
  const outShape = new Array(n);
  let sa = 1, sb = 1, sc = 1, outLen = 1, count = 0;
  for (let i = n - 1; i >= 0; i--) {
    const ia = i - (n - na), ib = i - (n - nb), ic = i - (n - nc);
    const da = ia >= 0 ? as[ia] : 1;
    const db = ib >= 0 ? bs[ib] : 1;
    const dc = ic >= 0 ? cs[ic] : 1;
    const dim = da !== 1 ? da : db !== 1 ? db : dc;
    outShape[i] = dim;
    outLen *= dim;
    const xa = da === 1 ? 0 : sa;
    const yb = db === 1 ? 0 : sb;
    const zc = dc === 1 ? 0 : sc;
    sa *= da;
    sb *= db;
    sc *= dc;
    if (dim === 1) continue;
    if (count > 0) {
      const prevDim = bDims[count - 1];
      if (
        xa === prevDim * bXs[count - 1] &&
        yb === prevDim * bYs[count - 1] &&
        zc === prevDim * bZs[count - 1]
      ) {
        bDims[count - 1] = prevDim * dim;
        continue;
      }
    }
    bDims[count] = dim;
    bXs[count] = xa;
    bYs[count] = yb;
    bZs[count] = zc;
    count++;
  }

  const out = allocF32(outShape, outLen, pool);
  if (outLen === 0) return out;
  const dst = out.d;
  if (count === 0) {
    dst[0] = ad[0] ? bd[0] : cd[0];
    return out;
  }

  const n0 = bDims[0], dx = bXs[0], dy = bYs[0], dz = bZs[0];
  if (count === 1) {
    whereRow(dst, 0, ad, 0, dx, bd, 0, dy, cd, 0, dz, n0);
    return out;
  }
  if (count === 2) {
    const n1 = bDims[1], x1 = bXs[1], y1 = bYs[1], z1 = bZs[1];
    for (let i = 0, di = 0, p = 0, q = 0, r = 0; i < n1; i++, di += n0, p += x1, q += y1, r += z1)
      whereRow(dst, di, ad, p, dx, bd, q, dy, cd, r, dz, n0);
    return out;
  }
  if (count === 3) {
    const n1 = bDims[1], n2 = bDims[2];
    const x1 = bXs[1], y1 = bYs[1], z1 = bZs[1];
    const x2 = bXs[2], y2 = bYs[2], z2 = bZs[2];
    for (let i2 = 0, di = 0, p2 = 0, q2 = 0, r2 = 0; i2 < n2; i2++, p2 += x2, q2 += y2, r2 += z2)
      for (let i1 = 0, p1 = p2, q1 = q2, r1 = r2; i1 < n1; i1++, di += n0, p1 += x1, q1 += y1, r1 += z1)
        whereRow(dst, di, ad, p1, dx, bd, q1, dy, cd, r1, dz, n0);
    return out;
  }

  for (let k = 1; k < count; k++) bCoord[k] = 0;
  let di = 0, p = 0, q = 0, r = 0;
  for (;;) {
    whereRow(dst, di, ad, p, dx, bd, q, dy, cd, r, dz, n0);
    di += n0;
    let k = 1;
    for (; k < count; k++) {
      const next = bCoord[k] + 1;
      if (next < bDims[k]) {
        bCoord[k] = next;
        p += bXs[k];
        q += bYs[k];
        r += bZs[k];
        break;
      }
      bCoord[k] = 0;
      p -= (bDims[k] - 1) * bXs[k];
      q -= (bDims[k] - 1) * bYs[k];
      r -= (bDims[k] - 1) * bZs[k];
    }
    if (k === count) break;
  }
  return out;
}

function runExpand(a, b, pool) {
  const as = a.s, bd = b.d, na = as.length, nb = bd.length;
  const n = na > nb ? na : nb;
  ensureScratch(n);
  const outShape = new Array(n);
  let sa = 1, outLen = 1, count = 0;
  for (let i = n - 1; i >= 0; i--) {
    const ia = i - (n - na), ib = i - (n - nb);
    const da = ia >= 0 ? as[ia] : 1;
    const db = ib >= 0 ? bd[ib] : 1;
    const dim = da === 1 ? db : da;
    outShape[i] = dim;
    outLen *= dim;
    const xa = da === 1 ? 0 : sa;
    sa *= da;
    if (dim === 1) continue;
    if (count > 0) {
      const prevDim = bDims[count - 1];
      if (xa === prevDim * bXs[count - 1]) {
        bDims[count - 1] = prevDim * dim;
        continue;
      }
    }
    bDims[count] = dim;
    bXs[count] = xa;
    count++;
  }
  const ad = a.d;
  if (sameShape(as, outShape) && ad instanceof Float32Array) return a;
  const out = allocF32(outShape, outLen, pool);
  if (outLen === 0) return out;
  const dst = out.d;
  if (ad.length === 1) {
    dst.fill(ad[0]);
    return out;
  }
  if (count === 0) {
    dst[0] = ad[0];
    return out;
  }
  const n0 = bDims[0], dx = bXs[0];
  if (count === 1) {
    if (dx === 1) dst.set(ad);
    else dst.fill(ad[0]);
    return out;
  }
  if (count === 2) {
    const n1 = bDims[1], x1 = bXs[1];
    if (dx === 1) {
      for (let i = 0, di = 0, p = 0; i < n1; i++, di += n0, p += x1)
        dst.set(ad.subarray(p, p + n0), di);
    } else {
      for (let i = 0, di = 0, p = 0; i < n1; i++, di += n0, p += x1)
        dst.fill(ad[p], di, di + n0);
    }
    return out;
  }
  for (let k = 1; k < count; k++) bCoord[k] = 0;
  let di = 0, p = 0;
  for (;;) {
    if (dx === 1) dst.set(ad.subarray(p, p + n0), di);
    else dst.fill(ad[p], di, di + n0);
    di += n0;
    let k = 1;
    for (; k < count; k++) {
      const next = bCoord[k] + 1;
      if (next < bDims[k]) {
        bCoord[k] = next;
        p += bXs[k];
        break;
      }
      bCoord[k] = 0;
      p -= (bDims[k] - 1) * bXs[k];
    }
    if (k === count) break;
  }
  return out;
}

function opGather(a, axisRaw, indices, idxShape, pool) {
  const shape = a.s, data = a.d, rank = shape.length;
  const axis = axisAt(axisRaw, rank);
  const len = shape[axis];
  let outer = 1;
  for (let k = 0; k < axis; k++) outer *= shape[k];
  let stride = 1;
  for (let k = axis + 1; k < rank; k++) stride *= shape[k];
  const s = shape.slice();
  s.splice(axis, 1, ...idxShape);
  const idxLen = indices.length;
  const outLen = outer * idxLen * stride;
  const out = allocF32(s, outLen, pool);
  const dst = out.d;
  if (outLen === 0) return out;
  const outerStride = len * stride;
  let pos = 0;
  if (stride === 1) {
    for (let i = 0, base = 0; i < outer; i++, base += len) {
      for (let k = 0; k < idxLen; k++) {
        let idx = indices[k];
        if (idx < 0) idx += len;
        dst[pos++] = data[base + idx];
      }
    }
  } else if (stride <= 16) {
    for (let i = 0, base = 0; i < outer; i++, base += outerStride) {
      for (let k = 0; k < idxLen; k++) {
        let idx = indices[k];
        if (idx < 0) idx += len;
        const src = base + idx * stride;
        for (let j = 0; j < stride; j++) dst[pos + j] = data[src + j];
        pos += stride;
      }
    }
  } else {
    for (let i = 0, base = 0; i < outer; i++, base += outerStride) {
      for (let k = 0; k < idxLen; k++) {
        let idx = indices[k];
        if (idx < 0) idx += len;
        const src = base + idx * stride;
        dst.set(data.subarray(src, src + stride), pos);
        pos += stride;
      }
    }
  }
  return out;
}

function opSlice(a, b, c, d, pool) {
  const shape = a.s, data = a.d, rank = shape.length;
  const axis = axisAt(d ? d.d[0] : 0, rank);
  const n = shape[axis];
  const first = axisAt(b.d[0], n);
  const rawEnd = axisAt(c.d[0], n);
  const end = rawEnd < n ? rawEnd : n;
  const sliceLen = end > first ? end - first : 0;
  const s = shape.slice();
  s[axis] = sliceLen;
  if (first === 0 && sliceLen === n && data instanceof Float32Array) return tensor(s, data);
  let outer = 1;
  for (let k = 0; k < axis; k++) outer *= shape[k];
  let inner = 1;
  for (let k = axis + 1; k < rank; k++) inner *= shape[k];
  const block = sliceLen * inner;
  const out = allocF32(s, outer * block, pool);
  const dst = out.d;
  if (dst.length === 0) return out;
  const srcOff0 = first * inner;
  if (outer === 1) {
    dst.set(data.subarray(srcOff0, srcOff0 + block));
    return out;
  }
  const srcStride = n * inner;
  if (block <= 16) {
    for (let i = 0, src = srcOff0, pos = 0; i < outer; i++, src += srcStride, pos += block) {
      for (let j = 0; j < block; j++) dst[pos + j] = data[src + j];
    }
  } else {
    for (let i = 0, src = srcOff0, pos = 0; i < outer; i++, src += srcStride, pos += block) {
      dst.set(data.subarray(src, src + block), pos);
    }
  }
  return out;
}

function opSplit(a, b, attr, pool) {
  const shape = a.s, data = a.d, rank = shape.length;
  const axis = axisAt(attr.axis, rank);
  const n = shape[axis];
  let outer = 1;
  for (let k = 0; k < axis; k++) outer *= shape[k];
  let inner = 1;
  for (let k = axis + 1; k < rank; k++) inner *= shape[k];
  const splits = b.d;
  const numSplits = splits.length;
  const results = new Array(numSplits);
  const srcStride = n * inner;
  let start = 0;
  for (let m = 0; m < numSplits; m++) {
    const count = splits[m];
    const s = shape.slice();
    s[axis] = count;
    const block = count * inner;
    const out = allocF32(s, outer * block, pool);
    const dst = out.d;
    const srcOff0 = start * inner;
    if (block > 0 && outer > 0) {
      if (outer === 1) {
        dst.set(data.subarray(srcOff0, srcOff0 + block));
      } else if (block <= 16) {
        for (let i = 0, src = srcOff0, pos = 0; i < outer; i++, src += srcStride, pos += block) {
          for (let j = 0; j < block; j++) dst[pos + j] = data[src + j];
        }
      } else {
        for (let i = 0, src = srcOff0, pos = 0; i < outer; i++, src += srcStride, pos += block) {
          dst.set(data.subarray(src, src + block), pos);
        }
      }
    }
    results[m] = out;
    start += count;
  }
  return results;
}

function opConcat(args, attr, pool) {
  const first = args[0], shape = first.s, rank = shape.length;
  const axis = axisAt(attr.axis, rank);
  const s = shape.slice();
  const numArgs = args.length;
  let totalAxis = 0;
  for (let k = 0; k < numArgs; k++) totalAxis += args[k].s[axis];
  s[axis] = totalAxis;
  let count = 1;
  for (let k = 0; k < axis; k++) count *= s[k];
  let inner = 1;
  for (let k = axis + 1; k < rank; k++) inner *= s[k];
  const outLen = count * totalAxis * inner;
  const out = allocF32(s, outLen, pool);
  const dst = out.d;
  if (outLen === 0) return out;
  if (count === 1) {
    let pos = 0;
    for (let k = 0; k < numArgs; k++) {
      const vd = args[k].d;
      dst.set(vd, pos);
      pos += vd.length;
    }
    return out;
  }
  if (numArgs === 2) {
    const d0 = args[0].d, d1 = args[1].d;
    const w0 = args[0].s[axis] * inner;
    const w1 = args[1].s[axis] * inner;
    if (w0 <= 16 && w1 <= 16) {
      for (let i = 0, p0 = 0, p1 = 0, pos = 0; i < count; i++, p0 += w0, p1 += w1) {
        for (let j = 0; j < w0; j++) dst[pos++] = d0[p0 + j];
        for (let j = 0; j < w1; j++) dst[pos++] = d1[p1 + j];
      }
    } else {
      for (let i = 0, p0 = 0, p1 = 0, pos = 0; i < count; i++, p0 += w0, p1 += w1) {
        dst.set(d0.subarray(p0, p0 + w0), pos);
        pos += w0;
        dst.set(d1.subarray(p1, p1 + w1), pos);
        pos += w1;
      }
    }
    return out;
  }
  let pos = 0;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < numArgs; k++) {
      const v = args[k];
      const w = v.s[axis] * inner;
      const off = i * w;
      dst.set(v.d.subarray(off, off + w), pos);
      pos += w;
    }
  }
  return out;
}

function transpose2DTiled(data, dst, srcBase, dstBase, rows, cols) {
  if (rows * cols < 256) {
    for (let r = 0, di = dstBase; r < rows; r++) {
      for (let c = 0, si = srcBase + r; c < cols; c++, si += rows) dst[di++] = data[si];
    }
    return;
  }
  const TILE = 32;
  const r2 = rows * 2, r3 = rows * 3, r4 = rows * 4;
  for (let r0 = 0; r0 < rows; r0 += TILE) {
    const rEnd = r0 + TILE < rows ? r0 + TILE : rows;
    for (let c0 = 0; c0 < cols; c0 += TILE) {
      const cEnd = c0 + TILE < cols ? c0 + TILE : cols;
      const cEnd4 = cEnd - 3;
      for (let r = r0; r < rEnd; r++) {
        let di = dstBase + r * cols + c0;
        let si = srcBase + c0 * rows + r;
        let c = c0;
        for (; c < cEnd4; c += 4, di += 4, si += r4) {
          dst[di] = data[si];
          dst[di + 1] = data[si + rows];
          dst[di + 2] = data[si + r2];
          dst[di + 3] = data[si + r3];
        }
        for (; c < cEnd; c++, di++, si += rows) dst[di] = data[si];
      }
    }
  }
}

function opTranspose(a, perm, pool) {
  const shape = a.s, data = a.d, rank = perm.length, len = data.length;
  const s = new Array(rank);
  for (let i = 0; i < rank; i++) s[i] = shape[perm[i]];
  if (len === 0) return allocF32(s, 0, pool);

  let lastOrig = -1;
  let isNoop = true;
  for (let i = 0; i < rank; i++) {
    const p = perm[i];
    if (shape[p] > 1) {
      if (p < lastOrig) {
        isNoop = false;
        break;
      }
      lastOrig = p;
    }
  }
  if (isNoop) {
    if (data instanceof Float32Array) return tensor(s, data);
    const out = allocF32(s, len, pool);
    out.d.set(data);
    return out;
  }

  ensureScratch(rank);
  let st = 1;
  for (let i = rank - 1; i >= 0; i--) {
    bZs[i] = shape[i] === 1 ? 0 : st;
    st *= shape[i];
  }
  let count = 0;
  for (let i = rank - 1; i >= 0; i--) {
    const p = perm[i];
    const dim = shape[p];
    if (dim === 1) continue;
    const stride = bZs[p];
    if (count > 0) {
      const prevDim = bDims[count - 1];
      if (stride === prevDim * bXs[count - 1]) {
        bDims[count - 1] = prevDim * dim;
        continue;
      }
    }
    bDims[count] = dim;
    bXs[count] = stride;
    count++;
  }

  const out = allocF32(s, len, pool);
  const dst = out.d;

  if (count === 2) {
    const cols = bDims[0], rows = bDims[1];
    if (bXs[1] === 1 && bXs[0] === rows) {
      transpose2DTiled(data, dst, 0, 0, rows, cols);
    } else {
      const s0 = bXs[0], s1 = bXs[1];
      for (let r = 0, di = 0; r < rows; r++) {
        for (let c = 0, si = r * s1; c < cols; c++, si += s0) dst[di++] = data[si];
      }
    }
    return out;
  }

  if (count === 3) {
    const n0 = bDims[0], n1 = bDims[1], n2 = bDims[2];
    const s0 = bXs[0], s1 = bXs[1], s2 = bXs[2];
    if (s1 === 1 && s0 === n1) {
      const plane = n1 * n0;
      for (let b = 0; b < n2; b++) transpose2DTiled(data, dst, b * s2, b * plane, n1, n0);
      return out;
    }
    if (s0 === 1) {
      if (n0 >= 128) {
        for (let i2 = 0, di = 0; i2 < n2; i2++) {
          const base2 = i2 * s2;
          for (let i1 = 0; i1 < n1; i1++, di += n0) {
            const src = base2 + i1 * s1;
            dst.set(data.subarray(src, src + n0), di);
          }
        }
      } else {
        const n0End4 = n0 - 3;
        for (let i2 = 0, di = 0; i2 < n2; i2++) {
          const base2 = i2 * s2;
          for (let i1 = 0; i1 < n1; i1++, di += n0) {
            const src = base2 + i1 * s1;
            let k = 0;
            for (; k < n0End4; k += 4) {
              dst[di + k] = data[src + k];
              dst[di + k + 1] = data[src + k + 1];
              dst[di + k + 2] = data[src + k + 2];
              dst[di + k + 3] = data[src + k + 3];
            }
            for (; k < n0; k++) dst[di + k] = data[src + k];
          }
        }
      }
      return out;
    }
    for (let i2 = 0, di = 0; i2 < n2; i2++) {
      const base2 = i2 * s2;
      for (let i1 = 0; i1 < n1; i1++) {
        let si = base2 + i1 * s1;
        for (let i0 = 0; i0 < n0; i0++, si += s0) dst[di++] = data[si];
      }
    }
    return out;
  }

  for (let k = 1; k < count; k++) bCoord[k] = 0;
  const n0 = bDims[0], s0 = bXs[0];
  let di = 0, start = 0;
  for (;;) {
    if (s0 === 1) {
      for (let i = 0; i < n0; i++) dst[di + i] = data[start + i];
      di += n0;
    } else {
      for (let i = 0, si = start; i < n0; i++, si += s0) dst[di++] = data[si];
    }
    let k = 1;
    for (; k < count; k++) {
      const next = bCoord[k] + 1;
      if (next < bDims[k]) {
        bCoord[k] = next;
        start += bXs[k];
        break;
      }
      bCoord[k] = 0;
      start -= (bDims[k] - 1) * bXs[k];
    }
    if (k === count) break;
  }
  return out;
}

function opReduce(code, a, b, pool) {
  const shape = a.s, data = a.d, rank = shape.length;
  const axis = axisAt(b.d[0], rank);
  const n = shape[axis];
  let outer = 1;
  for (let k = 0; k < axis; k++) outer *= shape[k];
  let stride = 1;
  for (let k = axis + 1; k < rank; k++) stride *= shape[k];
  let s, outLen;
  if (code === 51) {
    s = shape;
    outLen = data.length;
  } else {
    s = shape.slice();
    if (code === 49) s.splice(axis, 1);
    else s[axis] = 1;
    outLen = outer * stride;
  }
  const out = allocF32(s, outLen, pool);
  const dst = out.d;
  if (stride === 1) {
    if (code === 49 || code === 50) {
      const isMean = code === 50;
      const invN = 1 / n;
      for (let i = 0, base = 0; i < outer; i++, base += n) {
        const end = base + n;
        const end4 = end - 3;
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
        let k = base;
        for (; k < end4; k += 4) {
          s0 += data[k];
          s1 += data[k + 1];
          s2 += data[k + 2];
          s3 += data[k + 3];
        }
        let sum = s0 + s1 + s2 + s3;
        for (; k < end; k++) sum += data[k];
        dst[i] = isMean ? sum * invN : sum;
      }
    } else {
      for (let i = 0, base = 0; i < outer; i++, base += n) {
        const end = base + n;
        let sum = 0;
        for (let k = base; k < end; k++) {
          sum += data[k];
          dst[k] = sum;
        }
      }
    }
    return out;
  }

  ensureReduceScratch(stride);
  if (code === 51) {
    if (n > 0) {
      for (let i = 0; i < outer; i++) {
        const srcBlock = i * n * stride;
        for (let j = 0; j < stride; j++) {
          const v = data[srcBlock + j];
          reduceScratch[j] = v;
          dst[srcBlock + j] = v;
        }
        for (let k = 1; k < n; k++) {
          const rowOff = srcBlock + k * stride;
          for (let j = 0; j < stride; j++) {
            const sum = reduceScratch[j] + data[rowOff + j];
            reduceScratch[j] = sum;
            dst[rowOff + j] = sum;
          }
        }
      }
    }
  } else if (n === 0) {
    dst.fill(code === 50 ? NaN : 0);
  } else {
    const isMean = code === 50;
    const invN = 1 / n;
    const end4 = stride - 3;
    for (let i = 0; i < outer; i++) {
      const srcBlock = i * n * stride;
      const dstOff = i * stride;
      for (let j = 0; j < stride; j++) reduceScratch[j] = data[srcBlock + j];
      for (let k = 1; k < n; k++) {
        const rowOff = srcBlock + k * stride;
        let j = 0;
        for (; j < end4; j += 4) {
          reduceScratch[j] += data[rowOff + j];
          reduceScratch[j + 1] += data[rowOff + j + 1];
          reduceScratch[j + 2] += data[rowOff + j + 2];
          reduceScratch[j + 3] += data[rowOff + j + 3];
        }
        for (; j < stride; j++) reduceScratch[j] += data[rowOff + j];
      }
      if (isMean) {
        for (let j = 0; j < stride; j++) dst[dstOff + j] = reduceScratch[j] * invN;
      } else {
        for (let j = 0; j < stride; j++) dst[dstOff + j] = reduceScratch[j];
      }
    }
  }
  return out;
}

function opResize(a, c, attr, pool) {
  const shape = a.s, data = a.d;
  const scale = c.d[2];
  const channels = shape[1];
  const n = shape[2];
  const m = Math.floor(Math.fround(n * scale));
  const out = allocF32([1, channels, m], channels * m, pool);
  const dst = out.d;
  if (m === 0 || channels === 0) return out;
  if (attr.mode === "nearest") {
    if (scale === 2 && m === n * 2) {
      for (let i = 0, srcOff = 0, dstOff = 0; i < channels; i++, srcOff += n, dstOff += m) {
        for (let k = 0, d = dstOff; k < n; k++, d += 2) {
          const v = data[srcOff + k];
          dst[d] = v;
          dst[d + 1] = v;
        }
      }
    } else {
      ensureResizeScratch(m);
      for (let j = 0; j < m; j++) resizeLeft[j] = Math.floor(j / scale);
      for (let i = 0, srcOff = 0, dstOff = 0; i < channels; i++, srcOff += n, dstOff += m) {
        for (let j = 0; j < m; j++) dst[dstOff + j] = data[srcOff + resizeLeft[j]];
      }
    }
  } else {
    ensureResizeScratch(m);
    const maxX = n - 1;
    for (let j = 0; j < m; j++) {
      let x = (j + 0.5) / scale - 0.5;
      if (x < 0) x = 0;
      else if (x > maxX) x = maxX;
      const left = Math.floor(x);
      resizeLeft[j] = left;
      resizeRight[j] = Math.ceil(x);
      resizeWeight[j] = x - left;
    }
    for (let i = 0, srcOff = 0, dstOff = 0; i < channels; i++, srcOff += n, dstOff += m) {
      for (let j = 0; j < m; j++) {
        const w = resizeWeight[j];
        dst[dstOff + j] = data[srcOff + resizeLeft[j]] * (1 - w) + data[srcOff + resizeRight[j]] * w;
      }
    }
  }
  return out;
}

function opPad(a, b, pool) {
  const shape = a.s, data = a.d, rank = shape.length;
  const n = shape[2], left = b.d[2], right = b.d[5];
  const outN = n + left + right;
  const s = shape.slice();
  s[2] = outN;
  const outer = shape[0] * shape[1];
  let stride = 1;
  for (let k = 3; k < rank; k++) stride *= shape[k];
  const out = allocF32(s, outer * outN * stride, pool);
  const dst = out.d;
  if (dst.length === 0) return out;
  if (stride === 1) {
    for (let i = 0, srcOff = 0, dstOff = 0; i < outer; i++, srcOff += n, dstOff += outN) {
      for (let k = 0; k < left; k++) dst[dstOff + k] = data[srcOff + left - k];
      dst.set(data.subarray(srcOff, srcOff + n), dstOff + left);
      const rDst = dstOff + left + n;
      for (let k = 0; k < right; k++) {
        let idx = n - 2 - k;
        if (idx < 0) idx += n;
        dst[rDst + k] = data[srcOff + idx];
      }
    }
  } else {
    const srcRow = n * stride, dstRow = outN * stride;
    for (let i = 0, srcOff = 0, dstOff = 0; i < outer; i++, srcOff += srcRow, dstOff += dstRow) {
      for (let k = 0; k < left; k++) {
        const sPos = srcOff + (left - k) * stride;
        dst.set(data.subarray(sPos, sPos + stride), dstOff + k * stride);
      }
      dst.set(data.subarray(srcOff, srcOff + srcRow), dstOff + left * stride);
      for (let k = 0; k < right; k++) {
        let idx = n - 2 - k;
        if (idx < 0) idx += n;
        const sPos = srcOff + idx * stride;
        dst.set(data.subarray(sPos, sPos + stride), dstOff + (left + n + k) * stride);
      }
    }
  }
  return out;
}

function opReshape(a, b) {
  const shape = a.s, data = a.d, bd = b.d, n = bd.length;
  const s = new Array(n);
  let prod = 1, negIdx = -1;
  for (let i = 0; i < n; i++) {
    const v = bd[i];
    const dim = v === 0 ? shape[i] : v;
    s[i] = dim;
    if (dim === -1) negIdx = i;
    else prod *= dim;
  }
  if (negIdx >= 0) s[negIdx] = data.length / prod;
  return tensor(s, data);
}

function opNonZero(a, pool) {
  const shape = a.s, data = a.d, rank = shape.length, len = data.length;
  const ix = [];
  for (let i = 0; i < len; i++) if (data[i]) ix.push(i);
  const count = ix.length;
  const out = allocF32([rank, count], rank * count, pool);
  const dst = out.d;
  if (count === 0) return out;
  if (rank === 1) {
    for (let k = 0; k < count; k++) dst[k] = ix[k];
  } else if (rank === 2) {
    const cols = shape[1];
    for (let k = 0; k < count; k++) {
      const idx = ix[k];
      const r = (idx / cols) | 0;
      dst[k] = r;
      dst[count + k] = idx - r * cols;
    }
  } else {
    let step = 1;
    for (let j = rank - 1; j >= 0; j--) {
      const dim = shape[j], rowOff = j * count;
      if (step === 1) {
        for (let k = 0; k < count; k++) dst[rowOff + k] = ix[k] % dim;
      } else {
        for (let k = 0; k < count; k++) dst[rowOff + k] = Math.floor(ix[k] / step) % dim;
      }
      step *= dim;
    }
  }
  return out;
}

function opScatterND(a, b, c, pool) {
  const shape = a.s, data = a.d;
  const out = data instanceof Float32Array ? allocF32(shape, data.length, pool) : tensor(shape, data.slice());
  const dst = out.d;
  if (data instanceof Float32Array) dst.set(data);
  const cols = shape[1], bd = b.d, cd = c.d, len = cd.length;
  for (let i = 0; i < len; i++) dst[bd[i * 2] * cols + bd[i * 2 + 1]] = cd[i];
  return out;
}

function normalizeInPlace(data, width, scale, bias, eps) {
  const sd = scale.d, bd = bias.d, len = data.length;
  const wEnd4 = width - 3;
  for (let i = 0; i < len; i += width) {
    const end = i + width, end4 = end - 3;
    let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
    let k = i;
    for (; k < end4; k += 4) {
      m0 += data[k];
      m1 += data[k + 1];
      m2 += data[k + 2];
      m3 += data[k + 3];
    }
    let mean = m0 + m1 + m2 + m3;
    for (; k < end; k++) mean += data[k];
    mean /= width;
    let v0 = 0, v1 = 0, v2 = 0, v3 = 0;
    k = i;
    for (; k < end4; k += 4) {
      const d0 = data[k] - mean, d1 = data[k + 1] - mean, d2 = data[k + 2] - mean, d3 = data[k + 3] - mean;
      v0 += d0 * d0;
      v1 += d1 * d1;
      v2 += d2 * d2;
      v3 += d3 * d3;
    }
    let variance = v0 + v1 + v2 + v3;
    for (; k < end; k++) {
      const diff = data[k] - mean;
      variance += diff * diff;
    }
    const inv = 1 / Math.sqrt(variance / width + eps);
    let j = 0;
    for (; j < wEnd4; j += 4) {
      const p = i + j;
      data[p] = (data[p] - mean) * inv * sd[j] + bd[j];
      data[p + 1] = (data[p + 1] - mean) * inv * sd[j + 1] + bd[j + 1];
      data[p + 2] = (data[p + 2] - mean) * inv * sd[j + 2] + bd[j + 2];
      data[p + 3] = (data[p + 3] - mean) * inv * sd[j + 3] + bd[j + 3];
    }
    for (; j < width; j++) data[i + j] = (data[i + j] - mean) * inv * sd[j] + bd[j];
  }
}

function normalize(a, scale, bias, eps, pool) {
  const width = a.s[a.s.length - 1];
  const ad = a.d, sd = scale.d, bd = bias.d, len = ad.length;
  const out = allocF32(a.s, len, pool), dst = out.d;
  const wEnd4 = width - 3;
  for (let i = 0; i < len; i += width) {
    const end = i + width, end4 = end - 3;
    let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
    let k = i;
    for (; k < end4; k += 4) {
      m0 += ad[k];
      m1 += ad[k + 1];
      m2 += ad[k + 2];
      m3 += ad[k + 3];
    }
    let mean = m0 + m1 + m2 + m3;
    for (; k < end; k++) mean += ad[k];
    mean /= width;
    let v0 = 0, v1 = 0, v2 = 0, v3 = 0;
    k = i;
    for (; k < end4; k += 4) {
      const d0 = ad[k] - mean, d1 = ad[k + 1] - mean, d2 = ad[k + 2] - mean, d3 = ad[k + 3] - mean;
      v0 += d0 * d0;
      v1 += d1 * d1;
      v2 += d2 * d2;
      v3 += d3 * d3;
    }
    let variance = v0 + v1 + v2 + v3;
    for (; k < end; k++) {
      const diff = ad[k] - mean;
      variance += diff * diff;
    }
    const inv = 1 / Math.sqrt(variance / width + eps);
    let j = 0;
    for (; j < wEnd4; j += 4) {
      const p = i + j;
      dst[p] = (ad[p] - mean) * inv * sd[j] + bd[j];
      dst[p + 1] = (ad[p + 1] - mean) * inv * sd[j + 1] + bd[j + 1];
      dst[p + 2] = (ad[p + 2] - mean) * inv * sd[j + 2] + bd[j + 2];
      dst[p + 3] = (ad[p + 3] - mean) * inv * sd[j + 3] + bd[j + 3];
    }
    for (; j < width; j++) dst[i + j] = (ad[i + j] - mean) * inv * sd[j] + bd[j];
  }
  return out;
}

function skipLayerNorm(a, b, scale, bias, eps, pool) {
  const as = a.s, bs = b.s, ad = a.d, bd = b.d;
  const sd = scale.d, biasd = bias.d;
  const width = as[as.length - 1];
  const wEnd4 = width - 3;
  if (sameShape(as, bs)) {
    const len = ad.length;
    const out = allocF32(as, len, pool), dst = out.d;
    for (let i = 0; i < len; i += width) {
      const end = i + width, end4 = end - 3;
      let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
      let k = i;
      for (; k < end4; k += 4) {
        const s0 = ad[k] + bd[k], s1 = ad[k + 1] + bd[k + 1];
        const s2 = ad[k + 2] + bd[k + 2], s3 = ad[k + 3] + bd[k + 3];
        dst[k] = s0;
        dst[k + 1] = s1;
        dst[k + 2] = s2;
        dst[k + 3] = s3;
        m0 += s0;
        m1 += s1;
        m2 += s2;
        m3 += s3;
      }
      let mean = m0 + m1 + m2 + m3;
      for (; k < end; k++) {
        const s = ad[k] + bd[k];
        dst[k] = s;
        mean += s;
      }
      mean /= width;
      let v0 = 0, v1 = 0, v2 = 0, v3 = 0;
      k = i;
      for (; k < end4; k += 4) {
        const d0 = dst[k] - mean, d1 = dst[k + 1] - mean, d2 = dst[k + 2] - mean, d3 = dst[k + 3] - mean;
        v0 += d0 * d0;
        v1 += d1 * d1;
        v2 += d2 * d2;
        v3 += d3 * d3;
      }
      let variance = v0 + v1 + v2 + v3;
      for (; k < end; k++) {
        const diff = dst[k] - mean;
        variance += diff * diff;
      }
      const inv = 1 / Math.sqrt(variance / width + eps);
      let j = 0;
      for (; j < wEnd4; j += 4) {
        const p = i + j;
        dst[p] = (dst[p] - mean) * inv * sd[j] + biasd[j];
        dst[p + 1] = (dst[p + 1] - mean) * inv * sd[j + 1] + biasd[j + 1];
        dst[p + 2] = (dst[p + 2] - mean) * inv * sd[j + 2] + biasd[j + 2];
        dst[p + 3] = (dst[p + 3] - mean) * inv * sd[j + 3] + biasd[j + 3];
      }
      for (; j < width; j++) dst[i + j] = (dst[i + j] - mean) * inv * sd[j] + biasd[j];
    }
    return out;
  }
  if (bd.length === width && bs.length <= as.length && bs[bs.length - 1] === width) {
    const len = ad.length;
    const out = allocF32(as, len, pool), dst = out.d;
    for (let i = 0; i < len; i += width) {
      let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
      let j = 0;
      for (; j < wEnd4; j += 4) {
        const p = i + j;
        const s0 = ad[p] + bd[j], s1 = ad[p + 1] + bd[j + 1];
        const s2 = ad[p + 2] + bd[j + 2], s3 = ad[p + 3] + bd[j + 3];
        dst[p] = s0;
        dst[p + 1] = s1;
        dst[p + 2] = s2;
        dst[p + 3] = s3;
        m0 += s0;
        m1 += s1;
        m2 += s2;
        m3 += s3;
      }
      let mean = m0 + m1 + m2 + m3;
      for (; j < width; j++) {
        const s = ad[i + j] + bd[j];
        dst[i + j] = s;
        mean += s;
      }
      mean /= width;
      let v0 = 0, v1 = 0, v2 = 0, v3 = 0;
      const end = i + width, end4 = end - 3;
      let k = i;
      for (; k < end4; k += 4) {
        const d0 = dst[k] - mean, d1 = dst[k + 1] - mean, d2 = dst[k + 2] - mean, d3 = dst[k + 3] - mean;
        v0 += d0 * d0;
        v1 += d1 * d1;
        v2 += d2 * d2;
        v3 += d3 * d3;
      }
      let variance = v0 + v1 + v2 + v3;
      for (; k < end; k++) {
        const diff = dst[k] - mean;
        variance += diff * diff;
      }
      const inv = 1 / Math.sqrt(variance / width + eps);
      j = 0;
      for (; j < wEnd4; j += 4) {
        const p = i + j;
        dst[p] = (dst[p] - mean) * inv * sd[j] + biasd[j];
        dst[p + 1] = (dst[p + 1] - mean) * inv * sd[j + 1] + biasd[j + 1];
        dst[p + 2] = (dst[p + 2] - mean) * inv * sd[j + 2] + biasd[j + 2];
        dst[p + 3] = (dst[p + 3] - mean) * inv * sd[j + 3] + biasd[j + 3];
      }
      for (; j < width; j++) dst[i + j] = (dst[i + j] - mean) * inv * sd[j] + biasd[j];
    }
    return out;
  }
  const out = runBroadcast(a, b, 1, pool);
  normalizeInPlace(out.d, out.s[out.s.length - 1], scale, bias, eps);
  return out;
}

function runCode(code, op, a, b, c, d, args, attr, pool) {
  if (code >= 1 && code <= 11) return runBroadcast(a, b, code, pool);
  switch (code) {
    case 12: return opAtan(a, pool);
    case 13: return opExp(a, pool);
    case 14: return opSqrt(a, pool);
    case 15: return opTanh(a, pool);
    case 16: return opSin(a, pool);
    case 17: return opCos(a, pool);
    case 18: return opFloor(a, pool);
    case 19: return opRound(a, pool);
    case 20: return opSigmoid(a, pool);
    case 21: return multiply(a, b, false);
    case 22: return multiply(a, b, true);
    case 23: return multiply(a, b, false, c.d[0]);
    case 24:
    case 25: return conv(args, attr, pool?.conv);
    case 26: return upsample(args, attr);
    case 27: return spectrum(args);
    case 28: return [recurrent(args)];
    case 29: return opDequantize(a, b, c, pool);
    case 30: return opDynamicQuantize(a, pool);
    case 31: return normalize(a, b, c, attr.epsilon, pool);
    case 32: return skipLayerNorm(a, b, c, d, attr.epsilon, pool);
    case 33: return opClip(a, b, pool);
    case 34: return opCast(a, attr, pool);
    case 35: return opLeakyRelu(a, attr, pool);
    case 36: {
      const shape = a.s, n = shape.length, out = allocF32([n], n, pool), dst = out.d;
      for (let i = 0; i < n; i++) dst[i] = shape[i];
      return out;
    }
    case 37: {
      const data = a.d, n = data.length, s = new Array(n);
      let len = 1;
      for (let i = 0; i < n; i++) {
        const dim = data[i];
        s[i] = dim;
        len *= dim;
      }
      const out = allocF32(s, len, pool);
      out.d.fill(attr.value);
      return out;
    }
    case 38: {
      const start = a.d[0], delta = c.d[0];
      const n = Math.ceil((b.d[0] - start) / delta);
      const out = allocF32([n], n, pool), dst = out.d;
      for (let i = 0; i < n; i++) dst[i] = start + i * delta;
      return out;
    }
    case 39: return runWhere(a, b, c, pool);
    case 40: return runExpand(a, b, pool);
    case 41: return opGather(a, attr.axis, b.d, b.s, pool);
    case 42: return opSlice(a, b, c, d, pool);
    case 43: return opSplit(a, b, attr, pool);
    case 44: return opConcat(args, attr, pool);
    case 45: return opReshape(a, b);
    case 46: {
      const s = a.s.slice(), axes = b.d;
      for (let i = 0; i < axes.length; i++) s.splice(axisAt(axes[i], s.length + 1), 0, 1);
      return tensor(s, a.d);
    }
    case 47: {
      const s = a.s.slice();
      s.splice(b.d[0], 1);
      return tensor(s, a.d);
    }
    case 48: return opTranspose(a, attr.perm, pool);
    case 49:
    case 50:
    case 51: return opReduce(code, a, b, pool);
    case 52: return opSoftmax(a, pool);
    case 53: return opResize(a, c, attr, pool);
    case 54: return opPad(a, b, pool);
    case 55: return opNonZero(a, pool);
    case 56: return opScatterND(a, b, c, pool);
    default:
      throw Object.assign(Error("Unknown Kokoro operation " + op), { code: "not_supported" });
  }
}

const planCache = new WeakMap();

function compileGraph(graph) {
  const { initial, nodes, last } = graph;
  const cached = planCache.get(graph);
  if (
    cached !== undefined &&
    cached.nodeCount === nodes.length &&
    cached.initSize === initial.size &&
    cached.lastSize === last.size
  ) {
    return cached;
  }

  const nameToSlot = new Map();
  let numSlots = 0;
  const slotOf = (name) => {
    let id = nameToSlot.get(name);
    if (id === undefined) {
      id = numSlots++;
      nameToSlot.set(name, id);
    }
    return id;
  };

  const inputIdsSlot = slotOf("input_ids");
  const styleSlot = slotOf("style");
  const speedSlot = slotOf("speed");
  const waveformSlot = slotOf("waveform");

  for (const key of initial.keys()) slotOf(key);

  const nodeCount = nodes.length;
  const compiled = new Array(nodeCount);
  const seenDead = new Set();
  for (let i = 0; i < nodeCount; i++) {
    const { op, attrs, inputs, outputs } = nodes[i];
    const code = OP_CODE[op] || 0;
    const inLen = inputs.length;
    const inSlots = new Int32Array(inLen);
    seenDead.clear();
    const deadList = [];
    for (let k = 0; k < inLen; k++) {
      const key = inputs[k];
      const s = slotOf(key);
      inSlots[k] = s;
      if (last.get(key) === i && !seenDead.has(s)) {
        seenDead.add(s);
        deadList.push(s);
      }
    }
    const outLen = outputs.length;
    const outSlots = new Int32Array(outLen);
    for (let k = 0; k < outLen; k++) outSlots[k] = slotOf(outputs[k]);
    const needsArgs = code === 24 || code === 25 || code === 26 || code === 27 || code === 28 || code === 44;
    const multiOut = code === 28 || code === 30 || code === 43;
    compiled[i] = {
      op,
      code,
      attrs,
      inSlots,
      outSlots,
      deadSlots: Int32Array.from(deadList),
      needsArgs,
      multiOut,
    };
  }

  const plan = {
    nodeCount,
    initSize: initial.size,
    lastSize: last.size,
    numSlots,
    nameToSlot,
    inputIdsSlot,
    styleSlot,
    speedSlot,
    waveformSlot,
    compiled,
  };
  planCache.set(graph, plan);
  return plan;
}

function setSlotPooled(slots, slot, t, owned, externalBuffers, styleBuf, pool) {
  const prev = slots[slot];
  if (prev === t) return;
  slots[slot] = t;
  const d = t.d;
  const buf = d.buffer;
  const entry = owned.get(buf);
  if (entry !== undefined) {
    entry.count++;
  } else if (
    !externalBuffers.has(buf) &&
    buf !== styleBuf &&
    d.byteOffset === 0 &&
    d.byteLength === buf.byteLength &&
    (d instanceof Float32Array || d instanceof Uint8Array)
  ) {
    owned.set(buf, { count: 1, view: d });
  }
  if (prev !== undefined) {
    const prevBuf = prev.d.buffer;
    const prevEntry = owned.get(prevBuf);
    if (prevEntry !== undefined && --prevEntry.count === 0) {
      owned.delete(prevBuf);
      releaseBuffer(pool, prevEntry.view);
    }
  }
}

export function synthesize(graph, ids, style, inspect) {
  return evaluateGraph(graph, ids, style, inspect, false).next().value;
}

// Only the UI-thread adapter yields. Scratch arrays are used inside one
// synchronous node at a time and no tensor references borrow them.
export async function synthesizeInPage(graph, ids, style, inspect, signal) {
  const steps = evaluateGraph(graph, ids, style, inspect, true);
  // Yield between slices without paying the nested timer delay each time.
  // A channel belongs to one render so cancellation cannot wake a later job.
  let channel;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = steps.next();
      if (step.done) return step.value;
      if (step.value) {
        await step.value; // A progressive model is waiting for the next verified tensor.
        continue;
      }
      await new Promise(resolve => {
        if (typeof MessageChannel === "undefined") return setTimeout(resolve, 0);
        channel ??= new MessageChannel();
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(null);
      });
    }
  } finally {
    channel?.port1.close();
    channel?.port2.close();
  }
}

function* evaluateGraph(graph, ids, style, inspect, cooperative) {
  const plan = compileGraph(graph);
  const slots = new Array(plan.numSlots);
  const canPool = !inspect || (inspect.length > 0 && inspect.length <= 2);
  const pool = canPool ? { f32: new Map(), u8: new Map() } : null;
  // During the trial, reuse dead activation buffers for the large generator
  // convolutions too. External weights and live aliases never enter the pool.
  if (pool && graph.weightGates) pool.conv = pool.f32;
  const owned = canPool ? new Map() : null;
  const externalBuffers = canPool ? new Set() : null;
  const styleBuf = style?.buffer;

  const nameToSlot = plan.nameToSlot;
  for (const [key, val] of graph.initial) {
    const s = nameToSlot.get(key);
    if (s !== undefined) slots[s] = val;
    if (canPool && val?.d?.buffer) externalBuffers.add(val.d.buffer);
  }

  const inputIdsTensor = tensor([1, ids.length], Float32Array.from(ids));
  const styleTensor = tensor([1, 256], style);
  const speedTensor = tensor([1], Float32Array.of(1));
  slots[plan.inputIdsSlot] = inputIdsTensor;
  slots[plan.styleSlot] = styleTensor;
  slots[plan.speedSlot] = speedTensor;
  if (canPool) {
    owned.set(inputIdsTensor.d.buffer, { count: 1, view: inputIdsTensor.d });
    owned.set(speedTensor.d.buffer, { count: 1, view: speedTensor.d });
  }

  const compiled = plan.compiled;
  const nodeCount = plan.nodeCount;
  const hasInspect = typeof inspect === "function";
  const needInspectArgs = hasInspect && (inspect.length === 0 || inspect.length >= 4);

  let deadline = cooperative ? performance.now() + 16 : 0;
  for (let i = 0; i < nodeCount; i++) {
    if (cooperative && performance.now() >= deadline) {
      yield;
      deadline = performance.now() + 16;
    }
    if (graph.weightGates?.[i]) yield graph.weightGates[i]();
    const node = compiled[i];
    const inSlots = node.inSlots;
    const inLen = inSlots.length;
    const a = inLen > 0 ? slots[inSlots[0]] : undefined;
    const b = inLen > 1 ? slots[inSlots[1]] : undefined;
    const c = inLen > 2 ? slots[inSlots[2]] : undefined;
    const d = inLen > 3 ? slots[inSlots[3]] : undefined;
    let args = null;
    if (node.needsArgs || needInspectArgs) {
      args = new Array(inLen);
      for (let k = 0; k < inLen; k++) args[k] = slots[inSlots[k]];
    }
    try {
      const result = runCode(node.code, node.op, a, b, c, d, args, node.attrs, pool);
      const outSlots = node.outSlots;
      if (node.multiOut) {
        if (hasInspect) inspect(i, node.op, result[0], args);
        for (let j = 0; j < outSlots.length; j++) {
          const t = result[j];
          if (t) {
            if (canPool) setSlotPooled(slots, outSlots[j], t, owned, externalBuffers, styleBuf, pool);
            else slots[outSlots[j]] = t;
          }
        }
      } else {
        if (hasInspect) inspect(i, node.op, result, args);
        if (outSlots.length > 0 && result) {
          if (canPool) setSlotPooled(slots, outSlots[0], result, owned, externalBuffers, styleBuf, pool);
          else slots[outSlots[0]] = result;
        }
      }
      const deadSlots = node.deadSlots;
      for (let k = 0; k < deadSlots.length; k++) {
        const ds = deadSlots[k];
        const old = slots[ds];
        if (old !== undefined) {
          slots[ds] = undefined;
          if (canPool) {
            const buf = old.d.buffer;
            const entry = owned.get(buf);
            if (entry !== undefined && --entry.count === 0) {
              owned.delete(buf);
              releaseBuffer(pool, entry.view);
            }
          }
        }
      }
    } catch (error) {
      if (args === null) {
        args = new Array(inLen);
        for (let k = 0; k < inLen; k++) args[k] = slots[inSlots[k]];
      }
      // Keep the kernel error as the cause, and its telemetry reason if it has one.
      const wrapped = Error(
        "Kokoro node " + i + " " + node.op + " " + args.map((x) => x?.s.join("x")) + ": " + error.message,
        { cause: error },
      );
      if (typeof error?.code === "string") wrapped.code = error.code;
      throw wrapped;
    }
  }
  const waveform = slots[plan.waveformSlot].d;
  // WebKit can defer collecting large typed arrays across many sentences.
  // Only discard scratch buffers whose last graph consumer has finished.
  if (cooperative && pool && ArrayBuffer.prototype.transfer) {
    for (const buckets of [pool.f32, pool.u8]) {
      for (const views of buckets.values()) {
        for (const view of views) {
          if (view.byteLength >= 65536 && view.buffer !== waveform.buffer) view.buffer.transfer(0);
        }
      }
    }
  }
  return waveform;
}

// Shared with the Moonshine runner (src/tools/moonshine-js/graph.js), which
// reuses these kernels for the ops whose ONNX semantics they already cover.
export { runCode, OP_CODE };
