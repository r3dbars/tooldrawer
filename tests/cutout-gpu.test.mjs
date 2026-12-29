// The Background Remover's GPU path: the on-device float rewrite of the pinned
// model, the choice between GPU and CPU, and the way back to the CPU.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { floatCutout } from "../src/tools/cutout-float.js";
import { cutoutGpu, cutoutGpuScript, SECOND } from "../src/tools/cutout-gpu.js";
import { cutoutHoles, fillHoles, secondInput, secondMask } from "../src/tools/cutout-holes.js";
import models from "../src/tools/model-files.json" with { type: "json" };

// ---- A tiny quantized model in ONNX's protobuf form. ----
const enc = s => new TextEncoder().encode(s);
const cat = (...parts) => Uint8Array.from(parts.flatMap(p => [...p]));
const varint = n => { const out = []; for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128); return [...out, n]; };
const num = (id, n) => cat(varint(id * 8), varint(n));
const msg = (id, ...parts) => { const body = cat(...parts); return cat(varint(id * 8 + 2), varint(body.length), body); };
const f32 = (...v) => new Uint8Array(Float32Array.from(v).buffer);
const node = (op, inputs, outputs, ...attributes) => msg(1, ...inputs.map(i => msg(1, enc(i))), ...outputs.map(o => msg(2, enc(o))), msg(4, enc(op)), ...attributes);
const tensor = (name, dims, type, data) => msg(5, ...dims.map(d => num(1, d)), num(2, type), msg(8, enc(name)), data);
const STRIDES = msg(5, msg(1, enc("strides")), num(8, 2), num(8, 2), num(20, 7));
function quantized({ op = "ConvInteger", weights = [128, 0, 255, 131], zero = 128, step = 0.5, type = 2, zeroType = 2, stepType = 1, biasType = 1,
  quantize = "DynamicQuantizeLinear", scales = "Mul", shape = "Reshape", inputZero = "x_zero" } = {}) {
  const graph = msg(7,
    node(quantize, ["pixel_values"], ["x_q", "x_scale", "x_zero"]),
    node(op, ["x_q", "w_q", inputZero, "w_zero"], ["y_int"], STRIDES),
    node("Cast", ["y_int"], ["y_cast"]),
    node(scales, ["x_scale", "w_scale"], ["scales"]),
    node("Mul", ["y_cast", "scales"], ["y_scaled"]),
    node(shape, ["w_bias", "shape"], ["bias_shaped"]),
    node("Add", ["y_scaled", "bias_shaped"], ["y"]),
    node("Sigmoid", ["y"], ["alphas"]),
    tensor("w_q", [1, 1, 2, 2], type, msg(9, weights)),
    // Single bytes are stored as packed varints, so 128 and up take two.
    tensor("w_zero", [], zeroType, msg(5, varint(zero))),
    tensor("w_scale", [], stepType, msg(9, f32(step))),
    tensor("w_bias", [1], biasType, msg(9, f32(0.25))),
    tensor("shape", [4], 7, msg(9, new Uint8Array(32))),
    msg(11, msg(1, enc("pixel_values"))), msg(12, msg(1, enc("alphas"))));
  return cat(num(1, 8), graph);
}
function parse(b) {
  const out = [];
  let at = 0;
  const int = () => { let r = 0, s = 1, x; do { x = b[at++]; r += (x & 127) * s; s *= 128; } while (x > 127); return r; };
  while (at < b.length) {
    const tag = int();
    if ((tag & 7) === 0) out.push({ id: tag >>> 3, n: int() });
    else { const size = int(); out.push({ id: tag >>> 3, body: b.subarray(at, at += size) }); }
  }
  return out;
}
const dec = b => new TextDecoder().decode(b);
function graphOf(model) {
  const graph = parse(parse(model).find(f => f.id === 7).body);
  const names = (n, id) => n.filter(f => f.id === id).map(f => dec(f.body));
  return {
    nodes: graph.filter(f => f.id === 1).map(f => parse(f.body)).map(n =>
      `${names(n, 4)[0]}(${names(n, 1)}) -> ${names(n, 2)}` + (n.some(f => f.id === 5) ? " +" : "")),
    tensors: Object.fromEntries(graph.filter(f => f.id === 5).map(f => parse(f.body)).map(t =>
      [names(t, 8)[0], { type: t.find(f => f.id === 2).n, data: t.find(f => f.id === 9)?.body.slice() }])),
  };
}

test("each quantized convolution becomes one float convolution with the same weights", () => {
  const { nodes, tensors } = graphOf(floatCutout(quantized(), false).model);
  assert.deepEqual(nodes, ["Conv(pixel_values,w_q_float,w_bias) -> y +", "Sigmoid(y) -> alphas"]);
  assert.deepEqual(Object.keys(tensors).sort(), ["w_bias", "w_q_float"], "the quantizing constants are gone");
  assert.deepEqual([...new Float32Array(tensors.w_q_float.data.buffer)], [0, -64, 63.5, 1.5]);
  assert.deepEqual([...new Float32Array(tensors.w_bias.data.buffer)], [0.25]);
});

test("16-bit weights round to the nearest value and keep 32-bit input and output", () => {
  // 1 + 2^-11 is halfway between two half floats and rounds to the even one.
  for (const [step, bits] of [[0.5, 0x3800], [1 + 2 ** -11, 0x3c00], [1 + 3 * 2 ** -11, 0x3c02], [2 ** -24, 1], [2 ** -14, 0x0400],
    [65504, 0x7bff], [1e6, 0x7bff], [1e-9, 0], [2 ** -14 - 2 ** -26, 0x0400]]) {
    const { nodes, tensors } = graphOf(floatCutout(quantized({ weights: [129, 127, 128, 128], step }), true).model);
    assert.deepEqual([...new Uint16Array(tensors.w_q_float.data.buffer)].slice(0, 2), [bits, bits | 0x8000], String(step));
    assert.equal(tensors.w_q_float.type, 10);
    assert.deepEqual(nodes, ["Cast(pixel_values) -> pixel_values_half +", "Conv(pixel_values_half,w_q_float,w_bias) -> y +",
      "Sigmoid(y) -> alphas_half", "Cast(alphas_half) -> alphas +"]);
  }
});

test("large weights leave the model as separate files, which skip the runtime's WASM memory", () => {
  const weights = Array.from({ length: 4096 }, (_, i) => i & 255), { model, files } = floatCutout(quantized({ weights }), false);
  assert.deepEqual(files.map(f => f.path), ["w_q_float"]);
  const data = new Float32Array(files[0].data.buffer);
  assert.deepEqual([data.length, data[0], data[129], data[4095]], [4096, -64, 0.5, 63.5]);
  assert.ok(model.length < 1000);
  const tensors = parse(parse(model).find(f => f.id === 7).body).filter(f => f.id === 5).map(f => parse(f.body));
  const w = tensors.find(t => t.some(f => f.id === 8 && dec(f.body) === "w_q_float"));
  assert.equal(w.some(f => f.id === 9), false);
  assert.equal(w.find(f => f.id === 14).n, 1, "marked as stored outside the model");
  const where = w.filter(f => f.id === 13).map(f => parse(f.body).map(p => dec(p.body)));
  assert.deepEqual(where, [["location", "w_q_float"], ["offset", "0"], ["length", "16384"]]);
});

test("an unexpected model is refused, so the caller can use the CPU", () => {
  for (const bad of [new Uint8Array(), new Uint8Array([58, 9, 1]), quantized().subarray(0, 60), quantized({ op: "MatMulInteger" })])
    assert.throws(() => floatCutout(bad, true), { code: "decode_failed" });
  // The same shape with other number types or steps would turn into a model that runs and is wrong.
  for (const bad of [{ type: 3 }, { zeroType: 3 }, { stepType: 10 }, { biasType: 6 }, { scales: "Div" }, { shape: "Neg" },
    { quantize: "QuantizeLinear" }, { inputZero: "w_zero" }])
    assert.throws(() => floatCutout(quantized(bad), true), { code: "decode_failed" }, JSON.stringify(bad));
});

// With the pinned file saved by `npm run models -- --cache`, pin the rewrite too.
const pin = models["ormbg-ONNX"].files["onnx/model_quantized.onnx"], saved = `dist/qa-models/${pin.sha256}.bin`;
test("the pinned model rewrites to known bytes", { skip: !existsSync(saved) && "run npm run models -- --cache first" }, () => {
  const model = new Uint8Array(readFileSync(saved)), sha = b => createHash("sha256").update(b).digest("hex");
  assert.equal(sha(model), pin.sha256);
  for (const [half, graph, weights] of [
    [true, "ab2b93fce6623d44115e73a451cdbe36ce56224b5ce1c8e2c4358290dd946998", "a21e6649ed53c616de6f2a4f634366084055800b4d59181096a19956f6794622"],
    [false, "8b2e67e7b2b2d29ae1af76fe254b7a6dfec7a7cca0b3bfd9fdccd0557b0a69c3", "0b4e2f7bb7131ea5a1f6b5915118c777304155d7a8143fdbc353fdbac75aa499"],
  ]) {
    const made = floatCutout(model, half), hash = createHash("sha256");
    for (const f of made.files) hash.update(f.data);
    assert.deepEqual([sha(made.model), hash.digest("hex")], [graph, weights]);
  }
});

// ---- The worker, with the runtime, storage and canvas mocked. ----
const SIDE = 1024, AREA = SIDE * SIDE;
// What a correct model answers for the worker's drawn figure.
function figure() {
  const out = new Float32Array(AREA);
  for (let i = 0; i < AREA; i++) {
    const x = i % SIDE, y = Math.floor(i / SIDE);
    out[i] = Math.hypot(x - 512, y - 330) < 150 || Math.hypot((x - 512) / 330, (y - 930) / 400) < 1 ? 1 : 0;
  }
  return out;
}
function worker({ alphas = figure(), saved = true, create, wasm = {}, dropped, throwOnRun, second = null, secondSession, caches, serve, finish = () => {} } = {}) {
  const posted = [], canvases = [], self = { tdDelivery: {}, postMessage: m => posted.push(m) };
  let runs = 0, sessions = 0, live = 0, released = 0, options, scopes = [];
  const asked = [];
  const hold = obj => {
    live++;
    const drop = obj.dispose;
    obj.dispose = () => {
      if (obj.dropped) return;
      obj.dropped = true;
      live--;
      drop?.call(obj);
    };
    return obj;
  };
  // A GPU whose next run can lose the device, hang or cause an error.
  const gpu = { answers: [], error: {} };
  const device = {
    lost: new Promise(resolve => { gpu.lose = resolve; }),
    pushErrorScope: kind => scopes.push(kind),
    popErrorScope: async () => gpu.error[scopes.pop()] ?? null,
  };
  const ort = {
    env: { wasm: {}, webgpu: { device: Promise.resolve(device) } },
    Tensor: class { constructor(type, data) { hold(this); gpu.inspect?.(data); } dispose() {} },
    InferenceSession: { create: async (model, given) => {
      if (given.executionProviders[0] === "wasm") return secondSession(model);
      sessions++;
      options = given;
      if (create) return create();
      return {
        run: async () => {
          if (throwOnRun) throw Object.assign(Error("run failed"), { code: "webgpu_validation" });
          return { alphas: hold({ getData: async () => (runs++, await gpu.wait, gpu.answers.shift() ?? alphas), dispose() {} }) };
        },
        release: async () => { released++; },
      };
    } },
  };
  class Canvas {
    constructor(w, h) { Object.assign(this, { width: w, height: h }); canvases.push(this); }
    getContext() {
      const data = this.data = new Uint8ClampedArray(this.width * this.height * 4);
      const g = { fillRect() { data[3] = 255; }, drawImage: from => {
        // The photo itself, in place of the mask: opaque unless it says otherwise.
        if (g.globalCompositeOperation === "copy") {
          data.fill(255);
          if (from.pixel) data.set(from.pixel);
          return;
        }
        if (from.data?.length === data.length) data.set(from.data);
        // One source pixel, drawn over either clear space or opaque black.
        if (from.pixel) {
          const [r, g, b, a] = from.pixel, scale = data[3] ? a / 255 : 1;
          data.set([r * scale, g * scale, b * scale, data[3] || a]);
        }
      },
        putImageData: f => { self.mask = f.data; data.set(f.data); }, getImageData: (x, y, w, h) => ({ data: data.slice(y * w * 4, (y + h) * w * 4) }) };
      return g;
    }
    transferToImageBitmap() { return { width: this.width, height: this.height }; }
  }
  const load = async (url, integrity, size, signal, download, bucket) => {
    assert.equal(bucket, "transformers-cache");
    if (dropped) throw (self.tdDelivery.dropped = dropped, new TypeError("network error"));
    if (!saved && self.onlyCachedModels) throw Object.assign(Error("Skipped"), { code: "cancelled" });
    if (!saved) self.tdDelivery.transfer_kb = 30000;
    return new Uint8Array(1);
  };
  const source = cutoutGpu.toString().replace(/await import\(/g, "await __import(");
  new Function("self", "__import", "OffscreenCanvas", "fetch", "WebAssembly", "caches", "return (" + source + ")")(self,
    async url => (asked.push(url.split("/").at(-1)), ort), Canvas, async url => (asked.push(url.split("/").at(-1)), serve?.(url) ?? new Response("x")), wasm, caches)(
    { url: "u", integrity: "i", bytes: 1, half: true, runtime: "r" }, load, model => ({ model, files: [] }), second, finish);
  return { self, posted, asked, gpu, scopes, canvases, counts: () => ({ runs, sessions, live, released }), options: () => options, send: data => self.onmessage({ data }) };
}
const photo = () => ({ width: 40, height: 30, closed: 0, close() { this.closed++; } });

test("a preloaded worker proves the GPU first, then answers photos without loading again", async () => {
  const w = worker();
  await w.send({ preload: true, cached: true });
  assert.deepEqual(w.posted.splice(0), [{ status: "Preparing model…" }, { loaded: true, cache: true }]);
  assert.deepEqual(w.counts(), { runs: 1, sessions: 1, live: 0, released: 0 });
  const input = photo();
  await w.send({ input });
  await w.send({ input: photo() });
  assert.deepEqual(w.counts(), { runs: 3, sessions: 1, live: 0, released: 0 });
  assert.deepEqual(w.posted.filter(m => m.result).map(m => m.result), [{ width: 40, height: 30 }, { width: 40, height: 30 }]);
  assert.equal(w.posted.some(m => /^Loading/.test(m.status)), false);
  assert.equal(input.closed, 1, "the photo's pixels are freed");
  assert.ok(w.canvases.length && w.canvases.every(c => c.width === 0 && c.height === 0), "scratch canvases are zeroed");
});

test("a dropped download names its reason for the page, which hands it back to the next worker", async () => {
  const w = worker({ dropped: "mirror_network" });
  await w.send({ preload: true });
  assert.equal(w.posted.at(-1).errorStage, "model_fetch");
  assert.equal(w.posted.at(-1).dropped, "mirror_network");
  const next = worker();
  await next.send({ preload: true, backup: "mirror_network" });
  assert.equal(next.self.tdDelivery.backup, "mirror_network");
});

test("the GPU session frees each photo's buffers and gets its weights as files", async () => {
  const w = worker();
  await w.send({ preload: true });
  assert.deepEqual(w.options(), {
    executionProviders: [{ name: "webgpu", storageBufferCacheMode: "lazyRelease" }], externalData: [] });
});

test("only a browser that can pause WebAssembly gets the smaller runtime", async () => {
  const Suspending = class {}, promising = () => {}, validate = () => true;
  const small = ["ort.jspi.min.mjs", "ort-wasm-simd-threaded.jspi.wasm"], usual = ["ort.webgpu.min.mjs", "ort-wasm-simd-threaded.asyncify.wasm"];
  for (const [wasm, files] of [[{ Suspending, promising, validate }, small], [{ promising, validate }, usual], [{ Suspending, validate }, usual],
    [{ Suspending, promising, validate: () => false }, usual]]) {
    const w = worker({ wasm });
    await w.send({ preload: true });
    assert.deepEqual(w.asked, files);
  }
});

test("a preload answers once the GPU is ready, and again when it already was", async () => {
  const w = worker();
  await w.send({ preload: true });
  await w.send({ preload: true });
  assert.deepEqual(w.posted, [{ status: "Preparing model…" }, { loaded: true, cache: true }, { loaded: true, cache: true }]);
  assert.deepEqual(w.counts(), { runs: 1, sessions: 1, live: 0, released: 0 });
});

test("the mask makes nearly solid and nearly clear pixels exact", async () => {
  const alphas = figure();
  const w = worker({ alphas });
  await w.send({ preload: true });
  alphas.set([0, 4.9 / 255, 5 / 255, 128.9 / 255, 250.5 / 255, 251 / 255 + 1e-6, 1]);
  // A photo of the mask's own size, so no pixel moves.
  await w.send({ input: { ...photo(), width: SIDE, height: SIDE } });
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(i => w.self.mask[i * 4 + 3]), [0, 0, 5, 128, 250, 255, 255]);
});

test("the last steps get the photo's own pixels, but not when it has transparency of its own", async () => {
  const calls = [], finish = (px, width, height) => { calls.push([px.length, width, height]); px[3] = 77; };
  const w = worker({ finish });
  await w.send({ input: photo() });
  assert.deepEqual(calls, [[40 * 30 * 4, 40, 30]]);
  assert.equal(w.self.mask[3], 77, "and what they change is saved");
  await w.send({ input: { ...photo(), pixel: [255, 170, 85, 51] } });
  assert.equal(calls.length, 1);
});

test("the GPU model sees the color of a translucent edge before its alpha is applied", async () => {
  const w = worker();
  await w.send({ preload: true });
  let rgb;
  w.gpu.inspect = data => { rgb = [0, AREA, 2 * AREA].map(i => Math.round(data[i] * 255)); };
  await w.send({ input: { ...photo(), pixel: [255, 170, 85, 51] } });
  assert.deepEqual(rgb, [255, 170, 85]);
});

test("a load from saved files stops when there are none, and the first photo downloads", async () => {
  const quiet = worker({ saved: false });
  await quiet.send({ preload: true, cached: true });
  assert.deepEqual([quiet.posted.at(-1).errorStage, quiet.posted.at(-1).errorCode], ["model_fetch", "cancelled"]);
  const w = worker({ saved: false });
  await w.send({ input: photo() });
  assert.deepEqual(w.posted.map(m => m.status ?? Object.keys(m)[0]), ["Preparing model…", "loaded", "Separating subject…", "result"]);
  assert.equal(w.posted[1].cache, false);
});

test("wrong numbers, a missing device and NaN all stop before a photo is cut", async () => {
  const cases = [
    [{ alphas: new Float32Array(AREA).fill(1) }, "webgpu_validation", 1],
    [{ alphas: new Float32Array(AREA).fill(NaN) }, "webgpu_validation", 1],
    [{ create: () => { throw Object.assign(Error("no device"), { code: "webgpu_no_adapter" }); } }, "webgpu_no_adapter", 0],
  ];
  for (const [options, code, released] of cases) {
    const w = worker(options);
    await w.send({ preload: true });
    assert.deepEqual([w.posted[1].errorStage, w.posted[1].errorCode], ["model_session", code]);
    assert.equal(w.counts().live, 0);
    assert.equal(w.counts().released, released);
    await w.send({ input: photo() });
    assert.deepEqual([w.posted.at(-1).errorStage, w.posted.at(-1).errorCode], ["model_session", code]);
    assert.equal(w.posted.some(m => m.result), false);
    assert.equal(w.counts().live, 0);
  }
});

test("a photo the GPU gets wrong is an error, never a blank or partial picture", async t => {
  const holed = figure().fill(NaN, 5000, 5001), blank = new Float32Array(AREA);
  const cases = {
    "one pixel is not a number": [g => { g.answers = [holed]; }, "webgpu_validation"],
    "memory ran out": [g => { g.error = { "out-of-memory": { message: "" } }; }, "webgpu_oom"],
    "a command was refused": [g => { g.error = { validation: { message: "Invalid buffer" } }; }, "webgpu_validation"],
    "the device is lost and the run never ends": [g => { g.wait = new Promise(() => {}); g.lose({ reason: "unknown" }); }, "webgpu_device_lost"],
    "every answer is now blank": [g => { g.answers = [blank, blank]; }, "webgpu_validation"],
  };
  for (const [name, [fail, code]] of Object.entries(cases)) await t.test(name, async () => {
    const w = worker(), input = photo();
    await w.send({ preload: true });
    fail(w.gpu);
    await w.send({ input });
    assert.deepEqual([w.posted.at(-1).errorStage, w.posted.at(-1).errorCode], ["model_infer", code]);
    assert.equal(w.posted.some(m => m.result), false);
    assert.equal(input.closed, 1);
    assert.equal(w.counts().live, 0);
    assert.equal(w.counts().released, 1, "a failed photo drops the GPU session");
    assert.deepEqual(w.scopes, [], "error scopes close even when the run throws");
  });
});

test("a run that throws before it answers still frees its input tensor and session", async () => {
  const w = worker({ throwOnRun: true }), input = photo();
  await w.send({ input });
  assert.equal(w.posted.at(-1).errorStage, "model_session");
  assert.equal(w.counts().live, 0);
  assert.equal(w.counts().released, 1);
  assert.equal(input.closed, 1);
  assert.deepEqual(w.scopes, []);
});

test("a photo with no subject is blank only after the GPU proves itself again", async () => {
  const w = worker();
  await w.send({ preload: true });
  w.gpu.answers = [new Float32Array(AREA)];
  await w.send({ input: photo() });
  assert.ok(w.posted.at(-1).result);
  assert.deepEqual(w.counts(), { runs: 3, sessions: 1, live: 0, released: 0 });
  assert.deepEqual(w.scopes, [], "every error scope is closed");
});

// ---- The second opinion on holes inside the subject. ----
// The drawn figure with two holes in its body, as a pet's eyes come out.
function holed() {
  const out = figure();
  for (const x0 of [440, 560]) for (let y = 700; y < 724; y++) out.fill(0, y * SIDE + x0, y * SIDE + x0 + 24);
  return out;
}
const at = (x, y) => (y * SIDE + x) * 4 + 3;
const sha = b => createHash("sha256").update(b).digest("hex");
// The second model sees subject in the first hole and background in the second.
function opinion({ damaged = false, broken = false, marked = false } = {}) {
  const graph = Buffer.from("second model"), url = "https://models.test/second.onnx", store = new Map(), given = [], fetched = [];
  if (damaged) store.set(url, new Response("other bytes"));
  const answer = new Float32Array(AREA).fill(3);
  for (let i = 0; i < AREA; i++) if (i % SIDE >= 540 && i % SIDE < 600 && i >= 690 * SIDE && i < 730 * SIDE) answer[i] = 0;
  return { given, fetched, store, options: {
    second: { url, sha256: marked ? "original" : sha(graph), decoded: sha(graph), cutoutHoles, secondInput, secondMask, fillHoles },
    caches: { open: async () => ({ match: async u => store.get(u)?.clone(), put: async (u, r) => { store.set(u, r); }, delete: async u => store.delete(u) }) },
    serve: u => u === url ? (fetched.push(u), new Response(graph, { headers: marked ? { "x-tooldrawer-decoded": sha(graph) } : {} })) : undefined,
    secondSession: async model => {
      given.push(Buffer.from(model).toString());
      if (broken) throw Error("no memory");
      return { inputNames: ["image"], outputNames: ["mask"], run: async () => ({ mask: { data: answer } }) };
    },
  } };
}
const large = () => ({ ...photo(), width: SIDE, height: SIDE });

test("a hole the second model sees as subject is filled, and a real gap stays open", async () => {
  const o = opinion(), w = worker(o.options);
  await w.send({ preload: true, cached: true });
  assert.deepEqual(o.fetched, [], "loading the tool never loads the second model");
  w.gpu.answers = [holed(), holed()];
  await w.send({ input: large() });
  assert.deepEqual([w.self.mask[at(450, 710)], w.self.mask[at(570, 710)]], [255, 0]);
  const reply = w.posted.at(-1);
  assert.ok(reply.result);
  assert.deepEqual([reply.holes, reply.filled], [2, 1]);
  assert.deepEqual(w.posted.filter(m => m.second).map(m => m.second), ["start", "ready"]);
  // The next photo reuses the session.
  await w.send({ input: large() });
  assert.equal(o.given.length, 1);
  assert.equal(w.posted.filter(m => m.second).length, 2);
});

test("a half-clear patch around a filled hole comes out solid, not as a blotch", async () => {
  // A dog's nose: the first hole is the lowest spot of an 80 px patch at half alpha.
  const nose = holed();
  for (let y = 672; y < 752; y++) for (let x = 412; x < 492; x++) if (nose[y * SIDE + x]) nose[y * SIDE + x] *= 0.6;
  const o = opinion(), w = worker(o.options);
  w.gpu.answers = [figure(), nose];
  await w.send({ input: large() });
  assert.deepEqual([w.posted.at(-1).holes, w.posted.at(-1).filled], [2, 1]);
  assert.deepEqual([w.self.mask[at(450, 710)], w.self.mask[at(416, 676)], w.self.mask[at(488, 748)]], [255, 255, 255]);
  assert.equal(w.self.mask[at(570, 710)], 0, "the real gap stays open");
});

test("a photo without holes never loads the second model", async () => {
  const o = opinion(), w = worker(o.options);
  await w.send({ input: large() });
  assert.deepEqual([o.fetched, o.given], [[], []]);
  assert.equal(w.posted.at(-1).holes, undefined);
});

test("the second model is read from its saved copy, and a damaged copy is replaced", async () => {
  for (const marked of [false, true]) {
    const o = opinion({ damaged: true, marked });
    for (const downloads of [1, 1]) {
      const w = worker(o.options);
      w.gpu.answers = [figure(), holed()];
      await w.send({ input: large() });
      assert.equal(o.fetched.length, downloads);
      assert.equal(w.posted.at(-1).filled, 1);
    }
    assert.deepEqual(o.given, ["second model", "second model"], "a session only ever gets verified bytes");
  }
});

test("a late second-model read keeps another tab's verified replacement", async () => {
  for (const marked of [false, true]) {
    const o = opinion({ damaged: true, marked }), { url, decoded } = o.options.second;
    const saved = new Response("second model", { headers: marked ? { "x-tooldrawer-decoded": decoded } : {} });
    const cache = await o.options.caches.open();
    const match = cache.match;
    cache.match = async key => {
      const previous = await match(key);
      cache.match = match;
      o.store.set(url, saved);
      return previous;
    };
    o.options.caches.open = async () => cache;
    const w = worker(o.options);
    w.gpu.answers = [figure(), holed()];
    await w.send({ input: large() });
    assert.deepEqual(o.fetched, []);
    assert.equal(o.store.get(url), saved);
    assert.deepEqual(o.given, ["second model"]);
    assert.equal(w.posted.at(-1).filled, 1);
  }
});

test("the second model can still check a photo when opening storage throws", async () => {
  const o = opinion();
  o.options.caches.open = () => { throw new DOMException("Blocked", "SecurityError"); };
  const w = worker(o.options);
  w.gpu.answers = [figure(), holed()];
  await w.send({ input: large() });
  assert.equal(o.fetched.length, 1);
  assert.deepEqual(o.given, ["second model"]);
  assert.deepEqual(w.posted.filter(m => m.recovered).map(m => m.recovered), [
    { stage: "model_cache", name: "SecurityError", code: "cache_unavailable" },
  ]);
  assert.equal(w.posted.at(-1).filled, 1);
});

test("when the second model cannot run, the photo keeps the first mask and still saves", async () => {
  const o = opinion({ broken: true }), w = worker(o.options);
  w.gpu.answers = [figure(), holed()];
  await w.send({ input: large() });
  assert.equal(w.posted.some(m => m.error), false);
  assert.deepEqual(w.posted.filter(m => m.second).map(m => m.second), ["start", "failed"]);
  assert.deepEqual([w.self.mask[at(450, 710)], w.posted.at(-1).holes, w.posted.at(-1).filled], [0, 2, 0]);
});

test("the GPU worker's program pins the second model only when the manifest has it", () => {
  const isnet = models[SECOND].files["onnx/model.onnx"];
  const program = cutoutGpuScript(models, true);
  assert.doesNotThrow(() => new Function("self", program));
  assert.ok(program.includes(isnet.compact.decoded) && program.includes(models[SECOND].repo));
  const { [SECOND]: _, ...alone } = models;
  const without = cutoutGpuScript(alone, true);
  assert.doesNotThrow(() => new Function("self", without));
  assert.equal(without.includes(isnet.sha256), false);
});

// ---- The page's choice of GPU or CPU. ----
const inferenceModule = new URL("../src/tools/inference.js", import.meta.url).href;
const gpuModule = new URL("../src/tools/cutout-gpu.js", import.meta.url).href;
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140";
function page(t, { half = true, fallback = false, adapter = true, ...nav } = {}) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const gpu = { requestAdapter: async () => adapter ? { features: new Set(half ? ["shader-f16"] : []), info: { vendor: "apple", isFallbackAdapter: fallback } } : null };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0, deviceMemory: 16, gpu, ...nav } });
  globalThis.__SITE_BUILD__ = true;
  t.after(() => { Object.defineProperty(globalThis, "navigator", old); delete globalThis.__SITE_BUILD__; });
}
let fresh = 0;
const choose = async () => (await import(gpuModule + "?" + ++fresh)).cutoutRunner("cutout");

test("only computers with a hardware adapter use the GPU", async t => {
  const cases = [
    [{}, "cutout-gpu"], [{ half: false }, "cutout-gpu32"], [{ fallback: true }, "cutout"], [{ adapter: false }, "cutout"],
    [{ gpu: undefined }, "cutout"], [{ deviceMemory: 4 }, "cutout"], [{ connection: { saveData: true } }, "cutout"],
    [{ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", platform: "iPhone" }, "cutout"],
    [{ userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel)", platform: "Linux armv8l" }, "cutout"],
    [{ maxTouchPoints: 5 }, "cutout"], [{ userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux x86_64" }, "cutout"],
  ];
  for (const [device, expected] of cases) await t.test(JSON.stringify(device), async t => {
    page(t, device);
    assert.equal(await choose(), expected);
  });
  await t.test("chat panels stay on the CPU", async t => {
    page(t);
    delete globalThis.__SITE_BUILD__;
    assert.equal(await choose(), "cutout");
  });
});

test("a slow network keeps only the photos chosen during it on the CPU", async t => {
  const connection = { effectiveType: "3g" };
  page(t, { connection });
  const { cutoutRunner } = await import(gpuModule + "?" + ++fresh);
  assert.equal(await cutoutRunner("cutout"), "cutout");
  connection.effectiveType = "4g";
  assert.equal(await cutoutRunner("cutout"), "cutout-gpu");
  // Once on the GPU, a slow moment changes nothing.
  connection.effectiveType = "3g";
  assert.equal(await cutoutRunner("cutout"), "cutout-gpu");
});

// One worker per answer. Each answer is the reply to one photo.
function workers(t, answers) {
  const made = [], old = { Worker: globalThis.Worker, bitmap: globalThis.createImageBitmap };
  globalThis.Worker = class {
    constructor() { made.push(this); this.jobs = 0; }
    addEventListener() {}
    postMessage(message) {
      // A bare image is for the PNG encoder, which falls back to the canvas here.
      if (message.close) return queueMicrotask(() => this.onerror({}));
      this.jobs++;
      const data = answers.shift();
      queueMicrotask(() => this.onmessage?.({ data }));
    }
    terminate() { this.dead = true; }
  };
  globalThis.createImageBitmap = async () => ({});
  t.after(() => { globalThis.Worker = old.Worker; globalThis.createImageBitmap = old.bitmap; });
  return made;
}
const context = () => ({ tool: { id: "cutout" }, signal: new AbortController().signal, status() {} });
// inference.js keeps its choice for the page, so these run in order on one copy.
test("a GPU failure sends the photo to the CPU and the page stays there", async t => {
  page(t);
  const { cutoutOnGpu, infer, preload } = await import(inferenceModule);
  const { hold, release } = await import("../src/tools/warm.js");
  const picture = { width: 40, height: 30 }, failed = { error: "Device lost", errorName: "Error", errorStage: "model_infer", errorCode: "webgpu_device_lost" };
  hold("cutout");
  t.after(() => release("cutout"));

  await t.test("a waiting worker that lost its device is replaced once", async t => {
    const made = workers(t, [{ result: picture }, failed, { result: picture }]);
    assert.equal(await cutoutOnGpu(context(), {}), picture);
    const ctx = context();
    assert.equal(await cutoutOnGpu(ctx, {}), picture);
    assert.deepEqual(made.map(w => [w.jobs, !!w.dead]), [[2, true], [1, false]]);
    assert.equal(ctx.gpuFailed, undefined);
    release("cutout");
    hold("cutout");
  });
  await t.test("loading before there is a photo warms the worker the photo uses", async t => {
    const made = workers(t, [{ loaded: true, cache: true }, { result: picture }]);
    await preload({ ...context(), preloadOnly: true }, "cutout");
    assert.equal(await cutoutOnGpu(context(), {}), picture);
    assert.deepEqual(made.map(w => [w.jobs, !!w.dead]), [[2, false]]);
    release("cutout");
    hold("cutout");
  });
  await t.test("a hidden tab does not keep the GPU worker after a photo", async t => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden: true } });
    t.after(() => previous ? Object.defineProperty(globalThis, "document", previous) : delete globalThis.document);
    const made = workers(t, [{ result: picture }]);
    assert.equal(await cutoutOnGpu(context(), {}), picture);
    assert.equal(made[0].dead, true);
    release("cutout");
    hold("cutout");
  });
  await t.test("a failed weights download is the photo's error, not the GPU's", async t => {
    workers(t, [{ error: "Model download failed", errorStage: "model_fetch", errorCode: "timeout" }, { result: picture }]);
    await assert.rejects(cutoutOnGpu(context(), {}), { stage: "model_fetch" });
    assert.equal(await cutoutOnGpu(context(), {}), picture, "the next photo tries the GPU again");
    release("cutout");
    hold("cutout");
  });
  await t.test("a new worker that fails ends GPU use for this page", async t => {
    const made = workers(t, [failed]), ctx = context();
    assert.equal(await cutoutOnGpu(ctx, {}), undefined);
    assert.equal(ctx.gpuFailed, "gpu_lost");
    assert.equal(await cutoutOnGpu(context(), {}), undefined);
    assert.equal(made.length, 1);
  });
  await t.test("and loading before the next photo gets the CPU ready", async t => {
    const made = workers(t, [{ loaded: true, cache: true }, { result: "png" }]);
    await preload({ ...context(), preloadOnly: true }, "cutout");
    assert.equal(await infer(context(), "cutout", "photo"), "png");
    assert.deepEqual(made.map(w => w.jobs), [2]);
  });
});

// Canvases that know only whether they hold a color or a picture, and clear like real ones.
function canvases(t) {
  const made = [], old = { document: globalThis.document, OffscreenCanvas: globalThis.OffscreenCanvas };
  class Node extends EventTarget {
    constructor(tag) { super(); Object.assign(this, { tag, style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, children: [], width: 0, height: 0 }); this.clear(); if (tag === "canvas") made.push(this); }
    append(...nodes) { this.children.push(...nodes); }
    remove() {}
    setAttribute() {}
    getContext() {
      return { fillRect: () => { this.holds ||= "color"; }, drawImage: from => { this.holds = from.holds || this.holds; },
        getImageData: () => ({ data: [0, 0, 0, this.holds ? 255 : 0] }) };
    }
    toBlob(done) { done(new Blob([this.holds], { type: "image/png" })); }
    clear() { this.holds = ""; }
  }
  globalThis.document = { createElement: tag => new Node(tag), body: new Node("body") };
  globalThis.OffscreenCanvas = class extends Node {
    constructor() { super("offscreen"); }
    // Firefox has this old method here. It never calls back.
    async toBlob() {}
    async convertToBlob() { return new Blob([this.holds], { type: "image/png" }); }
  };
  t.after(() => Object.assign(globalThis, { document: old.document, OffscreenCanvas: old.OffscreenCanvas }));
  return made;
}
test("a GPU restart never leaves a blank picture on the page or in a saved file", async t => {
  page(t, { gpu: undefined });
  const { cutout } = await import("../src/tools/local-vision.js");
  const made = canvases(t), saved = [], create = URL.createObjectURL;
  workers(t, [{ result: new Blob(["picture"], { type: "image/png" }) }]);
  globalThis.createImageBitmap = async () => ({ width: 40, height: 30, holds: "picture", close() {} });
  URL.createObjectURL = file => {
    if (file.type !== "image/png") return create.call(URL, file);
    saved.push(file);
    throw Error("kept for the test");
  };
  t.after(() => { URL.createObjectURL = create; });
  let shown;
  await cutout({ ...context(), activation: 1, cleanup() {}, show(...nodes) { shown = nodes; } }, new Blob(["photo"]));
  const pic = shown[0].frame.children[1].children[0], [, , white] = shown[1].children, color = shown[2].children[1];
  assert.equal(pic.holds, "picture");
  for (const canvas of made) canvas.clear();
  white.onclick();
  await color.onclick();
  assert.equal(await saved.at(-1)?.text(), "picture", "saved while the page is still blank");
  pic.dispatchEvent(new Event("contextrestored"));
  await new Promise(done => setTimeout(done, 20));
  assert.equal(pic.holds, "picture", "the picture is back");
});

test("a photo redrawn after its GPU failed still becomes a picture in Firefox", { timeout: 5000 }, async t => {
  canvases(t);
  const { png } = await import("../src/tools/local-vision.js"), canvas = new OffscreenCanvas();
  Object.assign(canvas, { width: 40, height: 30, holds: "photo" });
  assert.equal(await (await png(canvas)).text(), "photo");
});
