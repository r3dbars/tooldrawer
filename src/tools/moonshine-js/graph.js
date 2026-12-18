// Runs the pinned Moonshine Tiny Q8 encoder and merged decoder in plain
// JavaScript, for chat cards that cannot compile WebAssembly. It reuses the
// Kokoro kernels where their ONNX semantics match and adds what these two
// graphs need: named inputs and outputs, If branches, Slice with steps and
// the integer ops with ONNX Runtime's exact rounding. Graphs come from
// parseModel(bytes, true) after the file's SHA-256 was verified.
import { tensor, multiply } from "../kokoro-js/kernels.js";
import { runCode, OP_CODE } from "../kokoro-js/graph.js";

const axisAt = (axis, n) => (axis < 0 ? n + axis : axis);
const failure = message => Object.assign(Error(message), { code: "inference_failed" });
// Larger constant results stay quantized (see viewOf), such as the
// 288 x 32768 output projection, which would cost 38 MB of floats per branch.
const FOLD_LIMIT = 1 << 20;


function size(s) {
  let n = 1;
  for (let i = 0; i < s.length; i++) n *= s[i];
  return n;
}

function roundHalfEven(v) {
  const r = Math.round(v);
  return r - v === 0.5 && (r & 1) !== 0 ? r - 1 : r;
}

// ONNX Runtime's DynamicQuantizeLinear: float32 scale, zero point rounded
// half to even, x / scale rounded half to even, then saturated.
function dynamicQuantize(x) {
  const data = x.d, len = data.length;
  let lo = 0, hi = 0;
  for (let i = 0; i < len; i++) {
    const v = data[i];
    if (v < lo) lo = v;
    else if (v > hi) hi = v;
  }
  const scale = hi === lo ? 1 : Math.fround(Math.fround(hi - lo) / 255);
  const zero = roundHalfEven(Math.min(255, Math.max(0, -Math.fround(lo / scale))));
  const out = new Uint8Array(len);
  const low = -zero, high = 255 - zero;
  for (let i = 0; i < len; i++) {
    const q = Math.fround(data[i] / scale);
    out[i] = roundHalfEven(q < low ? low : q > high ? high : q) + zero;
  }
  return [tensor(x.s, out), tensor([], Float32Array.of(scale)), tensor([], Float32Array.of(zero))];
}

// Dots of one row x (length k) with n contiguous weight rows w[j*k ...],
// into dots[0..n). Four rows and two partial sums at a time keep the
// float64 adds independent. Integer inputs give exact integer sums.
let dotScratch = new Float64Array(0);
function rowDots(x, k, w, n) {
  if (dotScratch.length < n) dotScratch = new Float64Array(n);
  const dots = dotScratch, k2 = k & ~1;
  let j = 0, o = 0;
  for (; j + 3 < n; j += 4, o += 4 * k) {
    const o1 = o + k, o2 = o1 + k, o3 = o2 + k;
    let a0 = 0, a1 = 0, b0 = 0, b1 = 0, c0 = 0, c1 = 0, d0 = 0, d1 = 0, p = 0;
    for (; p < k2; p += 2) {
      const x0 = x[p], x1 = x[p + 1];
      a0 += x0 * w[o + p];
      a1 += x1 * w[o + p + 1];
      b0 += x0 * w[o1 + p];
      b1 += x1 * w[o1 + p + 1];
      c0 += x0 * w[o2 + p];
      c1 += x1 * w[o2 + p + 1];
      d0 += x0 * w[o3 + p];
      d1 += x1 * w[o3 + p + 1];
    }
    if (p < k) {
      const x0 = x[p];
      a0 += x0 * w[o + p];
      b0 += x0 * w[o1 + p];
      c0 += x0 * w[o2 + p];
      d0 += x0 * w[o3 + p];
    }
    dots[j] = a0 + a1;
    dots[j + 1] = b0 + b1;
    dots[j + 2] = c0 + c1;
    dots[j + 3] = d0 + d1;
  }
  for (; j < n; j++, o += k) {
    let a0 = 0;
    for (let p = 0; p < k; p++) a0 += x[p] * w[o + p];
    dots[j] = a0;
  }
  return dots;
}

let rowScratch = new Float64Array(0);
// One row of a, minus `zero`, as float64. Returns the row's sum too.
function rowOf(a, r, k, zero) {
  if (rowScratch.length < k) rowScratch = new Float64Array(k);
  const x = a.d, row = rowScratch, base = r * k;
  let sum = 0;
  for (let p = 0; p < k; p++) sum += row[p] = x[base + p] - zero;
  return sum;
}

// uint8 weights [k, n] stored as [n, k], for rowDots.
const transposed = new WeakMap();
function transposedWeights(w, k, n) {
  let t = transposed.get(w);
  if (!t) {
    t = new Uint8Array(w.length);
    for (let p = 0; p < k; p++) for (let j = 0; j < n; j++) t[j * k + p] = w[p * n + j];
    transposed.set(w, t);
  }
  return t;
}

// Unsigned weights with their zero point already removed, so the shared
// float64 GEMM sums exact integers like MatMulInteger's int32 accumulator.
const centered = new WeakMap();
function centeredWeights(b, zero) {
  let entry = centered.get(b.d);
  if (entry?.zero !== zero) {
    const w = b.d, out = new Int16Array(w.length);
    for (let i = 0; i < w.length; i++) out[i] = w[i] - zero;
    centered.set(b.d, entry = { zero, d: out });
  }
  return tensor(b.s, entry.d);
}

// sum((a - az) * (b - bz)), exact like ONNX Runtime's int32 accumulator,
// then rounded once to float32 as its Cast does. A few rows (the decoder's
// one token) use rowDots on transposed weights; longer inputs use the GEMM.
function matMulInteger(a, b, az, bz) {
  if (b.s.length !== 2 || !(b.d instanceof Uint8Array)) throw failure("Unsupported MatMulInteger weights");
  const [k, n] = b.s, zeroA = az ? az.d[0] : 0, zeroB = bz ? bz.d[0] : 0;
  const m = a.d.length / k;
  if (m >= 4) return multiply(a, centeredWeights(b, zeroB), false, zeroA);
  const out = tensor([...a.s.slice(0, -1), n]), y = out.d, w = transposedWeights(b.d, k, n);
  for (let r = 0; r < m; r++) {
    const shift = zeroB * rowOf(a, r, k, zeroA), dots = rowDots(rowScratch, k, w, n);
    for (let j = 0; j < n; j++) y[r * n + j] = dots[j] - shift;
  }
  return out;
}

// MatMul by a large quantized constant, kept as uint8 (a "view"):
// y = scale * sum(x * (w - zero)), summed in float64. A transposed view
// reads the original rows, so the 32768 x 288 embedding serves as the
// output projection without a copy.
function matMulView(a, view) {
  const [k, n] = view.s, scale = view.scale, zero = view.zero;
  const m = a.d.length / k;
  const out = tensor([...a.s.slice(0, -1), n]), y = out.d;
  const w = view.transposed ? view.d : transposedWeights(view.d, k, n);
  for (let r = 0; r < m; r++) {
    const shift = zero * rowOf(a, r, k, 0), dots = rowDots(rowScratch, k, w, n);
    for (let j = 0; j < n; j++) y[r * n + j] = scale * (dots[j] - shift);
  }
  return out;
}

function materialize(t) {
  if (!t?.view) return t;
  const [rows, cols] = t.s, w = t.d, out = new Float32Array(rows * cols);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) out[i * cols + j] = (w[t.transposed ? j * rows + i : i * cols + j] - t.zero) * t.scale;
  }
  return tensor(t.s, out);
}

// A constant too large to fold. Transpose and DequantizeLinear of a 2D
// uint8 initializer only describe how to read it.
function viewOf(node, args) {
  const x = args[0];
  if (!(x?.d instanceof Uint8Array) || x.d.length <= FOLD_LIMIT || x.s.length !== 2) return null;
  if (node.op === "Transpose" && !x.view && (!node.attrs.perm || node.attrs.perm.join() === "1,0"))
    return { s: [x.s[1], x.s[0]], d: x.d, scale: 1, zero: 0, transposed: true, view: true };
  if (node.op === "DequantizeLinear" && (!x.view || (x.scale === 1 && x.zero === 0)))
    return { s: x.s, d: x.d, scale: args[1].d[0], zero: args[2] ? args[2].d[0] : 0, transposed: !!x.transposed, view: true };
  return null;
}

function slice(x, starts, ends, axes, steps) {
  const shape = x.s, rank = shape.length;
  const first = new Array(rank).fill(0), step = new Array(rank).fill(1), s = shape.slice();
  for (let k = 0; k < starts.d.length; k++) {
    const axis = axisAt(axes ? axes.d[k] : k, rank);
    const dim = shape[axis], by = steps ? steps.d[k] : 1;
    let b = starts.d[k], e = ends.d[k];
    if (b < 0) b += dim;
    if (e < 0) e += dim;
    if (by > 0) {
      b = Math.min(Math.max(b, 0), dim);
      e = Math.min(Math.max(e, 0), dim);
      s[axis] = Math.max(0, Math.ceil((e - b) / by));
    } else {
      b = Math.min(Math.max(b, 0), dim - 1);
      e = Math.min(Math.max(e, -1), dim - 1);
      s[axis] = Math.max(0, Math.ceil((b - e) / -by));
    }
    first[axis] = b;
    step[axis] = by;
  }
  const n = size(s), src = x.d, out = new (src instanceof Uint8Array ? Uint8Array : Float32Array)(n);
  if (n > 0) {
    const strides = new Array(rank);
    for (let i = rank - 1, acc = 1; i >= 0; i--) {
      strides[i] = acc;
      acc *= shape[i];
    }
    const last = rank - 1, inner = s[last], innerStep = step[last] * strides[last];
    const idx = new Array(rank).fill(0);
    for (let pos = 0; pos < n; pos += inner) {
      let base = 0;
      for (let i = 0; i < last; i++) base += (first[i] + idx[i] * step[i]) * strides[i];
      base += first[last] * strides[last];
      for (let j = 0; j < inner; j++) out[pos + j] = src[base + j * innerStep];
      for (let i = last - 1; i >= 0; i--) {
        if (++idx[i] < s[i]) break;
        idx[i] = 0;
      }
    }
  }
  return tensor(s, out);
}

function reduceMean(x, attrs) {
  const shape = x.s, rank = shape.length, axes = attrs.axes ?? [-1];
  if (axes.length !== 1 || axisAt(axes[0], rank) !== rank - 1) throw failure("Unsupported ReduceMean axes");
  const width = shape[rank - 1], data = x.d, rows = data.length / width;
  const out = new Float32Array(rows);
  for (let r = 0, o = 0; r < rows; r++, o += width) {
    let sum = 0;
    for (let j = 0; j < width; j++) sum += data[o + j];
    out[r] = sum / width;
  }
  const s = shape.slice();
  if (attrs.keepdims === 0) s.pop();
  else s[rank - 1] = 1;
  return tensor(s, out);
}

function instanceNorm(x, scale, bias, eps = 1e-5) {
  const [batch, channels] = x.s, data = x.d;
  const width = data.length / (batch * channels), out = new Float32Array(data.length);
  for (let b = 0; b < batch; b++) {
    for (let c = 0; c < channels; c++) {
      const o = (b * channels + c) * width;
      let mean = 0;
      for (let j = 0; j < width; j++) mean += data[o + j];
      mean /= width;
      let variance = 0;
      for (let j = 0; j < width; j++) {
        const d = data[o + j] - mean;
        variance += d * d;
      }
      const inv = 1 / Math.sqrt(variance / width + eps), g = scale.d[c], h = bias.d[c];
      for (let j = 0; j < width; j++) out[o + j] = (data[o + j] - mean) * inv * g + h;
    }
  }
  return tensor(x.s, out);
}

// erf to float32 accuracy: a short series near zero, else the Chebyshev erfc
// fit from Numerical Recipes (fractional error below 1.2e-7).
function erf(x) {
  const z = Math.abs(x);
  if (z < 0.5) {
    const x2 = x * x;
    let term = x, sum = x;
    for (let n = 1; n < 9; n++) {
      term *= -x2 / n;
      sum += term / (2 * n + 1);
    }
    return 1.1283791670955126 * sum;
  }
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? 1 - r : r - 1;
}

function unary(x, fn) {
  const data = x.d, out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = fn(data[i]);
  return tensor(x.s, out);
}

function trilu(x, k, upper) {
  const s = x.s, rows = s.at(-2), cols = s.at(-1), data = x.d, out = new Float32Array(data.length);
  const shift = k ? k.d[0] : 0;
  for (let o = 0; o < data.length; o += rows * cols) {
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        const keep = upper ? j - i >= shift : j - i <= shift;
        if (keep) out[o + i * cols + j] = data[o + i * cols + j];
      }
    }
  }
  return tensor(s, out);
}

function constantOfShape(shape, attrs) {
  const s = Array.from(shape.d), out = new Float32Array(size(s));
  const value = attrs.value?.d?.[0] ?? 0;
  if (value) out.fill(value);
  return tensor(s, out);
}

const SHARED = new Set(["Add", "Sub", "Mul", "Div", "Pow", "Equal", "Greater", "Sqrt", "Tanh", "Sin", "Cos", "Sigmoid", "Exp",
  "Cast", "Shape", "Range", "Where", "Expand", "Gather", "Concat", "Reshape", "Unsqueeze", "Transpose", "Softmax", "Conv",
  "DequantizeLinear"]);

// One node. Returns an array of outputs.
function evaluate(node, args) {
  const { op, attrs } = node;
  switch (op) {
    case "MatMul":
      return [args[1]?.view ? matMulView(materialize(args[0]), args[1]) : multiply(materialize(args[0]), materialize(args[1]), false)];
    case "MatMulInteger": return [matMulInteger(args[0], args[1], args[2], args[3])];
    case "DynamicQuantizeLinear": return dynamicQuantize(args[0]);
    case "Slice": return [slice(args[0], args[1], args[2], args[3], args[4])];
    case "ReduceMean": return [reduceMean(args[0], attrs)];
    case "InstanceNormalization": return [instanceNorm(args[0], args[1], args[2], attrs.epsilon)];
    case "Neg": return [unary(args[0], v => -v)];
    case "Erf": return [unary(args[0], erf)];
    case "Trilu": return [trilu(args[0], args[1], attrs.upper ?? 1)];
    case "Constant": return [attrs.value];
    case "ConstantOfShape": return [constantOfShape(args[0], attrs)];
  }
  if (!SHARED.has(op)) throw Object.assign(Error("Unknown Moonshine operation " + op), { code: "not_supported" });
  for (let i = 0; i < args.length; i++) if (args[i]?.view) args[i] = materialize(args[i]);
  const shared = op === "Gather" ? { ...attrs, axis: attrs.axis ?? 0 } : attrs;
  const result = runCode(OP_CODE[op], op, args[0], args[1], args[2], args[3], args, shared, null);
  return [result];
}

// Names a subgraph reads from enclosing scopes.
function freeNames(graph) {
  const local = new Set(graph.initial.keys()), free = new Set();
  for (const node of graph.nodes) {
    for (const name of node.inputs) if (name && !local.has(name)) free.add(name);
    for (const key in node.attrs) {
      const value = node.attrs[key];
      if (value?.nodes) for (const name of freeNames(value)) if (!local.has(name)) free.add(name);
    }
    for (const name of node.outputs) local.add(name);
  }
  return free;
}

// Folds constant subexpressions once, and lists which runtime values each
// step frees. `outer` holds the enclosing scope's constants.
const plans = new WeakMap();
function compile(graph, outer) {
  let plan = plans.get(graph);
  if (plan) return plan;
  const constants = new Map(outer);
  for (const [name, value] of graph.initial) constants.set(name, value);
  const steps = [];
  for (const node of graph.nodes) {
    const branches = node.op === "If" ? [node.attrs.then_branch, node.attrs.else_branch] : null;
    const reads = branches ? [...node.inputs, ...branches.flatMap(g => [...freeNames(g)])] : node.inputs;
    if (!branches && node.inputs.every(name => !name || constants.has(name))) {
      const args = node.inputs.map(name => name ? constants.get(name) : undefined);
      const view = viewOf(node, args);
      if (view) {
        constants.set(node.outputs[0], view);
        continue;
      }
      const results = evaluate(node, args);
      if (results.every(t => !t || t.d.length <= FOLD_LIMIT)) {
        node.outputs.forEach((name, i) => name && results[i] && constants.set(name, results[i]));
        continue;
      }
    }
    steps.push({ node, reads, free: [] });
  }
  if (steps.some(step => step.node.op === "If")) {
    for (const step of steps) {
      if (step.node.op !== "If") continue;
      step.branches = [compile(step.node.attrs.then_branch, constants), compile(step.node.attrs.else_branch, constants)];
    }
  }
  // Free each runtime value after its last reader, except graph outputs.
  const lastUse = new Map();
  steps.forEach((step, i) => { for (const name of step.reads) if (name && !constants.has(name)) lastUse.set(name, i); });
  const keep = new Set(graph.outputs);
  for (const [name, i] of lastUse) if (!keep.has(name)) steps[i].free.push(name);
  plan = { constants, steps, outputs: graph.outputs };
  plans.set(graph, plan);
  return plan;
}

function* execute(plan, scope, budget) {
  const values = new Map();
  const read = name => {
    if (!name) return undefined;
    const value = values.get(name) ?? plan.constants.get(name) ?? scope(name);
    if (value === undefined) throw failure("Missing Moonshine value " + name);
    return value;
  };
  const steps = plan.steps;
  for (let i = 0; i < steps.length; i++) {
    if (budget && performance.now() >= budget.deadline) {
      yield;
      budget.deadline = performance.now() + budget.slice;
    }
    const { node, free } = steps[i];
    let results;
    try {
      if (node.op === "If") {
        const branch = steps[i].branches[read(node.inputs[0]).d[0] ? 0 : 1];
        results = yield* execute(branch, read, budget);
      } else {
        results = evaluate(node, node.inputs.map(read));
      }
    } catch (error) {
      if (error?.moonshine) throw error;
      const wrapped = Error("Moonshine node " + node.op + ": " + error.message, { cause: error });
      wrapped.code = typeof error?.code === "string" ? error.code : "inference_failed";
      wrapped.moonshine = true;
      throw wrapped;
    }
    const outputs = node.outputs;
    for (let k = 0; k < outputs.length; k++) if (outputs[k] && results[k]) values.set(outputs[k], results[k]);
    for (let k = 0; k < free.length; k++) values.delete(free[k]);
  }
  return plan.outputs.map(name => materialize(read(name)));
}

// feeds: Map or object of name -> {s, d}. Returns the graph outputs by name.
// `budget` ({slice}) makes the generator yield between nodes about every
// `slice` milliseconds, for a card with no worker.
export function* runGraph(graph, feeds, budget) {
  const plan = compile(graph, new Map());
  const given = feeds instanceof Map ? feeds : new Map(Object.entries(feeds));
  if (budget) budget.deadline = performance.now() + budget.slice;
  const results = yield* execute(plan, name => given.get(name), budget);
  const out = {};
  plan.outputs.forEach((name, i) => { out[name] = results[i]; });
  return out;
}

// Parses constants and folds them ahead of the first job.
export function prepareGraph(graph) {
  compile(graph, new Map());
}
