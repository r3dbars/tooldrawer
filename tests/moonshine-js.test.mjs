import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseModel } from "../src/tools/kokoro-js/model.js";
import { runGraph } from "../src/tools/moonshine-js/graph.js";
import { decodeTokens, maxLength, prepareModels, readTokenizer, transcribe } from "../src/tools/moonshine-js/transcriber.js";
import lock from "../src/tools/model-files.json" with { type: "json" };

const run = steps => {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
};
const t = (s, d) => ({ s, d: d instanceof Float32Array || d instanceof Uint8Array ? d : Float32Array.from(d) });
// A hand-built graph in the shape parseModel(bytes, true) returns.
const graph = (nodes, inputs, outputs, initial = new Map()) => ({ initial, nodes, last: new Map(), inputs, outputs });
const node = (op, inputs, outputs, attrs = {}) => ({ op, inputs, outputs, attrs });
const one = (op, args, attrs, extra = new Map()) => {
  const names = args.map((_, i) => "x" + i);
  return run(runGraph(graph([node(op, names, ["y"], attrs)], names, ["y"], extra), Object.fromEntries(names.map((n, i) => [n, args[i]])))).y;
};

test("Moonshine gives a short clip room for a few words and rounds partial seconds up", () => {
  assert.equal(maxLength(8000), 9, "half a second still allows 8 new tokens, not 1");
  assert.equal(maxLength(15999), 9);
  assert.equal(maxLength(16000 * 1.5), 10, "1.5 s rounds up to 9 tokens, not floored to 6");
  assert.equal(maxLength(16000 * 11), 67, "whole seconds keep 6 tokens per second");
});

test("Moonshine decoding follows the tokenizer: specials skipped, bytes fused, one leading space stripped", () => {
  const tokenizer = readTokenizer({
    model: { vocab: { "<unk>": 0, "<s>": 1, "</s>": 2, "<0xC3>": 3, "<0xA9>": 4, "\u2581caf": 5, "\u2581the": 6, "\u2581end": 7 } },
    added_tokens: [{ id: 0, content: "<unk>", special: true }, { id: 1, content: "<s>", special: true },
      { id: 2, content: "</s>", special: true }, { id: 8, content: "<<ST_0>>", special: true }],
  });
  assert.equal(decodeTokens([1, 6, 5, 3, 4, 8, 7, 2], tokenizer), "the café end");
  // A lone continuation byte cannot decode: the replacement character, as in the tokenizer library.
  assert.equal(decodeTokens([1, 4, 2], tokenizer), "\uFFFD");
});

test("Slice handles steps, negative bounds and out-of-range ends like ONNX", () => {
  const x = t([2, 6], [0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15]);
  const slice = (starts, ends, axes, steps) => {
    const args = [x, t([starts.length], starts), t([ends.length], ends)];
    if (axes) args.push(t([axes.length], axes));
    if (steps) args.push(t([steps.length], steps));
    return one("Slice", args);
  };
  let y = slice([0], [9.2e18], [1], [2]);
  assert.deepEqual([y.s, [...y.d]], [[2, 3], [0, 2, 4, 10, 12, 14]]);
  y = slice([1], [9.2e18], [-1], [2]);
  assert.deepEqual([y.s, [...y.d]], [[2, 3], [1, 3, 5, 11, 13, 15]]);
  y = slice([0], [-2], [0]);
  assert.deepEqual([y.s, [...y.d]], [[0, 6], []]);
  y = slice([-1, 4], [9.2e18, 100], [0, 1]);
  assert.deepEqual([y.s, [...y.d]], [[1, 2], [14, 15]]);
});

test("DynamicQuantizeLinear matches ONNX Runtime's float32 scale and round-half-to-even", () => {
  // Scale 1: halves round to even, the zero point is the rounded -min.
  const { q, s: scale, z: zero } = run(runGraph(graph([node("DynamicQuantizeLinear", ["x"], ["q", "s", "z"])], ["x"], ["q", "s", "z"]),
    { x: t([6], [-100, 0.5, 1.5, 2.5, -0.5, 155]) }));
  assert.equal(scale.d[0], 1);
  assert.equal(zero.d[0], 100);
  assert.deepEqual([...q.d], [0, 100, 102, 102, 100, 255]);
  // An all-positive input keeps zero in range with a zero point of 0.
  const { q: q2, s: s2, z: z2 } = run(runGraph(graph([node("DynamicQuantizeLinear", ["x"], ["q", "s", "z"])], ["x"], ["q", "s", "z"]),
    { x: t([3], [0.1, 0.2, 0.3]) }));
  assert.equal(s2.d[0], Math.fround(Math.fround(0.30000001192092896) / 255));
  assert.equal(z2.d[0], 0);
  assert.deepEqual([...q2.d], [85, 170, 255]);
});

test("MatMulInteger subtracts both zero points exactly, for one row and for many", () => {
  for (const m of [1, 5]) {
    const k = 7, n = 9;
    const a = Uint8Array.from({ length: m * k }, (_, i) => (i * 37 + 11) % 256);
    const b = Uint8Array.from({ length: k * n }, (_, i) => (i * 91 + 3) % 256);
    const y = one("MatMulInteger", [t([1, m, k], a), t([k, n], b), t([], [131]), t([], [141])]);
    assert.deepEqual(y.s, [1, m, n]);
    for (let r = 0; r < m; r++) for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let p = 0; p < k; p++) sum += (a[r * k + p] - 131) * (b[p * n + j] - 141);
      assert.equal(y.d[r * n + j], sum);
    }
  }
});

test("a large quantized weight stays uint8: Transpose and DequantizeLinear only describe the MatMul", () => {
  const rows = 1100, cols = 1000, k = cols;
  const weights = Uint8Array.from({ length: rows * cols }, (_, i) => (i * 7) % 256);
  const initial = new Map([["w", t([rows, cols], weights)], ["scale", t([], [0.5])], ["zero", t([], [129])]]);
  const g = graph([
    node("Transpose", ["w"], ["wt"]),
    node("DequantizeLinear", ["wt", "scale", "zero"], ["deq"]),
    node("MatMul", ["x", "deq"], ["y"]),
  ], ["x"], ["y"], initial);
  const x = Float32Array.from({ length: k }, (_, i) => Math.sin(i));
  const y = run(runGraph(g, { x: t([1, 1, k], x) })).y;
  assert.deepEqual(y.s, [1, 1, rows]);
  for (const j of [0, 1, 517, rows - 1]) {
    let sum = 0;
    for (let p = 0; p < k; p++) sum += x[p] * (weights[j * cols + p] - 129) * 0.5;
    assert.ok(Math.abs(y.d[j] - sum) <= 1e-4 * Math.max(1, Math.abs(sum)), j + ": " + y.d[j] + " vs " + sum);
  }
});

test("If runs only the chosen branch, which reads enclosing values", () => {
  const branch = op => graph([node(op, ["a", "b"], ["out"])], [], ["out"]);
  const g = graph([node("If", ["cond"], ["y"], { then_branch: branch("Add"), else_branch: branch("Mul") })], ["cond", "a", "b"], ["y"]);
  const feeds = cond => ({ cond: t([1], [cond]), a: t([2], [3, 4]), b: t([2], [5, 6]) });
  assert.deepEqual([...run(runGraph(g, feeds(1))).y.d], [8, 10]);
  assert.deepEqual([...run(runGraph(g, feeds(0))).y.d], [15, 24]);
});

test("Erf, Neg, Trilu, InstanceNormalization and Constant follow ONNX", () => {
  const erf = one("Erf", [t([5], [-3, -0.5, 0, 0.3, 2])]);
  for (const [i, want] of [[0, -0.9999779095], [1, -0.5204998778], [2, 0], [3, 0.3286267595], [4, 0.9953222650]])
    assert.ok(Math.abs(erf.d[i] - want) < 2e-7, i + ": " + erf.d[i]);
  assert.deepEqual([...one("Neg", [t([2], [1, -2])]).d], [-1, 2]);
  assert.deepEqual([...one("Trilu", [t([3, 3], [1, 2, 3, 4, 5, 6, 7, 8, 9]), t([], [1])], { upper: 1 }).d], [0, 2, 3, 0, 0, 6, 0, 0, 0]);
  const norm = one("InstanceNormalization", [t([1, 1, 4], [1, 2, 3, 4]), t([1], [2]), t([1], [1])], { epsilon: 0 });
  const sd = Math.sqrt(1.25);
  assert.deepEqual([...norm.d].map(v => +v.toFixed(5)), [-1.5, -0.5, 0.5, 1.5].map(v => +(2 * v / sd + 1).toFixed(5)));
  const value = t([0, 8, 1, 36], new Float32Array(0));
  assert.equal(run(runGraph(graph([node("Constant", [], ["y"], { value })], [], ["y"]), {})).y, value);
});

// The pinned model files, when `npm run models -- --cache` has stored them.
const dir = process.env.QA_MODEL_DIR || "dist/qa-models";
const files = lock["moonshine-tiny-ONNX"].files;
const pinned = name => {
  const path = dir + "/" + files[name].sha256 + ".bin";
  if (!existsSync(path)) return null;
  const bytes = new Uint8Array(readFileSync(path));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), files[name].sha256);
  return bytes;
};
const names = ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx", "tokenizer.json"];
const missing = names.some(name => !existsSync(dir + "/" + files[name].sha256 + ".bin"));

// 16-bit PCM mono WAV at 16 kHz, as public/examples/jfk.wav.
function samples(path) {
  const b = readFileSync(path), view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 12;
  while (b.toString("ascii", p, p + 4) !== "data") p += 8 + view.getUint32(p + 4, true);
  const n = view.getUint32(p + 4, true) / 2, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(p + 8 + 2 * i, true) / 32768;
  assert.equal(view.getUint32(24, true), 16000);
  return out;
}

test("plain JavaScript Moonshine transcribes the built-in sample exactly like the WebAssembly path",
  { skip: missing && "run npm run models -- --cache (or set QA_MODEL_DIR) for the pinned Moonshine files" }, () => {
    const [encoder, decoder, tokens] = names.map(pinned);
    const models = {
      encoder: parseModel(encoder, true),
      decoder: parseModel(decoder, true),
      tokenizer: readTokenizer(JSON.parse(new TextDecoder().decode(tokens))),
    };
    prepareModels(models);
    const result = run(transcribe(models, samples("public/examples/jfk.wav")));
    // Transformers.js 4.3.2 with ONNX Runtime gives this text for the same samples.
    assert.equal(result.text, "And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.");
    assert.equal(result.tokens, 27);
  });
