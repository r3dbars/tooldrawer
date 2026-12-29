import { compactChat } from "../scripts/compact-chat.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { cutoutHoles, fillHoles, secondInput, secondMask } from "../src/tools/cutout-holes.js";
import { cutoutScript, secondGuard } from "../src/tools/inference.js";
import { decodeKokoroCompact } from "../src/tools/kokoro-compact.js";
import lock from "../src/tools/model-files.json" with { type: "json" };

// Background Remover's second opinion: OR-MBG's 1024 px mask, IS-Net only when
// that mask has a hole inside the subject, and OR-MBG's mask on any failure.

const W = 64, N = W * W;
// A subject square (alpha 255) from 8 to 56 with clear square holes cut into it.
function maskWith(holes) {
  const m = new Uint8Array(N);
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) m[y * W + x] = 255;
  for (const [x0, y0, size] of holes) for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) m[y * W + x] = 0;
  return m;
}
const subjectOf = m => m.reduce((a, v) => a + (v >= 128), 0);

test("holes are clear regions inside the subject, from 0.05% (and 16 px) to 2% of it", () => {
  // Subject 48 x 48 = 2304 px before holes: 2% is about 46 px, so a 6 x 6 hole counts and 7 x 7 does not.
  const holes = cutoutHoles(maskWith([[16, 16, 6], [30, 30, 7], [44, 44, 3]]), W, W);
  assert.deepEqual(holes.map(h => h.length), [36], "only the 6 x 6 hole: 7 x 7 is over 2%, 3 x 3 under 16 px");
  assert.ok(36 <= subjectOf(maskWith([[16, 16, 6], [30, 30, 7], [44, 44, 3]])) * 0.02);
  // A clear region joined to the background at the image edge is never a hole.
  const edge = maskWith([[16, 16, 6]]);
  for (let x = 0; x < 20; x++) edge[20 * W + x] = 0;
  assert.equal(cutoutHoles(edge, W, W).length, 0);
  assert.deepEqual(cutoutHoles(maskWith([]), W, W), [], "a solid subject has no hole, so no second model");
  // A small clear notch at the image border is background showing past a subject that fills the frame.
  const full = new Uint8Array(N).fill(255);
  for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) full[y * W + x] = 0;
  assert.deepEqual(cutoutHoles(full, W, W), []);
  for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) { full[y * W + x] = 255; full[(y + 10) * W + x + 10] = 0; }
  assert.equal(cutoutHoles(full, W, W).length, 1, "the same notch away from the border is a hole");
  // Alpha 127 is clear, 128 solid.
  const soft = maskWith([[16, 16, 6]]);
  for (let y = 16; y < 22; y++) for (let x = 16; x < 22; x++) soft[y * W + x] = 127;
  assert.equal(cutoutHoles(soft, W, W)[0].length, 36);
  soft.fill(128, 16 * W + 16, 16 * W + 22);
  assert.equal(cutoutHoles(soft, W, W)[0].length, 30);
});

test("the lower limit scales with the subject: 0.05% of a large subject", () => {
  const big = 1024, m = new Uint8Array(big * big).fill(0);
  for (let y = 100; y < 900; y++) for (let x = 100; x < 900; x++) m[y * big + x] = 255;
  // 640,000 px square less the holes leaves 614,966 px: 0.05% is 307.5 px, 2% is 12,299 px.
  for (const [x0, size] of [[150, 17], [250, 18], [400, 110], [600, 111]])
    for (let y = 400; y < 400 + size; y++) for (let x = x0; x < x0 + size; x++) m[y * big + x] = 0;
  assert.equal(subjectOf(m), 614966);
  assert.deepEqual(cutoutHoles(m, big, big).map(h => h.length), [324, 12100]);
});

test("a hole fills where the second model's mean alpha is at least half, with its own alpha", () => {
  const mask = maskWith([[16, 16, 6], [30, 30, 6]]), holes = cutoutHoles(mask, W, W);
  const second = new Uint8Array(N).fill(255);
  // First hole: soft subject, mean exactly 128. Second hole: mean 127.5, so it stays clear.
  for (const i of holes[0]) second[i] = 128;
  holes[1].forEach((i, k) => { second[i] = k % 2 ? 127 : 128; });
  second[0] = 0; // Outside every hole: never touched.
  assert.equal(fillHoles(mask, second, holes, W), 1);
  assert.ok(holes[0].every(i => mask[i] === 128), "the filled hole keeps the second model's alpha, not 255");
  assert.ok(holes[1].every(i => mask[i] === 0), "a hole the second model also sees as clear stays clear");
  assert.equal(mask[8 * W + 8], 255);
  // Each pixel takes the larger alpha: a soft first-model edge never drops.
  const edge = maskWith([[16, 16, 6]]), h = cutoutHoles(edge, W, W);
  edge[h[0][0]] = 100;
  const s = new Uint8Array(N).fill(200);
  s[h[0][0]] = 50;
  fillHoles(edge, s, h, W);
  assert.equal(edge[h[0][0]], 100);
  assert.equal(edge[h[0][1]], 200);
});

test("a filled hole takes its soft rim too, up to 3 px, so no half-clear ring is left", () => {
  const mask = maskWith([[20, 20, 6]]), holes = cutoutHoles(mask, W, W);
  // A nearly solid rim 5 px wide around the hole (alpha 230), and one soft pixel the rim never reaches.
  for (let y = 15; y < 31; y++) for (let x = 15; x < 31; x++) if (mask[y * W + x] === 255) mask[y * W + x] = 230;
  mask[40 * W + 40] = 200;
  const second = new Uint8Array(N).fill(250);
  assert.equal(fillHoles(mask, second, holes, W), 1);
  for (const d of [1, 2, 3]) assert.equal(mask[(20 - d) * W + 22], 250, `rim pixel ${d} px out`);
  assert.equal(mask[(20 - 4) * W + 22], 230, "4 px out is past the rim");
  assert.equal(mask[40 * W + 40], 200);
  // The rim never spreads through solid subject: a 1 px solid wall keeps the soft pixels beyond it.
  const walled = maskWith([[20, 20, 6]]), h = cutoutHoles(walled, W, W);
  for (let y = 15; y < 31; y++) for (let x = 15; x < 31; x++) if (walled[y * W + x] === 255 && (x < 19 || x > 26 || y < 19 || y > 26)) walled[y * W + x] = 200;
  fillHoles(walled, new Uint8Array(N).fill(250), h, W);
  assert.equal(walled[19 * W + 22], 255, "the wall stays solid");
  assert.equal(walled[18 * W + 22], 200, "a soft pixel past the wall is not part of the hole's rim");
  assert.equal(walled.filter(v => v === 250).length, 36);
});

test("a hole inside a larger half-clear patch fills with the patch, so no hard blotch is left", () => {
  // A dog's nose: 20 x 20 at alpha 150 with a 6 x 6 dip that counts as the hole.
  const nose = () => {
    const m = maskWith([[24, 24, 6]]);
    for (let y = 18; y < 38; y++) for (let x = 18; x < 38; x++) m[y * W + x] = m[y * W + x] ? 150 : 100;
    m[34 * W + 24] = m[34 * W + 25] = 90; // A clear speck, too small to be a hole of its own.
    return m;
  };
  const inNose = (x, y) => x >= 18 && x < 38 && y >= 18 && y < 38;
  const mask = nose(), solid = new Uint8Array(N).fill(250);
  assert.equal(fillHoles(mask, solid, cutoutHoles(mask, W, W), W), 1);
  for (let i = 0; i < N; i++) if (inNose(i % W, i / W | 0)) assert.equal(mask[i], 250);
  assert.equal(mask[10 * W + 10], 255, "solid subject keeps its alpha");
  // Where the second model is no more solid than the first, the patch stays as it was.
  const half = nose(), second = new Uint8Array(N).fill(250);
  for (let i = 0; i < N; i++) if (i % W >= 34) second[i] = 140;
  fillHoles(half, second, cutoutHoles(half, W, W), W);
  assert.equal(half[20 * W + 33], 250);
  assert.equal(half[20 * W + 34], 150);
  // A patch with no filled hole in it is left alone.
  const alone = maskWith([]);
  for (let y = 18; y < 38; y++) for (let x = 18; x < 38; x++) alone[y * W + x] = 150;
  assert.equal(fillHoles(alone, solid, cutoutHoles(alone, W, W), W), 0);
  assert.equal(alone[20 * W + 20], 150);
});

test("the soft patch fill leaves the subject's outline and its real gaps as they were", () => {
  // The whole subject is half clear, with one false hole and one real gap over the 2% cap.
  const mask = maskWith([[14, 24, 6], [36, 20, 12]]);
  for (let i = 0; i < N; i++) if (mask[i]) mask[i] = 150;
  const was = mask.slice(), solid = new Uint8Array(N).fill(250);
  assert.equal(fillHoles(mask, solid, cutoutHoles(mask, W, W), W), 1);
  const clear = i => was[i] < 128 && !(i % W >= 14 && i % W < 20 && (i / W | 0) >= 24 && (i / W | 0) < 30);
  let kept = 0, raised = 0;
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (clear(i)) { assert.equal(mask[i], was[i], `clear at ${x},${y}`); continue; }
    let near = false;
    for (let v = Math.max(0, y - 3); v <= Math.min(W - 1, y + 3); v++) for (let u = Math.max(0, x - 3); u <= Math.min(W - 1, x + 3); u++) near ||= clear(v * W + u);
    if (near) { assert.equal(mask[i], was[i], `outline at ${x},${y}`); kept++; } else if (mask[i] === 250) raised++;
  }
  assert.ok(kept > 500 && raised > 500, `${kept} kept, ${raised} raised`);
});

test("IS-Net's input and output scaling", () => {
  assert.deepEqual([...secondInput(Float32Array.of(0, 0.25, 0.5))], [-0.5, 0, 0.5]);
  assert.deepEqual([...secondInput(Float32Array.of(0, 0, 0))], [-0.5, -0.5, -0.5]);
  assert.deepEqual([...secondMask(Float32Array.of(-2, 0, 2, 9), 3)], [0, 128, 255]);
  assert.deepEqual([...secondMask(Float32Array.of(1, 1), 2)], [0, 0]);
});

test("the shared helpers run from their source text, as the worker and the CLI copy use them", () => {
  // Each one runs alone in an empty context: no imports, no outside variables.
  const calls = {
    cutoutHoles: "f(new Uint8Array(16).fill(255), 4, 4)", fillHoles: "f(new Uint8Array(4), new Uint8Array(4), [Int32Array.of(1)], 2)",
    secondInput: "f(Float32Array.of(0.5))", secondMask: "f(Float32Array.of(0, 1), 2)", secondGuard: "f({ userAgent: 'x' })",
  };
  for (const f of [cutoutHoles, fillHoles, secondInput, secondMask, secondGuard]) {
    assert.doesNotThrow(() => runInNewContext("const f = (" + f.toString() + "); " + calls[f.name], {}), f.name);
  }
  const copy = readFileSync(new URL("../packages/tooldrawer/src/shared/cutout-holes.js", import.meta.url), "utf8");
  assert.equal(copy, readFileSync(new URL("../src/tools/cutout-holes.js", import.meta.url), "utf8"));
});

test("the chat packer leaves the serialized cutout helpers independent of its property pool", () => {
  const helpers = [cutoutHoles, fillHoles, secondInput, secondMask, secondGuard];
  const source = [
    ...helpers.map(fn => fn.toString()), cutoutScript.toString(),
    "const a = [];", "a.push(a.length);".repeat(150),
    'cutoutScript({"IS-Net": {repo:"test"}})',
  ].join("\n");
  const worker = runInNewContext(compactChat(source), {
    SECOND: "IS-Net", installDelivery() {}, inference() {}, decodeKokoroCompact() {}, dropDamaged() {}, restoreInterior() {}, cutoutThreads: () => 2,
  });
  for (const fn of helpers) assert.ok(worker.includes(fn.toString()), fn.name);
});

test("phones and tablets keep the first model's mask until a real device is tried", () => {
  const ua = s => ({ userAgent: s, maxTouchPoints: 0 });
  assert.equal(secondGuard(ua("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148")), true);
  assert.equal(secondGuard(ua("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36")), true);
  assert.equal(secondGuard({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", maxTouchPoints: 5 }), true, "iPad in desktop mode");
  assert.equal(secondGuard({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/159", userAgentData: { mobile: true } }), true);
  assert.equal(secondGuard(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/159 Safari/537.36")), false);
  assert.equal(secondGuard(ua("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/159 Safari/537.36")), false);
  assert.equal(secondGuard(undefined), false);
});

// The pinned files. IS-Net general-use (Apache-2.0), served as an 8-bit compact
// copy that decodes to the original graph, with the original as its fallback.
test("manifest pins IS-Net, its compact copy and the decoded hash", () => {
  const isnet = lock["IS-Net"], file = isnet.files["onnx/model.onnx"], { compact } = file;
  assert.equal(isnet.repo + "@" + isnet.revision, "BritishWerewolf/IS-Net@9783722d9f964c0286a411e7e8e6fede947d5a53");
  assert.equal(file.sha256, "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a");
  assert.equal(file.bytes, 178648008);
  assert.deepEqual(Object.keys(compact).sort(), ["bytes", "decoded", "parts", "sha256"]);
  assert.equal(compact.sha256, "797754f392520ff30249f47f2989445adc752595bead1000100413951078435f");
  assert.equal(compact.decoded, "e72dcd202caa6ecffa8623e4dc9bf8c08f1a92c59a43d95aebb9d1d1f5f6e876");
  assert.notEqual(compact.decoded, file.sha256, "decoded weights are lossy, so never the original hash");
  assert.equal(compact.parts.length, Math.ceil(compact.bytes / 4194304));
  assert.ok(compact.bytes < file.gzip * 0.25, "the compact copy is under a quarter of the gzip original");
  assert.ok(isnet.files["config.json"], "the model loader reads its config");
});

// The real compact file, when this machine has it (dist/qa-models or KOKORO_COMPACT_DIR).
const compactFile = lock["IS-Net"].files["onnx/model.onnx"].compact;
const localPath = [process.env.KOKORO_COMPACT_DIR, fileURLToPath(new URL("../dist/qa-models", import.meta.url))]
  .filter(Boolean).map(d => d + "/" + compactFile.sha256 + ".bin").find(existsSync);
test("the IS-Net compact file matches the manifest and decodes to the pinned graph", {
  skip: !localPath && !process.env.REQUIRE_COMPACT && "compact file not on this machine (npm run models -- --cache)",
}, async () => {
  assert.ok(localPath, "REQUIRE_COMPACT=1 but the compact file is missing");
  const data = readFileSync(localPath), hex = b => createHash("sha256").update(b).digest("hex");
  assert.equal(data.length, compactFile.bytes);
  assert.equal(hex(data), compactFile.sha256);
  const decode = new Function("return " + decodeKokoroCompact.toString())();
  const decoded = await decode(new Uint8Array(data));
  assert.equal(decoded.length, lock["IS-Net"].files["onnx/model.onnx"].bytes);
  assert.equal(hex(decoded), compactFile.decoded);
});

// ---- The worker program, run with worker globals and a stand-in model library ----

const sha = d => createHash("sha256").update(d).digest();
const entryOf = d => ({ bytes: d.length, parts: [sha(d).toString("base64")], sha256: sha(d).toString("hex") });
const R2 = "https://models.tooldrawer.app/v1/";
// A tiny IS-Net stand-in and its fp16 compact copy (TDK1, kind 1), like the Erase fixture.
function isnetFixture() {
  const head = Buffer.from("graph header "), tail = Buffer.from("trailer");
  const weights = new Float32Array(64).map((_, i) => (i - 32) / 16);
  const original = Buffer.concat([head, Buffer.from(weights.buffer), tail]);
  const half = Uint16Array.from(weights, v => v === 0 ? 0 : (v < 0 ? 0x8000 : 0) | ((Math.floor(Math.log2(Math.abs(v))) + 15) << 10)
    | Math.round((Math.abs(v) / 2 ** Math.floor(Math.log2(Math.abs(v))) - 1) * 1024));
  const skel = Buffer.concat([head, tail]);
  const json = Buffer.from(JSON.stringify({ onnx: original.length, skel: skel.length, side: 128, t: [[1, head.length, 64, 0]] }));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(json.length);
  const meta = deflateRawSync(Buffer.concat([len, json, skel, Buffer.from(half.buffer)]));
  const ml = Buffer.alloc(4);
  ml.writeUInt32LE(meta.length);
  const compact = Buffer.concat([Buffer.from("TDK1"), ml, meta]);
  const config = Buffer.from("{}");
  return { original, compact, config, entry: { revision: "9783722d9f964c0286a411e7e8e6fede947d5a53", repo: "BritishWerewolf/IS-Net", files: {
    "onnx/model.onnx": { ...entryOf(original), compact: { ...entryOf(compact), decoded: sha(original).toString("hex") } },
    "config.json": entryOf(config),
  } } };
}

// first: OR-MBG's 64 x 64 mask (0 to 255). second: IS-Net's raw output, or a reason to fail.
function worker({ first, second, isnet = isnetFixture(), serve, ua = "Mozilla/5.0 (Macintosh) Chrome/159", models }) {
  const posted = [], fetched = [], loads = [];
  class Tensor {
    constructor(type, data, dims) { Object.assign(this, { type, data, dims }); }
    mul_(k) { for (let i = 0; i < this.data.length; i++) this.data[i] *= k; return this; }
    sigmoid_() { for (let i = 0; i < this.data.length; i++) this.data[i] = 1 / (1 + Math.exp(-this.data[i])); return this; }
    to() { return new Tensor("uint8", Uint8Array.from(this.data, Math.trunc), this.dims); }
  }
  const image = (w, h, channels, data) => ({
    width: w, height: h, channels, data,
    clone() { return image(w, h, channels, Uint8ClampedArray.from(data)); },
    putAlpha(mask) {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) { out.set(data.subarray(i * channels, i * channels + 3), i * 4); out[i * 4 + 3] = mask.data[i]; }
      return image(w, h, 4, out);
    },
    async toBlob() { return { alpha: Uint8Array.from({ length: w * h }, (_, i) => data[i * 4 + 3]) }; },
  });
  const pixels = new Float32Array(3 * N).map((_, i) => (i % 7) / 10);
  const lib = {
    env: { backends: { onnx: { wasm: { wasmPaths: { mjs: "ort.asyncify.mjs" } } } } },
    Tensor,
    RawImage: {
      read: async () => image(W, W, 3, new Uint8ClampedArray(N * 3).fill(90)),
      fromTensor: t => ({ resize: async (w, h) => { assert.deepEqual([w, h], [W, W]); return { data: t.data }; } }),
    },
    pipeline: async () => ({
      processor: async () => ({ pixel_values: new Tensor("float32", pixels.slice(), [1, 3, W, W]) }),
      model: Object.assign(async () => ({ alphas: [new Tensor("float32", Float32Array.from(first, v => v / 255), [1, W, W])] }),
        { sessions: { model: { inputNames: ["pixel_values"], outputNames: ["alphas"] } } }),
    }),
    AutoModel: {
      async from_pretrained(name, options) {
        loads.push({ name, dtype: options.dtype });
        // The library requests its files by their main URLs; delivery serves them.
        const root = "https://huggingface.co/" + name + "/resolve/main/";
        const graph = Buffer.from(await (await sandbox.fetch(root + "onnx/model.onnx")).arrayBuffer());
        assert.deepEqual(graph, isnet.original, "the session gets the verified decoded graph");
        if (typeof second === "string") throw new Error(second);
        return Object.assign(async inputs => {
          const x = inputs.input_image.data;
          assert.ok(Math.abs(Math.max(...x) - 0.5) < 1e-6, "IS-Net input is scaled by its brightest value and centred");
          return { output_image: { data: second } };
        }, { sessions: { model: { inputNames: ["input_image"], outputNames: ["output_image", "side"] } } });
      },
    },
  };
  const sandbox = {
    navigator: { userAgent: ua, maxTouchPoints: 0 },
    fetch: async url => { fetched.push(String(url)); return serve(String(url)); },
    postMessage: m => posted.push(m),
    caches: { open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [] }) },
    crypto: globalThis.crypto, __imports: async () => lib,
    Response, Headers, Blob, ReadableStream, DecompressionStream, TextDecoder, performance, btoa,
    AbortController, setTimeout, clearTimeout,
  };
  sandbox.self = sandbox;
  const script = cutoutScript(models ?? { "ormbg-ONNX": lock["ormbg-ONNX"], "IS-Net": isnet.entry });
  runInNewContext(script.replace(/await import\([^)]+\)/g, "await __imports()"), sandbox);
  return { sandbox, posted, fetched, loads, run: () => sandbox.onmessage({ data: { type: "cutout", input: "blob:photo" } }) };
}
const result = w => w.posted.find(m => "result" in m);
const statuses = w => w.posted.filter(m => m.status).map(m => m.status);
// OR-MBG cut two holes (the eyes) through a solid subject. IS-Net says subject in the
// first (raw 3, stretched to 255 of 0..3) and soft subject 2 in the second (170).
const EYES = [[16, 16, 6], [36, 16, 6]];
function isnetOutput(first, values) {
  const out = new Float32Array(N).fill(3);
  for (let i = 0; i < N; i++) if (first[i] < 128 && !(i % W >= 8 && i % W < 56 && i >= 8 * W && i < 56 * W)) out[i] = 0;
  const holes = cutoutHoles(first, W, W);
  holes.forEach((h, k) => h.forEach(i => { out[i] = values[k]; }));
  return out;
}
const serveAll = isnet => url => {
  const f = isnet.entry.files;
  if (url === R2 + f["onnx/model.onnx"].compact.sha256 + ".bin") return new Response(isnet.compact);
  if (url === R2 + f["config.json"].sha256 + ".bin") return new Response(isnet.config);
  return new Response(null, { status: 404 });
};

test("no hole inside the subject: the second model is never loaded", async () => {
  const first = maskWith([]), isnet = isnetFixture();
  const w = worker({ first, second: isnetOutput(first, []), isnet, serve: () => assert.fail("no download") });
  await w.run();
  assert.deepEqual(w.loads, []);
  assert.deepEqual(w.fetched, []);
  assert.ok(!statuses(w).some(s => /second model/.test(s)));
  assert.deepEqual([...result(w).result.alpha], [...first]);
  assert.equal(result(w).holes, undefined);
});

test("a cached CPU preload does not block a later photo's first second opinion", async () => {
  const first = maskWith(EYES), isnet = isnetFixture();
  const w = worker({ first, second: isnetOutput(first, [3, 2]), isnet, serve: serveAll(isnet) });
  await w.sandbox.onmessage({ data: { type: "cutout", preload: true, cached: true } });
  assert.ok(w.posted.some(m => m.loaded && m.cache));
  assert.deepEqual(w.loads, [], "preloading never asks for the second model");
  assert.deepEqual(w.fetched, [], "no download while opening a saved model");
  await w.run();
  assert.deepEqual([result(w).holes, result(w).filled], [2, 2]);
  assert.deepEqual(w.posted.filter(m => m.second).map(m => m.second), ["start", "ready"]);
  assert.equal(w.fetched.length, 1);
  assert.ok(w.fetched[0].includes(isnet.entry.files["onnx/model.onnx"].compact.sha256));
  const { alpha } = result(w).result;
  assert.equal(alpha[16 * W + 16], 255);
  assert.equal(alpha[16 * W + 36], 170);
  assert.equal(alpha[0], 0);
});

test("holes inside the subject: IS-Net loads from its compact copy and fills the ones it sees as subject", async () => {
  const first = maskWith(EYES), isnet = isnetFixture();
  const w = worker({ first, second: isnetOutput(first, [3, 2]), isnet, serve: serveAll(isnet) });
  await w.run();
  assert.deepEqual(w.loads, [{ name: "BritishWerewolf/IS-Net", dtype: "fp32" }]);
  assert.equal(w.fetched[0], R2 + isnet.entry.files["onnx/model.onnx"].compact.sha256 + ".bin", "compact copy first");
  assert.ok(!w.fetched.includes(R2 + isnet.entry.files["onnx/model.onnx"].sha256 + ".bin"), "the original is only the fallback");
  assert.ok(statuses(w).includes("Double-checking with a second model…"), "the progress line says it is double-checking");
  const { alpha } = result(w).result, holes = cutoutHoles(first, W, W);
  assert.ok(holes[0].every(i => alpha[i] === 255));
  assert.ok(holes[1].every(i => alpha[i] === 170), "the second hole keeps IS-Net's soft alpha");
  assert.deepEqual([result(w).holes, result(w).filled], [2, 2]);
  // The page times this load (td_model_load with IS-Net's labels): it came from the compact copy.
  assert.deepEqual(w.posted.filter(m => m.second).map(m => ({ ...m })), [{ second: "start" }, { second: "ready", compact: true }]);
  // Outside the holes the cutout is OR-MBG's.
  for (let i = 0; i < N; i++) if (!holes.some(h => h.includes(i))) assert.equal(alpha[i], first[i]);
});

test("a hole IS-Net also sees as clear stays clear", async () => {
  const first = maskWith(EYES), isnet = isnetFixture();
  const w = worker({ first, second: isnetOutput(first, [0, 3]), isnet, serve: serveAll(isnet) });
  await w.run();
  const { alpha } = result(w).result, holes = cutoutHoles(first, W, W);
  assert.ok(holes[0].every(i => alpha[i] === 0));
  assert.ok(holes[1].every(i => alpha[i] === 255));
  assert.deepEqual([result(w).holes, result(w).filled], [2, 1]);
});

test("a broken compact copy falls back to the original file", async () => {
  const first = maskWith(EYES), isnet = isnetFixture(), f = isnet.entry.files["onnx/model.onnx"];
  const w = worker({ first, second: isnetOutput(first, [3, 3]), isnet, serve: url =>
    url === R2 + f.compact.sha256 + ".bin" ? new Response(Buffer.from("TDK1 corrupt")) :
    url === R2 + f.sha256 + ".bin" ? new Response(isnet.original) : serveAll(isnet)(url) });
  await w.run();
  assert.ok(w.fetched.includes(R2 + f.sha256 + ".bin"));
  assert.equal(result(w).filled, 2);
  assert.deepEqual({ ...w.posted.filter(m => m.second).at(-1) }, { second: "ready", compact: false });
});

for (const [why, options] of [
  ["IS-Net cannot be downloaded", { serve: () => new Response(null, { status: 404 }) }],
  ["IS-Net fails to load", { second: "session failed" }],
]) {
  test("when " + why + ", the cutout keeps OR-MBG's mask and still saves", async () => {
    const first = maskWith(EYES), isnet = isnetFixture();
    const w = worker({ first, second: isnetOutput(first, [3, 3]), isnet, serve: serveAll(isnet), ...options });
    await w.run();
    assert.equal(w.posted.find(m => m.error), undefined, "no error reaches the page");
    assert.deepEqual(w.posted.filter(m => m.second).map(m => m.second), ["start", "failed"], "the failed load is reported");
    assert.deepEqual([...result(w).result.alpha], [...first]);
    assert.deepEqual([result(w).holes, result(w).filled], [2, 0]);
  });
}

test("a damaged saved IS-Net is deleted after it fails, so the next check downloads a good one", async () => {
  const first = maskWith(EYES), isnet = isnetFixture(), dropped = [];
  const w = worker({ first, second: "session failed", isnet, serve: serveAll(isnet) });
  const [path] = Object.keys(isnet.entry.files), saved = "https://huggingface.co/" + isnet.entry.repo + "/resolve/main/" + path;
  w.sandbox.caches = { open: async () => ({ match: async url => url === saved ? new Response(Buffer.from("damaged")) : undefined,
    put: async () => {}, keys: async () => [], delete: async url => Boolean(dropped.push(url)) }) };
  await w.run();
  assert.deepEqual(dropped, [saved]);
  assert.deepEqual([...result(w).result.alpha], [...first]);
});

test("on a phone the second model is never loaded and the first mask is kept", async () => {
  const first = maskWith(EYES), isnet = isnetFixture();
  const w = worker({ first, second: isnetOutput(first, [3, 3]), isnet, serve: () => assert.fail("no download"),
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148" });
  await w.run();
  assert.deepEqual(w.loads, []);
  assert.deepEqual([...result(w).result.alpha], [...first]);
  assert.deepEqual([result(w).holes, result(w).filled], [2, 0]);
});

test("without a pinned IS-Net the cutout worker runs OR-MBG alone", async () => {
  const first = maskWith(EYES);
  const w = worker({ first, second: isnetOutput(first, [3, 3]), serve: () => assert.fail("no download"),
    models: { "ormbg-ONNX": lock["ormbg-ONNX"] } });
  await w.run();
  assert.deepEqual(w.loads, []);
  assert.deepEqual([...result(w).result.alpha], [...first]);
});

// scripts/compress/tdk-rows.mjs, which built IS-Net's compact copy: a tiny ONNX
// file (one 8 x 1024 weight, one small bias) round-trips through the shipped decoder.
test("the row-step encoder writes a compact file the shipped decoder rebuilds", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const varint = n => { const out = []; do { out.push((n & 0x7f) | (n >= 0x80 ? 0x80 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.from(out); };
  const field = (f, body) => Buffer.concat([varint(f * 8 + 2), varint(body.length), body]);
  const tensor = (name, dims, values) => Buffer.concat([
    ...dims.map(d => Buffer.concat([varint(8), varint(d)])), Buffer.concat([varint(16), varint(1)]),
    field(8, Buffer.from(name)), field(9, Buffer.from(Float32Array.from(values).buffer))]);
  const weights = Array.from({ length: 8 * 1024 }, (_, i) => Math.sin(i * 0.37) * (1 + (i >> 10)));
  const bias = [0.125, -3.5, 7];
  const graph = Buffer.concat([field(1, Buffer.from("node bytes stay")), field(5, tensor("w", [8, 1024], weights)), field(5, tensor("b", [3], bias))]);
  const model = Buffer.concat([Buffer.from([8, 7]), field(7, graph)]);
  const dir = mkdtempSync(tmpdir() + "/td-tdk-");
  try {
    writeFileSync(dir + "/m.onnx", model);
    const report = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/compress/tdk-rows.mjs", import.meta.url)), dir + "/m.onnx", dir + "/m.tdk", "8"]));
    assert.equal(report.tensors, 1, "only the weight tensor is coded");
    const decoded = Buffer.from(await decodeKokoroCompact(new Uint8Array(readFileSync(dir + "/m.tdk"))));
    assert.equal(decoded.length, model.length);
    const at = model.indexOf(Buffer.from(Float32Array.from(weights).buffer));
    // Everything but the weight bytes is unchanged, the bias included.
    assert.deepEqual(decoded.subarray(0, at), model.subarray(0, at));
    assert.deepEqual(decoded.subarray(at + weights.length * 4), model.subarray(at + weights.length * 4));
    const out = new Float32Array(decoded.buffer.slice(decoded.byteOffset + at, decoded.byteOffset + at + weights.length * 4));
    for (let r = 0; r < 8; r++) {
      const row = weights.slice(r * 1024, r * 1024 + 1024), step = Math.max(...row.map(Math.abs)) / 127;
      for (let k = 0; k < 1024; k++) assert.ok(Math.abs(out[r * 1024 + k] - row[k]) <= step * 0.51, `row ${r} value ${k}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
