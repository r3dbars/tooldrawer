// The denoiser's SIMD layer must give the same bits as the scalar layer it
// replaces. Checked against a plain copy of the scalar arithmetic on random
// layers of every shape, and on the pinned denoiser itself when it is cached.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { functionBody, loadDenoiser, withSimdLayer } from "../src/tools/denoise-simd.js";
import models from "../src/tools/model-files.json" with { type: "json" };

// ---- A stand-in module: 49 functions, the last as long as the real layer. ----
const leb = n => { const out = []; for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128); return [...out, n]; };
const section = (id, ...content) => [id, ...leb(content.flat().length), ...content.flat()];
const name = s => [s.length, ...Buffer.from(s)];
const STACK = 65536, SIZE = 4531;
function standIn(size = SIZE, count = 49) {
  const body = [...leb(size), 0, ...Array(size - 2).fill(1), 0x0b];
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 3, 0x7f, 0x7f, 0x7f, 0]),
    ...section(3, [count, ...Array(count).fill(0)]),
    ...section(5, [1, 0, 16]),
    ...section(6, [1, 0x7f, 1, 0x41, 0x80, 0x80, 0x04, 0x0b]),
    ...section(7, [2, ...name("layer"), 0, count - 1, ...name("memory"), 2, 0]),
    ...section(10, [count, ...Array(count - 1).fill([2, 0, 0x0b]).flat(), ...body]),
    ...section(0, name("end"), [7, 7, 7])]);
}

test("only the linear layer's body changes", () => {
  const before = standIn(), after = withSimdLayer(before);
  assert.notEqual(after, before);
  assert.equal(WebAssembly.validate(after), true);
  const a = functionBody(before, 48), b = functionBody(after, 48);
  assert.deepEqual(after.subarray(b.end), before.subarray(a.end), "everything after it is kept");
  for (const i of [0, 47]) {
    const x = functionBody(before, i), y = functionBody(after, i);
    assert.deepEqual(after.subarray(y.start, y.end), before.subarray(x.start, x.end));
  }
  // Another module, or a new version of this one, is left alone.
  for (const other of [standIn(SIZE + 1), standIn(SIZE, 48), Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])])
    assert.equal(withSimdLayer(other), other);
});

test("a browser without SIMD keeps the package's own module", t => {
  t.mock.method(WebAssembly, "validate", () => false);
  const before = standIn();
  assert.equal(withSimdLayer(before), before);
});

const f = Math.fround;
// The scalar layer: floats are added one at a time, in this order.
function scalar({ rows, cols, floats, bytes, index, scale, bias, diagonal }, input) {
  const out = new Float32Array(rows);
  const add = (r, v) => { out[r] = f(out[r] + v); };
  if (floats && index) {
    let at = 0;
    for (let r = 0, k = 0; r < rows; r += 8) for (let n = index[k++]; n--; k++, at += 32)
      for (let c = 0; c < 4; c++) for (let j = 0; j < 8; j++) add(r + j, f(floats[at + c * 8 + j] * input[index[k] + c]));
  } else if (floats) {
    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) add(r, f(floats[c * rows + r] * input[c]));
  } else if (bytes) {
    const q = Int8Array.from(input, v => Math.floor(f(v * 127) + 0.5));
    let at = 0, k = 0;
    for (let r = 0; r < rows; r += 8) for (let b = 0, n = index ? index[k++] : cols / 4; b < n; b++, at += 32) {
      const from = index ? index[k++] : b * 4;
      for (let j = 0; j < 8; j++) {
        let sum = 0;
        for (let c = 0; c < 4; c++) sum += bytes[at + j * 4 + c] * q[from + c];
        add(r + j, f(sum));
      }
    }
    for (let r = 0; r < rows; r++) out[r] = f(out[r] * scale[r]);
  }
  if (bias) for (let r = 0; r < rows; r++) add(r, bias[r]);
  if (diagonal) for (let g = 0; g < 3; g++) for (let c = 0; c < cols; c++) add(g * cols + c, f(diagonal[g * cols + c] * input[c]));
  return out;
}

test("every kind of layer matches the scalar arithmetic bit for bit", async () => {
  const { instance: { exports: { layer, memory } } } = await WebAssembly.instantiate(withSimdLayer(standIn()));
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const real = (n, size = 1) => Float32Array.from({ length: n }, () => (random() * 2 - 1) * size);
  const byte = n => Int8Array.from({ length: n }, () => Math.floor(random() * 256) - 128);
  // For each group of 8 rows: how many 4-column blocks, then each one's first column.
  const blocks = (rows, cols) => Int32Array.from(Array.from({ length: rows / 8 }, () => {
    const chosen = Array.from({ length: cols / 4 }, (_, c) => c * 4).filter(() => random() < 0.4);
    return [chosen.length, ...chosen];
  }).flat());
  const count = (index, rows) => index.length - rows / 8;
  const run = (spec, input) => {
    const heap = new Uint8Array(memory.buffer).fill(0xa5);
    // Leave the layer's 2 KB of scratch space below the stack pointer free.
    let at = STACK;
    const put = data => {
      if (!data) return 0;
      const from = at;
      heap.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), from);
      at = (at + data.byteLength + 15) & ~15;
      return from;
    };
    const { rows, cols, floats, bytes, index, scale, bias, diagonal } = spec;
    const x = put(input), y = put(new Float32Array(rows + 4).fill(NaN)), kept = at;
    const fields = [put(bias), 0, put(bytes), put(floats), put(index), put(diagonal), put(scale), cols, rows];
    const header = put(Int32Array.from(fields));
    assert.ok(at < memory.buffer.byteLength);
    const before = heap.slice(kept, at);
    layer(header, y, x);
    assert.deepEqual(heap.slice(kept, at), before, "the layer's own data is only read");
    const out = new Float32Array(memory.buffer.slice(y, y + (rows + 4) * 4));
    assert.ok(out.subarray(rows).every(Number.isNaN), "nothing is written past the last row");
    assert.deepEqual(new Uint32Array(memory.buffer.slice(y, y + rows * 4)), new Uint32Array(scalar(spec, input).buffer), JSON.stringify([rows, cols, fields]));
  };
  for (let round = 0; round < 6; round++) {
    for (const [rows, cols] of [[16, 5], [128, 195], [32, 12], [1, 384], [7, 9], [24, 8], [8, 0]]) {
      const extra = { bias: round % 2 ? real(rows) : null };
      run({ rows, cols, floats: real(rows * cols), ...extra }, real(cols, 4));
    }
    for (const [rows, cols] of [[8, 4], [24, 32], [384, 128]]) {
      const index = blocks(rows, cols), n = count(index, rows);
      const extra = { index, bias: round % 2 ? real(rows) : null, diagonal: rows === 3 * cols ? real(rows) : null };
      run({ rows, cols, floats: real(n * 32), ...extra }, real(cols, 4));
      run({ rows, cols, bytes: byte(n * 32), scale: real(rows, 0.01), ...extra }, real(cols));
      run({ rows, cols, bytes: byte(rows * cols), scale: real(rows, 0.01), bias: extra.bias, diagonal: extra.diagonal }, real(cols));
    }
    run({ rows: 24, cols: 8, bias: real(24), diagonal: real(24) }, real(8));
  }
  // The widest layer kept in integers, at the largest values: 1,024 * 128 * 127 < 2^24.
  run({ rows: 8, cols: 1024, bytes: new Int8Array(8192).fill(-128), scale: real(8) }, new Float32Array(1024).fill(-1));
  assert.throws(() => run({ rows: 8, cols: 1028, bytes: new Int8Array(8224), scale: real(8) }, new Float32Array(1028)), WebAssembly.RuntimeError);
});

test("only the pinned module is changed, and only while the denoiser starts", async t => {
  const pinned = standIn(), other = pinned.slice();
  other[other.length - 1] ^= 1; // The same layer in a module that is not the pinned file.
  const hash = createHash("sha256").update(pinned).digest("hex");
  const native = WebAssembly.instantiate, built = [];
  let refuse = false;
  t.mock.method(WebAssembly, "instantiate", async (bytes, ...rest) => {
    built.push(bytes);
    if (refuse && bytes !== pinned) throw new WebAssembly.CompileError("refused");
    return native.call(WebAssembly, bytes, ...rest);
  });
  const outer = WebAssembly.instantiate;
  let loads = 0;
  const start = async bytes => {
    built.length = loads = 0;
    const exports = await loadDenoiser({ load: async () => {
      loads++;
      return (await WebAssembly.instantiate(bytes)).instance.exports;
    } }, hash);
    assert.equal(typeof exports.layer, "function");
    assert.equal(WebAssembly.instantiate, outer, "the original function is back");
    assert.equal(loads, 1);
    return built.map(b => b === bytes ? "original" : "simd");
  };
  assert.deepEqual(await start(pinned), ["simd"]);
  assert.deepEqual(await start(other), ["original"]);
  // A runtime that will not start the changed module gets the original in the same load.
  refuse = true;
  assert.deepEqual(await start(pinned), ["simd", "original"]);
  refuse = false;
  // A page without crypto.subtle cannot tell which module it has.
  const digest = t.mock.method(crypto.subtle, "digest", () => { throw Error("unavailable"); });
  assert.deepEqual(await start(pinned), ["original"]);
  digest.mock.restore();
  await assert.rejects(loadDenoiser({ load: async () => { throw Error("no memory"); } }), /no memory/);
  assert.equal(WebAssembly.instantiate, outer);
});

// With the pinned denoiser saved by `npm run models -- --cache`.
const [[, pin]] = Object.entries(models.rnnoise.files), saved = `dist/qa-models/${pin.sha256}.bin`;
test("the pinned denoiser cleans audio to the same samples", { skip: !existsSync(saved) && "run npm run models -- --cache first" }, async t => {
  const source = readFileSync(saved);
  assert.equal(createHash("sha256").update(source).digest("hex"), pin.sha256);
  globalThis.WorkerGlobalScope = class {};
  t.after(() => delete globalThis.WorkerGlobalScope);
  const { Rnnoise } = await import("data:text/javascript;base64," + source.toString("base64"));
  const instantiate = WebAssembly.instantiate, built = [];
  t.mock.method(WebAssembly, "instantiate", (bytes, ...rest) => { built.push(bytes); return instantiate.call(WebAssembly, bytes, ...rest); });
  const plain = await Rnnoise.load(), fast = await loadDenoiser(Rnnoise);
  assert.equal(built.length, 2);
  assert.notDeepEqual(built[1].length, built[0].length, "the SIMD layer is in use");
  // Three seconds: a voice-like buzz with a wobbling pitch, hiss, a click and silence.
  const pcm = new Float32Array(48000 * 3);
  let phase = 0, seed = 3;
  for (let i = 0; i < pcm.length; i++) {
    const s = i / 48000;
    phase += (120 + 25 * Math.sin(s * 5)) / 48000;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    if (s < 2.5) pcm[i] = ((phase % 1) - 0.5) * 9000 * Math.max(0, Math.sin(s * 9)) + (seed / 2 ** 32 - 0.5) * 2500 + (i === 60000 ? 30000 : 0);
  }
  const clean = model => {
    const state = model.createDenoiseState(), frame = new Float32Array(480), out = new Float32Array(pcm.length), voice = [];
    for (let i = 0; i < pcm.length; i += 480) {
      frame.set(pcm.subarray(i, i + 480));
      voice.push(state.processFrame(frame));
      out.set(frame, i);
    }
    state.destroy();
    return { bits: new Uint32Array(out.buffer), voice };
  };
  const a = clean(plain), b = clean(fast);
  assert.ok(a.bits.some(Boolean));
  assert.deepEqual(b.voice, a.voice);
  assert.equal(Buffer.compare(Buffer.from(a.bits.buffer), Buffer.from(b.bits.buffer)), 0);
});
