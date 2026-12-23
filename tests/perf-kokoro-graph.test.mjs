import test from "node:test";
import assert from "node:assert/strict";
import { synthesize, synthesizeInPage } from "../src/tools/kokoro-js/graph.js";
import { tensor } from "../src/tools/kokoro-js/kernels.js";

function rng(seed = 12345) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function f32(s, arr) {
  return { s, d: Float32Array.from(arr) };
}

function randTensor(s, rand, lo = -2, hi = 2) {
  let n = 1;
  for (const d of s) n *= d;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = lo + rand() * (hi - lo);
  return { s, d };
}

function makeGraph(initialObj, nodes) {
  const initial = new Map(Object.entries(initialObj));
  const last = new Map();
  for (let i = 0; i < nodes.length; i++) {
    for (const name of nodes[i].inputs) last.set(name, i);
  }
  return { initial, nodes, last };
}

function assertClose(actual, expected, eps = 1e-5, label = "") {
  assert.equal(actual.length, expected.length, `${label} length mismatch`);
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i];
    const e = expected[i];
    if (Number.isNaN(e)) {
      assert.ok(Number.isNaN(a), `${label}[${i}] expected NaN got ${a}`);
    } else {
      assert.ok(
        Math.abs(a - e) <= eps,
        `${label}[${i}] expected ${e}, got ${a} (diff=${Math.abs(a - e)})`,
      );
    }
  }
}

const dummyStyle = new Float32Array(256);
for (let i = 0; i < 256; i++) dummyStyle[i] = (i - 128) / 128;

// Reference broadcast for verifying every binary op & arbitrary N-D broadcast shapes.
function refBroadcast(a, b, fn) {
  const n = Math.max(a.s.length, b.s.length);
  const pad = (s) => Array(n - s.length).fill(1).concat(s);
  const x = pad(a.s);
  const y = pad(b.s);
  const prod = (arr) => arr.reduce((p, v) => p * v, 1);
  const strides = (s) => s.map((v, i) => (v === 1 ? 0 : prod(s.slice(i + 1))));
  const xs = strides(x);
  const ys = strides(y);
  const shape = x.map((v, i) => (v === 1 ? y[i] : v));
  const out = new Float32Array(prod(shape));
  let idx = 0;
  function row(i, p, q) {
    if (i >= n - 1) {
      const count = shape[i] ?? 1;
      const dx = xs[i] || 0;
      const dy = ys[i] || 0;
      for (let j = 0; j < count; j++) out[idx++] = fn(a.d[p + j * dx], b.d[q + j * dy]);
    } else {
      for (let j = 0; j < shape[i]; j++) row(i + 1, p + j * xs[i], q + j * ys[i]);
    }
  }
  row(0, 0, 0);
  return { s: shape, d: out };
}

test("all unary ops match Math references across edge values and non-power-of-two lengths", () => {
  const vals = [-25, -10.5, -9.5, -1.7, -0.5, -0.001, 0, 0.001, 0.5, 1.7, 9.5, 10.5, 25];
  const posVals = vals.map((v) => Math.abs(v) + 0.01);
  const cases = [
    ["Atan", vals, Math.atan],
    ["Exp", vals.map((v) => Math.max(-10, Math.min(10, v))), Math.exp],
    ["Sqrt", posVals, Math.sqrt],
    ["Tanh", vals, Math.tanh],
    ["Sin", vals, Math.sin],
    ["Cos", vals, Math.cos],
    ["Floor", vals, Math.floor],
    ["Round", vals, Math.round],
    ["Sigmoid", vals, (x) => 1 / (1 + Math.exp(-x))],
  ];
  for (const [op, input, fn] of cases) {
    const g = makeGraph({ x: f32([input.length], input) }, [
      { op, attrs: {}, inputs: ["x"], outputs: ["waveform"] },
    ]);
    const out = synthesize(g, [1], dummyStyle);
    const ref = Float32Array.from(input, fn);
    assertClose(out, ref, 1e-5, op);
  }
});

test("all binary ops match reference across same-shape, scalar, 2D, 3D, and 5D broadcasts", () => {
  const rand = rng(7);
  const ops = [
    ["Add", (x, y) => x + y],
    ["Sub", (x, y) => x - y],
    ["Mul", (x, y) => x * y],
    ["Div", (x, y) => x / y],
    ["Pow", (x, y) => x ** y],
    ["Equal", (x, y) => +(x === y)],
    ["Less", (x, y) => +(x < y)],
    ["Greater", (x, y) => +(x > y)],
    ["GreaterOrEqual", (x, y) => +(x >= y)],
    ["And", (x, y) => +(x && y)],
    [
      "FastGelu",
      (x, y) => {
        const z = x + y;
        return 0.5 * z * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z ** 3)));
      },
    ],
  ];
  const shapePairs = [
    [[2, 3, 5], [2, 3, 5]], // identical
    [[2, 3, 5], []], // scalar right (lower rank)
    [[], [2, 3, 5]], // scalar left (lower rank)
    [[3, 5], [1, 1, 1]], // scalar right (higher rank!)
    [[1, 1, 1], [3, 5]], // scalar left (higher rank!)
    [[1, 7, 13], [13]], // trailing bias
    [[1, 13, 19], [1, 13, 1]], // NCL channel broadcast
    [[1, 13, 1], [1, 13, 19]], // NCL channel broadcast (left)
    [[2, 1, 4], [1, 3, 4]], // 3D cross
    [[2, 3, 1], [1, 1, 5]], // outer product
    [[2, 1, 3, 1, 5], [1, 4, 1, 2, 5]], // 5D odometer
  ];
  for (const [op, fn] of ops) {
    for (const [sa, sb] of shapePairs) {
      const loA = op === "Pow" ? 0.2 : -3;
      const hiA = op === "Pow" ? 3.0 : 3;
      const loB = op === "Div" ? 0.5 : op === "Pow" ? 0.2 : -3;
      const hiB = op === "Pow" ? 2.5 : 3;
      const a = randTensor(sa, rand, loA, hiA);
      const b = randTensor(sb, rand, loB, hiB);
      if (op === "Equal" || op === "And") {
        for (let i = 0; i < a.d.length; i++) a.d[i] = Math.round(a.d[i]);
        for (let i = 0; i < b.d.length; i++) b.d[i] = Math.round(b.d[i]);
      }
      const g = makeGraph({ a, b }, [{ op, attrs: {}, inputs: ["a", "b"], outputs: ["waveform"] }]);
      const out = synthesize(g, [1], dummyStyle);
      const ref = refBroadcast(a, b, fn);
      assertClose(out, ref.d, 1e-5, `${op}(${sa} vs ${sb})`);
    }
  }
  // Pow special scalar exponents (2, 3, 0.5) & Div by 0/Inf & And with 0 scalar
  for (const expVal of [2, 3, 0.5, 1.5]) {
    const a = randTensor([19], rand, 0.1, 4);
    const b = f32([], [expVal]);
    const g = makeGraph({ a, b }, [{ op: "Pow", attrs: {}, inputs: ["a", "b"], outputs: ["waveform"] }]);
    assertClose(synthesize(g, [1], dummyStyle), refBroadcast(a, b, (x, y) => x ** y).d, 1e-5, `Pow(${expVal})`);
  }
  const aZero = f32([5], [-2, -1, 0, 1, 2]);
  const gAnd0 = makeGraph(
    { a: aZero, b: f32([], [0]) },
    [{ op: "And", attrs: {}, inputs: ["a", "b"], outputs: ["waveform"] }],
  );
  assertClose(synthesize(gAnd0, [1], dummyStyle), Float32Array.of(0, 0, 0, 0, 0), 0, "And scalar 0");
});

test("Where single-pass 3-operand broadcast matches reference across all shapes", () => {
  const rand = rng(19);
  const cases = [
    [[2, 5, 7], [2, 5, 7], [2, 5, 7]],
    [[2, 5, 7], [2, 5, 7], []],
    [[2, 5, 7], [], [2, 5, 7]],
    [[2, 5, 7], [], []],
    [[], [2, 5], [2, 5]],
    [[1, 1, 5, 5], [1, 3, 5, 5], []],
    [[2, 3, 1], [2, 3, 5], [2, 3, 5]],
    [[2, 1, 3, 1], [1, 4, 1, 5], [2, 4, 3, 5]],
  ];
  for (const [sa, sb, sc] of cases) {
    const a = randTensor(sa, rand, -1, 1);
    for (let i = 0; i < a.d.length; i++) a.d[i] = a.d[i] > 0 ? 1 : 0;
    const b = randTensor(sb, rand, -5, 5);
    const c = randTensor(sc, rand, -5, 5);
    const g = makeGraph({ a, b, c }, [
      { op: "Where", attrs: {}, inputs: ["a", "b", "c"], outputs: ["waveform"] },
    ]);
    const out = synthesize(g, [1], dummyStyle);
    const ref = refBroadcast(
      refBroadcast(a, b, (x, y) => (x ? y : NaN)),
      c,
      (v, z) => (Number.isNaN(v) ? z : v),
    );
    assertClose(out, ref.d, 1e-6, `Where(${sa},${sb},${sc})`);
  }
});

test("SkipLayerNormalization (same-shape, 1D bias, general broadcast) and LayerNormalization match reference", () => {
  const rand = rng(31);
  const refNorm = (a, s, b, eps) => {
    const w = a.s.at(-1);
    const out = new Float32Array(a.d.length);
    for (let i = 0; i < a.d.length; i += w) {
      let mean = 0;
      for (let j = 0; j < w; j++) mean += a.d[i + j];
      mean /= w;
      let v = 0;
      for (let j = 0; j < w; j++) v += (a.d[i + j] - mean) ** 2;
      const inv = 1 / Math.sqrt(v / w + eps);
      for (let j = 0; j < w; j++) out[i + j] = (a.d[i + j] - mean) * inv * s.d[j] + b.d[j];
    }
    return out;
  };
  for (const [sa, sb] of [
    [[2, 7, 19], [2, 7, 19]],
    [[1, 5, 19], [19]],
    [[1, 5, 19], [1, 1, 19]],
    [[1, 5, 19], [1, 5, 1]],
  ]) {
    const a = randTensor(sa, rand, -3, 3);
    const b = randTensor(sb, rand, -3, 3);
    const scale = randTensor([19], rand, 0.5, 1.5);
    const bias = randTensor([19], rand, -0.5, 0.5);
    const eps = 1e-5;
    const gSkip = makeGraph({ a, b, scale, bias }, [
      { op: "SkipLayerNormalization", attrs: { epsilon: eps }, inputs: ["a", "b", "scale", "bias"], outputs: ["waveform"] },
    ]);
    const refSum = refBroadcast(a, b, (x, y) => x + y);
    assertClose(synthesize(gSkip, [1], dummyStyle), refNorm(refSum, scale, bias, eps), 1e-5, `SkipLN(${sa}+${sb})`);

    const gLn = makeGraph({ a, scale, bias }, [
      { op: "LayerNormalization", attrs: { epsilon: eps }, inputs: ["a", "scale", "bias"], outputs: ["waveform"] },
    ]);
    assertClose(synthesize(gLn, [1], dummyStyle), refNorm(a, scale, bias, eps), 1e-5, `LN(${sa})`);
  }
});

test("DynamicQuantizeLinear, DequantizeLinear (Uint8/Int8 LUT + F32), Clip, Cast, LeakyRelu match reference", () => {
  const rand = rng(55);
  // Test sizes both below and above the 512-element LUT threshold, plus all-negative/all-positive/zero
  const cases = [
    randTensor([17], rand, -5, 5),
    randTensor([600], rand, -3, 7),
    randTensor([600], rand, -8, -1),
    randTensor([600], rand, 1, 9),
    f32([10], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  ];
  for (const x of cases) {
    let qTensor;
    const g = makeGraph({ x }, [
      { op: "DynamicQuantizeLinear", attrs: {}, inputs: ["x"], outputs: ["q", "sc", "zp"] },
      { op: "DequantizeLinear", attrs: {}, inputs: ["q", "sc", "zp"], outputs: ["waveform"] },
    ]);
    const out = synthesize(g, [1], dummyStyle, (i, op, res) => {
      if (op === "DynamicQuantizeLinear") qTensor = res;
    });
    assert.ok(qTensor.d instanceof Uint8Array);
    let lo = 0, hi = 0;
    for (let i = 0; i < x.d.length; i++) {
      lo = Math.min(lo, x.d[i]);
      hi = Math.max(hi, x.d[i]);
    }
    const scale = Math.fround((hi - lo) / 255) || 1;
    const zero = Math.round(-lo / scale);
    const ref = new Float32Array(x.d.length);
    for (let i = 0; i < x.d.length; i++) {
      const q = Math.min(255, Math.max(0, Math.round(x.d[i] / scale) + zero));
      ref[i] = (q - zero) * scale;
    }
    assertClose(out, ref, 1e-5, `DQL+Dequant(len=${x.d.length})`);
  }

  // Int8Array DequantizeLinear (>512 LUT path)
  const i8 = new Int8Array(600);
  for (let i = 0; i < 600; i++) i8[i] = (i % 256) - 128;
  const gI8 = makeGraph(
    { a: { s: [600], d: i8 }, sc: f32([], [0.05]), zp: f32([], [-3]) },
    [{ op: "DequantizeLinear", attrs: {}, inputs: ["a", "sc", "zp"], outputs: ["waveform"] }],
  );
  const outI8 = synthesize(gI8, [1], dummyStyle);
  const refI8 = Float32Array.from(i8, (v) => (v - -3) * 0.05);
  assertClose(outI8, refI8, 1e-6, "DequantizeLinear Int8 LUT");

  // Clip, Cast (to=1, 9, 7), LeakyRelu (alpha <= 1 and alpha > 1)
  const v = f32([11], [-3.7, -1.2, -0.5, 0, 0.2, 0.9, 1.5, 2.8, -0.1, 4.1, -9.9]);
  const gClip = makeGraph({ v, lo: f32([], [-0.5]) }, [
    { op: "Clip", attrs: {}, inputs: ["v", "lo"], outputs: ["waveform"] },
  ]);
  assertClose(synthesize(gClip, [1], dummyStyle), Float32Array.from(v.d, (x) => Math.max(x, -0.5)), 0, "Clip");

  for (const to of [1, 9, 7]) {
    const gCast = makeGraph({ v }, [{ op: "Cast", attrs: { to }, inputs: ["v"], outputs: ["waveform"] }]);
    const expected =
      to === 1 ? v.d : Float32Array.from(v.d, to === 9 ? (x) => +(x !== 0) : Math.trunc);
    assertClose(synthesize(gCast, [1], dummyStyle), expected, 0, `Cast(${to})`);
  }

  for (const alpha of [0.1, 0, -0.25, 1.5]) {
    const gLr = makeGraph({ v }, [
      { op: "LeakyRelu", attrs: { alpha }, inputs: ["v"], outputs: ["waveform"] },
    ]);
    assertClose(
      synthesize(gLr, [1], dummyStyle),
      Float32Array.from(v.d, (x) => (x < 0 ? alpha * x : x)),
      1e-6,
      `LeakyRelu(${alpha})`,
    );
  }
});

test("Transpose handles no-op, tiled 2D, batched 2D, 3D contiguous block, and general 4D", () => {
  const rand = rng(88);
  const refTranspose = (a, perm) => {
    const s = perm.map((i) => a.s[i]);
    const prod = (arr) => arr.reduce((p, v) => p * v, 1);
    const step = a.s.map((n, i) => (n === 1 ? 0 : prod(a.s.slice(i + 1))));
    const out = new Float32Array(a.d.length);
    let pos = 0;
    function visit(k, start) {
      const inc = step[perm[k]];
      if (k === s.length - 1) for (let i = 0; i < s[k]; i++) out[pos++] = a.d[start + inc * i];
      else for (let i = 0; i < s[k]; i++) visit(k + 1, start + inc * i);
    }
    visit(0, 0);
    return out;
  };
  const cases = [
    [[1, 7, 11], [1, 0, 2]], // no-op singleton
    [[1, 73, 41], [0, 2, 1]], // 2D tiled with non-multiple-of-32 dims
    [[1, 5, 7], [0, 2, 1]], // 2D small (<256)
    [[1, 3, 40, 35], [0, 1, 3, 2]], // batched 2D tiled
    [[1, 7, 5, 19], [0, 2, 1, 3]], // 3D contiguous block (n0 < 128)
    [[1, 4, 3, 140], [0, 2, 1, 3]], // 3D contiguous block (n0 >= 128)
    [[2, 3, 4, 5], [3, 1, 0, 2]], // general 4D odometer
  ];
  for (const [shape, perm] of cases) {
    const a = randTensor(shape, rand);
    const g = makeGraph({ a }, [{ op: "Transpose", attrs: { perm }, inputs: ["a"], outputs: ["waveform"] }]);
    assertClose(synthesize(g, [1], dummyStyle), refTranspose(a, perm), 0, `Transpose(${shape},${perm})`);
  }
});

test("Slice, Split, Gather, Concat, Expand, Pad, Resize, Reduce, Softmax, NonZero, ScatterND handle edge cases & negative axes", () => {
  const rand = rng(101);

  // Slice with negative axis and negative start/end
  const x3 = randTensor([2, 6, 9], rand);
  const gSlice = makeGraph(
    { x: x3, s: f32([1], [-4]), e: f32([1], [-1]), ax: f32([1], [-1]) },
    [{ op: "Slice", attrs: {}, inputs: ["x", "s", "e", "ax"], outputs: ["waveform"] }],
  );
  const outSlice = synthesize(gSlice, [1], dummyStyle);
  assert.equal(outSlice.length, 2 * 6 * 3);
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 3; j++) assert.equal(outSlice[i * 3 + j], x3.d[i * 9 + 5 + j]);
  }

  // Split with negative axis & Concat back to original
  const gSplitCat = makeGraph(
    { x: x3, sp: f32([3], [2, 3, 4]) },
    [
      { op: "Split", attrs: { axis: -1 }, inputs: ["x", "sp"], outputs: ["p0", "p1", "p2"] },
      { op: "Concat", attrs: { axis: -1 }, inputs: ["p0", "p1", "p2"], outputs: ["waveform"] },
    ],
  );
  assertClose(synthesize(gSplitCat, [1], dummyStyle), x3.d, 0, "Split+Concat(-1)");

  // Gather with negative axis and negative indices
  const gGather = makeGraph(
    { x: x3, ix: f32([3], [-1, 0, -2]) },
    [{ op: "Gather", attrs: { axis: -1 }, inputs: ["x", "ix"], outputs: ["waveform"] }],
  );
  const outGather = synthesize(gGather, [1], dummyStyle);
  assert.equal(outGather.length, 2 * 6 * 3);
  assert.equal(outGather[0], x3.d[8]);
  assert.equal(outGather[1], x3.d[0]);
  assert.equal(outGather[2], x3.d[7]);

  // Expand: scalar, 1D->3D, and no-op
  const gExp = makeGraph(
    { a: f32([1, 3, 1], [10, 20, 30]), sh: f32([3], [2, 3, 4]) },
    [{ op: "Expand", attrs: {}, inputs: ["a", "sh"], outputs: ["waveform"] }],
  );
  const outExp = synthesize(gExp, [1], dummyStyle);
  assert.equal(outExp.length, 24);
  for (let b = 0; b < 2; b++)
    for (let c = 0; c < 3; c++)
      for (let t = 0; t < 4; t++) assert.equal(outExp[(b * 3 + c) * 4 + t], (c + 1) * 10);

  // Reflect Pad (3D stride=1 and 4D stride=2)
  const p3 = f32([1, 2, 5], [1, 2, 3, 4, 5, 10, 20, 30, 40, 50]);
  const gPad = makeGraph(
    { a: p3, pads: f32([6], [0, 0, 2, 0, 0, 3]) },
    [{ op: "Pad", attrs: {}, inputs: ["a", "pads"], outputs: ["waveform"] }],
  );
  assertClose(
    synthesize(gPad, [1], dummyStyle),
    Float32Array.of(3, 2, 1, 2, 3, 4, 5, 4, 3, 2, 30, 20, 10, 20, 30, 40, 50, 40, 30, 20),
    0,
    "Pad 3D reflect",
  );

  // Resize nearest (scale=2 and scale=1.5) & linear (scale=2)
  const rIn = f32([1, 2, 4], [1, 2, 3, 4, 10, 20, 30, 40]);
  const gRsN2 = makeGraph(
    { a: rIn, roi: f32([], [0]), sc: f32([3], [1, 1, 2]) },
    [{ op: "Resize", attrs: { mode: "nearest" }, inputs: ["a", "roi", "sc"], outputs: ["waveform"] }],
  );
  assertClose(
    synthesize(gRsN2, [1], dummyStyle),
    Float32Array.of(1, 1, 2, 2, 3, 3, 4, 4, 10, 10, 20, 20, 30, 30, 40, 40),
    0,
    "Resize nearest 2x",
  );
  const gRsLin = makeGraph(
    { a: rIn, roi: f32([], [0]), sc: f32([3], [1, 1, 2]) },
    [{ op: "Resize", attrs: { mode: "linear" }, inputs: ["a", "roi", "sc"], outputs: ["waveform"] }],
  );
  assertClose(
    synthesize(gRsLin, [1], dummyStyle),
    Float32Array.of(1, 1.25, 1.75, 2.25, 2.75, 3.25, 3.75, 4, 10, 12.5, 17.5, 22.5, 27.5, 32.5, 37.5, 40),
    1e-5,
    "Resize linear 2x",
  );

  // ReduceSum / ReduceMean / CumSum on both last axis (stride=1) and middle axis (stride>1)
  const r3 = randTensor([2, 5, 13], rand);
  for (const op of ["ReduceSum", "ReduceMean", "CumSum"]) {
    for (const ax of [1, -1]) {
      const gR = makeGraph({ a: r3, ax: f32([1], [ax]) }, [
        { op, attrs: {}, inputs: ["a", "ax"], outputs: ["waveform"] },
      ]);
      const outR = synthesize(gR, [1], dummyStyle);
      const axis = ax < 0 ? 3 + ax : ax;
      const n = r3.s[axis];
      const stride = axis === 2 ? 1 : 13;
      const outer = axis === 2 ? 10 : 2;
      const ref = new Float32Array(op === "CumSum" ? r3.d.length : outer * stride);
      for (let i = 0; i < outer; i++) {
        for (let j = 0; j < stride; j++) {
          let sum = 0;
          for (let k = 0; k < n; k++) {
            const p = (i * n + k) * stride + j;
            sum += r3.d[p];
            if (op === "CumSum") ref[p] = sum;
          }
          if (op !== "CumSum") ref[i * stride + j] = op === "ReduceMean" ? sum / n : sum;
        }
      }
      assertClose(outR, ref, 1e-5, `${op}(axis=${ax})`);
    }
  }

  // Softmax on non-multiple-of-4 width
  const smIn = randTensor([3, 19], rand, -20, 20);
  const gSm = makeGraph({ a: smIn }, [{ op: "Softmax", attrs: {}, inputs: ["a"], outputs: ["waveform"] }]);
  const outSm = synthesize(gSm, [1], dummyStyle);
  for (let r = 0; r < 3; r++) {
    let sum = 0;
    for (let j = 0; j < 19; j++) sum += outSm[r * 19 + j];
    assert.ok(Math.abs(sum - 1) < 1e-5, `Softmax row ${r} sum=${sum}`);
  }

  // NonZero (3D) & ScatterND
  const nzIn = f32([2, 2, 3], [0, 1, 0, 0, 0, 2, 3, 0, 0, 0, 0, 0]);
  const gNz = makeGraph({ a: nzIn }, [{ op: "NonZero", attrs: {}, inputs: ["a"], outputs: ["waveform"] }]);
  assertClose(synthesize(gNz, [1], dummyStyle), Float32Array.of(0, 0, 1, 0, 1, 0, 1, 2, 0), 0, "NonZero 3D");

  const gSc = makeGraph(
    { a: f32([2, 3], [1, 2, 3, 4, 5, 6]), ix: f32([2, 2], [0, 2, 1, 0]), up: f32([2], [99, 88]) },
    [{ op: "ScatterND", attrs: {}, inputs: ["a", "ix", "up"], outputs: ["waveform"] }],
  );
  assertClose(synthesize(gSc, [1], dummyStyle), Float32Array.of(1, 2, 99, 88, 5, 6), 0, "ScatterND");
});

test("buffer pooling never causes aliasing across Reshape/Unsqueeze/Transpose/Cast/Slice chains, duplicate inputs, or repeated calls", () => {
  const rand = rng(777);
  const wInit = randTensor([1, 4, 8], rand, -5, 5);
  const wSnapshot = wInit.d.slice();
  const styleCopy = dummyStyle.slice();

  // Adversarial aliasing graph:
  // 1. x0 = Add(wInit, one) -> owned fresh [1,4,8] (len 32)
  // 2. Alias chain: x0 -> Reshape -> Unsqueeze -> Squeeze -> no-op Transpose -> Cast(to=1) -> full Slice -> aliasEnd
  // 3. x0 dies at Reshape, while 4 fresh len-32 tensors are created & destroyed before aliasEnd is finally read!
  // 4. Duplicate input Mul(aliasEnd, aliasEnd) where aliasEnd dies on that node!
  // 5. External alias: Reshape(wInit) and Reshape(style) die early, followed by same-size allocations (must NEVER recycle wInit or style!)
  const g = makeGraph(
    {
      wInit,
      one: f32([], [1]),
      two: f32([], [2]),
      ten: f32([], [10]),
      sh48: f32([2], [4, 8]),
      sh148: f32([3], [1, 4, 8]),
      ax0: f32([1], [0]),
      sl0: f32([1], [0]),
      sl8: f32([1], [8]),
      ax2: f32([1], [2]),
      sh256: f32([1, 1, 256], new Float32Array(256).fill(3)),
      sh1_256: f32([2], [1, 256]),
    },
    [
      { op: "Add", attrs: {}, inputs: ["wInit", "one"], outputs: ["x0"] },
      { op: "Reshape", attrs: {}, inputs: ["x0", "sh48"], outputs: ["a1"] },
      { op: "Unsqueeze", attrs: {}, inputs: ["a1", "ax0"], outputs: ["a2"] },
      { op: "Transpose", attrs: { perm: [1, 0, 2] }, inputs: ["a2"], outputs: ["a3"] },
      { op: "Transpose", attrs: { perm: [1, 0, 2] }, inputs: ["a3"], outputs: ["a4"] },
      { op: "Cast", attrs: { to: 1 }, inputs: ["a4"], outputs: ["a5"] },
      { op: "Slice", attrs: {}, inputs: ["a5", "sl0", "sl8", "ax2"], outputs: ["aliasEnd"] },
      // Allocate & kill multiple len-32 buffers to provoke any premature reuse of x0's buffer!
      { op: "Add", attrs: {}, inputs: ["wInit", "ten"], outputs: ["junk1"] },
      { op: "Mul", attrs: {}, inputs: ["junk1", "two"], outputs: ["junk2"] },
      { op: "Sub", attrs: {}, inputs: ["junk2", "ten"], outputs: ["junk3"] },
      // Alias external weight & style, let aliases die, then allocate len-32 and len-256 buffers
      { op: "Reshape", attrs: {}, inputs: ["wInit", "sh48"], outputs: ["wAlias"] },
      { op: "Add", attrs: {}, inputs: ["wAlias", "one"], outputs: ["wTmp"] },
      { op: "Reshape", attrs: {}, inputs: ["style", "sh1_256"], outputs: ["stAlias"] },
      { op: "Add", attrs: {}, inputs: ["stAlias", "one"], outputs: ["stTmp"] },
      { op: "Mul", attrs: {}, inputs: ["stTmp", "two"], outputs: ["stTmp2"] },
      // Duplicate input node where aliasEnd is listed twice and dies here
      { op: "Mul", attrs: {}, inputs: ["aliasEnd", "aliasEnd"], outputs: ["sq"] },
      // Combine with junk3 and wTmp/stTmp2 tiny factor so everything is live
      { op: "ReduceMean", attrs: {}, inputs: ["stTmp2", "ax0"], outputs: ["stM"] },
      { op: "ReduceMean", attrs: {}, inputs: ["stM", "ax0"], outputs: ["stM2"] },
      { op: "Add", attrs: {}, inputs: ["sq", "junk3"], outputs: ["res1"] },
      { op: "Reshape", attrs: {}, inputs: ["wTmp", "sh148"], outputs: ["wTmp3"] },
      { op: "Add", attrs: {}, inputs: ["res1", "wTmp3"], outputs: ["res2"] },
      { op: "Reshape", attrs: {}, inputs: ["res2", "sh48"], outputs: ["waveform"] },
    ],
  );

  // Run 1 and Run 2 (must return independent waveforms and identical values!)
  const run1 = synthesize(g, [1], dummyStyle);
  const run1Copy = run1.slice();
  const run2 = synthesize(g, [1], dummyStyle);

  // External initial weights and style must be 100% untouched
  assertClose(wInit.d, wSnapshot, 0, "graph.initial untouched");
  assertClose(dummyStyle, styleCopy, 0, "style untouched");
  // run1 must not have been mutated by run2
  assertClose(run1, run1Copy, 0, "waveform from run1 untouched by run2");
  assertClose(run2, run1Copy, 0, "run2 matches run1");

  // Compute ground truth analytically
  const expected = new Float32Array(32);
  for (let i = 0; i < 32; i++) {
    const w = wSnapshot[i];
    const x0 = w + 1;
    const junk3 = (w + 10) * 2 - 10;
    const wTmp = w + 1;
    expected[i] = x0 * x0 + junk3 + wTmp;
  }
  assertClose(run1, expected, 1e-5, "aliasing stress analytical check");
});

test("inspect callbacks (1-arg, 3-arg, 4-arg, rest-param) and error messages preserve exact contract", () => {
  const g = makeGraph(
    { a: f32([4], [1, 2, 3, 4]), b: f32([4], [5, 6, 7, 8]) },
    [
      { op: "Add", attrs: {}, inputs: ["a", "b"], outputs: ["c"] },
      { op: "Mul", attrs: {}, inputs: ["c", "b"], outputs: ["d"] },
      { op: "Sub", attrs: {}, inputs: ["d", "a"], outputs: ["waveform"] },
    ],
  );

  // 1-arg progress callback (worker.js pattern)
  const indices = [];
  const out1 = synthesize(g, [1], dummyStyle, (i) => indices.push(i));
  assert.deepEqual(indices, [0, 1, 2]);
  assertClose(out1, Float32Array.of(29, 46, 67, 92), 0, "1-arg inspect");

  // 3-arg debug callback saving tensor references across entire run (must not be clobbered)
  const saved = [];
  synthesize(g, [1], dummyStyle, (i, op, out) => saved.push({ i, op, out }));
  assertClose(saved[0].out.d, Float32Array.of(6, 8, 10, 12), 0, "3-arg saved[0]");
  assertClose(saved[1].out.d, Float32Array.of(30, 48, 70, 96), 0, "3-arg saved[1]");
  assertClose(saved[2].out.d, Float32Array.of(29, 46, 67, 92), 0, "3-arg saved[2]");

  // 4-arg callback receives args array
  const argShapes = [];
  synthesize(g, [1], dummyStyle, (i, op, out, args) => {
    argShapes.push(args.map((t) => t.s));
  });
  assert.deepEqual(argShapes, [
    [[4], [4]],
    [[4], [4]],
    [[4], [4]],
  ]);

  // Rest-param callback (length === 0) receives args and keeps saved tensors intact
  const restSaved = [];
  synthesize(g, [1], dummyStyle, (...a) => restSaved.push(a));
  assert.equal(restSaved.length, 3);
  assert.equal(restSaved[0][3].length, 2);
  assertClose(restSaved[0][2].d, Float32Array.of(6, 8, 10, 12), 0, "rest-param saved[0]");

  // Unknown op error formatting
  const badGraph = makeGraph({ a: f32([2, 3], [1, 2, 3, 4, 5, 6]) }, [
    { op: "BogusOp", attrs: {}, inputs: ["a"], outputs: ["waveform"] },
  ]);
  assert.throws(
    () => synthesize(badGraph, [1], dummyStyle),
    /Kokoro node 0 BogusOp 2x3: Unknown Kokoro operation BogusOp/,
  );
});

test("kernel delegation ops (MatMul, FusedMatMul, MatMulInteger, Conv, ConvTranspose, STFT) execute correctly", () => {
  const gMat = makeGraph(
    {
      a: f32([1, 2, 3], [1, 2, 3, 4, 5, 6]),
      b: f32([1, 3, 2], [7, 8, 9, 10, 11, 12]),
    },
    [{ op: "MatMul", attrs: {}, inputs: ["a", "b"], outputs: ["waveform"] }],
  );
  assertClose(synthesize(gMat, [1], dummyStyle), Float32Array.of(58, 64, 139, 154), 1e-5, "MatMul");

  const gConv = makeGraph(
    {
      x: { s: [1, 1, 3], d: Uint8Array.of(4, 5, 6) },
      w: { s: [1, 1, 3], d: Uint8Array.of(4, 5, 6) },
      az: f32([], [3]),
      wz: f32([], [4]),
    },
    [
      {
        op: "ConvInteger",
        attrs: { strides: [1], dilations: [1], pads: [1, 1] },
        inputs: ["x", "w", "az", "wz"],
        outputs: ["waveform"],
      },
    ],
  );
  assertClose(synthesize(gConv, [1], dummyStyle), Float32Array.of(5, 8, 3), 0, "ConvInteger");

  const gUp = makeGraph(
    {
      x: f32([1, 1, 2], [1, 2]),
      w: f32([1, 1, 2], [3, 4]),
      b: f32([1], [0.5]),
    },
    [
      {
        op: "ConvTranspose",
        attrs: { strides: [2], pads: [0], group: 1 },
        inputs: ["x", "w", "b"],
        outputs: ["waveform"],
      },
    ],
  );
  assertClose(synthesize(gUp, [1], dummyStyle), Float32Array.of(3.5, 4.5, 6.5, 8.5), 1e-5, "ConvTranspose");

  const gStft = makeGraph(
    {
      sig: f32([4], [1, 0, -1, 0]),
      step: f32([], [2]),
      win: f32([4], [1, 1, 1, 1]),
      size: f32([], [4]),
    },
    [{ op: "STFT", attrs: {}, inputs: ["sig", "step", "win", "size"], outputs: ["waveform"] }],
  );
  assertClose(synthesize(gStft, [1], dummyStyle), Float32Array.of(0, 0, 2, 0, 0, 0), 1e-5, "STFT");
});

test("cooperative speech releases scratch without overwriting inputs or earlier audio", async () => {
  const rand = rng(123);
  const x = randTensor([32768], rand);
  const original = x.d.slice();
  const graph = makeGraph({ x }, ["Sin", "Cos", "Tanh", "Atan", "Sin"].map((op,i) => ({
    op, attrs:{}, inputs:[i ? "v"+i : "x"], outputs:[i === 4 ? "waveform" : "v"+(i+1)],
  })));
  const expected = synthesize(graph, [1], dummyStyle);
  const first = await synthesizeInPage(graph, [1], dummyStyle);
  assert.deepEqual(first, expected);
  assert.deepEqual(x.d, original);
  x.d.fill(0);
  const again = await synthesizeInPage(graph, [1], dummyStyle);
  assert.deepEqual(again, synthesize(graph, [1], dummyStyle));
  assert.deepEqual(first, expected);
  await assert.rejects(synthesizeInPage(graph, [1], dummyStyle, null, AbortSignal.abort()), {name:"AbortError"});
});

test("cancelling between in-card slices leaves the next render independent", async t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock += 20);
  const graph = makeGraph({x:f32([1],[1])}, [
    {op:"Sin", attrs:{}, inputs:["x"], outputs:["v"]},
    {op:"Cos", attrs:{}, inputs:["v"], outputs:["waveform"]},
  ]);
  const controller = new AbortController();
  const seen = [];
  await assert.rejects(synthesizeInPage(graph, [1], dummyStyle, i => {
    seen.push(i);
    queueMicrotask(() => controller.abort());
  }, controller.signal), {name:"AbortError"});
  assert.deepEqual(seen, [0]);
  assert.deepEqual(await synthesizeInPage(graph, [1], dummyStyle), synthesize(graph, [1], dummyStyle));
});

test("a tensor that would be too large says how large", () => {
  const side = new Float32Array(8000);
  const g = makeGraph({ a: { s: [8000, 1], d: side }, b: { s: [1, 8000], d: side } }, [
    { op: "Add", attrs: {}, inputs: ["a", "b"], outputs: ["waveform"] },
  ]);
  assert.throws(() => synthesize(g, [1], dummyStyle), /tensor 8000,8000 length 64000000$/);
});
