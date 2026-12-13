import { accelerated } from "./accelerator.js";
// Row-major, single-utterance kernels for Kokoro-82M v1.0.
export function product(s) {
  return s.reduce((a, b) => a * b, 1);
}
export function tensor(s, d) {
  const n = product(s);
  if (!Number.isSafeInteger(n) || n < 0 || n > 32000000 || (d && d.length !== n))
    throw Error("Invalid Kokoro tensor " + s + " length " + d?.length);
  return { s, d: d || new Float32Array(n) };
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
  if (
    batches === 1 &&
    !transposed &&
    x instanceof Uint8Array &&
    w instanceof Int8Array &&
    n % 4 === 0 &&
    accelerated(
      x,
      () => {
        const u = new Uint8Array(w.length);
        for (let i = 0; i < w.length; i++) u[i] = w[i] + 128;
        return u;
      },
      zero,
      128,
      y,
      m,
      k,
      n,
    )
  )
    return out;
  for (let batch = 0; batch < batches; batch++) {
    for (let i = 0; i < m; i++) {
      const row = (batch * m + i) * n;
      for (let p = 0; p < k; p++) {
        const v = x[batch * m * k + (transposed ? p * m + i : i * k + p)] - zero;
        const offset = ((batch * k * n) % w.length) + p * n;
        for (let j = 0; j < n; j++) y[row + j] += v * w[offset + j];
      }
    }
  }
  return out;
}

export function recurrent([a, w, r, b, , , , , ws, wz, rs, rz]) {
  const [length, , width] = a.s,
    h = 256,
    gates = 4 * h;
  const out = tensor([length, 2, 1, h]);
  for (let dir = 0; dir < 2; dir++) {
    const state = new Float32Array(h),
      cell = new Float32Array(h);
    const z = new Float32Array(gates);
    const sigmoid = (x) => 1 / (1 + Math.exp(-x));
    for (let step = 0; step < length; step++) {
      const i = dir ? length - 1 - step : step;
      for (let j = 0; j < gates; j++) z[j] = b.d[dir * 2 * gates + j] + b.d[(dir * 2 + 1) * gates + j];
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

export function conv([a, w, b, c], attr) {
  const [, channels, time] = a.s,
    [filters, , kernel] = w.s;
  const stride = attr.strides[0],
    dilation = attr.dilations[0],
    pad = attr.pads[0];
  const length = Math.floor((time + 2 * pad - dilation * (kernel - 1) - 1) / stride) + 1;
  const out = tensor([1, filters, length]);
  const x = a.d,
    y = out.d,
    weights = w.d;
  const az = c ? b.d[0] : 0,
    wz = c ? c.d[0] : 0;
  function windows() {
    const width = Math.ceil(length / 4) * 4;
    const cols = new Uint8Array(channels * kernel * width).fill(az);
    for (let p = 0; p < channels * kernel; p++) {
      const offset = (p % kernel) * dilation - pad;
      const start = Math.max(0, -offset),
        end = Math.min(time - offset, length);
      const base = Math.floor(p / kernel) * time + offset;
      cols.set(x.subarray(base + start, base + end), p * width + start);
    }
    return cols;
  }
  if (
    c &&
    stride === 1 &&
    weights instanceof Uint8Array &&
    accelerated(weights, windows, wz, az, y, filters, channels * kernel, length)
  )
    return out;
  for (let f = 0; f < filters; f++) {
    const row = f * length;
    if (!c) y.fill(b.d[f], row, row + length);
    for (let p = 0; p < channels * kernel; p++) {
      const val = weights[f * channels * kernel + p] - wz;
      if (val === 0) continue;
      const offset = (p % kernel) * dilation - pad;
      const end = Math.min(length, Math.ceil((time - offset) / stride));
      let j = Math.max(0, Math.ceil(-offset / stride));
      let u = Math.floor(p / kernel) * time + offset + j * stride;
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
  return out;
}

export function upsample([a, w, b], attr) {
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

export function spectrum([a, step, win, size]) {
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
