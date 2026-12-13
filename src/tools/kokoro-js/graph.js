import { product, tensor, multiply, conv, upsample, recurrent, spectrum } from "./kernels.js";

const scalar = (n) => tensor([], Float32Array.of(n));
const axisAt = (axis, n) => (axis < 0 ? n + axis : axis);
const strides = (s) => s.map((n, i) => (n === 1 ? 0 : product(s.slice(i + 1))));
const unary = {
  Atan: Math.atan,
  Exp: Math.exp,
  Sqrt: Math.sqrt,
  Tanh: Math.tanh,
  Sin: Math.sin,
  Cos: Math.cos,
  Floor: Math.floor,
  Round: Math.round,
  Sigmoid: (x) => 1 / (1 + Math.exp(-x)),
};
const binary = {
  Add: (x, y) => x + y,
  Sub: (x, y) => x - y,
  Mul: (x, y) => x * y,
  Div: (x, y) => x / y,
  Pow: (x, y) => x ** y,
  Equal: (x, y) => +(x === y),
  Less: (x, y) => +(x < y),
  Greater: (x, y) => +(x > y),
  GreaterOrEqual: (x, y) => +(x >= y),
  And: (x, y) => +(x && y),
  FastGelu: (x, y) => {
    const z = x + y;
    return 0.5 * z * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z ** 3)));
  },
};

// Walk contiguous inner rows, including singleton dimensions in broadcast operands.
function broadcast(a, b, fn) {
  const n = Math.max(a.s.length, b.s.length);
  const pad = (s) =>
    Array(n - s.length)
      .fill(1)
      .concat(s);
  const x = pad(a.s),
    y = pad(b.s),
    xs = strides(x),
    ys = strides(y);
  const shape = x.map((v, i) => (v === 1 ? y[i] : v));
  const out = tensor(shape);
  let index = 0;
  function row(i, p, q) {
    if (i >= n - 1) {
      const count = shape[i] ?? 1,
        dx = xs[i] || 0,
        dy = ys[i] || 0;
      for (let j = 0; j < count; j++) out.d[index++] = fn(a.d[p + j * dx], b.d[q + j * dy]);
    } else for (let j = 0; j < shape[i]; j++) row(i + 1, p + j * xs[i], q + j * ys[i]);
  }
  row(0, 0, 0);
  return out;
}

function select(a, axis, indices, shape) {
  const len = a.s[axis],
    stride = product(a.s.slice(axis + 1));
  const s = a.s.slice();
  s.splice(axis, 1, ...shape);
  const out = tensor(s);
  let pos = 0;
  for (let i = 0; i < a.d.length; i += len * stride)
    for (const index of indices) {
      const src = i + axisAt(index, len) * stride;
      if (stride === 1) out.d[pos++] = a.d[src];
      else {
        out.d.set(a.d.subarray(src, src + stride), pos);
        pos += stride;
      }
    }
  return out;
}

function normalize(a, scale, bias, eps) {
  const width = a.s.at(-1),
    out = tensor(a.s);
  for (let i = 0; i < a.d.length; i += width) {
    let mean = 0,
      variance = 0;
    for (let j = 0; j < width; j++) mean += a.d[i + j];
    mean /= width;
    for (let j = 0; j < width; j++) variance += (a.d[i + j] - mean) ** 2;
    const inv = 1 / Math.sqrt(variance / width + eps);
    for (let j = 0; j < width; j++) out.d[i + j] = (a.d[i + j] - mean) * inv * scale.d[j] + bias.d[j];
  }
  return out;
}

function run(op, args, attr) {
  const [a, b, c, d] = args,
    shape = a.s,
    data = a.d;
  const map = (fn) => {
    const out = tensor(shape);
    for (let i = 0; i < data.length; i++) out.d[i] = fn(data[i]);
    return out;
  };
  if (unary[op]) return map(unary[op]);
  if (binary[op]) return broadcast(a, b, binary[op]);
  switch (op) {
    case "MatMul":
      return multiply(a, b, false);
    case "FusedMatMul":
      return multiply(a, b, true);
    case "MatMulInteger":
      return multiply(a, b, false, c.d[0]); // symmetric signed weights
    case "Conv":
    case "ConvInteger":
      return conv(args, attr);
    case "ConvTranspose":
      return upsample(args, attr);
    case "STFT":
      return spectrum(args);
    case "DynamicQuantizeLSTM":
      return [recurrent(args)];
    case "DequantizeLinear":
      return map((x) => (x - c.d[0]) * b.d[0]);
    case "DynamicQuantizeLinear": {
      let lo = 0,
        hi = 0;
      for (let i = 0; i < data.length; i++) {
        lo = Math.min(lo, data[i]);
        hi = Math.max(hi, data[i]);
      }
      const scale = Math.fround((hi - lo) / 255) || 1,
        zero = Math.round(-lo / scale);
      const out = tensor(shape, new Uint8Array(data.length));
      for (let i = 0; i < data.length; i++)
        out.d[i] = Math.min(255, Math.max(0, Math.round(data[i] / scale) + zero));
      return [out, scalar(scale), scalar(zero)];
    }
    case "LayerNormalization":
      return normalize(a, b, c, attr.epsilon);
    case "SkipLayerNormalization":
      return normalize(broadcast(a, b, binary.Add), c, d, attr.epsilon);
    case "Clip":
      return map((x) => Math.max(x, b.d[0]));
    case "Cast":
      return attr.to === 1 ? a : map(attr.to === 9 ? (x) => +(x !== 0) : Math.trunc);
    case "LeakyRelu":
      return map((x) => (x < 0 ? attr.alpha * x : x));
    case "Shape":
      return tensor([shape.length], Float32Array.from(shape));
    case "ConstantOfShape":
      return tensor([...data], new Float32Array(product(data)).fill(attr.value));
    case "Range": {
      const n = Math.ceil((b.d[0] - data[0]) / c.d[0]);
      return tensor(
        [n],
        Float32Array.from({ length: n }, (_, i) => data[0] + i * c.d[0]),
      );
    }
    case "Where":
      return broadcast(
        broadcast(a, b, (x, y) => (x ? y : NaN)),
        c,
        (v, z) => (Number.isNaN(v) ? z : v),
      );
    case "Expand":
      return broadcast(a, tensor([...b.d]), (x) => x);
    case "Gather":
      return select(a, attr.axis, b.d, b.s);
    case "Slice": {
      const axis = d?.d[0] ?? 0,
        n = shape[axis];
      const first = axisAt(b.d[0], n),
        end = Math.min(n, axisAt(c.d[0], n));
      const ix = Array.from({ length: end - first }, (_, i) => first + i);
      return select(a, axis, ix, [ix.length]);
    }
    case "Split": {
      let start = 0;
      return Array.from(b.d, (n) =>
        select(
          a,
          attr.axis,
          Array.from({ length: n }, () => start++),
          [n],
        ),
      );
    }
    case "Concat": {
      const axis = axisAt(attr.axis, shape.length),
        s = shape.slice();
      s[axis] = args.reduce((total, v) => total + v.s[axis], 0);
      const out = tensor(s),
        count = product(s.slice(0, axis));
      let dst = 0;
      for (let i = 0; i < count; i++)
        for (const v of args) {
          const width = v.d.length / count;
          out.d.set(v.d.subarray(i * width, (i + 1) * width), dst);
          dst += width;
        }
      return out;
    }
    case "Reshape": {
      const s = Array.from(b.d, (v, i) => (v === 0 ? shape[i] : v));
      if (s.includes(-1)) s[s.indexOf(-1)] = -data.length / product(s);
      return tensor(s, data);
    }
    case "Unsqueeze": {
      const s = shape.slice();
      for (const axis of b.d) s.splice(axisAt(axis, s.length + 1), 0, 1);
      return tensor(s, data);
    }
    case "Squeeze": {
      const s = shape.slice();
      s.splice(b.d[0], 1);
      return tensor(s, data);
    }
    case "Transpose": {
      const s = attr.perm.map((i) => shape[i]),
        step = strides(shape);
      const out = tensor(s);
      let pos = 0;
      function visit(k, start) {
        const inc = step[attr.perm[k]];
        if (k === s.length - 1) for (let i = 0; i < s[k]; i++) out.d[pos++] = data[start + inc * i];
        else for (let i = 0; i < s[k]; i++) visit(k + 1, start + inc * i);
      }
      visit(0, 0);
      return out;
    }
    case "ReduceSum":
    case "ReduceMean":
    case "CumSum": {
      const axis = axisAt(b.d[0], shape.length),
        n = shape[axis],
        stride = product(shape.slice(axis + 1));
      const s = shape.slice();
      if (op === "ReduceSum") s.splice(axis, 1);
      if (op === "ReduceMean") s[axis] = 1;
      const out = tensor(s);
      for (let i = 0; i < data.length / (stride * n); i++)
        for (let j = 0; j < stride; j++) {
          let sum = 0;
          for (let k = 0; k < n; k++) {
            const p = (i * n + k) * stride + j;
            sum += data[p];
            if (op === "CumSum") out.d[p] = sum;
          }
          if (op !== "CumSum") out.d[i * stride + j] = op === "ReduceMean" ? sum / n : sum;
        }
      return out;
    }
    case "Softmax": {
      const n = shape.at(-1),
        out = tensor(shape);
      for (let i = 0; i < data.length; i += n) {
        let high = -Infinity,
          sum = 0;
        for (let j = 0; j < n; j++) high = Math.max(high, data[i + j]);
        for (let j = 0; j < n; j++) sum += out.d[i + j] = Math.exp(data[i + j] - high);
        for (let j = 0; j < n; j++) out.d[i + j] /= sum;
      }
      return out;
    }
    case "Resize": {
      const scale = c.d[2],
        n = shape[2],
        m = Math.floor(Math.fround(n * scale)),
        out = tensor([1, shape[1], m]);
      for (let i = 0; i < shape[1]; i++)
        for (let j = 0; j < m; j++) {
          if (attr.mode === "nearest") out.d[i * m + j] = data[i * n + Math.floor(j / scale)];
          else {
            const x = Math.max(0, Math.min(n - 1, (j + 0.5) / scale - 0.5)),
              left = Math.floor(x);
            out.d[i * m + j] =
              data[i * n + left] * (1 - (x - left)) + data[i * n + Math.ceil(x)] * (x - left);
          }
        }
      return out;
    }
    case "Pad": {
      const n = shape[2],
        left = b.d[2],
        right = b.d[5];
      const ix = Array.from({ length: n + left + right }, (_, j) =>
        j - left >= n ? 2 * n - 2 - j + left : Math.abs(j - left),
      );
      return select(a, 2, ix, [ix.length]);
    }
    case "NonZero": {
      const ix = [];
      for (let i = 0; i < data.length; i++) if (data[i]) ix.push(i);
      const out = tensor([shape.length, ix.length]);
      for (let j = 0; j < shape.length; j++) {
        const step = product(shape.slice(j + 1));
        for (let k = 0; k < ix.length; k++) out.d[j * ix.length + k] = Math.floor(ix[k] / step) % shape[j];
      }
      return out;
    }
    case "ScatterND": {
      const out = tensor(shape, data.slice());
      for (let i = 0; i < c.d.length; i++) out.d[b.d[i * 2] * shape[1] + b.d[i * 2 + 1]] = c.d[i];
      return out;
    }
    default:
      throw Error("Unknown Kokoro operation " + op);
  }
}

export function synthesize(graph, ids, style, inspect) {
  const values = new Map(graph.initial);
  values.set("input_ids", tensor([1, ids.length], Float32Array.from(ids)));
  values.set("style", tensor([1, 256], style));
  values.set("speed", tensor([1], Float32Array.of(1)));
  for (const [i, { op, attrs, inputs, outputs }] of graph.nodes.entries()) {
    const args = inputs.map((k) => values.get(k));
    try {
      const result = run(op, args, attrs);
      const list = Array.isArray(result) ? result : [result];
      inspect?.(i, op, list[0], args);
      outputs.forEach((key, j) => {
        if (list[j]) values.set(key, list[j]);
      });
      for (const key of inputs) if (graph.last.get(key) === i) values.delete(key);
    } catch (error) {
      throw Error(
        "Kokoro node " + i + " " + op + " " + args.map((a) => a?.s.join("x")) + ": " + error.message,
      );
    }
  }
  return values.get("waveform").d;
}
