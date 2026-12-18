import test from "node:test";
import assert from "node:assert/strict";
import {
  product,
  tensor,
  multiply,
  recurrent,
  conv,
  upsample,
  spectrum,
} from "../src/tools/kokoro-js/kernels.js";

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const makeF32 = (n, seed, scale = 1) => {
  const r = rng(seed),
    d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = (r() * 2 - 1) * scale;
  return d;
};
const makeU8 = (n, seed) => {
  const r = rng(seed),
    d = new Uint8Array(n);
  for (let i = 0; i < n; i++) d[i] = (r() * 256) | 0;
  return d;
};
const makeI8 = (n, seed) => {
  const r = rng(seed),
    d = new Int8Array(n);
  for (let i = 0; i < n; i++) d[i] = ((r() * 256) | 0) - 128;
  return d;
};

function refMultiply(a, b, transposed, zero = 0) {
  const m = a.s.at(transposed ? -1 : -2),
    k = b.s.at(-2),
    n = b.s.at(-1);
  const batches = m === 0 || k === 0 ? 0 : a.d.length / (m * k);
  const out = tensor([...a.s.slice(0, -2), m, n]);
  for (let batch = 0; batch < batches; batch++) {
    for (let i = 0; i < m; i++) {
      const row = (batch * m + i) * n;
      for (let p = 0; p < k; p++) {
        const v = a.d[batch * m * k + (transposed ? p * m + i : i * k + p)] - zero;
        const offset = ((batch * k * n) % b.d.length) + p * n;
        for (let j = 0; j < n; j++) out.d[row + j] += v * b.d[offset + j];
      }
    }
  }
  return out;
}

function refRecurrent([a, w, r, b, , , , , ws, wz, rs, rz]) {
  const [length, , width] = a.s,
    h = 256,
    gates = 4 * h;
  const out = tensor([length, 2, 1, h]);
  const sigmoid = (x) => 1 / (1 + Math.exp(-x));
  for (let dir = 0; dir < 2; dir++) {
    const state = new Float32Array(h),
      cell = new Float32Array(h),
      z = new Float32Array(gates);
    for (let step = 0; step < length; step++) {
      const i = dir ? length - 1 - step : step;
      for (let j = 0; j < gates; j++)
        z[j] = b.d[dir * 2 * gates + j] + b.d[(dir * 2 + 1) * gates + j];
      for (let p = 0; p < width + h; p++) {
        const input = p < width,
          weights = input ? w.d : r.d;
        const offset = (input ? dir * width + p : dir * h + p - width) * gates;
        const v = input ? a.d[i * width + p] * ws.d[dir] : state[p - width] * rs.d[dir];
        const zero = input ? wz.d[dir] : rz.d[dir];
        for (let j = 0; j < gates; j++) z[j] += v * (weights[offset + j] - zero);
      }
      for (let j = 0; j < h; j++) {
        cell[j] = sigmoid(z[j + 2 * h]) * cell[j] + sigmoid(z[j]) * Math.tanh(z[j + 3 * h]);
        out.d[(i * 2 + dir) * h + j] = state[j] = sigmoid(z[j + h]) * Math.tanh(cell[j]);
      }
    }
  }
  return out;
}

function refConv([a, w, b, c], attr) {
  const [, channels, time] = a.s,
    [filters, , kernel] = w.s;
  const stride = attr.strides[0],
    dilation = attr.dilations[0],
    pad = attr.pads[0];
  const length = Math.floor((time + 2 * pad - dilation * (kernel - 1) - 1) / stride) + 1;
  const out = tensor([1, filters, length]);
  const az = c ? b.d[0] : 0,
    wz = c ? c.d[0] : 0;
  for (let f = 0; f < filters; f++) {
    const row = f * length;
    if (!c) out.d.fill(b.d[f], row, row + length);
    for (let p = 0; p < channels * kernel; p++) {
      const val = w.d[f * channels * kernel + p] - wz;
      if (val === 0) continue;
      const offset = (p % kernel) * dilation - pad;
      const end = Math.min(length, Math.ceil((time - offset) / stride));
      let j = Math.max(0, Math.ceil(-offset / stride));
      let u = Math.floor(p / kernel) * time + offset + j * stride;
      for (; j < end; j++, u += stride) out.d[row + j] += val * (a.d[u] - az);
    }
  }
  return out;
}

function refUpsample([a, w, b], attr) {
  const [, channels, time] = a.s,
    [, count, kernel] = w.s;
  const stride = attr.strides[0],
    pad = attr.pads[0],
    groups = attr.group;
  const length = (time - 1) * stride - 2 * pad + kernel + (attr.output_padding?.[0] || 0);
  const out = tensor([1, count * groups, length]);
  for (let f = 0; f < count * groups; f++) {
    const row = f * length;
    if (b) out.d.fill(b.d[f], row, row + length);
    for (let p = 0; p < channels / groups; p++) {
      const ch = groups === 1 ? p : f;
      for (let k = 0; k < kernel; k++) {
        const v = w.d[(ch * count + (f % count)) * kernel + k];
        for (let i = 0, j = k - pad; i < time; i++, j += stride)
          if (j >= 0 && j < length) out.d[row + j] += v * a.d[ch * time + i];
      }
    }
  }
  return out;
}

function refSpectrum([a, step, win, size]) {
  const n = size.d[0],
    bins = n / 2 + 1,
    frames = Math.floor((a.d.length - n) / step.d[0]) + 1;
  const out = tensor([1, frames, bins, 2]);
  for (let f = 0; f < bins; f++)
    for (let k = 0; k < n; k++) {
      const phase = (2 * Math.PI * f * k) / n;
      const re = Math.cos(phase) * win.d[k],
        im = -Math.sin(phase) * win.d[k];
      for (let j = 0; j < frames; j++) {
        const v = a.d[j * step.d[0] + k],
          dest = (j * bins + f) * 2;
        out.d[dest] += v * re;
        out.d[dest + 1] += v * im;
      }
    }
  return out;
}

function assertClose(actual, expected, tol, label) {
  assert.deepEqual(actual.s, expected.s, `${label}: shape mismatch`);
  assert.equal(actual.d.length, expected.d.length, `${label}: length mismatch`);
  let maxDiff = 0;
  for (let i = 0; i < expected.d.length; i++) {
    const d = Math.abs(actual.d[i] - expected.d[i]);
    if (Number.isNaN(d) || d > maxDiff) maxDiff = d;
  }
  assert.ok(maxDiff <= tol, `${label}: maxDiff ${maxDiff} > tol ${tol}`);
}

test("product and tensor preserve shape validation and typed-array support", () => {
  assert.equal(product([]), 1);
  assert.equal(product([2, 3, 5]), 30);
  assert.equal(product(Float32Array.of(3, 4)), 12);
  const t = tensor([2, 3]);
  assert.deepEqual(t.s, [2, 3]);
  assert.equal(t.d.length, 6);
  assert.throws(() => tensor([-1, 2]));
  assert.throws(() => tensor([2, 3], new Float32Array(5)));
});

test("multiply matches reference across int8, float32, transposed, batched, and tail shapes", () => {
  // Exact integer MatMulInteger covering m%3, n%4, and multi-block k > 256
  for (const [m, k, n, zero] of [
    [1, 17, 13, 120],
    [2, 5, 3, 0],
    [3, 257, 67, 128],
    [5, 260, 7, 111],
    [7, 19, 65, 200],
    [13, 300, 129, 97],
  ]) {
    const a = { s: [1, m, k], d: makeU8(m * k, m * 31 + k) };
    const b = { s: [k, n], d: makeI8(k * n, k * 17 + n) };
    assertClose(multiply(a, b, false, zero), refMultiply(a, b, false, zero), 0, `i8 ${m}x${k}x${n}`);
  }
  // Batched broadcast weights and matching batched weights (float32)
  const aBcast = { s: [4, 7, 19], d: makeF32(4 * 7 * 19, 101, 0.5) };
  const bBcast = { s: [19, 11], d: makeF32(19 * 11, 102, 0.5) };
  assertClose(multiply(aBcast, bBcast, false, 0), refMultiply(aBcast, bBcast, false, 0), 1e-4, "f32 bcast");

  const aBatch = { s: [1, 3, 11, 70], d: makeF32(3 * 11 * 70, 103, 0.5) };
  const bBatch = { s: [1, 3, 70, 17], d: makeF32(3 * 70 * 17, 104, 0.5) };
  assertClose(multiply(aBatch, bBatch, false, 0), refMultiply(aBatch, bBatch, false, 0), 1e-4, "f32 batched");

  // Transposed (FusedMatMul) including m < 4 and multi-batch
  for (const [batches, k, m, n, zero] of [
    [1, 15, 2, 9, 0],
    [1, 270, 7, 69, 0],
    [3, 33, 11, 13, 0.25],
  ]) {
    const a = { s: [batches, k, m], d: makeF32(batches * k * m, k * 7 + m, 0.5) };
    const b = { s: [batches, k, n], d: makeF32(batches * k * n, k * 13 + n, 0.5) };
    assertClose(multiply(a, b, true, zero), refMultiply(a, b, true, zero), 1e-4, `trans ${batches}x${k}x${m}x${n}`);
  }
  // Zero-size edge case
  assert.deepEqual(multiply({ s: [1, 0, 4], d: new Float32Array(0) }, { s: [4, 3], d: new Float32Array(12) }, false).s, [1, 0, 3]);
});

test("recurrent matches reference bidirectional LSTM across lengths and widths", () => {
  for (const [length, width] of [
    [1, 7],
    [2, 13],
    [3, 64],
    [5, 257],
    [11, 300],
  ]) {
    const args = [
      { s: [length, 1, width], d: makeF32(length * width, length * 19 + width, 0.4) },
      { s: [2, width, 1024], d: makeU8(2 * width * 1024, length * 23 + width) },
      { s: [2, 256, 1024], d: makeU8(2 * 256 * 1024, length * 29 + width) },
      { s: [2, 2048], d: makeF32(2 * 2048, length * 31 + width, 0.2) },
      undefined,
      undefined,
      undefined,
      undefined,
      { s: [2], d: Float32Array.of(0.002, 0.0025) },
      { s: [2], d: Float32Array.of(128, 125) },
      { s: [2], d: Float32Array.of(0.003, 0.0027) },
      { s: [2], d: Float32Array.of(126, 130) },
    ];
    assertClose(recurrent(args), refRecurrent(args), 1e-4, `recurrent ${length}x${width}`);
  }
});

test("conv matches reference for ConvInteger (exact) and Conv (float32) across strides, dilations, pads, and tails", () => {
  const intCases = [
    [1, 3, 1, 1, 1, 1, 1],
    [7, 11, 5, 3, 1, 1, 1],
    [5, 67, 100, 1, 1, 1, 0],
    [13, 73, 40, 7, 1, 3, 9],
    [7, 41, 19, 3, 2, 1, 1],
    [5, 35, 11, 5, 3, 2, 4],
    [3, 10, 2, 300, 1, 1, 150], // fallback kernel > GEMM_KC
  ];
  for (const [filters, time, channels, kernel, stride, dilation, pad] of intCases) {
    const args = [
      { s: [1, channels, time], d: makeU8(channels * time, filters * 13 + time + kernel) },
      { s: [filters, channels, kernel], d: makeU8(filters * channels * kernel, channels * 17 + kernel) },
      { s: [], d: Uint8Array.of(123) },
      { s: [], d: Uint8Array.of(129) },
    ];
    const attr = { strides: [stride], dilations: [dilation], pads: [pad, pad] };
    assertClose(conv(args, attr), refConv(args, attr), 0, `conv_i8 f=${filters} t=${time} c=${channels} k=${kernel} s=${stride} d=${dilation}`);
  }
  const f32Cases = [
    [7, 71, 23, 1, 1, 1, 0],
    [11, 69, 45, 7, 1, 2, 6],
    [5, 37, 17, 3, 2, 1, 1],
  ];
  for (const [filters, time, channels, kernel, stride, dilation, pad] of f32Cases) {
    const args = [
      { s: [1, channels, time], d: makeF32(channels * time, filters * 7 + time, 0.5) },
      { s: [filters, channels, kernel], d: makeF32(filters * channels * kernel, channels * 11 + kernel, 0.2) },
      { s: [filters], d: makeF32(filters, filters * 3, 0.1) },
    ];
    const attr = { strides: [stride], dilations: [dilation], pads: [pad, pad] };
    assertClose(conv(args, attr), refConv(args, attr), 1e-4, `conv_f32 f=${filters} t=${time} c=${channels} k=${kernel} s=${stride}`);
  }
});

test("upsample matches reference for standard, depthwise, biased/unbiased, and edge-padded shapes", () => {
  const cases = [
    { channels: 2, count: 5, time: 9, kernel: 7, stride: 3, pad: 2, group: 1, bias: true, op: 0 },
    { channels: 17, count: 13, time: 19, kernel: 20, stride: 10, pad: 5, group: 1, bias: true, op: 0 },
    { channels: 270, count: 7, time: 67, kernel: 12, stride: 6, pad: 3, group: 1, bias: false, op: 0 },
    { channels: 11, count: 3, time: 5, kernel: 4, stride: 2, pad: 3, group: 1, bias: true, op: 1 },
    { channels: 19, count: 1, time: 23, kernel: 3, stride: 2, pad: 1, group: 19, bias: true, op: 1 },
    { channels: 7, count: 1, time: 13, kernel: 5, stride: 2, pad: 2, group: 7, bias: false, op: 0 },
  ];
  for (const c of cases) {
    const args = [
      { s: [1, c.channels, c.time], d: makeF32(c.channels * c.time, c.channels * 17 + c.time, 0.5) },
      { s: [c.channels, c.count, c.kernel], d: makeF32(c.channels * c.count * c.kernel, c.kernel * 23 + c.count, 0.2) },
      c.bias ? { s: [c.count * c.group], d: makeF32(c.count * c.group, c.count * 31, 0.1) } : undefined,
    ];
    const attr = {
      strides: [c.stride],
      pads: [c.pad, c.pad],
      group: c.group,
      ...(c.op ? { output_padding: [c.op] } : {}),
    };
    assertClose(upsample(args, attr), refUpsample(args, attr), 1e-4, `upsample c=${c.channels} cnt=${c.count} g=${c.group}`);
  }
});

test("spectrum matches reference across Kokoro n=20, power-of-2, even, and changing asymmetric windows", () => {
  for (const n of [2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 64, 128, 256]) {
    const sig = makeF32(n * 4 + 9, n * 37);
    const winA = makeF32(n, n * 41); // asymmetric window 1
    const winB = makeF32(n, n * 43); // distinct asymmetric window 2 for same n
    const hop = Math.max(1, (n >> 2) + 1);
    for (const [tag, win] of [["A", winA], ["B", winB]]) {
      const args = [
        { s: [1, sig.length], d: sig },
        { s: [], d: Float32Array.of(hop) },
        { s: [n], d: win },
        { s: [], d: Float32Array.of(n) },
      ];
      assertClose(spectrum(args), refSpectrum(args), 1e-4, `spectrum n=${n} ${tag}`);
    }
  }
  // Exact 0 frames edge case (signal shorter than n by less than hop)
  const empty = spectrum([
    { s: [1, 19], d: new Float32Array(19) },
    { s: [], d: Float32Array.of(5) },
    { s: [20], d: new Float32Array(20) },
    { s: [], d: Float32Array.of(20) },
  ]);
  assert.deepEqual(empty.s, [1, 0, 11, 2]);
  assert.equal(empty.d.length, 0);
});

test("generator conv reuses dead storage only for fully overwritten results", () => {
  const attr = {strides:[1], dilations:[1], pads:[0]};
  const stale = new Float32Array(4).fill(NaN);
  const buffers = new Map([[4, [stale]]]);
  const empty = conv([tensor([1,0,4]), tensor([1,0,1])], attr, buffers);
  assert.deepEqual(empty.d, new Float32Array(4));
  const input = tensor([1,1,4], Float32Array.of(1,2,3,4));
  const result = conv([input, tensor([1,1,1], Float32Array.of(2))], attr, buffers);
  assert.equal(result.d, stale);
  assert.deepEqual(result.d, Float32Array.of(2,4,6,8));
});
